import { BlockfrostProvider, type TxWallet, type UTxO } from "@meshsdk/core";
import {
  SeloClient,
  strikeDue,
  premiumDue,
  type Asset,
  type Quote,
  type SeriesTerms,
} from "Selo-off-chain";
import manifest from "../../../off-chain/deployments/preprod.json";

export { manifest };

export const NETWORK = "preprod" as const;
export const EXPLORER = "https://preprod.cardanoscan.io";
export const POLL_MS = 20_000;

/**
 * Validity window for every transaction the app builds. The SDK measures it from the latest block, which can already be
 * 20 to 60 seconds old, so its 60-second default leaves too little time to read the review and sign in the wallet.
 * The SDK still caps the window at the offer deadline and the series expiry.
 */
export const TX_WINDOW_MS = 10 * 60_000;

/**
 * An offer deadline the SDK and validator accept: on a whole second, and inside the 24-hour cap even when the
 * latest block lags this clock (the cap is measured from the block, so leave a margin the size of the window).
 */
export function offerDeadline(windowMs: number, expiryMs: bigint, now = Date.now()): bigint {
  const until = Math.min(now + windowMs - TX_WINDOW_MS, Number(expiryMs) - 120_000);
  return BigInt(Math.floor(until / 1000) * 1000);
}

/** Blockfrost-compatible provider behind our own /api/provider proxy: the key never reaches the browser. */
export const provider = new BlockfrostProvider(`${window.location.origin}/api/provider`);

export const VAULT_POLICY = manifest.vault.policyId;
export const STANDING_ADDRESSES: string[] = [
  ...new Set(manifest.standing.flatMap((s) => s.vaultAddresses)),
];

// ---------------------------------------------------------------------------
// Assets and amounts
// ---------------------------------------------------------------------------

export const ADA: Asset = { policyId: "", assetNameHex: "" };
export const TUSDM: Asset = {
  policyId: manifest.faucet.policyId,
  assetNameHex: manifest.faucet.tusdmTokenName,
};
export const TPROJ: Asset = {
  policyId: manifest.faucet.policyId,
  assetNameHex: manifest.faucet.tprojTokenName,
};

export const unitOf = (a: Asset) => (a.policyId === "" ? "lovelace" : a.policyId + a.assetNameHex);

export function assetLabel(unitOrAsset: string | Asset): string {
  const unit = typeof unitOrAsset === "string" ? unitOrAsset : unitOf(unitOrAsset);
  if (unit === "lovelace" || unit === "") return "ADA";
  if (unit === manifest.faucet.tusdmUnit) return "tUSDM";
  if (unit === manifest.faucet.tprojUnit) return "tPROJ";
  if (unit.startsWith(VAULT_POLICY)) {
    const name = unit.slice(VAULT_POLICY.length);
    if (name.startsWith("01")) return `Option ${name.slice(2, 10)}…`;
    if (name.startsWith("00")) return `Vault beacon ${name.slice(2, 10)}…`;
  }
  return `${unit.slice(0, 8)}…${unit.slice(-6)}`;
}

/** ADA, tUSDM and tPROJ all use 6 decimals; option tokens and beacons are whole units. */
export function decimalsOf(unit: string): number {
  if (unit === "lovelace" || unit === manifest.faucet.tusdmUnit || unit === manifest.faucet.tprojUnit) return 6;
  return 0;
}

export function fmtAmount(qty: bigint, unit: string): string {
  const d = decimalsOf(unit);
  const neg = qty < 0n;
  const abs = neg ? -qty : qty;
  if (d === 0) return `${neg ? "-" : ""}${abs.toLocaleString()}`;
  const base = 10n ** BigInt(d);
  const whole = abs / base;
  const frac = (abs % base).toString().padStart(d, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole.toLocaleString()}${frac ? `.${frac}` : ""}`;
}

export const fmt = (qty: bigint, unitOrAsset: string | Asset) => {
  const unit = typeof unitOrAsset === "string" ? unitOrAsset : unitOf(unitOrAsset);
  return `${fmtAmount(qty, unit)} ${assetLabel(unit)}`;
};

/** Parse a human amount ("12.5") into base units for the given asset. */
export function parseAmount(text: string, unit: string): bigint {
  const d = decimalsOf(unit);
  const t = text.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) throw new Error(`Not a valid amount: "${text}"`);
  const [w, f = ""] = t.split(".");
  if (f.length > d) throw new Error(`At most ${d} decimals for ${assetLabel(unit)}`);
  return BigInt(w) * 10n ** BigInt(d) + BigInt((f + "0".repeat(d)).slice(0, d) || "0");
}

// ---------------------------------------------------------------------------
// Series presentation
// ---------------------------------------------------------------------------

export const isPut = (t: SeriesTerms) => unitOf(t.collateral) === manifest.faucet.tusdmUnit;
export const kindOf = (t: SeriesTerms) => (isPut(t) ? "Put" : "Call");

/** The non-stablecoin side: what a call buys / a put sells. */
export const underlyingOf = (t: SeriesTerms) => (isPut(t) ? t.strike : t.collateral);

/** Strike price as "<stable> per 1 <underlying>", from the per-lot amounts. */
export function strikePrice(t: SeriesTerms): string {
  const perLotStrike = strikeDue(1n, t.lot, t.strikeNum, t.strikeDen);
  const [stableQty, stableUnit, underQty, underUnit] = isPut(t)
    ? [t.lot, unitOf(t.collateral), perLotStrike, unitOf(t.strike)]
    : [perLotStrike, unitOf(t.strike), t.lot, unitOf(t.collateral)];
  const scale = 10 ** (decimalsOf(underUnit) - decimalsOf(stableUnit));
  const price = (Number(stableQty) / Number(underQty)) * scale;
  return `${price.toLocaleString(undefined, { maximumFractionDigits: 6 })} ${assetLabel(stableUnit)} / ${assetLabel(underUnit)}`;
}

export function seriesTitle(t: SeriesTerms): string {
  return `${assetLabel(underlyingOf(t))} ${kindOf(t)} @ ${strikePrice(t)}, expires ${fmtDate(t.expiryMs)}`;
}

/** One lot, in words: what exercising a single option token does. */
export function lotSentence(t: SeriesTerms): string {
  const pay = fmt(strikeDue(1n, t.lot, t.strikeNum, t.strikeDen), t.strike);
  const get = fmt(t.lot, t.collateral);
  return `1 option = the right to pay ${pay} and receive ${get}`;
}

export const premiumPerLot = (q: Quote) => premiumDue(1n, q.premiumNum, q.premiumDen);

export function fmtDate(ms: bigint | number): string {
  return new Date(Number(ms)).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const short = (s: string, n = 8) => (s.length > 2 * n + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s);
export const txLink = (hash: string) => `${EXPLORER}/transaction/${hash}`;
export const addrLink = (addr: string) => `${EXPLORER}/address/${addr}`;

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

let refsPromise: Promise<{ vault?: UTxO; faucet?: UTxO; listing?: UTxO }> | undefined;

async function fetchRef(ref?: { txHash: string; outputIndex: number }): Promise<UTxO | undefined> {
  if (!ref) return undefined;
  try {
    const utxos = await provider.fetchUTxOs(ref.txHash, ref.outputIndex);
    return utxos.find((u) => u.input.outputIndex === ref.outputIndex);
  } catch {
    return undefined; // the SDK falls back to inline scripts
  }
}

/** Reference-script UTxOs are fetched once per page load. */
function loadRefs() {
  refsPromise ??= Promise.all([
    fetchRef(manifest.vault.refUtxo),
    fetchRef(manifest.faucet.refUtxo),
    fetchRef(manifest.listing?.refUtxo),
  ]).then(([vault, faucet, listing]) => ({ vault, faucet, listing }));
  return refsPromise;
}

export async function makeClient(wallet: TxWallet): Promise<SeloClient> {
  const refs = await loadRefs();
  return new SeloClient({
    provider,
    network: NETWORK,
    wallet,
    settings: {
      policyId: manifest.settings.policyId,
      tokenName: manifest.settings.tokenName,
      address: manifest.settings.address,
    },
    vaultParams: {
      settingsPolicy: manifest.settings.policyId,
      settingsTokenName: manifest.settings.tokenName,
      vestingHash: manifest.vault.params.vestingHash,
      maxOfferWindowMs: BigInt(manifest.vault.params.maxOfferWindowMs),
      minGrantBufferMs: BigInt(manifest.vault.params.minGrantBufferMs),
    },
    vaultRefUtxo: refs.vault,
    faucetRefUtxo: refs.faucet,
    listingAllowedQuotes: manifest.listing?.allowedQuotes,
    listingRefUtxo: refs.listing,
  });
}
