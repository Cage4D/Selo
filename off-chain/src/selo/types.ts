import type { Credential } from "@contracts-library/meshjs";

export type { Credential };

/** Token quantities and prices in indivisible base units (never JS Number). */
export type BaseUnits = bigint;

/** Canonical Cardano asset identifier. Empty strings denote ADA (lovelace). */
export type Asset = {
  policyId: string;
  assetNameHex: string;
};

export const ADA_ASSET: Asset = { policyId: "", assetNameHex: "" };

export const MAX_DURATION_CAP_MS = 31_536_000_000n;
export const MAX_LOTS_CAP = 1_000_000_000_000n;
export const MAX_LOT_SIZE_CAP = 1_000_000_000_000_000n;
export const MAX_FRACTION_CAP = 1_000_000_000_000_000n;
export const NO_FEE_IX = -1;

export const DEFAULT_MAX_OFFER_WINDOW_MS = 86_400_000n; // 24 hours
export const PREPROD_MIN_GRANT_BUFFER_MS = 600_000n; // 10 minutes
export const DEVNET_MIN_GRANT_BUFFER_MS = 10_000n; // 10 seconds (accelerated)

export type OutRef = {
  txHash: string;
  outputIndex: number;
};

/** The five canonical terms identifying a fungible option series. */
export type SeriesTerms = {
  collateral: Asset;
  strike: Asset;
  /** Collateral base units per option token (> 0). */
  lot: BaseUnits;
  /** Strike base units per collateral base unit (lowest terms, > 0). */
  strikeNum: BaseUnits;
  strikeDen: BaseUnits;
  /** POSIX milliseconds, aligned to a whole second (slot boundary). */
  expiryMs: bigint;
};

export type VaultDatum = {
  terms: SeriesTerms;
  writer: Credential;
  vaultId: string;
  open: bigint;
  offered: bigint;
  premiumAsset: Asset;
  premiumNum: bigint;
  premiumDen: bigint;
  offerUntilMs: bigint;
  deposit: bigint;
};

/** Protocol-wide parameters stored in ContractsLibrary typed Settings. */
export type SeloParams = {
  paused: boolean;
  feeBps: bigint;
  feeAddress: string;
  minDurationMs: bigint;
  maxDurationMs: bigint;
  minDepositLovelace: bigint;
};

/** Applied parameters for the Selo multipurpose vault validator. */
export type VaultScriptParams = {
  settingsPolicy: string;
  settingsTokenName: string;
  /** Pinned ContractsLibrary linear_vesting script hash, or null to disable WriteGrant. */
  vestingHash: string | null;
  maxOfferWindowMs: bigint;
  minGrantBufferMs: bigint;
};

export type ListingDatum = {
  owner: Credential;
  offer: Asset;
  ask: Asset;
  priceNum: bigint;
  priceDen: bigint;
  prev: OutRef | null;
};

export type ListingQuote = {
  listing: OutRef;
  address: string;
  datum: ListingDatum;
  seriesHash: string;
  offeredQty: bigint;
  askBalance: bigint;
  lovelaceBalance: bigint;
};

export type ListingScriptParams = {
  vaultPolicy: string;
  allowedQuotes: Asset[];
};

export type SeriesActivity = {
  seriesHash: string;
  optionUnit: string;
  totalMinted: bigint;
  totalBurned: bigint;
  circulatingSupply: bigint;
  mintEvents: number;
  burnEvents: number;
};

export type GrantSchedule = {
  startTimeMs: bigint;
  endTimeMs: bigint;
  recoveryTimeMs: bigint;
};

export type Quote = {
  vault: OutRef;
  address: string;
  series: SeriesTerms;
  seriesHash: string;
  beaconTokenName: string;
  optionTokenName: string;
  datum: VaultDatum;
  offered: bigint;
  open: bigint;
  premiumAsset: Asset;
  premiumNum: bigint;
  premiumDen: bigint;
  offerUntilMs: bigint;
  collateralBalance: bigint;
  strikeBalance: bigint;
  lovelaceBalance: bigint;
};

export type SeriesSummary = {
  seriesHash: string;
  terms: SeriesTerms;
  beaconTokenName: string;
  optionTokenName: string;
  optionUnit: string;
  lotsForSale: bigint;
  issuedBacking: bigint;
  vaultCount: number;
  liveOffers: Quote[];
};

export type IntentOutput = {
  label: string;
  address: string;
  value: Record<string, bigint>;
};

export type IntentMint = {
  unit: string;
  quantity: bigint;
};

export type TxIntent = {
  action:
    | "write"
    | "write_grant"
    | "buy"
    | "exercise"
    | "close"
    | "collect"
    | "amend"
    | "reclaim"
    | "burn"
    | "faucet"
    | "deploy_ref"
    | "list"
    | "fill"
    | "cancel_listing"
    | "register_script_writer";
  network: "preprod" | "devnet" | "preview" | "mainnet";
  inputs: OutRef[];
  validityStartSlot?: number;
  validityEndSlot?: number;
  validityStartMs?: bigint;
  validityEndMs?: bigint;
  outputs: IntentOutput[];
  mint: IntentMint[];
  fee: bigint;
  feeAsset: Asset;
  supportAda: bigint;
  warnings: string[];
};

export type TxStatus =
  | "draft"
  | "awaiting_signature"
  | "submitted"
  | "pending"
  | "confirmed"
  | "rolled_back"
  | "rejected"
  | "unknown";

export type SeloErrorCode =
  | "WRONG_NETWORK"
  | "STALE_INPUT"
  | "QUOTE_EXPIRED"
  | "SERIES_EXPIRED"
  | "SETTINGS_UNAVAILABLE"
  | "INSUFFICIENT_FUNDS"
  | "SIGNATURE_REJECTED"
  | "PROVIDER_UNAVAILABLE"
  | "SUBMISSION_UNKNOWN"
  | "INVALID_PARAMS";

export class SeloError extends Error {
  readonly code: SeloErrorCode;
  readonly raw?: unknown;

  constructor(code: SeloErrorCode, message: string, raw?: unknown) {
    super(message);
    this.name = "SeloError";
    this.code = code;
    this.raw = raw;
  }
}

export type DeploymentManifest = {
  network: "preprod" | "devnet" | "preview";
  settings: {
    seedUtxo: OutRef;
    authKeyHash: string;
    applyDelay: number;
    policyId: string;
    tokenName: string;
    address: string;
  };
  vault: {
    policyId: string;
    enterpriseAddress: string;
    params: {
      vestingHash: string | null;
      maxOfferWindowMs: string;
      minGrantBufferMs: string;
    };
    refUtxo?: OutRef;
  };
  listing?: {
    scriptHash: string;
    address: string;
    allowedQuotes: Asset[];
    refUtxo?: OutRef;
  };
  faucet: {
    policyId: string;
    tusdmTokenName: string;
    tprojTokenName: string;
    tusdmUnit: string;
    tprojUnit: string;
    refUtxo?: OutRef;
  };
  feeAddress: string;
  standing: Array<{
    label: string;
    seriesHash: string;
    optionUnit: string;
    beaconUnit: string;
    terms: Record<string, unknown>;
    vaultAddresses: string[];
  }>;
  evidence: Record<string, string>;
};

/** Serialize a value containing bigints into a JSON-safe DTO (decimal strings). */
export function toJsonDto<T>(value: T): unknown {
  return JSON.parse(
    JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
  );
}
