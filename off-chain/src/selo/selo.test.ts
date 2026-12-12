import { type IFetcher, serializeData, type UTxO } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  ADA_ASSET,
  amendParts,
  applyListingScript,
  applyVaultScript,
  applyWriterAuthScript,
  beaconTokenName,
  bestAsksByCurrency,
  comparePremiumPerLot,
  decodeListingDatum,
  decodeVaultDatum,
  DEFAULT_MAX_OFFER_WINDOW_MS,
  faucetParts,
  fillPay,
  getFaucetScript,
  getSeriesActivity,
  getTxStatus,
  hasBundledBlueprint,
  listingDatumToData,
  MAX_DURATION_CAP_MS,
  optionTokenName,
  parseAuthenticListing,
  parseAuthenticVault,
  pinnedVestingHash,
  PREPROD_MIN_GRANT_BUFFER_MS,
  premiumDue,
  protocolFee,
  reduceFraction,
  seriesHash,
  strikeDue,
  summarizeSeries,
  validateSeloParams,
  validateTerms,
  vaultDatumToData,
  vaultIdFromSeed,
  voluntaryBurnParts,
  writeGrantParts,
  type ListingDatum,
  type Quote,
  type SeriesTerms,
  type VaultDatum,
} from "../index.js";

const TUSDM_ASSET = {
  policyId: "aa".repeat(28),
  assetNameHex: "745553444d",
};

const PARITY_TERMS: SeriesTerms = {
  collateral: ADA_ASSET,
  strike: TUSDM_ASSET,
  lot: 1_000_000n,
  strikeNum: 1n,
  strikeDen: 5n,
  expiryMs: 1_800_000_000_000n,
};

describe("Selo cross-language parity & math", () => {
  it("matches Aiken token_name_from_ref fixture byte-for-byte", () => {
    const id = vaultIdFromSeed({
      txHash: "00".repeat(32),
      outputIndex: 0,
    });
    expect(id).toBe(
      "a2e5e227858e84f1a8f9b0c1246e6cbc9336d707d43ba43d0e1cb7c51c45f4c9",
    );
  });

  it("matches Aiken series_hash fixture byte-for-byte", () => {
    const hash = seriesHash(PARITY_TERMS);
    expect(hash).toBe(
      "1b9e4ab8c2193a0c22cbc95e25e58071c1b5f63af0a33503a59c3b5d",
    );
    expect(beaconTokenName(hash)).toBe("00" + hash);
    expect(optionTokenName(hash)).toBe("01" + hash);
  });

  it("rounds strike, premium, and protocol fees up in favor of writer/protocol", () => {
    expect(strikeDue(1n, 1_000_000n, 1n, 3n)).toBe(333_334n);
    expect(strikeDue(3n, 1_000_000n, 1n, 3n)).toBe(1_000_000n);
    expect(premiumDue(1n, 1n, 3n)).toBe(1n);
    expect(protocolFee(100n, 1_000_000n, 5n)).toBe(50_000n);
    expect(protocolFee(100n, 1_000_000n, 0n)).toBe(0n);
    // Clamped at 100 bps (1%)
    expect(protocolFee(100n, 1_000_000n, 500n)).toBe(1_000_000n);
    expect(reduceFraction(2n, 10n)).toEqual({ num: 1n, den: 5n });
  });

  it("round-trips VaultDatum through Plutus CBOR", () => {
    const datum: VaultDatum = {
      terms: PARITY_TERMS,
      writer: { kind: "key", hash: "01".repeat(28) },
      vaultId: "99".repeat(32),
      open: 15n,
      offered: 85n,
      premiumAsset: ADA_ASSET,
      premiumNum: 25_000n,
      premiumDen: 1n,
      offerUntilMs: 1_799_000_000_000n,
      deposit: 2_000_000n,
    };
    const cbor = serializeData(vaultDatumToData(datum), "Mesh");
    expect(decodeVaultDatum(cbor)).toEqual(datum);
  });

  it("rejects invalid terms and W10 settings ranges", () => {
    expect(() =>
      validateTerms({ ...PARITY_TERMS, strike: ADA_ASSET }),
    ).toThrow(/differ/);
    expect(() =>
      validateTerms({ ...PARITY_TERMS, strikeNum: 2n, strikeDen: 10n }),
    ).toThrow(/lowest terms/);
    expect(() =>
      validateTerms({ ...PARITY_TERMS, expiryMs: 1_800_000_000_500n }),
    ).toThrow(/whole-second/);
    expect(() =>
      validateSeloParams({
        paused: false,
        feeBps: -1n,
        feeAddress: "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t",
        minDurationMs: 1000n,
        maxDurationMs: 2000n,
        minDepositLovelace: 2_000_000n,
      }),
    ).toThrow(/feeBps/);
  });
});

describe("Selo blueprint derivation & discovery authentication", () => {
  const bundled = hasBundledBlueprint();

  it.runIf(bundled)("derives vault & faucet scripts and staked script addresses", () => {
    const applied = applyVaultScript(
      {
        settingsPolicy: "11".repeat(28),
        settingsTokenName: "73657474696e6773",
        vestingHash: pinnedVestingHash(),
        maxOfferWindowMs: DEFAULT_MAX_OFFER_WINDOW_MS,
        minGrantBufferMs: PREPROD_MIN_GRANT_BUFFER_MS,
      },
      0,
    );
    expect(applied.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(applied.enterpriseAddress.startsWith("addr_test1w")).toBe(true);
    const staked = applied.addressWithStake("02".repeat(28), 0);
    expect(staked.startsWith("addr_test1z")).toBe(true);

    const faucet = getFaucetScript();
    expect(faucet.policyId).toMatch(/^[0-9a-f]{56}$/);
  });

  it.runIf(bundled)("authenticates genuine vaults and rejects counterfeit/underfunded ones", () => {
    const applied = applyVaultScript(
      {
        settingsPolicy: "11".repeat(28),
        settingsTokenName: "73657474696e6773",
        vestingHash: pinnedVestingHash(),
        maxOfferWindowMs: DEFAULT_MAX_OFFER_WINDOW_MS,
        minGrantBufferMs: PREPROD_MIN_GRANT_BUFFER_MS,
      },
      0,
    );
    const sh = seriesHash(PARITY_TERMS);
    const beaconUnit = applied.policyId + beaconTokenName(sh);
    const datum: VaultDatum = {
      terms: PARITY_TERMS,
      writer: { kind: "key", hash: "01".repeat(28) },
      vaultId: "99".repeat(32),
      open: 10n,
      offered: 90n,
      premiumAsset: ADA_ASSET,
      premiumNum: 20_000n,
      premiumDen: 1n,
      offerUntilMs: 1_799_000_000_000n,
      deposit: 2_000_000n,
    };
    const plutusData = serializeData(vaultDatumToData(datum), "Mesh");
    const validUtxo: UTxO = {
      input: { txHash: "ab".repeat(32), outputIndex: 0 },
      output: {
        address: applied.addressWithStake("02".repeat(28), 0),
        amount: [
          { unit: "lovelace", quantity: "102000000" },
          { unit: beaconUnit, quantity: "1" },
        ],
        plutusData,
      },
    };
    const parsed = parseAuthenticVault(validUtxo, applied.policyId);
    expect(parsed).not.toBeNull();
    expect(parsed?.open).toBe(10n);
    expect(parsed?.offered).toBe(90n);

    // Reject missing beacon
    const noBeacon: UTxO = {
      ...validUtxo,
      output: { ...validUtxo.output, amount: [{ unit: "lovelace", quantity: "102000000" }] },
    };
    expect(parseAuthenticVault(noBeacon, applied.policyId)).toBeNull();

    // Reject underfunded ADA floor
    const underfunded: UTxO = {
      ...validUtxo,
      output: {
        ...validUtxo.output,
        amount: [
          { unit: "lovelace", quantity: "101999999" },
          { unit: beaconUnit, quantity: "1" },
        ],
      },
    };
    expect(parseAuthenticVault(underfunded, applied.policyId)).toBeNull();

    // Reject foreign junk token (I9)
    const withJunk: UTxO = {
      ...validUtxo,
      output: {
        ...validUtxo.output,
        amount: [
          ...validUtxo.output.amount,
          { unit: "ff".repeat(28) + "4a554e4b", quantity: "1" },
        ],
      },
    };
    expect(parseAuthenticVault(withJunk, applied.policyId)).toBeNull();

    // Reject vault carrying a reference script (W4/S3)
    const withScriptRef: UTxO = {
      ...validUtxo,
      output: { ...validUtxo.output, scriptRef: "deadbeef" },
    };
    expect(parseAuthenticVault(withScriptRef, applied.policyId)).toBeNull();
  });

  it.runIf(bundled)("enforces builder input bounds, grant refusals, best-ask sorting and tx status", async () => {
    const applied = applyVaultScript(
      {
        settingsPolicy: "11".repeat(28),
        settingsTokenName: "73657474696e6773",
        vestingHash: pinnedVestingHash(),
        maxOfferWindowMs: DEFAULT_MAX_OFFER_WINDOW_MS,
        minGrantBufferMs: PREPROD_MIN_GRANT_BUFFER_MS,
      },
      0,
    );
    const faucet = getFaucetScript();

    // Invalid feeAddress & over-cap maxDuration rejected by validateSeloParams
    expect(() =>
      validateSeloParams({
        paused: false,
        feeBps: 5n,
        feeAddress: "not-a-bech32-address",
        minDurationMs: 1000n,
        maxDurationMs: 2000n,
        minDepositLovelace: 2_000_000n,
      }),
    ).toThrow(/feeAddress/);
    expect(() =>
      validateSeloParams({
        paused: false,
        feeBps: 5n,
        feeAddress: "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t",
        minDurationMs: 1000n,
        maxDurationMs: MAX_DURATION_CAP_MS + 1n,
        minDepositLovelace: 2_000_000n,
      }),
    ).toThrow(/immutable cap/);

    // Faucet cap & voluntary burn prefix guards
    expect(() =>
      faucetParts({ faucetScript: faucet, token: "tUSDM", amount: 1_000_000_001n }),
    ).toThrow(/Faucet amount/);
    expect(() =>
      faucetParts({ faucetScript: faucet, token: "tUSDM", amount: 0n }),
    ).toThrow(/Faucet amount/);
    expect(() =>
      voluntaryBurnParts({
        vaultScript: applied,
        optionTokenName: beaconTokenName(seriesHash(PARITY_TERMS)),
        lots: 1n,
      }),
    ).toThrow(/0x01/);

    // Grant disabled or buffer violated rejected before build
    const disabledVault = applyVaultScript(
      {
        settingsPolicy: "11".repeat(28),
        settingsTokenName: "73657474696e6773",
        vestingHash: null,
        maxOfferWindowMs: DEFAULT_MAX_OFFER_WINDOW_MS,
        minGrantBufferMs: PREPROD_MIN_GRANT_BUFFER_MS,
      },
      0,
    );
    const dummyUtxo: UTxO = {
      input: { txHash: "aa".repeat(32), outputIndex: 0 },
      output: { address: applied.enterpriseAddress, amount: [{ unit: "lovelace", quantity: "5000000" }] },
    };
    const validParams = {
      paused: false,
      feeBps: 5n,
      feeAddress: "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t",
      minDurationMs: 600_000n,
      maxDurationMs: MAX_DURATION_CAP_MS,
      minDepositLovelace: 2_500_000n,
    };
    expect(() =>
      writeGrantParts({
        vaultScript: disabledVault,
        settingsUtxo: dummyUtxo,
        settingsParams: validParams,
        seedUtxo: dummyUtxo,
        terms: PARITY_TERMS,
        lots: 5n,
        beneficiary: { kind: "key", hash: "02".repeat(28) },
        schedule: {
          startTimeMs: 1_799_000_000_000n,
          endTimeMs: 1_799_100_000_000n,
          recoveryTimeMs: 1_800_001_000_000n,
        },
        depositLovelace: 2_500_000n,
        writer: { kind: "key", hash: "01".repeat(28) },
        validFromMs: 1_798_900_000_000,
        validUntilMs: 1_798_960_000_000,
      }),
    ).toThrow(/disabled/);

    // Amend rejects over-window offer_until
    const sh = seriesHash(PARITY_TERMS);
    const datum: VaultDatum = {
      terms: PARITY_TERMS,
      writer: { kind: "key", hash: "01".repeat(28) },
      vaultId: "99".repeat(32),
      open: 0n,
      offered: 10n,
      premiumAsset: ADA_ASSET,
      premiumNum: 20_000n,
      premiumDen: 1n,
      offerUntilMs: 1_799_000_000_000n,
      deposit: 2_500_000n,
    };
    expect(() =>
      amendParts({
        vaultScript: applied,
        vaultUtxo: dummyUtxo,
        datum,
        offered: 10n,
        premiumNum: 20_000n,
        premiumDen: 1n,
        offerUntilMs: 1_799_900_000_000n,
        validFromMs: 1_799_000_000_000,
        validUntilMs: 1_799_060_000_000,
      }),
    ).toThrow(/maxOfferWindowMs/);

    // Best-ask sorting separates currencies and uses exact BigInt fractions
    const baseQuote: Quote = {
      vault: { txHash: "01".repeat(32), outputIndex: 0 },
      address: applied.enterpriseAddress,
      series: PARITY_TERMS,
      seriesHash: sh,
      beaconTokenName: beaconTokenName(sh),
      optionTokenName: optionTokenName(sh),
      datum,
      offered: 10n,
      open: 0n,
      premiumAsset: ADA_ASSET,
      premiumNum: 3n,
      premiumDen: 2n, // 1.5
      offerUntilMs: 1_799_500_000_000n,
      collateralBalance: 10_000_000n,
      strikeBalance: 0n,
      lovelaceBalance: 12_500_000n,
    };
    const cheaperAda: Quote = {
      ...baseQuote,
      vault: { txHash: "02".repeat(32), outputIndex: 0 },
      premiumNum: 4n,
      premiumDen: 3n, // 1.333...
    };
    const tusdmQuote: Quote = {
      ...baseQuote,
      vault: { txHash: "03".repeat(32), outputIndex: 0 },
      premiumAsset: TUSDM_ASSET,
      premiumNum: 100n,
      premiumDen: 1n,
    };
    expect(comparePremiumPerLot(cheaperAda, baseQuote)).toBe(-1);
    const best = bestAsksByCurrency([baseQuote, cheaperAda, tusdmQuote]);
    expect(best.get("lovelace")?.vault.txHash).toBe("02".repeat(32));
    expect(best.get(TUSDM_ASSET.policyId + TUSDM_ASSET.assetNameHex)?.vault.txHash).toBe(
      "03".repeat(32),
    );
    const summaries = summarizeSeries(
      [
        { utxo: dummyUtxo, quote: baseQuote },
        { utxo: dummyUtxo, quote: cheaperAda },
      ],
      applied.policyId,
      1_799_000_000_000n,
    );
    expect(summaries[0]?.liveOffers[0]?.vault.txHash).toBe("02".repeat(32));

    // getTxStatus distinguishes 404 (pending) from network errors (unknown)
    const mock404 = {
      fetchUTxOs: async () => {
        const err = new Error("Request failed with status code 404");
        (err as { status?: number }).status = 404;
        throw err;
      },
    } as unknown as IFetcher;
    const mock503 = {
      fetchUTxOs: async () => {
        throw new Error("ECONNREFUSED");
      },
    } as unknown as IFetcher;
    expect(await getTxStatus(mock404, "aa".repeat(32))).toBe("pending");
    expect(await getTxStatus(mock503, "aa".repeat(32))).toBe("unknown");
  });

  it.runIf(bundled)("derives P1 listing & writer_auth scripts, round-trips ListingDatum, and parses mint history", async () => {
    const appliedVault = applyVaultScript(
      {
        settingsPolicy: "11".repeat(28),
        settingsTokenName: "73657474696e6773",
        vestingHash: pinnedVestingHash(),
        maxOfferWindowMs: DEFAULT_MAX_OFFER_WINDOW_MS,
        minGrantBufferMs: PREPROD_MIN_GRANT_BUFFER_MS,
      },
      0,
    );
    const appliedListing = applyListingScript(
      { vaultPolicy: appliedVault.policyId, allowedQuotes: [TUSDM_ASSET] },
      0,
    );
    expect(appliedListing.scriptHash).toMatch(/^[0-9a-f]{56}$/);
    expect(appliedListing.address.startsWith("addr_test1w")).toBe(true);

    const writerAuth = applyWriterAuthScript(["01".repeat(28), "02".repeat(28)], 2);
    expect(writerAuth.scriptHash).toMatch(/^[0-9a-f]{56}$/);
    expect(() => applyWriterAuthScript(["01".repeat(28)], 2)).toThrow(/threshold/);

    const sh = seriesHash(PARITY_TERMS);
    const offerAsset = {
      policyId: appliedVault.policyId,
      assetNameHex: optionTokenName(sh),
    };
    const listingDatum: ListingDatum = {
      owner: { kind: "key", hash: "01".repeat(28) },
      offer: offerAsset,
      ask: TUSDM_ASSET,
      priceNum: 10n,
      priceDen: 3n,
      prev: { txHash: "ab".repeat(32), outputIndex: 1 },
    };
    const cbor = serializeData(listingDatumToData(listingDatum), "Mesh");
    expect(decodeListingDatum(cbor)).toEqual(listingDatum);
    expect(fillPay(5n, 10n, 3n)).toBe(17n);

    const validListingUtxo: UTxO = {
      input: { txHash: "cd".repeat(32), outputIndex: 0 },
      output: {
        address: appliedListing.address,
        amount: [
          { unit: "lovelace", quantity: "2000000" },
          { unit: appliedVault.policyId + optionTokenName(sh), quantity: "10" },
        ],
        plutusData: cbor,
      },
    };
    const parsed = parseAuthenticListing(
      validListingUtxo,
      appliedListing.scriptHash,
      appliedVault.policyId,
      [TUSDM_ASSET],
    );
    expect(parsed?.offeredQty).toBe(10n);
    expect(parsed?.seriesHash).toBe(sh);

    // Reject foreign dust token in listing (F4)
    const dirtyListing: UTxO = {
      ...validListingUtxo,
      output: {
        ...validListingUtxo.output,
        amount: [
          ...validListingUtxo.output.amount,
          { unit: "ff".repeat(28) + "4a554e4b", quantity: "1" },
        ],
      },
    };
    expect(
      parseAuthenticListing(
        dirtyListing,
        appliedListing.scriptHash,
        appliedVault.policyId,
        [TUSDM_ASSET],
      ),
    ).toBeNull();

    // Mint-history activity aggregation (P1 #5)
    const mockHistoryFetcher = {
      get: async () => [
        { amount: "50", action: "minted" },
        { amount: "20", action: "minted" },
        { amount: "-15", action: "burned" },
      ],
    } as unknown as IFetcher;
    const activity = await getSeriesActivity(mockHistoryFetcher, appliedVault.policyId, sh);
    expect(activity?.totalMinted).toBe(70n);
    expect(activity?.totalBurned).toBe(15n);
    expect(activity?.circulatingSupply).toBe(55n);
    expect(activity?.mintEvents).toBe(2);
    expect(activity?.burnEvents).toBe(1);
  });
});
