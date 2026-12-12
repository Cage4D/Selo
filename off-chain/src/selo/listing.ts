import {
  type Data,
  deserializeAddress,
  deserializeDatum,
  type IFetcher,
  mConStr0,
  mConStr1,
  output,
  type PartEntry,
  referenceInput,
  spend,
  type UTxO,
  validity,
} from "@meshsdk/core";
import {
  authorizationParts,
  credentialToData,
  option,
  type ScriptAuthorizer,
} from "@contracts-library/meshjs";

import {
  assetToData,
  constrIndex,
  decodeAssetJson,
  decodeCredentialJson,
  outRefToData,
  type PlutusJson,
} from "./datum.js";
import { type AppliedListingScript } from "./scripts.js";
import {
  assetsEqual,
  assetToUnit,
  ceilDiv,
  isAda,
  OPTION_PREFIX,
  optionTokenName,
  seriesHash,
} from "./series.js";
import {
  type Asset,
  type Credential,
  type ListingDatum,
  type ListingQuote,
  MAX_FRACTION_CAP,
  type OutRef,
  SeloError,
  type VaultDatum,
} from "./types.js";

const LISTING_LABEL = "selo_listing";
const FILL_RECIPIENT_LABEL = "selo_fill_recipient";
const VAULT_REF_LABEL = "selo_vault_ref";

export const DEFAULT_LISTING_SUPPORT_ADA = 2_000_000n;

/** Ask asset base units due for filling `qty` options, rounded up for seller. */
export function fillPay(qty: bigint, priceNum: bigint, priceDen: bigint): bigint {
  if (qty <= 0n) throw new SeloError("INVALID_PARAMS", "Fill qty must be > 0");
  if (priceNum <= 0n || priceDen <= 0n) {
    throw new SeloError("INVALID_PARAMS", "Listing price fraction must be positive");
  }
  return ceilDiv(qty * priceNum, priceDen);
}

// --- Listing Plutus Data Encoders & Decoders ---

export function listingDatumToData(datum: ListingDatum): Data {
  return mConStr0([
    credentialToData(datum.owner),
    assetToData(datum.offer),
    assetToData(datum.ask),
    datum.priceNum,
    datum.priceDen,
    option(datum.prev, outRefToData),
  ]);
}

export function listingRedeemerFill(
  qty: bigint,
  contIx: number,
  vaultRefIx: number,
): Data {
  return mConStr0([qty, BigInt(contIx), BigInt(vaultRefIx)]);
}

export function listingRedeemerCancel(): Data {
  return mConStr1([]);
}

function decodeOutRefOption(v: PlutusJson | undefined): OutRef | null {
  const idx = constrIndex(v);
  if (idx === 1) return null;
  if (idx !== 0 || (v?.fields?.length ?? 0) !== 1) {
    throw new SeloError("INVALID_PARAMS", "Malformed Option<OutputReference>");
  }
  const inner = v!.fields![0];
  if (constrIndex(inner) !== 0 || (inner?.fields?.length ?? 0) !== 2) {
    throw new SeloError("INVALID_PARAMS", "Malformed OutputReference");
  }
  const txHash = inner!.fields![0]?.bytes;
  const outputIndex = inner!.fields![1]?.int;
  if (typeof txHash !== "string" || outputIndex === undefined) {
    throw new SeloError("INVALID_PARAMS", "Malformed OutputReference fields");
  }
  return { txHash, outputIndex: Number(outputIndex) };
}

export function decodeListingDatum(datumCbor: string): ListingDatum {
  const json = deserializeDatum<PlutusJson>(datumCbor);
  if (constrIndex(json) !== 0 || (json.fields?.length ?? 0) !== 6) {
    throw new SeloError("INVALID_PARAMS", "Malformed ListingDatum Plutus data");
  }
  const [ownerRaw, offerRaw, askRaw, pNumRaw, pDenRaw, prevRaw] = json.fields!;
  if (
    (typeof pNumRaw?.int !== "number" && typeof pNumRaw?.int !== "bigint") ||
    (typeof pDenRaw?.int !== "number" && typeof pDenRaw?.int !== "bigint")
  ) {
    throw new SeloError("INVALID_PARAMS", "Malformed ListingDatum price fields");
  }
  return {
    owner: decodeCredentialJson(ownerRaw),
    offer: decodeAssetJson(offerRaw),
    ask: decodeAssetJson(askRaw),
    priceNum: BigInt(pNumRaw.int),
    priceDen: BigInt(pDenRaw.int),
    prev: decodeOutRefOption(prevRaw),
  };
}

// --- Discovery & Authentication ---

function qtyOf(utxo: UTxO, unit: string): bigint {
  let sum = 0n;
  for (const a of utxo.output.amount) {
    if (a.unit === unit) sum += BigInt(a.quantity);
  }
  return sum;
}

/**
 * Authenticate a candidate P1 resale listing UTxO before displaying or filling:
 * - locked at `listingScriptHash` enterprise address, no `scriptRef`
 * - inline `ListingDatum` decodes cleanly
 * - offered asset is a canonical `0x01 || seriesHash` option under `vaultPolicyId`
 * - ask asset is ADA or in `allowedQuotes` (and never under `vaultPolicyId`)
 * - positive bounded price fraction and no foreign token dust (F4/F8/F9)
 */
export function parseAuthenticListing(
  utxo: UTxO,
  listingScriptHash: string,
  vaultPolicyId: string,
  allowedQuotes?: Asset[],
): ListingQuote | null {
  try {
    const addr = deserializeAddress(utxo.output.address);
    if (addr.scriptHash !== listingScriptHash) return null;
    if (utxo.output.scriptRef || !utxo.output.plutusData) return null;

    const datum = decodeListingDatum(utxo.output.plutusData);
    if (
      datum.priceNum <= 0n ||
      datum.priceNum > MAX_FRACTION_CAP ||
      datum.priceDen <= 0n ||
      datum.priceDen > MAX_FRACTION_CAP ||
      assetsEqual(datum.offer, datum.ask)
    ) {
      return null;
    }

    if (
      datum.offer.policyId !== vaultPolicyId ||
      datum.offer.assetNameHex.length !== 58 ||
      !datum.offer.assetNameHex.startsWith(OPTION_PREFIX)
    ) {
      return null;
    }

    if (datum.ask.policyId === vaultPolicyId) return null;
    if (
      allowedQuotes &&
      !isAda(datum.ask) &&
      !allowedQuotes.some((q) => assetsEqual(q, datum.ask))
    ) {
      return null;
    }

    const offerUnit = assetToUnit(datum.offer);
    const askUnit = assetToUnit(datum.ask);
    const allowed = new Set(["lovelace", offerUnit, askUnit]);
    for (const a of utxo.output.amount) {
      if (BigInt(a.quantity) !== 0n && !allowed.has(a.unit)) return null;
    }

    return {
      listing: {
        txHash: utxo.input.txHash,
        outputIndex: utxo.input.outputIndex,
      },
      address: utxo.output.address,
      datum,
      seriesHash: datum.offer.assetNameHex.slice(2),
      offeredQty: qtyOf(utxo, offerUnit),
      askBalance: qtyOf(utxo, askUnit),
      lovelaceBalance: qtyOf(utxo, "lovelace"),
    };
  } catch {
    return null;
  }
}

/** One-query discovery of authentic resale listings at the listing enterprise address. */
export async function discoverListings(
  fetcher: IFetcher,
  listingScript: AppliedListingScript,
): Promise<Array<{ utxo: UTxO; quote: ListingQuote }>> {
  const utxos = await fetcher.fetchAddressUTxOs(listingScript.address);
  const results: Array<{ utxo: UTxO; quote: ListingQuote }> = [];
  for (const utxo of utxos) {
    const quote = parseAuthenticListing(
      utxo,
      listingScript.scriptHash,
      listingScript.params.vaultPolicy,
      listingScript.params.allowedQuotes,
    );
    if (quote) results.push({ utxo, quote });
  }
  return results;
}

// --- Composable Mesh TxBuilder Parts Builders (browser-safe) ---

export function listParts(p: {
  listingScript: AppliedListingScript;
  owner: Credential;
  offer: Asset;
  ask: Asset;
  priceNum: bigint;
  priceDen: bigint;
  qty: bigint;
  supportLovelace?: bigint;
}): {
  parts: PartEntry[];
  datum: ListingDatum;
  listingValue: Record<string, bigint>;
} {
  if (p.qty <= 0n) throw new SeloError("INVALID_PARAMS", "Listing qty must be > 0");
  if (
    p.priceNum <= 0n ||
    p.priceNum > MAX_FRACTION_CAP ||
    p.priceDen <= 0n ||
    p.priceDen > MAX_FRACTION_CAP
  ) {
    throw new SeloError("INVALID_PARAMS", "Listing price fraction out of bounds");
  }
  if (assetsEqual(p.offer, p.ask)) {
    throw new SeloError("INVALID_PARAMS", "Listing offer and ask assets must differ");
  }
  if (
    p.offer.policyId !== p.listingScript.params.vaultPolicy ||
    p.offer.assetNameHex.length !== 58 ||
    !p.offer.assetNameHex.startsWith(OPTION_PREFIX)
  ) {
    throw new SeloError(
      "INVALID_PARAMS",
      "Listing offer must be a canonical Selo option token under vaultPolicy",
    );
  }
  if (
    !isAda(p.ask) &&
    !p.listingScript.params.allowedQuotes.some((q) => assetsEqual(q, p.ask))
  ) {
    throw new SeloError(
      "INVALID_PARAMS",
      "Listing ask asset is not permitted on this deployment",
    );
  }

  const datum: ListingDatum = {
    owner: p.owner,
    offer: p.offer,
    ask: p.ask,
    priceNum: p.priceNum,
    priceDen: p.priceDen,
    prev: null,
  };
  const listingValue: Record<string, bigint> = {
    lovelace: p.supportLovelace ?? DEFAULT_LISTING_SUPPORT_ADA,
    [assetToUnit(p.offer)]: p.qty,
  };

  return {
    parts: [
      output({
        label: LISTING_LABEL,
        address: p.listingScript.address,
        value: listingValue,
        datum: { type: "inline", data: listingDatumToData(datum) },
      }),
    ],
    datum,
    listingValue,
  };
}

export function fillParts(p: {
  listingScript: AppliedListingScript;
  listingRefUtxo?: UTxO;
  listingUtxo: UTxO;
  datum: ListingDatum;
  vaultRefUtxo: UTxO;
  vaultDatum: VaultDatum;
  qty: bigint;
  recipientAddress: string;
  validUntilMs: number;
  recipientSupportLovelace?: bigint;
}): {
  parts: PartEntry[];
  nextDatum: ListingDatum;
  payAmount: bigint;
  continuationValue: Record<string, bigint>;
} {
  const offerUnit = assetToUnit(p.datum.offer);
  const askUnit = assetToUnit(p.datum.ask);
  const inOffer = qtyOf(p.listingUtxo, offerUnit);
  if (p.qty <= 0n || p.qty > inOffer) {
    throw new SeloError(
      "INVALID_PARAMS",
      `Fill qty (${p.qty}) must be within 1..${inOffer}`,
    );
  }
  const sh = seriesHash(p.vaultDatum.terms);
  if (p.datum.offer.assetNameHex !== optionTokenName(sh)) {
    throw new SeloError(
      "INVALID_PARAMS",
      "Referenced vault series does not match the listed option token",
    );
  }
  if (p.vaultDatum.open <= 0n) {
    throw new SeloError(
      "INVALID_PARAMS",
      "Referenced vault must have open > 0 issued lots to authenticate resale",
    );
  }

  const payAmount = fillPay(p.qty, p.datum.priceNum, p.datum.priceDen);
  const nextDatum: ListingDatum = {
    ...p.datum,
    prev: {
      txHash: p.listingUtxo.input.txHash,
      outputIndex: p.listingUtxo.input.outputIndex,
    },
  };

  const bal = new Map<string, bigint>();
  for (const a of p.listingUtxo.output.amount) {
    bal.set(a.unit, (bal.get(a.unit) ?? 0n) + BigInt(a.quantity));
  }
  const nextOffer = (bal.get(offerUnit) ?? 0n) - p.qty;
  if (nextOffer === 0n) bal.delete(offerUnit);
  else bal.set(offerUnit, nextOffer);
  bal.set(askUnit, (bal.get(askUnit) ?? 0n) + payAmount);

  const continuationValue: Record<string, bigint> = {};
  for (const [k, v] of bal.entries()) {
    if (v > 0n) continuationValue[k] = v;
  }

  const script = p.listingRefUtxo
    ? { reference: p.listingRefUtxo }
    : p.listingScript.script;

  const parts: PartEntry[] = [
    referenceInput({ utxo: p.vaultRefUtxo, label: VAULT_REF_LABEL }),
    spend.plutus({
      utxo: p.listingUtxo,
      script,
      redeemer: {
        data: (tx) =>
          listingRedeemerFill(
            p.qty,
            tx.output(LISTING_LABEL),
            tx.referenceInput(p.vaultRefUtxo.input),
          ),
      },
      label: "listing_in",
    }),
    output({
      label: LISTING_LABEL,
      address: p.listingUtxo.output.address,
      value: continuationValue,
      datum: { type: "inline", data: listingDatumToData(nextDatum) },
    }),
    output({
      label: FILL_RECIPIENT_LABEL,
      address: p.recipientAddress,
      value: {
        lovelace: p.recipientSupportLovelace ?? DEFAULT_LISTING_SUPPORT_ADA,
        [offerUnit]: p.qty,
      },
    }),
    validity({ until: p.validUntilMs }),
  ];

  return { parts, nextDatum, payAmount, continuationValue };
}

export function cancelListingParts(p: {
  listingScript: AppliedListingScript;
  listingRefUtxo?: UTxO;
  listingUtxo: UTxO;
  datum: ListingDatum;
  ownerAuthorizer?: ScriptAuthorizer;
}): { parts: PartEntry[] } {
  const script = p.listingRefUtxo
    ? { reference: p.listingRefUtxo }
    : p.listingScript.script;
  return {
    parts: [
      ...authorizationParts(p.datum.owner, p.ownerAuthorizer),
      spend.plutus({
        utxo: p.listingUtxo,
        script,
        redeemer: { data: listingRedeemerCancel() },
        label: "listing_in",
      }),
    ],
  };
}
