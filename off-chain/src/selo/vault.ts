import {
  type BuiltTx,
  deserializeAddress,
  mConStr0,
  mint,
  networkConfig,
  type NetworkInput,
  output,
  type PartEntry,
  type PlutusScript,
  referenceInput,
  spend,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
  validity,
} from "@meshsdk/core";
import {
  authorizationParts,
  lockParts,
  type ScriptAuthorizer,
  slotStart,
  vestingScriptAddress,
} from "@contracts-library/meshjs";

import {
  decodeVaultDatum,
  mintRedeemerBurn,
  mintRedeemerIssue,
  mintRedeemerWrite,
  mintRedeemerWriteGrant,
  vaultDatumToData,
  vaultRedeemerAmend,
  vaultRedeemerBuy,
  vaultRedeemerClose,
  vaultRedeemerCollect,
  vaultRedeemerExercise,
  vaultRedeemerReclaim,
} from "./datum.js";
import {
  type AppliedFaucetScript,
  type AppliedVaultScript,
  applyVaultScript,
  type Blueprint,
  getFaucetScript,
} from "./scripts.js";
import {
  assetsEqual,
  assetToUnit,
  beaconTokenName,
  isAda,
  optionTokenName,
  premiumDue,
  protocolFee,
  seriesHash,
  strikeDue,
  validateTerms,
  vaultIdFromSeed,
} from "./series.js";
import {
  ADA_ASSET,
  type Asset,
  type Credential,
  type GrantSchedule,
  NO_FEE_IX,
  type OutRef,
  SeloError,
  type SeloParams,
  type SeriesTerms,
  type TxIntent,
  type VaultDatum,
  type VaultScriptParams,
} from "./types.js";
import {
  chainTime,
  decodeSettings,
  findSettingsUtxo,
  type SeloProvider,
  type SettingsRef,
} from "../settings.js";

const VAULT_LABEL = "selo_vault";
const FEE_LABEL = "selo_fee";
const GRANT_LABEL = "selo_grant";
const RECIPIENT_LABEL = "selo_recipient";

export const DEFAULT_TX_WINDOW_MS = 60_000;
export const DEFAULT_MIN_UTXO_ADA = 2_000_000n;
export const DEFAULT_ADA_FEE_MIN_UTXO = 1_500_000n;

function scriptInput(
  script: PlutusScript,
  refUtxo?: UTxO,
): PlutusScript | { reference: UTxO } {
  return refUtxo ? { reference: refUtxo } : script;
}

function utxoBalanceMap(utxo: UTxO): Map<string, bigint> {
  const map = new Map<string, bigint>();
  for (const a of utxo.output.amount) {
    map.set(a.unit, (map.get(a.unit) ?? 0n) + BigInt(a.quantity));
  }
  return map;
}

function balanceMapToRecord(map: Map<string, bigint>): Record<string, bigint> {
  const rec: Record<string, bigint> = {};
  for (const [unit, qty] of map.entries()) {
    if (qty > 0n) rec[unit] = qty;
  }
  return rec;
}

function addToMap(map: Map<string, bigint>, unit: string, delta: bigint): void {
  const next = (map.get(unit) ?? 0n) + delta;
  if (next < 0n) {
    throw new SeloError(
      "INSUFFICIENT_FUNDS",
      `Resulting balance for ${unit} would be negative (${next})`,
    );
  }
  if (next === 0n) {
    map.delete(unit);
  } else {
    map.set(unit, next);
  }
}

function computeVaultFloorMap(
  datum: VaultDatum,
  policyId: string,
  beaconName: string,
): Map<string, bigint> {
  const m = new Map<string, bigint>();
  const totalCollateral = (datum.open + datum.offered) * datum.terms.lot;
  addToMap(m, "lovelace", datum.deposit);
  if (totalCollateral > 0n) {
    addToMap(m, assetToUnit(datum.terms.collateral), totalCollateral);
  }
  addToMap(m, policyId + beaconName, 1n);
  return m;
}

function networkLabel(net: NetworkInput): TxIntent["network"] {
  if (typeof net === "string") {
    if (net === "preprod" || net === "preview" || net === "mainnet") return net;
  }
  return "devnet";
}

function requireValidSettings(
  params: SeloParams,
): void {
  if (params.paused) {
    throw new SeloError("SETTINGS_UNAVAILABLE", "Protocol is currently paused.");
  }
  if (
    params.feeBps < 0n ||
    params.minDepositLovelace < 0n ||
    params.minDurationMs <= 0n ||
    params.maxDurationMs < params.minDurationMs
  ) {
    throw new SeloError(
      "SETTINGS_UNAVAILABLE",
      "Protocol Settings contain invalid parameters.",
    );
  }
}

// =============================================================================
// Composable Mesh TxBuilder Parts Builders (browser-safe)
// =============================================================================

export type WritePartsParams = {
  vaultScript: AppliedVaultScript;
  refUtxo?: UTxO;
  settingsUtxo: UTxO;
  settingsParams: SeloParams;
  seedUtxo: UTxO;
  terms: SeriesTerms;
  lots: bigint;
  premiumAsset: Asset;
  premiumNum: bigint;
  premiumDen: bigint;
  offerUntilMs: bigint;
  depositLovelace: bigint;
  writer: Credential;
  writerAuthorizer?: ScriptAuthorizer;
  stakeCredentialHash?: string;
  networkId?: 0 | 1;
  validFromMs: number;
  validUntilMs: number;
  feeSupportLovelace?: bigint;
};

export function writeParts(p: WritePartsParams): {
  parts: PartEntry[];
  datum: VaultDatum;
  fee: bigint;
  vaultAddress: string;
  beaconName: string;
} {
  validateTerms(p.terms, p.vaultScript.policyId);
  if (p.lots <= 0n) throw new SeloError("INVALID_PARAMS", "lots must be > 0");
  if (p.premiumNum <= 0n || p.premiumDen <= 0n) {
    throw new SeloError("INVALID_PARAMS", "premium fraction must be positive");
  }
  if (
    !assetsEqual(p.premiumAsset, p.terms.collateral) &&
    !assetsEqual(p.premiumAsset, p.terms.strike)
  ) {
    throw new SeloError("INVALID_PARAMS", "premiumAsset must equal collateral or strike");
  }

  const sh = seriesHash(p.terms);
  const beaconName = beaconTokenName(sh);
  const seedRef: OutRef = {
    txHash: p.seedUtxo.input.txHash,
    outputIndex: p.seedUtxo.input.outputIndex,
  };
  const vaultId = vaultIdFromSeed(seedRef);
  const datum: VaultDatum = {
    terms: p.terms,
    writer: p.writer,
    vaultId,
    open: 0n,
    offered: p.lots,
    premiumAsset: p.premiumAsset,
    premiumNum: p.premiumNum,
    premiumDen: p.premiumDen,
    offerUntilMs: p.offerUntilMs,
    deposit: p.depositLovelace,
  };

  const fee = protocolFee(p.lots, p.terms.lot, p.settingsParams.feeBps);
  const vaultAddress = p.vaultScript.addressWithStake(
    p.stakeCredentialHash,
    p.networkId ?? 0,
  );
  const vaultValue = balanceMapToRecord(
    computeVaultFloorMap(datum, p.vaultScript.policyId, beaconName),
  );

  const parts: PartEntry[] = [
    ...authorizationParts(p.writer, p.writerAuthorizer),
    spend.pubKey({ utxo: p.seedUtxo, label: "seed" }),
    referenceInput({ utxo: p.settingsUtxo, label: "settings" }),
    mint.plutus({
      script: scriptInput(p.vaultScript.script, p.refUtxo),
      policyId: p.vaultScript.policyId,
      redeemer: {
        data: (tx) =>
          mintRedeemerWrite(
            seedRef,
            tx.output(VAULT_LABEL),
            fee > 0n ? tx.output(FEE_LABEL) : NO_FEE_IX,
          ),
      },
      assets: { [beaconName]: 1n },
    }),
    output({
      label: VAULT_LABEL,
      address: vaultAddress,
      value: vaultValue,
      datum: { type: "inline", data: vaultDatumToData(datum) },
    }),
  ];

  if (fee > 0n) {
    const adaFloor = p.feeSupportLovelace ?? DEFAULT_ADA_FEE_MIN_UTXO;
    const feeVal: Record<string, bigint> = isAda(p.terms.collateral)
      ? { lovelace: fee > adaFloor ? fee : adaFloor }
      : {
          lovelace: p.feeSupportLovelace ?? DEFAULT_MIN_UTXO_ADA,
          [assetToUnit(p.terms.collateral)]: fee,
        };
    parts.push(
      output({
        label: FEE_LABEL,
        address: p.settingsParams.feeAddress,
        value: feeVal,
        datum: { type: "inline", data: vaultId },
      }),
    );
  }

  parts.push(validity({ from: p.validFromMs, until: p.validUntilMs }));
  return { parts, datum, fee, vaultAddress, beaconName };
}

export type WriteGrantPartsParams = {
  vaultScript: AppliedVaultScript;
  refUtxo?: UTxO;
  settingsUtxo: UTxO;
  settingsParams: SeloParams;
  seedUtxo: UTxO;
  terms: SeriesTerms;
  lots: bigint;
  beneficiary: Credential;
  schedule: GrantSchedule;
  depositLovelace: bigint;
  writer: Credential;
  writerAuthorizer?: ScriptAuthorizer;
  stakeCredentialHash?: string;
  networkId?: 0 | 1;
  validFromMs: number;
  validUntilMs: number;
  feeSupportLovelace?: bigint;
  grantSupportLovelace?: bigint;
};

export function writeGrantParts(p: WriteGrantPartsParams): {
  parts: PartEntry[];
  datum: VaultDatum;
  fee: bigint;
  vaultAddress: string;
  vestingAddress: string;
  beaconName: string;
  optionName: string;
} {
  if (!p.vaultScript.params.vestingHash) {
    throw new SeloError("INVALID_PARAMS", "WriteGrant is disabled on this deployment.");
  }
  validateTerms(p.terms, p.vaultScript.policyId);
  if (p.lots <= 0n) throw new SeloError("INVALID_PARAMS", "lots must be > 0");

  const { startTimeMs, endTimeMs, recoveryTimeMs } = p.schedule;
  if (!(BigInt(p.validUntilMs) <= startTimeMs && startTimeMs < endTimeMs && endTimeMs < recoveryTimeMs)) {
    throw new SeloError(
      "INVALID_PARAMS",
      "Invalid grant schedule: require validUntil <= start < end < recovery",
    );
  }
  if (endTimeMs + p.vaultScript.params.minGrantBufferMs > p.terms.expiryMs) {
    throw new SeloError(
      "INVALID_PARAMS",
      "Grant vesting end_time violates minimum exercise buffer before expiry",
    );
  }
  if (recoveryTimeMs < p.terms.expiryMs) {
    throw new SeloError(
      "INVALID_PARAMS",
      "Grant recovery_time must be >= series expiry",
    );
  }

  const sh = seriesHash(p.terms);
  const beaconName = beaconTokenName(sh);
  const optionName = optionTokenName(sh);
  const seedRef: OutRef = {
    txHash: p.seedUtxo.input.txHash,
    outputIndex: p.seedUtxo.input.outputIndex,
  };
  const vaultId = vaultIdFromSeed(seedRef);
  const datum: VaultDatum = {
    terms: p.terms,
    writer: p.writer,
    vaultId,
    open: p.lots,
    offered: 0n,
    premiumAsset: p.terms.strike,
    premiumNum: 0n,
    premiumDen: 1n,
    offerUntilMs: 0n,
    deposit: p.depositLovelace,
  };

  const fee = protocolFee(p.lots, p.terms.lot, p.settingsParams.feeBps);
  const netId = p.networkId ?? 0;
  const vaultAddress = p.vaultScript.addressWithStake(p.stakeCredentialHash, netId);
  const vestingAddress = vestingScriptAddress(netId);
  const vaultValue = balanceMapToRecord(
    computeVaultFloorMap(datum, p.vaultScript.policyId, beaconName),
  );

  // Build unmodified ContractsLibrary linear_vesting output datum via lockParts
  // so datum encoding is guaranteed identical to the pinned library.
  const libraryLockParts = lockParts({
    datum: {
      beneficiary: p.beneficiary,
      locker: p.writer,
      vesting: [
        {
          policyId: p.vaultScript.policyId,
          assetName: optionName,
          total: p.lots,
        },
      ],
      startTime: Number(startTimeMs),
      endTime: Number(endTimeMs),
      recoveryTime: Number(recoveryTimeMs),
    },
    networkId: netId,
    minUtxoLovelace: p.grantSupportLovelace ?? DEFAULT_MIN_UTXO_ADA,
  });

  // Attach GRANT_LABEL to the single output produced by lockParts so our dynamic
  // redeemer resolves `grant_ix` accurately.
  const labeledLockParts: PartEntry[] = libraryLockParts.map((part): PartEntry => {
    if (part && typeof part === "object" && "kind" in part && part.kind === "output") {
      return { ...part, label: GRANT_LABEL } as PartEntry;
    }
    return part;
  });

  const parts: PartEntry[] = [
    ...authorizationParts(p.writer, p.writerAuthorizer),
    spend.pubKey({ utxo: p.seedUtxo, label: "seed" }),
    referenceInput({ utxo: p.settingsUtxo, label: "settings" }),
    mint.plutus({
      script: scriptInput(p.vaultScript.script, p.refUtxo),
      policyId: p.vaultScript.policyId,
      redeemer: {
        data: (tx) =>
          mintRedeemerWriteGrant({
            seed: seedRef,
            vaultIx: tx.output(VAULT_LABEL),
            feeIx: fee > 0n ? tx.output(FEE_LABEL) : NO_FEE_IX,
            grantIx: tx.output(GRANT_LABEL),
            beneficiary: p.beneficiary,
            startTimeMs,
            endTimeMs,
            recoveryTimeMs,
          }),
      },
      assets: { [beaconName]: 1n, [optionName]: p.lots },
    }),
    output({
      label: VAULT_LABEL,
      address: vaultAddress,
      value: vaultValue,
      datum: { type: "inline", data: vaultDatumToData(datum) },
    }),
    ...(fee > 0n
      ? [
          output({
            label: FEE_LABEL,
            address: p.settingsParams.feeAddress,
            value: isAda(p.terms.collateral)
              ? {
                  lovelace:
                    fee > (p.feeSupportLovelace ?? DEFAULT_ADA_FEE_MIN_UTXO)
                      ? fee
                      : (p.feeSupportLovelace ?? DEFAULT_ADA_FEE_MIN_UTXO),
                }
              : {
                  lovelace: p.feeSupportLovelace ?? DEFAULT_MIN_UTXO_ADA,
                  [assetToUnit(p.terms.collateral)]: fee,
                },
            datum: { type: "inline", data: vaultId },
          }),
        ]
      : []),
    ...labeledLockParts,
    validity({ from: p.validFromMs, until: p.validUntilMs }),
  ];

  return { parts, datum, fee, vaultAddress, vestingAddress, beaconName, optionName };
}

export type BuyPartsParams = {
  vaultScript: AppliedVaultScript;
  refUtxo?: UTxO;
  settingsUtxo: UTxO;
  vaultUtxo: UTxO;
  datum: VaultDatum;
  lots: bigint;
  recipientAddress: string;
  validUntilMs: number;
  recipientSupportLovelace?: bigint;
};

export function buyParts(p: BuyPartsParams): {
  parts: PartEntry[];
  nextDatum: VaultDatum;
  premiumAmount: bigint;
  optionUnit: string;
} {
  if (p.lots <= 0n || p.lots > p.datum.offered) {
    throw new SeloError(
      "INVALID_PARAMS",
      `Requested lots (${p.lots}) must be within 1..${p.datum.offered}`,
    );
  }
  const sh = seriesHash(p.datum.terms);
  const optName = optionTokenName(sh);
  const optionUnit = p.vaultScript.policyId + optName;
  const prem = premiumDue(p.lots, p.datum.premiumNum, p.datum.premiumDen);

  const newOffered = p.datum.offered - p.lots;
  const nextDatum: VaultDatum = {
    ...p.datum,
    open: p.datum.open + p.lots,
    offered: newOffered,
    offerUntilMs: newOffered === 0n ? 0n : p.datum.offerUntilMs,
  };

  const nextVal = utxoBalanceMap(p.vaultUtxo);
  addToMap(nextVal, assetToUnit(p.datum.premiumAsset), prem);

  const parts: PartEntry[] = [
    referenceInput({ utxo: p.settingsUtxo, label: "settings" }),
    spend.plutus({
      utxo: p.vaultUtxo,
      script: scriptInput(p.vaultScript.script, p.refUtxo),
      redeemer: { data: (tx) => vaultRedeemerBuy(p.lots, tx.output(VAULT_LABEL)) },
      label: "vault_in",
    }),
    mint.plutus({
      script: scriptInput(p.vaultScript.script, p.refUtxo),
      policyId: p.vaultScript.policyId,
      redeemer: { data: mintRedeemerIssue() },
      assets: { [optName]: p.lots },
    }),
    output({
      label: VAULT_LABEL,
      address: p.vaultUtxo.output.address,
      value: balanceMapToRecord(nextVal),
      datum: { type: "inline", data: vaultDatumToData(nextDatum) },
    }),
    output({
      label: RECIPIENT_LABEL,
      address: p.recipientAddress,
      value: {
        lovelace: p.recipientSupportLovelace ?? DEFAULT_MIN_UTXO_ADA,
        [optionUnit]: p.lots,
      },
    }),
    validity({ until: p.validUntilMs }),
  ];

  return { parts, nextDatum, premiumAmount: prem, optionUnit };
}

export type ExercisePartsParams = {
  vaultScript: AppliedVaultScript;
  refUtxo?: UTxO;
  vaultUtxo: UTxO;
  datum: VaultDatum;
  lots: bigint;
  recipientAddress: string;
  validUntilMs: number;
  recipientSupportLovelace?: bigint;
};

export function exerciseParts(p: ExercisePartsParams): {
  parts: PartEntry[];
  nextDatum: VaultDatum;
  strikeAmount: bigint;
  collateralReleased: bigint;
  optionUnit: string;
} {
  if (p.lots <= 0n || p.lots > p.datum.open) {
    throw new SeloError(
      "INVALID_PARAMS",
      `Requested exercise lots (${p.lots}) must be within 1..${p.datum.open}`,
    );
  }
  const sh = seriesHash(p.datum.terms);
  const optName = optionTokenName(sh);
  const optionUnit = p.vaultScript.policyId + optName;
  const collReleased = p.lots * p.datum.terms.lot;
  const strikeAmt = strikeDue(
    p.lots,
    p.datum.terms.lot,
    p.datum.terms.strikeNum,
    p.datum.terms.strikeDen,
  );

  const nextDatum: VaultDatum = {
    ...p.datum,
    open: p.datum.open - p.lots,
  };

  const nextVal = utxoBalanceMap(p.vaultUtxo);
  addToMap(nextVal, assetToUnit(p.datum.terms.collateral), -collReleased);
  addToMap(nextVal, assetToUnit(p.datum.terms.strike), strikeAmt);

  const recipientVal: Record<string, bigint> = isAda(p.datum.terms.collateral)
    ? { lovelace: collReleased }
    : {
        lovelace: p.recipientSupportLovelace ?? DEFAULT_MIN_UTXO_ADA,
        [assetToUnit(p.datum.terms.collateral)]: collReleased,
      };

  const parts: PartEntry[] = [
    // Governance-independent: no Settings reference input!
    spend.plutus({
      utxo: p.vaultUtxo,
      script: scriptInput(p.vaultScript.script, p.refUtxo),
      redeemer: { data: (tx) => vaultRedeemerExercise(p.lots, tx.output(VAULT_LABEL)) },
      label: "vault_in",
    }),
    mint.plutus({
      script: scriptInput(p.vaultScript.script, p.refUtxo),
      policyId: p.vaultScript.policyId,
      redeemer: { data: mintRedeemerBurn() },
      assets: { [optName]: -p.lots },
    }),
    output({
      label: VAULT_LABEL,
      address: p.vaultUtxo.output.address,
      value: balanceMapToRecord(nextVal),
      datum: { type: "inline", data: vaultDatumToData(nextDatum) },
    }),
    output({
      label: RECIPIENT_LABEL,
      address: p.recipientAddress,
      value: recipientVal,
    }),
    validity({ until: p.validUntilMs }),
  ];

  return {
    parts,
    nextDatum,
    strikeAmount: strikeAmt,
    collateralReleased: collReleased,
    optionUnit,
  };
}

export function closeParts(p: {
  vaultScript: AppliedVaultScript;
  refUtxo?: UTxO;
  vaultUtxo: UTxO;
  datum: VaultDatum;
  lots: bigint;
  writerAuthorizer?: ScriptAuthorizer;
}): { parts: PartEntry[]; nextDatum: VaultDatum } {
  if (p.lots <= 0n || p.lots > p.datum.open) {
    throw new SeloError(
      "INVALID_PARAMS",
      `Close lots (${p.lots}) must be within 1..${p.datum.open}`,
    );
  }
  const sh = seriesHash(p.datum.terms);
  const beaconName = beaconTokenName(sh);
  const optName = optionTokenName(sh);
  const nextDatum: VaultDatum = { ...p.datum, open: p.datum.open - p.lots };
  const floorVal = balanceMapToRecord(
    computeVaultFloorMap(nextDatum, p.vaultScript.policyId, beaconName),
  );

  const parts: PartEntry[] = [
    ...authorizationParts(p.datum.writer, p.writerAuthorizer),
    spend.plutus({
      utxo: p.vaultUtxo,
      script: scriptInput(p.vaultScript.script, p.refUtxo),
      redeemer: { data: (tx) => vaultRedeemerClose(p.lots, tx.output(VAULT_LABEL)) },
      label: "vault_in",
    }),
    mint.plutus({
      script: scriptInput(p.vaultScript.script, p.refUtxo),
      policyId: p.vaultScript.policyId,
      redeemer: { data: mintRedeemerBurn() },
      assets: { [optName]: -p.lots },
    }),
    output({
      label: VAULT_LABEL,
      address: p.vaultUtxo.output.address,
      value: floorVal,
      datum: { type: "inline", data: vaultDatumToData(nextDatum) },
    }),
  ];
  return { parts, nextDatum };
}

export function collectParts(p: {
  vaultScript: AppliedVaultScript;
  refUtxo?: UTxO;
  vaultUtxo: UTxO;
  datum: VaultDatum;
  writerAuthorizer?: ScriptAuthorizer;
}): { parts: PartEntry[] } {
  const sh = seriesHash(p.datum.terms);
  const beaconName = beaconTokenName(sh);
  const floorVal = balanceMapToRecord(
    computeVaultFloorMap(p.datum, p.vaultScript.policyId, beaconName),
  );

  const parts: PartEntry[] = [
    ...authorizationParts(p.datum.writer, p.writerAuthorizer),
    spend.plutus({
      utxo: p.vaultUtxo,
      script: scriptInput(p.vaultScript.script, p.refUtxo),
      redeemer: { data: (tx) => vaultRedeemerCollect(tx.output(VAULT_LABEL)) },
      label: "vault_in",
    }),
    output({
      label: VAULT_LABEL,
      address: p.vaultUtxo.output.address,
      value: floorVal,
      datum: { type: "inline", data: vaultDatumToData(p.datum) },
    }),
  ];
  return { parts };
}

export function amendParts(p: {
  vaultScript: AppliedVaultScript;
  refUtxo?: UTxO;
  vaultUtxo: UTxO;
  datum: VaultDatum;
  offered: bigint;
  premiumNum: bigint;
  premiumDen: bigint;
  offerUntilMs: bigint;
  validFromMs?: number;
  validUntilMs?: number;
  writerAuthorizer?: ScriptAuthorizer;
}): { parts: PartEntry[]; nextDatum: VaultDatum } {
  if (p.offered < 0n || p.offered > p.datum.offered) {
    throw new SeloError(
      "INVALID_PARAMS",
      `Amended offered (${p.offered}) must be within 0..${p.datum.offered}`,
    );
  }
  const sh = seriesHash(p.datum.terms);
  const beaconName = beaconTokenName(sh);
  const nextDatum: VaultDatum = {
    ...p.datum,
    offered: p.offered,
    premiumNum: p.premiumNum,
    premiumDen: p.premiumDen,
    offerUntilMs: p.offered === 0n ? 0n : p.offerUntilMs,
  };
  const floorVal = balanceMapToRecord(
    computeVaultFloorMap(nextDatum, p.vaultScript.policyId, beaconName),
  );

  const parts: PartEntry[] = [
    ...authorizationParts(p.datum.writer, p.writerAuthorizer),
    spend.plutus({
      utxo: p.vaultUtxo,
      script: scriptInput(p.vaultScript.script, p.refUtxo),
      redeemer: {
        data: (tx) =>
          vaultRedeemerAmend(
            nextDatum.offered,
            nextDatum.premiumNum,
            nextDatum.premiumDen,
            nextDatum.offerUntilMs,
            tx.output(VAULT_LABEL),
          ),
      },
      label: "vault_in",
    }),
    output({
      label: VAULT_LABEL,
      address: p.vaultUtxo.output.address,
      value: floorVal,
      datum: { type: "inline", data: vaultDatumToData(nextDatum) },
    }),
  ];
  if (nextDatum.offered > 0n) {
    if (p.validFromMs === undefined || p.validUntilMs === undefined) {
      throw new SeloError(
        "INVALID_PARAMS",
        "validFromMs and validUntilMs are required when amended offered > 0",
      );
    }
    parts.push(validity({ from: p.validFromMs, until: p.validUntilMs }));
  }
  return { parts, nextDatum };
}

export function reclaimParts(p: {
  vaultScript: AppliedVaultScript;
  refUtxo?: UTxO;
  vaultUtxo: UTxO;
  datum: VaultDatum;
  validFromMs?: number;
  writerAuthorizer?: ScriptAuthorizer;
}): { parts: PartEntry[] } {
  const sh = seriesHash(p.datum.terms);
  const beaconName = beaconTokenName(sh);

  const parts: PartEntry[] = [
    ...authorizationParts(p.datum.writer, p.writerAuthorizer),
    spend.plutus({
      utxo: p.vaultUtxo,
      script: scriptInput(p.vaultScript.script, p.refUtxo),
      redeemer: { data: vaultRedeemerReclaim() },
      label: "vault_in",
    }),
    mint.plutus({
      script: scriptInput(p.vaultScript.script, p.refUtxo),
      policyId: p.vaultScript.policyId,
      redeemer: { data: mintRedeemerBurn() },
      assets: { [beaconName]: -1n },
    }),
  ];

  if (p.datum.open > 0n) {
    if (p.validFromMs === undefined) {
      throw new SeloError(
        "INVALID_PARAMS",
        "validFromMs (> expiry) is required to reclaim a vault with open > 0",
      );
    }
    parts.push(validity({ from: p.validFromMs }));
  }
  return { parts };
}

export function voluntaryBurnParts(p: {
  vaultScript: AppliedVaultScript;
  refUtxo?: UTxO;
  optionTokenName: string;
  lots: bigint;
}): PartEntry[] {
  if (p.lots <= 0n) throw new SeloError("INVALID_PARAMS", "Burn lots must be > 0");
  return [
    mint.plutus({
      script: scriptInput(p.vaultScript.script, p.refUtxo),
      policyId: p.vaultScript.policyId,
      redeemer: { data: mintRedeemerBurn() },
      assets: { [p.optionTokenName]: -p.lots },
    }),
  ];
}

export function faucetParts(p: {
  faucetScript: AppliedFaucetScript;
  refUtxo?: UTxO;
  token: "tUSDM" | "tPROJ";
  amount: bigint;
  recipientAddress?: string;
}): PartEntry[] {
  const tokenName =
    p.token === "tUSDM"
      ? p.faucetScript.tusdmTokenName
      : p.faucetScript.tprojTokenName;
  const parts: PartEntry[] = [
    mint.plutus({
      script: scriptInput(p.faucetScript.script, p.refUtxo),
      policyId: p.faucetScript.policyId,
      redeemer: { data: mConStr0([]) },
      assets: { [tokenName]: p.amount },
    }),
  ];
  if (p.recipientAddress && p.amount > 0n) {
    parts.push(
      output({
        address: p.recipientAddress,
        value: { [p.faucetScript.policyId + tokenName]: p.amount },
      }),
    );
  }
  return parts;
}

export function deployRefScriptParts(p: {
  holderAddress: string;
  script: PlutusScript;
}): PartEntry[] {
  return [
    output({
      label: "ref_script",
      address: p.holderAddress,
      value: {},
      scriptRef: p.script,
    }),
  ];
}

// =============================================================================
// High-level SeloClient (browser-safe unsigned tx builders with Intent preview)
// =============================================================================

export type SeloClientConfig = {
  provider: SeloProvider;
  network: NetworkInput;
  wallet: TxWallet;
  settings?: SettingsRef;
  vaultParams: VaultScriptParams;
  vaultRefUtxo?: UTxO;
  faucetRefUtxo?: UTxO;
  blueprint?: Blueprint;
};

export type BuiltIntentTx = {
  built: BuiltTx;
  intent: TxIntent;
};

export class SeloClient {
  readonly provider: SeloProvider;
  readonly network: NetworkInput;
  readonly networkId: 0 | 1;
  readonly wallet: TxWallet;
  readonly settings?: SettingsRef;
  readonly builder: TxBuilder;
  readonly vaultScript: AppliedVaultScript;
  readonly faucetScript: AppliedFaucetScript;
  vaultRefUtxo?: UTxO;
  faucetRefUtxo?: UTxO;

  constructor(config: SeloClientConfig) {
    this.provider = config.provider;
    this.network = config.network;
    this.networkId = networkConfig(config.network).networkId === 1 ? 1 : 0;
    this.wallet = config.wallet;
    this.settings = config.settings;
    this.builder = new TxBuilder({
      network: config.network,
      provider: config.provider,
    });
    this.vaultScript = applyVaultScript(
      config.vaultParams,
      this.networkId,
      config.blueprint,
    );
    this.faucetScript = getFaucetScript(config.blueprint);
    this.vaultRefUtxo = config.vaultRefUtxo;
    this.faucetRefUtxo = config.faucetRefUtxo;
  }

  /** Align a timestamp down to a canonical slot start (whole second on 1s slot chains). */
  alignSlotStart(timeMs: number): number {
    return slotStart(this.builder, timeMs);
  }

  private async loadLiveSettings(): Promise<{ utxo: UTxO; params: SeloParams }> {
    if (!this.settings) {
      throw new SeloError(
        "SETTINGS_UNAVAILABLE",
        "No Settings reference configured on SeloClient.",
      );
    }
    const utxo = await findSettingsUtxo(this.provider, this.settings);
    if (!utxo || !utxo.output.plutusData) {
      throw new SeloError(
        "SETTINGS_UNAVAILABLE",
        `Settings UTxO not found at ${this.settings.address}.`,
      );
    }
    const { state } = decodeSettings(utxo.output.plutusData, this.networkId);
    requireValidSettings(state.current);
    return { utxo, params: state.current };
  }

  private async resolveWriterInfo(explicitStakeHash?: string): Promise<{
    changeAddress: string;
    writer: Credential;
    stakeHash?: string;
    seed: UTxO;
  }> {
    const { utxos, changeAddress } = await this.builder.readPayer(this.wallet);
    if (utxos.length === 0) {
      throw new SeloError("INSUFFICIENT_FUNDS", "Wallet has no spendable UTxOs.");
    }
    const addr = deserializeAddress(changeAddress);
    if (!addr.pubKeyHash) {
      throw new SeloError(
        "INVALID_PARAMS",
        "Wallet change address does not have a payment key hash.",
      );
    }
    const spendable = utxos.filter((u) => !u.script);
    if (spendable.length === 0) {
      throw new SeloError("INSUFFICIENT_FUNDS", "Wallet has no spendable non-script UTxOs.");
    }
    const seedInput = spendable[0]!;
    const seedUtxo = toMeshUtxo(seedInput);
    return {
      changeAddress,
      writer: { kind: "key", hash: addr.pubKeyHash },
      stakeHash: explicitStakeHash ?? (addr.stakeCredentialHash || undefined),
      seed: seedUtxo,
    };
  }

  async buildWrite(input: {
    terms: SeriesTerms;
    lots: bigint;
    premiumAsset: Asset;
    premiumNum: bigint;
    premiumDen: bigint;
    offerUntilMs: bigint;
    depositLovelace?: bigint;
    stakeCredentialHash?: string;
    txWindowMs?: number;
  }): Promise<BuiltIntentTx> {
    const { utxo: settingsUtxo, params } = await this.loadLiveSettings();
    const { writer, stakeHash, seed } = await this.resolveWriterInfo(
      input.stakeCredentialHash,
    );
    const now = this.alignSlotStart(await chainTime(this.provider));
    const txWin = input.txWindowMs ?? DEFAULT_TX_WINDOW_MS;
    const validFromMs = now;
    const validUntilMs = this.alignSlotStart(now + txWin);
    const deposit = input.depositLovelace ?? params.minDepositLovelace;

    const { parts, fee, vaultAddress, beaconName } = writeParts({
      vaultScript: this.vaultScript,
      refUtxo: this.vaultRefUtxo,
      settingsUtxo,
      settingsParams: params,
      seedUtxo: seed,
      terms: input.terms,
      lots: input.lots,
      premiumAsset: input.premiumAsset,
      premiumNum: input.premiumNum,
      premiumDen: input.premiumDen,
      offerUntilMs: input.offerUntilMs,
      depositLovelace: deposit,
      writer,
      stakeCredentialHash: stakeHash,
      networkId: this.networkId,
      validFromMs,
      validUntilMs,
    });

    const built = await this.builder.build(parts, { payer: this.wallet });
    const warnings: string[] = [];
    const totalColl = input.lots * input.terms.lot;
    if (isAda(input.terms.collateral) && fee > 0n) {
      const effectiveFee = fee < 1_000_000n ? 1_000_000n : fee;
      if (effectiveFee * 100n > totalColl) {
        warnings.push(
          "Effective creation fee exceeds 1% of collateral due to Cardano minimum UTxO ADA.",
        );
      }
    }

    return {
      built,
      intent: {
        action: "write",
        network: networkLabel(this.network),
        inputs: [seed.input],
        validityStartMs: BigInt(validFromMs),
        validityEndMs: BigInt(validUntilMs),
        outputs: [
          {
            label: VAULT_LABEL,
            address: vaultAddress,
            value: { lovelace: deposit },
          },
        ],
        mint: [{ unit: this.vaultScript.policyId + beaconName, quantity: 1n }],
        fee,
        feeAsset: input.terms.collateral,
        supportAda: deposit,
        warnings,
      },
    };
  }

  async buildGrant(input: {
    terms: SeriesTerms;
    lots: bigint;
    beneficiary: Credential;
    schedule: GrantSchedule;
    depositLovelace?: bigint;
    stakeCredentialHash?: string;
    txWindowMs?: number;
  }): Promise<BuiltIntentTx> {
    const { utxo: settingsUtxo, params } = await this.loadLiveSettings();
    const { writer, stakeHash, seed } = await this.resolveWriterInfo(
      input.stakeCredentialHash,
    );
    const now = this.alignSlotStart(await chainTime(this.provider));
    const txWin = input.txWindowMs ?? DEFAULT_TX_WINDOW_MS;
    const validFromMs = now;
    const validUntilMs = this.alignSlotStart(now + txWin);
    const deposit = input.depositLovelace ?? params.minDepositLovelace;

    const { parts, fee, vaultAddress, vestingAddress, beaconName, optionName } =
      writeGrantParts({
        vaultScript: this.vaultScript,
        refUtxo: this.vaultRefUtxo,
        settingsUtxo,
        settingsParams: params,
        seedUtxo: seed,
        terms: input.terms,
        lots: input.lots,
        beneficiary: input.beneficiary,
        schedule: input.schedule,
        depositLovelace: deposit,
        writer,
        stakeCredentialHash: stakeHash,
        networkId: this.networkId,
        validFromMs,
        validUntilMs,
      });

    const built = await this.builder.build(parts, { payer: this.wallet });
    return {
      built,
      intent: {
        action: "write_grant",
        network: networkLabel(this.network),
        inputs: [seed.input],
        validityStartMs: BigInt(validFromMs),
        validityEndMs: BigInt(validUntilMs),
        outputs: [
          { label: VAULT_LABEL, address: vaultAddress, value: { lovelace: deposit } },
          {
            label: GRANT_LABEL,
            address: vestingAddress,
            value: {
              lovelace: DEFAULT_MIN_UTXO_ADA,
              [this.vaultScript.policyId + optionName]: input.lots,
            },
          },
        ],
        mint: [
          { unit: this.vaultScript.policyId + beaconName, quantity: 1n },
          { unit: this.vaultScript.policyId + optionName, quantity: input.lots },
        ],
        fee,
        feeAsset: input.terms.collateral,
        supportAda: deposit + DEFAULT_MIN_UTXO_ADA,
        warnings: [],
      },
    };
  }

  async buildBuy(input: {
    vaultUtxo: UTxO;
    lots: bigint;
    recipientAddress?: string;
    txWindowMs?: number;
  }): Promise<BuiltIntentTx> {
    if (!input.vaultUtxo.output.plutusData) {
      throw new SeloError("STALE_INPUT", "Vault UTxO is missing an inline datum.");
    }
    const datum = decodeVaultDatum(input.vaultUtxo.output.plutusData);
    const { utxo: settingsUtxo } = await this.loadLiveSettings();

    const now = this.alignSlotStart(await chainTime(this.provider));
    const deadlineMs =
      datum.offerUntilMs < datum.terms.expiryMs
        ? datum.offerUntilMs
        : datum.terms.expiryMs;

    if (BigInt(now) >= datum.terms.expiryMs) {
      throw new SeloError("SERIES_EXPIRED", "Option series has expired.");
    }
    if (datum.offered === 0n || BigInt(now) >= datum.offerUntilMs) {
      throw new SeloError("QUOTE_EXPIRED", "Vault quote has expired or is sold out.");
    }

    const { changeAddress } = await this.builder.readPayer(this.wallet);
    const recipient = input.recipientAddress ?? changeAddress;
    // Clamp TTL to txWindowMs so Plutus slot-to-POSIX translation stays within
    // the node's Ouroboros forecast horizon while satisfying `hi <= deadline`.
    const maxTtlMs = BigInt(now + (input.txWindowMs ?? DEFAULT_TX_WINDOW_MS));
    const cappedUntil = deadlineMs < maxTtlMs ? deadlineMs : maxTtlMs;
    const validUntilMs = this.alignSlotStart(Number(cappedUntil));

    const { parts, premiumAmount, optionUnit } = buyParts({
      vaultScript: this.vaultScript,
      refUtxo: this.vaultRefUtxo,
      settingsUtxo,
      vaultUtxo: input.vaultUtxo,
      datum,
      lots: input.lots,
      recipientAddress: recipient,
      validUntilMs,
    });

    const built = await this.builder.build(parts, { payer: this.wallet });
    return {
      built,
      intent: {
        action: "buy",
        network: networkLabel(this.network),
        inputs: [input.vaultUtxo.input],
        validityEndMs: BigInt(validUntilMs),
        outputs: [
          {
            label: RECIPIENT_LABEL,
            address: recipient,
            value: { [optionUnit]: input.lots },
          },
        ],
        mint: [{ unit: optionUnit, quantity: input.lots }],
        fee: 0n,
        feeAsset: ADA_ASSET,
        supportAda: DEFAULT_MIN_UTXO_ADA,
        warnings: [
          `Paying ${premiumAmount} base units of ${assetToUnit(datum.premiumAsset)} as premium.`,
        ],
      },
    };
  }

  /** Governance-independent exit: NEVER reads Settings. */
  async buildExercise(input: {
    vaultUtxo: UTxO;
    lots: bigint;
    recipientAddress?: string;
    txWindowMs?: number;
  }): Promise<BuiltIntentTx> {
    if (!input.vaultUtxo.output.plutusData) {
      throw new SeloError("STALE_INPUT", "Vault UTxO is missing an inline datum.");
    }
    const datum = decodeVaultDatum(input.vaultUtxo.output.plutusData);
    const now = this.alignSlotStart(await chainTime(this.provider));
    if (BigInt(now) >= datum.terms.expiryMs) {
      throw new SeloError("SERIES_EXPIRED", "Option series has expired.");
    }

    const { changeAddress } = await this.builder.readPayer(this.wallet);
    const recipient = input.recipientAddress ?? changeAddress;
    const maxTtlMs = BigInt(now + (input.txWindowMs ?? DEFAULT_TX_WINDOW_MS));
    const cappedUntil = datum.terms.expiryMs < maxTtlMs ? datum.terms.expiryMs : maxTtlMs;
    const validUntilMs = this.alignSlotStart(Number(cappedUntil));

    const { parts, strikeAmount, collateralReleased, optionUnit } = exerciseParts({
      vaultScript: this.vaultScript,
      refUtxo: this.vaultRefUtxo,
      vaultUtxo: input.vaultUtxo,
      datum,
      lots: input.lots,
      recipientAddress: recipient,
      validUntilMs,
    });

    const built = await this.builder.build(parts, { payer: this.wallet });
    return {
      built,
      intent: {
        action: "exercise",
        network: networkLabel(this.network),
        inputs: [input.vaultUtxo.input],
        validityEndMs: BigInt(validUntilMs),
        outputs: [
          {
            label: RECIPIENT_LABEL,
            address: recipient,
            value: { [assetToUnit(datum.terms.collateral)]: collateralReleased },
          },
        ],
        mint: [{ unit: optionUnit, quantity: -input.lots }],
        fee: 0n,
        feeAsset: ADA_ASSET,
        supportAda: isAda(datum.terms.collateral) ? 0n : DEFAULT_MIN_UTXO_ADA,
        warnings: [
          `Paying ${strikeAmount} base units of ${assetToUnit(datum.terms.strike)} to receive ${collateralReleased} base units of ${assetToUnit(datum.terms.collateral)}.`,
        ],
      },
    };
  }

  /** Governance-independent exit: NEVER reads Settings. */
  async buildClose(input: {
    vaultUtxo: UTxO;
    lots: bigint;
  }): Promise<BuiltIntentTx> {
    if (!input.vaultUtxo.output.plutusData) {
      throw new SeloError("STALE_INPUT", "Vault UTxO is missing an inline datum.");
    }
    const datum = decodeVaultDatum(input.vaultUtxo.output.plutusData);
    const sh = seriesHash(datum.terms);
    const optUnit = this.vaultScript.policyId + optionTokenName(sh);
    const { parts } = closeParts({
      vaultScript: this.vaultScript,
      refUtxo: this.vaultRefUtxo,
      vaultUtxo: input.vaultUtxo,
      datum,
      lots: input.lots,
    });
    const built = await this.builder.build(parts, { payer: this.wallet });
    return {
      built,
      intent: {
        action: "close",
        network: networkLabel(this.network),
        inputs: [input.vaultUtxo.input],
        outputs: [],
        mint: [{ unit: optUnit, quantity: -input.lots }],
        fee: 0n,
        feeAsset: ADA_ASSET,
        supportAda: 0n,
        warnings: [],
      },
    };
  }

  /** Governance-independent exit: NEVER reads Settings. */
  async buildCollect(input: { vaultUtxo: UTxO }): Promise<BuiltIntentTx> {
    if (!input.vaultUtxo.output.plutusData) {
      throw new SeloError("STALE_INPUT", "Vault UTxO is missing an inline datum.");
    }
    const datum = decodeVaultDatum(input.vaultUtxo.output.plutusData);
    const { parts } = collectParts({
      vaultScript: this.vaultScript,
      refUtxo: this.vaultRefUtxo,
      vaultUtxo: input.vaultUtxo,
      datum,
    });
    const built = await this.builder.build(parts, { payer: this.wallet });
    return {
      built,
      intent: {
        action: "collect",
        network: networkLabel(this.network),
        inputs: [input.vaultUtxo.input],
        outputs: [],
        mint: [],
        fee: 0n,
        feeAsset: ADA_ASSET,
        supportAda: 0n,
        warnings: [],
      },
    };
  }

  /** Governance-independent: NEVER reads Settings. */
  async buildAmend(input: {
    vaultUtxo: UTxO;
    offered: bigint;
    premiumNum: bigint;
    premiumDen: bigint;
    offerUntilMs: bigint;
    txWindowMs?: number;
  }): Promise<BuiltIntentTx> {
    if (!input.vaultUtxo.output.plutusData) {
      throw new SeloError("STALE_INPUT", "Vault UTxO is missing an inline datum.");
    }
    const datum = decodeVaultDatum(input.vaultUtxo.output.plutusData);
    let validFromMs: number | undefined;
    let validUntilMs: number | undefined;
    if (input.offered > 0n) {
      const now = this.alignSlotStart(await chainTime(this.provider));
      validFromMs = now;
      validUntilMs = this.alignSlotStart(now + (input.txWindowMs ?? DEFAULT_TX_WINDOW_MS));
    }

    const { parts } = amendParts({
      vaultScript: this.vaultScript,
      refUtxo: this.vaultRefUtxo,
      vaultUtxo: input.vaultUtxo,
      datum,
      offered: input.offered,
      premiumNum: input.premiumNum,
      premiumDen: input.premiumDen,
      offerUntilMs: input.offerUntilMs,
      validFromMs,
      validUntilMs,
    });
    const built = await this.builder.build(parts, { payer: this.wallet });
    return {
      built,
      intent: {
        action: "amend",
        network: networkLabel(this.network),
        inputs: [input.vaultUtxo.input],
        validityStartMs: validFromMs !== undefined ? BigInt(validFromMs) : undefined,
        validityEndMs: validUntilMs !== undefined ? BigInt(validUntilMs) : undefined,
        outputs: [],
        mint: [],
        fee: 0n,
        feeAsset: ADA_ASSET,
        supportAda: 0n,
        warnings: [],
      },
    };
  }

  /** Governance-independent exit: NEVER reads Settings. */
  async buildReclaim(input: { vaultUtxo: UTxO }): Promise<BuiltIntentTx> {
    if (!input.vaultUtxo.output.plutusData) {
      throw new SeloError("STALE_INPUT", "Vault UTxO is missing an inline datum.");
    }
    const datum = decodeVaultDatum(input.vaultUtxo.output.plutusData);
    const sh = seriesHash(datum.terms);
    const beaconUnit = this.vaultScript.policyId + beaconTokenName(sh);

    let validFromMs: number | undefined;
    if (datum.open > 0n) {
      const now = this.alignSlotStart(await chainTime(this.provider));
      const minAfterExpiry = this.alignSlotStart(Number(datum.terms.expiryMs) + 1_000);
      validFromMs = now > minAfterExpiry ? now : minAfterExpiry;
    }

    const { parts } = reclaimParts({
      vaultScript: this.vaultScript,
      refUtxo: this.vaultRefUtxo,
      vaultUtxo: input.vaultUtxo,
      datum,
      validFromMs,
    });
    const built = await this.builder.build(parts, { payer: this.wallet });
    return {
      built,
      intent: {
        action: "reclaim",
        network: networkLabel(this.network),
        inputs: [input.vaultUtxo.input],
        validityStartMs: validFromMs !== undefined ? BigInt(validFromMs) : undefined,
        outputs: [],
        mint: [{ unit: beaconUnit, quantity: -1n }],
        fee: 0n,
        feeAsset: ADA_ASSET,
        supportAda: 0n,
        warnings: [],
      },
    };
  }

  async buildVoluntaryBurn(input: {
    optionTokenName: string;
    lots: bigint;
  }): Promise<BuiltIntentTx> {
    const parts = voluntaryBurnParts({
      vaultScript: this.vaultScript,
      refUtxo: this.vaultRefUtxo,
      optionTokenName: input.optionTokenName,
      lots: input.lots,
    });
    const built = await this.builder.build(parts, { payer: this.wallet });
    return {
      built,
      intent: {
        action: "burn",
        network: networkLabel(this.network),
        inputs: [],
        outputs: [],
        mint: [{ unit: this.vaultScript.policyId + input.optionTokenName, quantity: -input.lots }],
        fee: 0n,
        feeAsset: ADA_ASSET,
        supportAda: 0n,
        warnings: [],
      },
    };
  }

  async buildFaucet(input: {
    token: "tUSDM" | "tPROJ";
    amount: bigint;
    recipientAddress?: string;
  }): Promise<BuiltIntentTx> {
    const parts = faucetParts({
      faucetScript: this.faucetScript,
      refUtxo: this.faucetRefUtxo,
      token: input.token,
      amount: input.amount,
      recipientAddress: input.recipientAddress,
    });
    const built = await this.builder.build(parts, { payer: this.wallet });
    const unit =
      input.token === "tUSDM"
        ? this.faucetScript.tusdmUnit
        : this.faucetScript.tprojUnit;
    return {
      built,
      intent: {
        action: "faucet",
        network: networkLabel(this.network),
        inputs: [],
        outputs: [],
        mint: [{ unit, quantity: input.amount }],
        fee: 0n,
        feeAsset: ADA_ASSET,
        supportAda: 0n,
        warnings: [],
      },
    };
  }

  async buildDeployRefScript(
    kind: "vault" | "faucet",
    holderAddress?: string,
  ): Promise<BuiltIntentTx> {
    const { changeAddress } = await this.builder.readPayer(this.wallet);
    const addr = holderAddress ?? changeAddress;
    const script =
      kind === "vault" ? this.vaultScript.script : this.faucetScript.script;
    const parts = deployRefScriptParts({ holderAddress: addr, script });
    const built = await this.builder.build(parts, { payer: this.wallet });
    return {
      built,
      intent: {
        action: "deploy_ref",
        network: networkLabel(this.network),
        inputs: [],
        outputs: [{ label: "ref_script", address: addr, value: {} }],
        mint: [],
        fee: 0n,
        feeAsset: ADA_ASSET,
        supportAda: 0n,
        warnings: [],
      },
    };
  }

  /** Submit a signed transaction once and return its hash (never marks confirmed). */
  async submitSigned(built: BuiltTx): Promise<string> {
    try {
      await built.submit();
      return built.txHash;
    } catch (err) {
      throw new SeloError(
        "SUBMISSION_UNKNOWN",
        err instanceof Error ? err.message : String(err),
        err,
      );
    }
  }
}
