import {
  type Data,
  deserializeDatum,
  mConStr0,
  mConStr1,
  mConStr2,
  serializeAddressObj,
} from "@meshsdk/core";
import {
  addressToData,
  credentialToData,
  option,
} from "@contracts-library/meshjs";

import {
  type Asset,
  type Credential,
  type OutRef,
  SeloError,
  type SeloParams,
  type SeriesTerms,
  type VaultDatum,
  type VaultScriptParams,
} from "./types.js";

// --- Plutus Data Encoders (Mesh Data format) ---

export function assetToData(asset: Asset): Data {
  return mConStr0([asset.policyId, asset.assetNameHex]);
}

export function termsToData(terms: SeriesTerms): Data {
  return mConStr0([
    assetToData(terms.collateral),
    assetToData(terms.strike),
    terms.lot,
    terms.strikeNum,
    terms.strikeDen,
    terms.expiryMs,
  ]);
}

export function vaultDatumToData(datum: VaultDatum): Data {
  return mConStr0([
    termsToData(datum.terms),
    credentialToData(datum.writer),
    datum.vaultId,
    datum.open,
    datum.offered,
    assetToData(datum.premiumAsset),
    datum.premiumNum,
    datum.premiumDen,
    datum.offerUntilMs,
    datum.deposit,
  ]);
}

export function outRefToData(ref: OutRef): Data {
  return mConStr0([ref.txHash, BigInt(ref.outputIndex)]);
}

// VaultRedeemer constructors:
// 0: Buy { lots, cont_ix }
// 1: Exercise { lots, cont_ix }
// 2: Close { lots, cont_ix }
// 3: Collect { cont_ix }
// 4: Amend { offered, premium_num, premium_den, offer_until, cont_ix }
// 5: Reclaim

export function vaultRedeemerBuy(lots: bigint, contIx: number): Data {
  return mConStr0([lots, BigInt(contIx)]);
}

export function vaultRedeemerExercise(lots: bigint, contIx: number): Data {
  return mConStr1([lots, BigInt(contIx)]);
}

export function vaultRedeemerClose(lots: bigint, contIx: number): Data {
  return mConStr2([lots, BigInt(contIx)]);
}

export function vaultRedeemerCollect(contIx: number): Data {
  return { alternative: 3, fields: [BigInt(contIx)] };
}

export function vaultRedeemerAmend(
  offered: bigint,
  premiumNum: bigint,
  premiumDen: bigint,
  offerUntilMs: bigint,
  contIx: number,
): Data {
  return {
    alternative: 4,
    fields: [offered, premiumNum, premiumDen, offerUntilMs, BigInt(contIx)],
  };
}

export function vaultRedeemerReclaim(): Data {
  return { alternative: 5, fields: [] };
}

// MintRedeemer constructors:
// 0: Write { seed, vault_ix, fee_ix }
// 1: WriteGrant { seed, vault_ix, fee_ix, grant_ix, beneficiary, start_time, end_time, recovery_time }
// 2: Issue
// 3: Burn

export function mintRedeemerWrite(
  seed: OutRef,
  vaultIx: number,
  feeIx: number,
): Data {
  return mConStr0([outRefToData(seed), BigInt(vaultIx), BigInt(feeIx)]);
}

export function mintRedeemerWriteGrant(p: {
  seed: OutRef;
  vaultIx: number;
  feeIx: number;
  grantIx: number;
  beneficiary: Credential;
  startTimeMs: bigint;
  endTimeMs: bigint;
  recoveryTimeMs: bigint;
}): Data {
  return mConStr1([
    outRefToData(p.seed),
    BigInt(p.vaultIx),
    BigInt(p.feeIx),
    BigInt(p.grantIx),
    credentialToData(p.beneficiary),
    p.startTimeMs,
    p.endTimeMs,
    p.recoveryTimeMs,
  ]);
}

export function mintRedeemerIssue(): Data {
  return mConStr2([]);
}

export function mintRedeemerBurn(): Data {
  return { alternative: 3, fields: [] };
}

// Settings: ProtocolSettings { params: SeloParams } -> Constr 0 [ Constr 0 [...] ]

export function seloParamsToData(params: SeloParams): Data {
  return mConStr0([
    params.paused ? mConStr1([]) : mConStr0([]),
    params.feeBps,
    addressToData(params.feeAddress),
    params.minDurationMs,
    params.maxDurationMs,
    params.minDepositLovelace,
  ]);
}

export function protocolSettingsData(params: SeloParams): Data {
  return mConStr0([seloParamsToData(params)]);
}

export function vaultParamsToData(params: VaultScriptParams): Data[] {
  return [
    params.settingsPolicy,
    params.settingsTokenName,
    option(params.vestingHash, (h) => h),
    params.maxOfferWindowMs,
    params.minGrantBufferMs,
  ];
}

// --- Plutus JSON Decoders ---

export type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  int?: number | bigint;
  bytes?: string;
};

export function constrIndex(v: PlutusJson | undefined): number | null {
  const c = v?.constructor;
  return typeof c === "number" || typeof c === "bigint" ? Number(c) : null;
}

function expectBytes(v: PlutusJson | undefined, label: string): string {
  if (typeof v?.bytes !== "string") {
    throw new SeloError("INVALID_PARAMS", `Expected bytes for ${label}`);
  }
  return v.bytes;
}

function expectBigInt(v: PlutusJson | undefined, label: string): bigint {
  if (typeof v?.int !== "number" && typeof v?.int !== "bigint") {
    throw new SeloError("INVALID_PARAMS", `Expected integer for ${label}`);
  }
  return BigInt(v.int);
}

function expectBool(v: PlutusJson | undefined, label: string): boolean {
  const idx = constrIndex(v);
  if (idx !== 0 && idx !== 1) {
    throw new SeloError("INVALID_PARAMS", `Expected Bool for ${label}`);
  }
  return idx === 1;
}

export function decodeAssetJson(v: PlutusJson | undefined): Asset {
  if (constrIndex(v) !== 0 || (v?.fields?.length ?? 0) !== 2) {
    throw new SeloError("INVALID_PARAMS", "Malformed Asset Plutus data");
  }
  return {
    policyId: expectBytes(v!.fields![0], "Asset.policy"),
    assetNameHex: expectBytes(v!.fields![1], "Asset.name"),
  };
}

export function decodeCredentialJson(v: PlutusJson | undefined): Credential {
  const idx = constrIndex(v);
  if ((idx !== 0 && idx !== 1) || (v?.fields?.length ?? 0) !== 1) {
    throw new SeloError("INVALID_PARAMS", "Malformed Credential Plutus data");
  }
  return {
    kind: idx === 0 ? "key" : "script",
    hash: expectBytes(v!.fields![0], "Credential.hash"),
  };
}

export function decodeTermsJson(v: PlutusJson | undefined): SeriesTerms {
  if (constrIndex(v) !== 0 || (v?.fields?.length ?? 0) !== 6) {
    throw new SeloError("INVALID_PARAMS", "Malformed Terms Plutus data");
  }
  const [coll, strike, lot, sNum, sDen, expiry] = v!.fields!;
  return {
    collateral: decodeAssetJson(coll),
    strike: decodeAssetJson(strike),
    lot: expectBigInt(lot, "Terms.lot"),
    strikeNum: expectBigInt(sNum, "Terms.strike_num"),
    strikeDen: expectBigInt(sDen, "Terms.strike_den"),
    expiryMs: expectBigInt(expiry, "Terms.expiry"),
  };
}

export function decodeVaultDatum(datumCbor: string): VaultDatum {
  const json = deserializeDatum<PlutusJson>(datumCbor);
  if (constrIndex(json) !== 0 || (json.fields?.length ?? 0) !== 10) {
    throw new SeloError("INVALID_PARAMS", "Malformed VaultDatum Plutus data");
  }
  const [
    terms,
    writer,
    vaultId,
    open,
    offered,
    premAsset,
    premNum,
    premDen,
    offerUntil,
    deposit,
  ] = json.fields!;
  return {
    terms: decodeTermsJson(terms),
    writer: decodeCredentialJson(writer),
    vaultId: expectBytes(vaultId, "VaultDatum.vault_id"),
    open: expectBigInt(open, "VaultDatum.open"),
    offered: expectBigInt(offered, "VaultDatum.offered"),
    premiumAsset: decodeAssetJson(premAsset),
    premiumNum: expectBigInt(premNum, "VaultDatum.premium_num"),
    premiumDen: expectBigInt(premDen, "VaultDatum.premium_den"),
    offerUntilMs: expectBigInt(offerUntil, "VaultDatum.offer_until"),
    deposit: expectBigInt(deposit, "VaultDatum.deposit"),
  };
}

export function decodeSeloParamsJson(
  v: PlutusJson | undefined,
  networkId: 0 | 1 = 0,
): SeloParams {
  if (constrIndex(v) !== 0 || (v?.fields?.length ?? 0) !== 6) {
    throw new SeloError("SETTINGS_UNAVAILABLE", "Malformed SeloParams Plutus data");
  }
  const [paused, feeBps, feeAddr, minDur, maxDur, minDep] = v!.fields!;
  const feeAddress = serializeAddressObj(feeAddr as never, networkId);
  return {
    paused: expectBool(paused, "SeloParams.paused"),
    feeBps: expectBigInt(feeBps, "SeloParams.fee_bps"),
    feeAddress,
    minDurationMs: expectBigInt(minDur, "SeloParams.min_duration"),
    maxDurationMs: expectBigInt(maxDur, "SeloParams.max_duration"),
    minDepositLovelace: expectBigInt(minDep, "SeloParams.min_deposit"),
  };
}

export function decodeProtocolSettingsJson(
  v: PlutusJson | undefined,
  networkId: 0 | 1 = 0,
): SeloParams {
  if (constrIndex(v) !== 0 || (v?.fields?.length ?? 0) !== 1) {
    throw new SeloError(
      "SETTINGS_UNAVAILABLE",
      "Settings value is not a ProtocolSettings record",
    );
  }
  return decodeSeloParamsJson(v!.fields![0], networkId);
}
