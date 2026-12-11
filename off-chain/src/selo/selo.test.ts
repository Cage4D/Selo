import { serializeData, type UTxO } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  ADA_ASSET,
  applyVaultScript,
  beaconTokenName,
  decodeVaultDatum,
  DEFAULT_MAX_OFFER_WINDOW_MS,
  getFaucetScript,
  hasBundledBlueprint,
  optionTokenName,
  parseAuthenticVault,
  pinnedVestingHash,
  PREPROD_MIN_GRANT_BUFFER_MS,
  premiumDue,
  protocolFee,
  reduceFraction,
  seriesHash,
  strikeDue,
  validateSeloParams,
  validateTerms,
  vaultDatumToData,
  vaultIdFromSeed,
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
  });
});
