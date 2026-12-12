import {
  deserializeAddress,
  deserializeDatum,
  type IFetcher,
  type UTxO,
} from "@meshsdk/core";
import { vestingScriptAddress } from "@contracts-library/meshjs";

import {
  constrIndex,
  decodeCredentialJson,
  decodeVaultDatum,
  type PlutusJson,
} from "./datum.js";
import {
  assetsEqual,
  assetToUnit,
  BEACON_PREFIX,
  beaconTokenName,
  isAda,
  OPTION_PREFIX,
  optionTokenName,
  seriesHash,
  validateTerms,
} from "./series.js";
import {
  type Credential,
  MAX_FRACTION_CAP,
  MAX_LOTS_CAP,
  type OutRef,
  type Quote,
  type SeriesActivity,
  type SeriesSummary,
  type SeriesTerms,
  type TxStatus,
} from "./types.js";

function qtyOfUnit(utxo: UTxO, unit: string): bigint {
  let sum = 0n;
  for (const a of utxo.output.amount) {
    if (a.unit === unit) sum += BigInt(a.quantity);
  }
  return sum;
}

/**
 * Validate and parse a candidate vault UTxO before displaying it to users (§23):
 * - payment script hash matches `vaultPolicyId`
 * - no reference script attached (W4/S3)
 * - inline datum decodes cleanly as statically valid `VaultDatum` (W5/S1)
 * - carries exactly 1 series beacon matching `seriesHash(datum.terms)`
 * - holds ONLY allowed assets (`lovelace`, collateral, strike, beacon) (I9)
 * - satisfies the combined collateral + deposit floor (I1)
 */
export function parseAuthenticVault(
  utxo: UTxO,
  vaultPolicyId: string,
): Quote | null {
  try {
    const addr = deserializeAddress(utxo.output.address);
    if (addr.scriptHash !== vaultPolicyId) return null;
    if (utxo.output.scriptRef) return null;
    if (!utxo.output.plutusData) return null;

    const datum = decodeVaultDatum(utxo.output.plutusData);
    validateTerms(datum.terms, vaultPolicyId);

    if (
      !/^[0-9a-f]{64}$/i.test(datum.vaultId) ||
      datum.open < 0n ||
      datum.offered < 0n ||
      datum.open + datum.offered > MAX_LOTS_CAP ||
      datum.deposit < 0n ||
      datum.premiumDen <= 0n ||
      datum.premiumDen > MAX_FRACTION_CAP ||
      (!assetsEqual(datum.premiumAsset, datum.terms.collateral) &&
        !assetsEqual(datum.premiumAsset, datum.terms.strike))
    ) {
      return null;
    }

    if (datum.offered > 0n) {
      if (
        datum.premiumNum <= 0n ||
        datum.premiumNum > MAX_FRACTION_CAP ||
        datum.offerUntilMs <= 0n ||
        datum.offerUntilMs > datum.terms.expiryMs ||
        datum.offerUntilMs % 1000n !== 0n
      ) {
        return null;
      }
    } else if (
      datum.premiumNum < 0n ||
      datum.premiumNum > MAX_FRACTION_CAP ||
      datum.offerUntilMs !== 0n
    ) {
      return null;
    }

    const sh = seriesHash(datum.terms);
    const beaconName = beaconTokenName(sh);
    const optName = optionTokenName(sh);
    const beaconUnit = vaultPolicyId + beaconName;

    if (qtyOfUnit(utxo, beaconUnit) !== 1n) return null;

    const collUnit = assetToUnit(datum.terms.collateral);
    const strikeUnit = assetToUnit(datum.terms.strike);
    const allowedUnits = new Set(["lovelace", collUnit, strikeUnit, beaconUnit]);
    for (const a of utxo.output.amount) {
      if (BigInt(a.quantity) !== 0n && !allowedUnits.has(a.unit)) {
        return null;
      }
    }

    const lovelace = qtyOfUnit(utxo, "lovelace");
    const collBal = qtyOfUnit(utxo, collUnit);
    const strikeBal = qtyOfUnit(utxo, strikeUnit);

    const requiredColl = (datum.open + datum.offered) * datum.terms.lot;
    if (isAda(datum.terms.collateral)) {
      if (lovelace < requiredColl + datum.deposit) return null;
    } else {
      if (collBal < requiredColl || lovelace < datum.deposit) return null;
    }

    return {
      vault: {
        txHash: utxo.input.txHash,
        outputIndex: utxo.input.outputIndex,
      },
      address: utxo.output.address,
      series: datum.terms,
      seriesHash: sh,
      beaconTokenName: beaconName,
      optionTokenName: optName,
      datum,
      offered: datum.offered,
      open: datum.open,
      premiumAsset: datum.premiumAsset,
      premiumNum: datum.premiumNum,
      premiumDen: datum.premiumDen,
      offerUntilMs: datum.offerUntilMs,
      collateralBalance: collBal,
      strikeBalance: strikeBal,
      lovelaceBalance: lovelace,
    };
  } catch {
    return null;
  }
}

/** Fetch and authenticate a single vault UTxO by its OutRef. */
export async function getVault(
  fetcher: IFetcher,
  outRef: OutRef,
  vaultPolicyId: string,
): Promise<{ utxo: UTxO; quote: Quote } | null> {
  const utxos = await fetcher.fetchUTxOs(outRef.txHash, outRef.outputIndex);
  const utxo = utxos.find(
    (u) =>
      u.input.txHash === outRef.txHash &&
      u.input.outputIndex === outRef.outputIndex,
  );
  if (!utxo) return null;
  const quote = parseAuthenticVault(utxo, vaultPolicyId);
  if (!quote) return null;
  return { utxo, quote };
}

/**
 * Discover authentic vaults across a known set of vault addresses (fallback when
 * provider lacks Blockfrost asset-enumeration endpoints, or on local devnet).
 */
export async function discoverVaultsAtAddresses(
  fetcher: IFetcher,
  addresses: string[],
  vaultPolicyId: string,
): Promise<Array<{ utxo: UTxO; quote: Quote }>> {
  const uniqueAddrs = [...new Set(addresses)];
  const seen = new Set<string>();
  const results: Array<{ utxo: UTxO; quote: Quote }> = [];

  for (const addr of uniqueAddrs) {
    const utxos = await fetcher.fetchAddressUTxOs(addr);
    for (const utxo of utxos) {
      const key = `${utxo.input.txHash}#${utxo.input.outputIndex}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const quote = parseAuthenticVault(utxo, vaultPolicyId);
      if (quote) results.push({ utxo, quote });
    }
  }
  return results;
}

/**
 * Discover authentic vaults under `vaultPolicyId` via Blockfrost asset endpoints,
 * with automatic fallback to `fallbackAddresses` if the provider lacks asset endpoints.
 */
export async function discoverAllVaults(
  fetcher: IFetcher,
  vaultPolicyId: string,
  options?: { fallbackAddresses?: string[]; maxPages?: number },
): Promise<Array<{ utxo: UTxO; quote: Quote }>> {
  const addresses = new Set<string>(options?.fallbackAddresses ?? []);
  try {
    const maxPages = options?.maxPages ?? 5;
    for (let page = 1; page <= maxPages; page++) {
      const res = await fetcher.fetchCollectionAssets(vaultPolicyId, page);
      const assets = res?.assets ?? [];
      for (const a of assets) {
        const unit = a.unit;
        const nameHex = unit.startsWith(vaultPolicyId)
          ? unit.slice(vaultPolicyId.length)
          : unit;
        if (nameHex.length === 58 && nameHex.startsWith(BEACON_PREFIX)) {
          const holders = await fetcher.fetchAssetAddresses(vaultPolicyId + nameHex);
          for (const h of holders) {
            if (h.address) addresses.add(h.address);
          }
        }
      }
      if (!res?.next) break;
    }
  } catch {
    // Graceful provider fallback: proceed with any fallbackAddresses supplied.
  }
  return discoverVaultsAtAddresses(fetcher, [...addresses], vaultPolicyId);
}

/**
 * Exact BigInt comparison of two offers' per-lot premium in the SAME currency.
 * Returns -1, 0, or 1 without floating-point rounding.
 */
export function comparePremiumPerLot(a: Quote, b: Quote): number {
  const lhs = a.premiumNum * b.premiumDen;
  const rhs = b.premiumNum * a.premiumDen;
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
}

function sortOffersByCurrencyAndAsk(offers: Quote[]): Quote[] {
  return [...offers].sort((a, b) => {
    const unitA = assetToUnit(a.premiumAsset);
    const unitB = assetToUnit(b.premiumAsset);
    if (unitA !== unitB) return unitA < unitB ? -1 : 1;
    const cmp = comparePremiumPerLot(a, b);
    if (cmp !== 0) return cmp;
    return `${a.vault.txHash}#${a.vault.outputIndex}`.localeCompare(
      `${b.vault.txHash}#${b.vault.outputIndex}`,
    );
  });
}

/**
 * Lowest valid asking quote per premium currency (§23: never compare ADA and
 * stablecoin premiums directly).
 */
export function bestAsksByCurrency(offers: Quote[]): Map<string, Quote> {
  const best = new Map<string, Quote>();
  for (const q of sortOffersByCurrencyAndAsk(offers)) {
    const unit = assetToUnit(q.premiumAsset);
    if (!best.has(unit)) best.set(unit, q);
  }
  return best;
}

/** Group authentic vaults into series summaries with live offers filtered by `nowMs`. */
export function summarizeSeries(
  vaults: Array<{ utxo: UTxO; quote: Quote }>,
  vaultPolicyId: string,
  nowMs: bigint,
): SeriesSummary[] {
  const bySeries = new Map<string, SeriesSummary>();
  for (const { quote } of vaults) {
    let summary = bySeries.get(quote.seriesHash);
    if (!summary) {
      summary = {
        seriesHash: quote.seriesHash,
        terms: quote.series,
        beaconTokenName: quote.beaconTokenName,
        optionTokenName: quote.optionTokenName,
        optionUnit: vaultPolicyId + quote.optionTokenName,
        lotsForSale: 0n,
        issuedBacking: 0n,
        vaultCount: 0,
        liveOffers: [],
      };
      bySeries.set(quote.seriesHash, summary);
    }
    summary.vaultCount += 1;
    summary.issuedBacking += quote.open;
    const live =
      quote.offered > 0n &&
      quote.offerUntilMs > nowMs &&
      quote.series.expiryMs > nowMs;
    if (live) {
      summary.lotsForSale += quote.offered;
      summary.liveOffers.push(quote);
    }
  }
  for (const summary of bySeries.values()) {
    summary.liveOffers = sortOffersByCurrencyAndAsk(summary.liveOffers);
  }
  return [...bySeries.values()];
}

export async function getSeries(
  fetcher: IFetcher,
  vaultPolicyId: string,
  nowMs: bigint,
  options?: { fallbackAddresses?: string[] },
): Promise<SeriesSummary[]> {
  const vaults = await discoverAllVaults(fetcher, vaultPolicyId, options);
  return summarizeSeries(vaults, vaultPolicyId, nowMs);
}

export async function listOffers(
  fetcher: IFetcher,
  vaultPolicyId: string,
  nowMs: bigint,
  options?: {
    seriesHash?: string;
    fallbackAddresses?: string[];
    cursor?: number;
    limit?: number;
  },
): Promise<{ offers: Quote[]; nextCursor: number | null }> {
  const vaults = await discoverAllVaults(fetcher, vaultPolicyId, {
    fallbackAddresses: options?.fallbackAddresses,
  });
  const live = sortOffersByCurrencyAndAsk(
    vaults
      .map((v) => v.quote)
      .filter(
        (q) =>
          q.offered > 0n &&
          q.offerUntilMs > nowMs &&
          q.series.expiryMs > nowMs &&
          (!options?.seriesHash || q.seriesHash === options.seriesHash),
      ),
  );
  const start = options?.cursor ?? 0;
  const limit = options?.limit ?? 50;
  const page = live.slice(start, start + limit);
  return {
    offers: page,
    nextCursor: start + limit < live.length ? start + limit : null,
  };
}

export type WalletOptionHolding = {
  seriesHash: string;
  optionTokenName: string;
  unit: string;
  quantity: bigint;
};

/** Read a wallet's Selo option holdings and its own staked vaults. */
export async function getWalletPositions(
  fetcher: IFetcher,
  walletAddress: string,
  vaultPolicyId: string,
  vaultAddressForWallet: string,
): Promise<{
  options: WalletOptionHolding[];
  vaults: Array<{ utxo: UTxO; quote: Quote }>;
}> {
  const [walletUtxos, vaultResults] = await Promise.all([
    fetcher.fetchAddressUTxOs(walletAddress),
    discoverVaultsAtAddresses(fetcher, [vaultAddressForWallet], vaultPolicyId),
  ]);

  const byUnit = new Map<string, bigint>();
  for (const u of walletUtxos) {
    for (const a of u.output.amount) {
      if (a.unit.startsWith(vaultPolicyId)) {
        const nameHex = a.unit.slice(vaultPolicyId.length);
        if (nameHex.length === 58 && nameHex.startsWith(OPTION_PREFIX)) {
          byUnit.set(a.unit, (byUnit.get(a.unit) ?? 0n) + BigInt(a.quantity));
        }
      }
    }
  }

  const options: WalletOptionHolding[] = [...byUnit.entries()].map(
    ([unit, quantity]) => {
      const optionTokenName = unit.slice(vaultPolicyId.length);
      return {
        seriesHash: optionTokenName.slice(2),
        optionTokenName,
        unit,
        quantity,
      };
    },
  );

  return { options, vaults: vaultResults };
}

export type VerifiedGrant = {
  utxo: UTxO;
  beneficiary: Credential;
  locker: Credential;
  optionUnit: string;
  seriesHash: string;
  total: bigint;
  remaining: bigint;
  startTimeMs: bigint;
  endTimeMs: bigint;
  recoveryTimeMs: bigint;
};

/**
 * Inspect ContractsLibrary linear vesting UTxOs that hold Selo options.
 * Filters out malformed locks (reference scripts, foreign native assets,
 * non-positive totals, or inverted schedules) and optionally checks schedule
 * buffers against known series terms.
 */
export async function getGrants(
  fetcher: IFetcher,
  vaultPolicyId: string,
  networkId: 0 | 1 = 0,
  options?: {
    seriesByHash?: Map<string, SeriesTerms>;
    minGrantBufferMs?: bigint;
  },
): Promise<VerifiedGrant[]> {
  const addr = vestingScriptAddress(networkId);
  const utxos = await fetcher.fetchAddressUTxOs(addr);
  const grants: VerifiedGrant[] = [];

  for (const utxo of utxos) {
    if (!utxo.output.plutusData || utxo.output.scriptRef) continue;
    try {
      const json = deserializeDatum<PlutusJson>(utxo.output.plutusData);
      if (constrIndex(json) !== 0 || (json.fields?.length ?? 0) !== 6) continue;
      const [benRaw, lockRaw, listRaw, startRaw, endRaw, recRaw] = json.fields!;
      const beneficiary = decodeCredentialJson(benRaw);
      const locker = decodeCredentialJson(lockRaw);
      const listField = (listRaw as unknown as { list?: PlutusJson[] })?.list;
      if (!Array.isArray(listField) || listField.length !== 1) continue;
      const item = listField[0]!;
      if (constrIndex(item) !== 0 || (item.fields?.length ?? 0) !== 3) continue;
      const policy = item.fields![0]?.bytes;
      const name = item.fields![1]?.bytes;
      const totalRaw = item.fields![2]?.int;
      if (
        policy !== vaultPolicyId ||
        !name ||
        name.length !== 58 ||
        !name.startsWith(OPTION_PREFIX) ||
        totalRaw === undefined ||
        startRaw?.int === undefined ||
        endRaw?.int === undefined ||
        recRaw?.int === undefined
      ) {
        continue;
      }

      const total = BigInt(totalRaw);
      const startTimeMs = BigInt(startRaw.int);
      const endTimeMs = BigInt(endRaw.int);
      const recoveryTimeMs = BigInt(recRaw.int);
      if (total <= 0n || !(startTimeMs < endTimeMs && endTimeMs < recoveryTimeMs)) {
        continue;
      }

      const optionUnit = policy + name;
      const allowed = new Set(["lovelace", optionUnit]);
      if (
        utxo.output.amount.some(
          (a) => BigInt(a.quantity) !== 0n && !allowed.has(a.unit),
        )
      ) {
        continue;
      }

      const sh = name.slice(2);
      const series = options?.seriesByHash?.get(sh);
      if (series) {
        const buffer = options?.minGrantBufferMs ?? 0n;
        if (
          endTimeMs + buffer > series.expiryMs ||
          recoveryTimeMs < series.expiryMs
        ) {
          continue;
        }
      }

      grants.push({
        utxo,
        beneficiary,
        locker,
        optionUnit,
        seriesHash: sh,
        total,
        remaining: qtyOfUnit(utxo, optionUnit),
        startTimeMs,
        endTimeMs,
        recoveryTimeMs,
      });
    } catch {
      continue;
    }
  }

  return grants;
}

/**
 * Idempotent transaction status check by hash (§24 / §30.4):
 * - `"confirmed"` when outputs are indexed
 * - `"pending"` when provider returns 404 / not found
 * - `"unknown"` on network, 5xx, or unexpected provider errors
 */
export async function getTxStatus(
  fetcher: IFetcher,
  txHash: string,
): Promise<TxStatus> {
  try {
    const utxos = await fetcher.fetchUTxOs(txHash);
    return utxos.length > 0 ? "confirmed" : "pending";
  } catch (err) {
    const status =
      (err as { response?: { status?: number }; status?: number })?.response?.status ??
      (err as { status?: number })?.status;
    const msg = err instanceof Error ? err.message : String(err);
    if (status === 404 || /\b404\b|not found/i.test(msg)) {
      return "pending";
    }
    return "unknown";
  }
}

/**
 * P1 Mint-history market figures (§23): sum minted & burned option tokens for a
 * series via Blockfrost-compatible `/assets/{unit}/history` to separate actual
 * issued/exercised activity from seeded standing vault capacity.
 *
 * Returns `null` cleanly when the provider does not expose asset history (e.g.
 * local Yaci DevKit) or the option token has never been minted.
 */
export async function getSeriesActivity(
  fetcher: IFetcher,
  vaultPolicyId: string,
  sh: string,
  options?: { maxPages?: number },
): Promise<SeriesActivity | null> {
  const optionUnit = vaultPolicyId + optionTokenName(sh);
  const maxPages = options?.maxPages ?? 10;
  let totalMinted = 0n;
  let totalBurned = 0n;
  let mintEvents = 0;
  let burnEvents = 0;

  try {
    for (let page = 1; page <= maxPages; page++) {
      const rows = (await fetcher.get(
        `assets/${optionUnit}/history?count=100&page=${page}`,
      )) as Array<{ amount: string; action: "minted" | "burned" }> | undefined;
      if (!Array.isArray(rows) || rows.length === 0) break;
      for (const row of rows) {
        const amt = BigInt(row.amount);
        if (row.action === "minted") {
          totalMinted += amt < 0n ? -amt : amt;
          mintEvents += 1;
        } else if (row.action === "burned") {
          totalBurned += amt < 0n ? -amt : amt;
          burnEvents += 1;
        }
      }
      if (rows.length < 100) break;
    }
    return {
      seriesHash: sh,
      optionUnit,
      totalMinted,
      totalBurned,
      circulatingSupply: totalMinted - totalBurned,
      mintEvents,
      burnEvents,
    };
  } catch {
    return null;
  }
}
