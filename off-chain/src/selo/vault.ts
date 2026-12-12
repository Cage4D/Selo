import {
  type BuiltTx,
  deserializeAddress,
  guard,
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
  type AppliedListingScript,
  type AppliedVaultScript,
  applyListingScript,
  applyVaultScript,
  type Blueprint,
  getFaucetScript,
} from "./scripts.js";
import {
  cancelListingParts,
  DEFAULT_LISTING_SUPPORT_ADA,
  fillParts,
  listParts,
  parseAuthenticListing,
} from "./listing.js";
import { parseAuthenticVault } from "./discovery.js";
import {
  assetsEqual,
  assetToUnit,
  beaconTokenName,
  isAda,
  OPTION_PREFIX,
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
  MAX_DURATION_CAP_MS,
  MAX_FRACTION_CAP,
  MAX_LOTS_CAP,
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
export const MAX_FAUCET_MINT = 1_000_000_000n;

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
    params.maxDurationMs < params.minDurationMs ||
    params.maxDurationMs > MAX_DURATION_CAP_MS
  ) {
    throw new SeloError(
      "SETTINGS_UNAVAILABLE",
      "Protocol Settings contain invalid parameters.",
    );
  }
}

function buildFeeOutputValue(
  collateral: Asset,
  fee: bigint,
  feeSupportLovelace?: bigint,
): Record<string, bigint> {
  if (isAda(collateral)) {
    const adaFloor = feeSupportLovelace ?? DEFAULT_ADA_FEE_MIN_UTXO;
    return { lovelace: fee > adaFloor ? fee : adaFloor };
  }
  return {
    lovelace: feeSupportLovelace ?? DEFAULT_MIN_UTXO_ADA,
    [assetToUnit(collateral)]: fee,
  };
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
  vaultValue: Record<string, bigint>;
  feeValue?: Record<string, bigint>;
  beaconName: string;
} {
  validateTerms(p.terms, p.vaultScript.policyId);
  if (p.lots <= 0n || p.lots > MAX_LOTS_CAP) {
    throw new SeloError("INVALID_PARAMS", `lots must be within 1..${MAX_LOTS_CAP}`);
  }
  if (
    p.premiumNum <= 0n ||
    p.premiumNum > MAX_FRACTION_CAP ||
    p.premiumDen <= 0n ||
    p.premiumDen > MAX_FRACTION_CAP
  ) {
    throw new SeloError("INVALID_PARAMS", "premium fraction out of bounds");
  }
  if (
    !assetsEqual(p.premiumAsset, p.terms.collateral) &&
    !assetsEqual(p.premiumAsset, p.terms.strike)
  ) {
    throw new SeloError("INVALID_PARAMS", "premiumAsset must equal collateral or strike");
  }
  if (p.depositLovelace < p.settingsParams.minDepositLovelace) {
    throw new SeloError(
      "INVALID_PARAMS",
      `depositLovelace (${p.depositLovelace}) is below protocol minDeposit (${p.settingsParams.minDepositLovelace})`,
    );
  }
  if (!(p.validFromMs < p.validUntilMs)) {
    throw new SeloError("INVALID_PARAMS", "validFromMs must be strictly less than validUntilMs");
  }
  if (BigInt(p.validUntilMs) + p.settingsParams.minDurationMs > p.terms.expiryMs) {
    throw new SeloError("INVALID_PARAMS", "Series expiry is shorter than protocol minDuration");
  }
  if (p.terms.expiryMs > BigInt(p.validFromMs) + p.settingsParams.maxDurationMs) {
    throw new SeloError("INVALID_PARAMS", "Series expiry exceeds protocol maxDuration");
  }
  if (p.offerUntilMs % 1000n !== 0n) {
    throw new SeloError("INVALID_PARAMS", "offerUntilMs must be aligned to a whole second");
  }
  if (p.offerUntilMs <= BigInt(p.validUntilMs)) {
    throw new SeloError("QUOTE_EXPIRED", "offerUntilMs must be strictly after transaction validity upper bound");
  }
  if (p.offerUntilMs > p.terms.expiryMs) {
    throw new SeloError("INVALID_PARAMS", "offerUntilMs cannot exceed series expiry");
  }
  if (p.offerUntilMs > BigInt(p.validFromMs) + p.vaultScript.params.maxOfferWindowMs) {
    throw new SeloError("INVALID_PARAMS", "offerUntilMs exceeds deployment maxOfferWindowMs");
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

  let feeValue: Record<string, bigint> | undefined;
  if (fee > 0n) {
    feeValue = buildFeeOutputValue(p.terms.collateral, fee, p.feeSupportLovelace);
    parts.push(
      output({
        label: FEE_LABEL,
        address: p.settingsParams.feeAddress,
        value: feeValue,
        datum: { type: "inline", data: vaultId },
      }),
    );
  }

  parts.push(validity({ from: p.validFromMs, until: p.validUntilMs }));
  return { parts, datum, fee, vaultAddress, vaultValue, feeValue, beaconName };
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
  vaultValue: Record<string, bigint>;
  feeValue?: Record<string, bigint>;
  vestingAddress: string;
  beaconName: string;
  optionName: string;
} {
  if (!p.vaultScript.params.vestingHash) {
    throw new SeloError("INVALID_PARAMS", "WriteGrant is disabled on this deployment.");
  }
  validateTerms(p.terms, p.vaultScript.policyId);
  if (p.lots <= 0n || p.lots > MAX_LOTS_CAP) {
    throw new SeloError("INVALID_PARAMS", `lots must be within 1..${MAX_LOTS_CAP}`);
  }
  if (p.depositLovelace < p.settingsParams.minDepositLovelace) {
    throw new SeloError(
      "INVALID_PARAMS",
      `depositLovelace (${p.depositLovelace}) is below protocol minDeposit (${p.settingsParams.minDepositLovelace})`,
    );
  }
  if (!(p.validFromMs < p.validUntilMs)) {
    throw new SeloError("INVALID_PARAMS", "validFromMs must be strictly less than validUntilMs");
  }
  if (BigInt(p.validUntilMs) + p.settingsParams.minDurationMs > p.terms.expiryMs) {
    throw new SeloError("INVALID_PARAMS", "Series expiry is shorter than protocol minDuration");
  }
  if (p.terms.expiryMs > BigInt(p.validFromMs) + p.settingsParams.maxDurationMs) {
    throw new SeloError("INVALID_PARAMS", "Series expiry exceeds protocol maxDuration");
  }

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
  const feeValue =
    fee > 0n
      ? buildFeeOutputValue(p.terms.collateral, fee, p.feeSupportLovelace)
      : undefined;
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
    ...(feeValue
      ? [
          output({
            label: FEE_LABEL,
            address: p.settingsParams.feeAddress,
            value: feeValue,
            datum: { type: "inline", data: vaultId },
          }),
        ]
      : []),
    ...labeledLockParts,
    validity({ from: p.validFromMs, until: p.validUntilMs }),
  ];

  return {
    parts,
    datum,
    fee,
    vaultAddress,
    vaultValue,
    feeValue,
    vestingAddress,
    beaconName,
    optionName,
  };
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
    ? { lovelace: collReleased > 1_000_000n ? collReleased : 1_000_000n }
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
}): { parts: PartEntry[]; nextDatum: VaultDatum; continuationValue: Record<string, bigint> } {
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
  return { parts, nextDatum, continuationValue: floorVal };
}

export function collectParts(p: {
  vaultScript: AppliedVaultScript;
  refUtxo?: UTxO;
  vaultUtxo: UTxO;
  datum: VaultDatum;
  writerAuthorizer?: ScriptAuthorizer;
}): { parts: PartEntry[]; continuationValue: Record<string, bigint> } {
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
  return { parts, continuationValue: floorVal };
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
}): { parts: PartEntry[]; nextDatum: VaultDatum; continuationValue: Record<string, bigint> } {
  if (p.offered < 0n || p.offered > p.datum.offered) {
    throw new SeloError(
      "INVALID_PARAMS",
      `Amended offered (${p.offered}) must be within 0..${p.datum.offered}`,
    );
  }
  if (p.premiumDen <= 0n || p.premiumDen > MAX_FRACTION_CAP) {
    throw new SeloError("INVALID_PARAMS", "premiumDen out of bounds");
  }
  if (p.offered > 0n) {
    if (p.premiumNum <= 0n || p.premiumNum > MAX_FRACTION_CAP) {
      throw new SeloError("INVALID_PARAMS", "premiumNum must be positive when offered > 0");
    }
    if (p.validFromMs === undefined || p.validUntilMs === undefined) {
      throw new SeloError(
        "INVALID_PARAMS",
        "validFromMs and validUntilMs are required when amended offered > 0",
      );
    }
    if (!(p.validFromMs < p.validUntilMs)) {
      throw new SeloError("INVALID_PARAMS", "validFromMs must be strictly less than validUntilMs");
    }
    if (p.offerUntilMs % 1000n !== 0n) {
      throw new SeloError("INVALID_PARAMS", "offerUntilMs must be aligned to a whole second");
    }
    if (p.offerUntilMs <= BigInt(p.validUntilMs)) {
      throw new SeloError("QUOTE_EXPIRED", "offerUntilMs must be strictly after transaction validity upper bound");
    }
    if (p.offerUntilMs > p.datum.terms.expiryMs) {
      throw new SeloError("INVALID_PARAMS", "offerUntilMs cannot exceed series expiry");
    }
    if (p.offerUntilMs > BigInt(p.validFromMs) + p.vaultScript.params.maxOfferWindowMs) {
      throw new SeloError("INVALID_PARAMS", "offerUntilMs exceeds deployment maxOfferWindowMs");
    }
  } else if (p.premiumNum < 0n || p.premiumNum > MAX_FRACTION_CAP) {
    throw new SeloError("INVALID_PARAMS", "premiumNum out of bounds");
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
    parts.push(validity({ from: p.validFromMs!, until: p.validUntilMs! }));
  }
  return { parts, nextDatum, continuationValue: floorVal };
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
  if (
    p.optionTokenName.length !== 58 ||
    !p.optionTokenName.startsWith(OPTION_PREFIX) ||
    !/^[0-9a-f]{58}$/i.test(p.optionTokenName)
  ) {
    throw new SeloError(
      "INVALID_PARAMS",
      "optionTokenName must be a canonical 29-byte 0x01-prefixed option token name",
    );
  }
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
  if (p.amount === 0n || p.amount > MAX_FAUCET_MINT) {
    throw new SeloError(
      "INVALID_PARAMS",
      `Faucet amount must be non-zero and <= ${MAX_FAUCET_MINT} base units`,
    );
  }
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
  listingAllowedQuotes?: Asset[];
  listingRefUtxo?: UTxO;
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
  readonly listingScript?: AppliedListingScript;
  vaultRefUtxo?: UTxO;
  faucetRefUtxo?: UTxO;
  listingRefUtxo?: UTxO;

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
    if (config.listingAllowedQuotes) {
      this.listingScript = applyListingScript(
        {
          vaultPolicy: this.vaultScript.policyId,
          allowedQuotes: config.listingAllowedQuotes,
        },
        this.networkId,
        config.blueprint,
      );
    }
    this.vaultRefUtxo = config.vaultRefUtxo;
    this.faucetRefUtxo = config.faucetRefUtxo;
    this.listingRefUtxo = config.listingRefUtxo;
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

  private requireAuthenticVault(vaultUtxo: UTxO): VaultDatum {
    const quote = parseAuthenticVault(vaultUtxo, this.vaultScript.policyId);
    if (!quote) {
      throw new SeloError(
        "STALE_INPUT",
        "Vault UTxO is missing, malformed, or does not belong to this Selo deployment.",
      );
    }
    return quote.datum;
  }

  async buildWrite(input: {
    terms: SeriesTerms;
    lots: bigint;
    premiumAsset: Asset;
    premiumNum: bigint;
    premiumDen: bigint;
    offerUntilMs: bigint;
    depositLovelace?: bigint;
    writer?: Credential;
    writerAuthorizer?: ScriptAuthorizer;
    extraSigners?: string[];
    stakeCredentialHash?: string;
    txWindowMs?: number;
  }): Promise<BuiltIntentTx> {
    const { utxo: settingsUtxo, params } = await this.loadLiveSettings();
    const { writer: defaultWriter, stakeHash, seed } = await this.resolveWriterInfo(
      input.stakeCredentialHash,
    );
    const writer = input.writer ?? defaultWriter;
    const now = this.alignSlotStart(await chainTime(this.provider));
    const txWin = input.txWindowMs ?? DEFAULT_TX_WINDOW_MS;
    const validFromMs = now;
    const validUntilMs = this.alignSlotStart(now + txWin);
    const deposit = input.depositLovelace ?? params.minDepositLovelace;

    const { parts, fee, vaultAddress, vaultValue, feeValue, beaconName } = writeParts({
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
      writerAuthorizer: input.writerAuthorizer,
      stakeCredentialHash: stakeHash,
      networkId: this.networkId,
      validFromMs,
      validUntilMs,
    });

    const allParts = [
      ...parts,
      ...(input.extraSigners ?? []).map((keyHash) => guard.pubKey({ keyHash })),
    ];
    const built = await this.builder.build(allParts, { payer: this.wallet });
    const warnings: string[] = [];
    const totalColl = input.lots * input.terms.lot;
    let feeSupportAda = 0n;
    if (fee > 0n && feeValue) {
      if (isAda(input.terms.collateral)) {
        const effectiveFee = feeValue.lovelace ?? fee;
        if (effectiveFee > fee) feeSupportAda = effectiveFee - fee;
        if (effectiveFee * 100n > totalColl) {
          warnings.push(
            "Effective creation fee exceeds 1% of collateral due to Cardano minimum UTxO ADA.",
          );
        }
      } else {
        feeSupportAda = feeValue.lovelace ?? DEFAULT_MIN_UTXO_ADA;
        warnings.push(
          `Non-ADA fee output includes ${feeSupportAda} lovelace minimum ADA support sent to the fee address.`,
        );
      }
    }

    const outputs = [
      { label: VAULT_LABEL, address: vaultAddress, value: vaultValue },
      ...(feeValue
        ? [{ label: FEE_LABEL, address: params.feeAddress, value: feeValue }]
        : []),
    ];

    return {
      built,
      intent: {
        action: "write",
        network: networkLabel(this.network),
        inputs: [seed.input],
        validityStartMs: BigInt(validFromMs),
        validityEndMs: BigInt(validUntilMs),
        outputs,
        mint: [{ unit: this.vaultScript.policyId + beaconName, quantity: 1n }],
        fee,
        feeAsset: input.terms.collateral,
        supportAda: deposit + feeSupportAda,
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

    const {
      parts,
      fee,
      vaultAddress,
      vaultValue,
      feeValue,
      vestingAddress,
      beaconName,
      optionName,
    } = writeGrantParts({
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
    const warnings: string[] = [];
    let feeSupportAda = 0n;
    if (fee > 0n && feeValue) {
      if (isAda(input.terms.collateral)) {
        const effectiveFee = feeValue.lovelace ?? fee;
        if (effectiveFee > fee) feeSupportAda = effectiveFee - fee;
      } else {
        feeSupportAda = feeValue.lovelace ?? DEFAULT_MIN_UTXO_ADA;
        warnings.push(
          `Non-ADA fee output includes ${feeSupportAda} lovelace minimum ADA support sent to the fee address.`,
        );
      }
    }

    const outputs = [
      { label: VAULT_LABEL, address: vaultAddress, value: vaultValue },
      ...(feeValue
        ? [{ label: FEE_LABEL, address: params.feeAddress, value: feeValue }]
        : []),
      {
        label: GRANT_LABEL,
        address: vestingAddress,
        value: {
          lovelace: DEFAULT_MIN_UTXO_ADA,
          [this.vaultScript.policyId + optionName]: input.lots,
        },
      },
    ];

    return {
      built,
      intent: {
        action: "write_grant",
        network: networkLabel(this.network),
        inputs: [seed.input],
        validityStartMs: BigInt(validFromMs),
        validityEndMs: BigInt(validUntilMs),
        outputs,
        mint: [
          { unit: this.vaultScript.policyId + beaconName, quantity: 1n },
          { unit: this.vaultScript.policyId + optionName, quantity: input.lots },
        ],
        fee,
        feeAsset: input.terms.collateral,
        supportAda: deposit + DEFAULT_MIN_UTXO_ADA + feeSupportAda,
        warnings,
      },
    };
  }

  async buildBuy(input: {
    vaultUtxo: UTxO;
    lots: bigint;
    recipientAddress?: string;
    txWindowMs?: number;
  }): Promise<BuiltIntentTx> {
    const datum = this.requireAuthenticVault(input.vaultUtxo);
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
    const datum = this.requireAuthenticVault(input.vaultUtxo);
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
    writerAuthorizer?: ScriptAuthorizer;
  }): Promise<BuiltIntentTx> {
    const datum = this.requireAuthenticVault(input.vaultUtxo);
    const sh = seriesHash(datum.terms);
    const optUnit = this.vaultScript.policyId + optionTokenName(sh);
    const { parts, continuationValue } = closeParts({
      vaultScript: this.vaultScript,
      refUtxo: this.vaultRefUtxo,
      vaultUtxo: input.vaultUtxo,
      datum,
      lots: input.lots,
      writerAuthorizer: input.writerAuthorizer,
    });
    const built = await this.builder.build(parts, { payer: this.wallet });
    return {
      built,
      intent: {
        action: "close",
        network: networkLabel(this.network),
        inputs: [input.vaultUtxo.input],
        outputs: [
          {
            label: VAULT_LABEL,
            address: input.vaultUtxo.output.address,
            value: continuationValue,
          },
        ],
        mint: [{ unit: optUnit, quantity: -input.lots }],
        fee: 0n,
        feeAsset: ADA_ASSET,
        supportAda: 0n,
        warnings: [],
      },
    };
  }

  /** Governance-independent exit: NEVER reads Settings. */
  async buildCollect(input: {
    vaultUtxo: UTxO;
    writerAuthorizer?: ScriptAuthorizer;
  }): Promise<BuiltIntentTx> {
    const datum = this.requireAuthenticVault(input.vaultUtxo);
    const { parts, continuationValue } = collectParts({
      vaultScript: this.vaultScript,
      refUtxo: this.vaultRefUtxo,
      vaultUtxo: input.vaultUtxo,
      datum,
      writerAuthorizer: input.writerAuthorizer,
    });
    const built = await this.builder.build(parts, { payer: this.wallet });
    return {
      built,
      intent: {
        action: "collect",
        network: networkLabel(this.network),
        inputs: [input.vaultUtxo.input],
        outputs: [
          {
            label: VAULT_LABEL,
            address: input.vaultUtxo.output.address,
            value: continuationValue,
          },
        ],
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
    writerAuthorizer?: ScriptAuthorizer;
  }): Promise<BuiltIntentTx> {
    const datum = this.requireAuthenticVault(input.vaultUtxo);
    let validFromMs: number | undefined;
    let validUntilMs: number | undefined;
    if (input.offered > 0n) {
      const now = this.alignSlotStart(await chainTime(this.provider));
      validFromMs = now;
      validUntilMs = this.alignSlotStart(now + (input.txWindowMs ?? DEFAULT_TX_WINDOW_MS));
    }

    const { parts, continuationValue } = amendParts({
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
      writerAuthorizer: input.writerAuthorizer,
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
        outputs: [
          {
            label: VAULT_LABEL,
            address: input.vaultUtxo.output.address,
            value: continuationValue,
          },
        ],
        mint: [],
        fee: 0n,
        feeAsset: ADA_ASSET,
        supportAda: 0n,
        warnings: [],
      },
    };
  }

  /** Governance-independent exit: NEVER reads Settings. */
  async buildReclaim(input: {
    vaultUtxo: UTxO;
    writerAuthorizer?: ScriptAuthorizer;
    extraSigners?: string[];
  }): Promise<BuiltIntentTx> {
    const datum = this.requireAuthenticVault(input.vaultUtxo);
    const sh = seriesHash(datum.terms);
    const beaconUnit = this.vaultScript.policyId + beaconTokenName(sh);

    let validFromMs: number | undefined;
    if (datum.open > 0n) {
      const now = this.alignSlotStart(await chainTime(this.provider));
      if (BigInt(now) <= datum.terms.expiryMs) {
        throw new SeloError(
          "INVALID_PARAMS",
          "Cannot reclaim vault with open lots before series expiry.",
        );
      }
      const minAfterExpiry = this.alignSlotStart(Number(datum.terms.expiryMs) + 1_000);
      validFromMs = now > minAfterExpiry ? now : minAfterExpiry;
    }

    const { parts } = reclaimParts({
      vaultScript: this.vaultScript,
      refUtxo: this.vaultRefUtxo,
      vaultUtxo: input.vaultUtxo,
      datum,
      validFromMs,
      writerAuthorizer: input.writerAuthorizer,
    });
    const allParts = [
      ...parts,
      ...(input.extraSigners ?? []).map((keyHash) => guard.pubKey({ keyHash })),
    ];
    const built = await this.builder.build(allParts, { payer: this.wallet });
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

  private requireListingScript(): AppliedListingScript {
    if (!this.listingScript) {
      throw new SeloError(
        "INVALID_PARAMS",
        "Listing validator is not configured on SeloClient (pass listingAllowedQuotes).",
      );
    }
    return this.listingScript;
  }

  /** P1 Secondary resale: list Selo option tokens at a fixed ask price. */
  async buildList(input: {
    offer: Asset;
    ask: Asset;
    priceNum: bigint;
    priceDen: bigint;
    qty: bigint;
    owner?: Credential;
    supportLovelace?: bigint;
  }): Promise<BuiltIntentTx> {
    const listingScript = this.requireListingScript();
    let owner = input.owner;
    if (!owner) {
      const { changeAddress } = await this.builder.readPayer(this.wallet);
      const { pubKeyHash } = deserializeAddress(changeAddress);
      if (!pubKeyHash) {
        throw new SeloError("INVALID_PARAMS", "Wallet address has no payment key hash.");
      }
      owner = { kind: "key", hash: pubKeyHash };
    }
    const { parts, listingValue } = listParts({
      listingScript,
      owner,
      offer: input.offer,
      ask: input.ask,
      priceNum: input.priceNum,
      priceDen: input.priceDen,
      qty: input.qty,
      supportLovelace: input.supportLovelace,
    });
    const built = await this.builder.build(parts, { payer: this.wallet });
    return {
      built,
      intent: {
        action: "list",
        network: networkLabel(this.network),
        inputs: [],
        outputs: [
          {
            label: "selo_listing",
            address: listingScript.address,
            value: listingValue,
          },
        ],
        mint: [],
        fee: 0n,
        feeAsset: ADA_ASSET,
        supportAda: input.supportLovelace ?? DEFAULT_LISTING_SUPPORT_ADA,
        warnings: [],
      },
    };
  }

  /** P1 Secondary resale: fill a listing against a live backing vault reference. */
  async buildFill(input: {
    listingUtxo: UTxO;
    vaultRefUtxo: UTxO;
    qty: bigint;
    recipientAddress?: string;
    txWindowMs?: number;
  }): Promise<BuiltIntentTx> {
    const listingScript = this.requireListingScript();
    const parsedListing = parseAuthenticListing(
      input.listingUtxo,
      listingScript.scriptHash,
      this.vaultScript.policyId,
      listingScript.params.allowedQuotes,
    );
    if (!parsedListing) {
      throw new SeloError("STALE_INPUT", "Listing UTxO is invalid or belongs to another deployment.");
    }
    const vaultDatum = this.requireAuthenticVault(input.vaultRefUtxo);
    const now = this.alignSlotStart(await chainTime(this.provider));
    if (BigInt(now) >= vaultDatum.terms.expiryMs) {
      throw new SeloError("SERIES_EXPIRED", "Option series has expired; resale is closed.");
    }
    const { changeAddress } = await this.builder.readPayer(this.wallet);
    const recipient = input.recipientAddress ?? changeAddress;
    const maxTtlMs = BigInt(now + (input.txWindowMs ?? DEFAULT_TX_WINDOW_MS));
    const cappedUntil = vaultDatum.terms.expiryMs < maxTtlMs ? vaultDatum.terms.expiryMs : maxTtlMs;
    const validUntilMs = this.alignSlotStart(Number(cappedUntil));

    const { parts, payAmount, continuationValue } = fillParts({
      listingScript,
      listingRefUtxo: this.listingRefUtxo,
      listingUtxo: input.listingUtxo,
      datum: parsedListing.datum,
      vaultRefUtxo: input.vaultRefUtxo,
      vaultDatum,
      qty: input.qty,
      recipientAddress: recipient,
      validUntilMs,
    });
    const built = await this.builder.build(parts, { payer: this.wallet });
    return {
      built,
      intent: {
        action: "fill",
        network: networkLabel(this.network),
        inputs: [input.listingUtxo.input],
        validityEndMs: BigInt(validUntilMs),
        outputs: [
          {
            label: "selo_listing",
            address: input.listingUtxo.output.address,
            value: continuationValue,
          },
          {
            label: "selo_fill_recipient",
            address: recipient,
            value: {
              lovelace: DEFAULT_LISTING_SUPPORT_ADA,
              [assetToUnit(parsedListing.datum.offer)]: input.qty,
            },
          },
        ],
        mint: [],
        fee: 0n,
        feeAsset: ADA_ASSET,
        supportAda: DEFAULT_LISTING_SUPPORT_ADA,
        warnings: [
          `Paying ${payAmount} base units of ${assetToUnit(parsedListing.datum.ask)} to buy ${input.qty} resold option(s).`,
        ],
      },
    };
  }

  /** P1 Secondary resale: owner cancels listing and recovers options + proceeds. */
  async buildCancelListing(input: {
    listingUtxo: UTxO;
    ownerAuthorizer?: ScriptAuthorizer;
  }): Promise<BuiltIntentTx> {
    const listingScript = this.requireListingScript();
    const parsedListing = parseAuthenticListing(
      input.listingUtxo,
      listingScript.scriptHash,
      this.vaultScript.policyId,
      listingScript.params.allowedQuotes,
    );
    if (!parsedListing) {
      throw new SeloError("STALE_INPUT", "Listing UTxO is invalid or belongs to another deployment.");
    }
    const { parts } = cancelListingParts({
      listingScript,
      listingRefUtxo: this.listingRefUtxo,
      listingUtxo: input.listingUtxo,
      datum: parsedListing.datum,
      ownerAuthorizer: input.ownerAuthorizer,
    });
    const built = await this.builder.build(parts, { payer: this.wallet });
    return {
      built,
      intent: {
        action: "cancel_listing",
        network: networkLabel(this.network),
        inputs: [input.listingUtxo.input],
        outputs: [],
        mint: [],
        fee: 0n,
        feeAsset: ADA_ASSET,
        supportAda: 0n,
        warnings: [],
      },
    };
  }

  async buildDeployRefScript(
    kind: "vault" | "faucet" | "listing",
    holderAddress?: string,
  ): Promise<BuiltIntentTx> {
    const { changeAddress } = await this.builder.readPayer(this.wallet);
    const addr = holderAddress ?? changeAddress;
    const script =
      kind === "vault"
        ? this.vaultScript.script
        : kind === "faucet"
          ? this.faucetScript.script
          : this.requireListingScript().script;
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
