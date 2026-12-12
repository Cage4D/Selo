import { deserializeAddress, mConStr0, resolveDataHash } from "@meshsdk/core";
import { nftNameFromRef } from "@contracts-library/meshjs";

import {
  ADA_ASSET,
  type Asset,
  MAX_DURATION_CAP_MS,
  MAX_FRACTION_CAP,
  MAX_LOT_SIZE_CAP,
  type OutRef,
  SeloError,
  type SeloParams,
  type SeriesTerms,
} from "./types.js";

export const BEACON_PREFIX = "00";
export const OPTION_PREFIX = "01";

export function isAda(asset: Asset): boolean {
  return asset.policyId === "" && asset.assetNameHex === "";
}

export function assetsEqual(a: Asset, b: Asset): boolean {
  return a.policyId === b.policyId && a.assetNameHex === b.assetNameHex;
}

export function assetToUnit(asset: Asset): string {
  return isAda(asset) ? "lovelace" : asset.policyId + asset.assetNameHex;
}

export function unitToAsset(unit: string): Asset {
  if (unit === "lovelace" || unit === "") return ADA_ASSET;
  if (unit.length < 56) {
    throw new SeloError("INVALID_PARAMS", `Invalid asset unit: ${unit}`);
  }
  return {
    policyId: unit.slice(0, 56),
    assetNameHex: unit.slice(56),
  };
}

export function isValidAsset(asset: Asset): boolean {
  if (asset.policyId === "") return asset.assetNameHex === "";
  return (
    /^[0-9a-f]{56}$/i.test(asset.policyId) &&
    asset.assetNameHex.length % 2 === 0 &&
    asset.assetNameHex.length <= 64 &&
    /^[0-9a-f]*$/i.test(asset.assetNameHex)
  );
}

export function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

export function reduceFraction(
  num: bigint,
  den: bigint,
): { num: bigint; den: bigint } {
  if (num <= 0n || den <= 0n) {
    throw new SeloError("INVALID_PARAMS", "Fraction numerator and denominator must be positive");
  }
  const d = gcd(num, den);
  return { num: num / d, den: den / d };
}

/** Ceiling division for nonnegative `num` and positive `den`. */
export function ceilDiv(num: bigint, den: bigint): bigint {
  if (den <= 0n) throw new SeloError("INVALID_PARAMS", "Denominator must be positive");
  if (num < 0n) throw new SeloError("INVALID_PARAMS", "Numerator must be non-negative");
  if (num === 0n) return 0n;
  return (num + den - 1n) / den;
}

/** Strike asset base units due for exercising `lots`, rounded up for the writer. */
export function strikeDue(
  lots: bigint,
  lot: bigint,
  strikeNum: bigint,
  strikeDen: bigint,
): bigint {
  if (lots <= 0n) throw new SeloError("INVALID_PARAMS", "lots must be positive");
  return ceilDiv(lots * lot * strikeNum, strikeDen);
}

/** Premium asset base units due for buying `lots`, rounded up for the writer. */
export function premiumDue(
  lots: bigint,
  premiumNum: bigint,
  premiumDen: bigint,
): bigint {
  if (lots <= 0n) throw new SeloError("INVALID_PARAMS", "lots must be positive");
  return ceilDiv(lots * premiumNum, premiumDen);
}

/** Protocol creation fee in collateral base units (clamped to 100 bps, rounded up). */
export function protocolFee(
  totalLots: bigint,
  lot: bigint,
  feeBps: bigint,
): bigint {
  if (feeBps < 0n) {
    throw new SeloError("INVALID_PARAMS", "feeBps cannot be negative");
  }
  const clamped = feeBps > 100n ? 100n : feeBps;
  if (clamped === 0n) return 0n;
  return ceilDiv(totalLots * lot * clamped, 10_000n);
}

/** Canonical 28-byte (56 hex chars) series hash matching Aiken `selo/series.series_hash`. */
export function seriesHash(terms: SeriesTerms): string {
  const data = mConStr0([
    mConStr0([terms.collateral.policyId, terms.collateral.assetNameHex]),
    mConStr0([terms.strike.policyId, terms.strike.assetNameHex]),
    terms.lot,
    terms.strikeNum,
    terms.strikeDen,
    terms.expiryMs,
  ]);
  return resolveDataHash(data).slice(0, 56);
}

/** 29-byte (58 hex chars) series beacon token name: `00 || seriesHash`. */
export function beaconTokenName(hash: string): string {
  return BEACON_PREFIX + hash;
}

/** 29-byte (58 hex chars) fungible option token name: `01 || seriesHash`. */
export function optionTokenName(hash: string): string {
  return OPTION_PREFIX + hash;
}

/** 32-byte (64 hex chars) unique vault ID matching Aiken `token_name_from_ref`. */
export function vaultIdFromSeed(seed: OutRef): string {
  return nftNameFromRef(seed);
}

/** Validate series terms against on-chain W5 rules before building. */
export function validateTerms(terms: SeriesTerms, ownPolicy?: string): void {
  if (!isValidAsset(terms.collateral)) {
    throw new SeloError("INVALID_PARAMS", "Invalid collateral asset identifier");
  }
  if (!isValidAsset(terms.strike)) {
    throw new SeloError("INVALID_PARAMS", "Invalid strike asset identifier");
  }
  if (assetsEqual(terms.collateral, terms.strike)) {
    throw new SeloError("INVALID_PARAMS", "Collateral and strike assets must differ");
  }
  if (
    ownPolicy &&
    (terms.collateral.policyId === ownPolicy || terms.strike.policyId === ownPolicy)
  ) {
    throw new SeloError("INVALID_PARAMS", "Selo option tokens cannot be collateral or strike");
  }
  if (terms.lot <= 0n || terms.lot > MAX_LOT_SIZE_CAP) {
    throw new SeloError("INVALID_PARAMS", "Lot size out of bounds");
  }
  if (
    terms.strikeNum <= 0n ||
    terms.strikeNum > MAX_FRACTION_CAP ||
    terms.strikeDen <= 0n ||
    terms.strikeDen > MAX_FRACTION_CAP
  ) {
    throw new SeloError("INVALID_PARAMS", "Strike fraction out of bounds");
  }
  if (gcd(terms.strikeNum, terms.strikeDen) !== 1n) {
    throw new SeloError("INVALID_PARAMS", "Strike fraction must be in lowest terms");
  }
  if (terms.expiryMs <= 0n || terms.expiryMs % 1000n !== 0n) {
    throw new SeloError("INVALID_PARAMS", "Expiry must be a positive whole-second POSIX ms");
  }
}

/** Validate protocol Settings parameters against W10 before proposing. */
export function validateSeloParams(params: SeloParams): void {
  if (params.feeBps < 0n) {
    throw new SeloError("INVALID_PARAMS", "feeBps must be >= 0");
  }
  try {
    deserializeAddress(params.feeAddress);
  } catch (err) {
    throw new SeloError(
      "INVALID_PARAMS",
      `feeAddress is not a valid Cardano address: ${params.feeAddress}`,
      err,
    );
  }
  if (params.minDepositLovelace < 0n) {
    throw new SeloError("INVALID_PARAMS", "minDepositLovelace must be >= 0");
  }
  if (params.minDurationMs <= 0n) {
    throw new SeloError("INVALID_PARAMS", "minDurationMs must be > 0");
  }
  if (params.maxDurationMs < params.minDurationMs) {
    throw new SeloError("INVALID_PARAMS", "maxDurationMs must be >= minDurationMs");
  }
  if (params.maxDurationMs > MAX_DURATION_CAP_MS) {
    throw new SeloError(
      "INVALID_PARAMS",
      `maxDurationMs exceeds immutable cap (${MAX_DURATION_CAP_MS})`,
    );
  }
}
