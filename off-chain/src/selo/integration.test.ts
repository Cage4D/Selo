import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  deserializeAddress,
  MeshWallet,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  ADA_ASSET,
  applyWriterAuthScript,
  chainTime,
  defaultDevnetSeloParams,
  DEVNET_MIN_GRANT_BUFFER_MS,
  DEFAULT_MAX_OFFER_WINDOW_MS,
  discoverListings,
  getGrants,
  getVault,
  hasBundledBlueprint,
  launchSettings,
  optionTokenName,
  pinnedVestingHash,
  ProtocolSettings,
  registerWithdrawalScript,
  SeloClient,
  seriesHash,
  type SeriesTerms,
  unitToAsset,
  vestingClaimParts,
} from "../index.js";
import { resolveNetwork, topupOnDevnet, waitForTx, waitUntil } from "../node.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet =
  (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("Selo P0 Devnet Integration", () => {
    it("requires bundled blueprint when devnet is live", () => {
      throw new Error("Devnet is live but blueprint is missing. Run `just build`.");
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function signSubmitWait(
  provider: YaciProvider,
  built: BuiltTx,
  address?: string,
): Promise<string> {
  await built.sign();
  try {
    await built.submit();
  } catch (err) {
    const cause = (err as { cause?: unknown })?.cause;
    throw new Error(
      `${err instanceof Error ? err.message : String(err)} | cause=${JSON.stringify(cause, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`,
    );
  }
  await waitForTx(provider, built.txHash, address);
  return built.txHash;
}

async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 60,
  ms = 1000,
): Promise<T> {
  for (let i = 0; i < tries; i++) {
    const val = await fn();
    if (ok(val)) return val;
    await wait(ms);
  }
  throw new Error("Timed out waiting for devnet state");
}

async function createFundedWallet(
  provider: YaciProvider,
  topups: string[],
): Promise<{ wallet: MeshWallet; address: string; pubKeyHash: string; stakeHash?: string }> {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  for (const ada of topups) {
    await topupOnDevnet(provider, address, ada);
  }
  await poll(
    () => provider.fetchAddressUTxOs(address),
    (u) => u.length >= topups.length,
  );
  const d = deserializeAddress(address);
  return {
    wallet,
    address,
    pubKeyHash: d.pubKeyHash,
    stakeHash: d.stakeCredentialHash || undefined,
  };
}

async function findVaultInTx(
  provider: YaciProvider,
  txHash: string,
  policyId: string,
): Promise<UTxO> {
  const utxos = await provider.fetchUTxOs(txHash);
  for (const u of utxos) {
    const parsed = await getVault(provider, u.input, policyId);
    if (parsed) return parsed.utxo;
  }
  throw new Error(`No authentic vault UTxO found in tx ${txHash}`);
}

(canRun ? describe : describe.skip)("Selo P0 Devnet Integration (Yaci DevKit)", () => {
  it(
    "runs full Call, Put, Cross-Writer, Quote-Expiry, Grant, Paused, Invalid & Closed Settings lifecycles",
    async () => {
      const provider = new YaciProvider(indexerUrl, adminUrl);

      const admin = await createFundedWallet(provider, ["10", "5000", "5000"]);
      const writerA = await createFundedWallet(provider, ["10", "5000", "5000"]);
      const writerB = await createFundedWallet(provider, ["10", "5000", "5000"]);
      const buyer = await createFundedWallet(provider, ["10", "5000", "5000"]);

      const network = await resolveNetwork(
        {
          network: "preprod",
          networkId: 0,
          provider: { kind: "yaci", url: indexerUrl, adminUrl },
          mnemonic: [],
        },
        provider,
      );

      // 1. Launch Settings (applyDelay = 0 for fast devnet governance tests).
      const initialParams = defaultDevnetSeloParams(admin.address);
      const launch = await launchSettings({
        provider,
        wallet: admin.wallet,
        network,
        applyDelay: 0,
        params: initialParams,
      });
      await signSubmitWait(provider, launch.built, admin.address);
      const settings = new ProtocolSettings({
        provider,
        wallet: admin.wallet,
        network,
        deployment: launch.deployment,
      });
      expect((await settings.read()).current.paused).toBe(false);

      const vaultParams = {
        settingsPolicy: settings.ref.policyId,
        settingsTokenName: settings.ref.tokenName,
        vestingHash: pinnedVestingHash(),
        maxOfferWindowMs: DEFAULT_MAX_OFFER_WINDOW_MS,
        minGrantBufferMs: DEVNET_MIN_GRANT_BUFFER_MS,
      };

      // 2. Deploy Vault & Faucet reference scripts (Spike S5: mint+spend by ref!).
      const adminClient = new SeloClient({
        provider,
        network,
        wallet: admin.wallet,
        settings: settings.ref,
        vaultParams,
      });
      const vRefBuilt = await adminClient.buildDeployRefScript("vault", admin.address);
      const vRefTx = await signSubmitWait(provider, vRefBuilt.built, admin.address);
      const vaultRefUtxo = (await provider.fetchUTxOs(vRefTx)).find(
        (u) => u.output.scriptRef,
      );
      expect(vaultRefUtxo).toBeDefined();

      const fRefBuilt = await adminClient.buildDeployRefScript("faucet", admin.address);
      const fRefTx = await signSubmitWait(provider, fRefBuilt.built, admin.address);
      const faucetRefUtxo = (await provider.fetchUTxOs(fRefTx)).find(
        (u) => u.output.scriptRef,
      );
      expect(faucetRefUtxo).toBeDefined();

      const makeClient = (
        wallet: MeshWallet,
        withSettings = true,
        listingAllowedQuotes?: typeof tusdm[],
        listingRefUtxo?: UTxO,
      ) =>
        new SeloClient({
          provider,
          network,
          wallet,
          settings: withSettings ? settings.ref : undefined,
          vaultParams,
          vaultRefUtxo,
          faucetRefUtxo,
          listingAllowedQuotes,
          listingRefUtxo,
        });

      const clientA = makeClient(writerA.wallet);
      const clientB = makeClient(writerB.wallet);
      const clientBuyer = makeClient(buyer.wallet);

      // Mint test stablecoin tUSDM and project token tPROJ via faucet.
      await signSubmitWait(
        provider,
        (await clientBuyer.buildFaucet({ token: "tUSDM", amount: 500_000_000n })).built,
        buyer.address,
      );
      await signSubmitWait(
        provider,
        (await clientA.buildFaucet({ token: "tUSDM", amount: 500_000_000n })).built,
        writerA.address,
      );
      await signSubmitWait(
        provider,
        (await clientA.buildFaucet({ token: "tPROJ", amount: 500_000_000n })).built,
        writerA.address,
      );

      const tusdm = unitToAsset(clientA.faucetScript.tusdmUnit);
      const tproj = unitToAsset(clientA.faucetScript.tprojUnit);
      const policyId = clientA.vaultScript.policyId;

      // =========================================================================
      // Scenario 1: Call lifecycle (Write -> Buy -> Exercise -> Collect -> Amend
      //             -> Buy at new price -> Close -> Amend(0) -> Reclaim)
      // Also proves Spike S3 (staked script vault) & Spike S5 (ref script)!
      // =========================================================================
      const now1 = clientA.alignSlotStart(await chainTime(provider));
      const callTerms: SeriesTerms = {
        collateral: ADA_ASSET,
        strike: tusdm,
        lot: 1_000_000n,
        strikeNum: 1n,
        strikeDen: 5n,
        expiryMs: BigInt(clientA.alignSlotStart(now1 + 3_600_000)),
      };
      const callWrite = await clientA.buildWrite({
        terms: callTerms,
        lots: 100n,
        premiumAsset: ADA_ASSET,
        premiumNum: 20_000n,
        premiumDen: 1n,
        offerUntilMs: BigInt(clientA.alignSlotStart(now1 + 1_800_000)),
      });
      const callWriteTx = await signSubmitWait(provider, callWrite.built, writerA.address);
      let callVault = await findVaultInTx(provider, callWriteTx, policyId);
      // Spike S3: confirm vault sits at staked script address matching writerA!
      if (writerA.stakeHash) {
        expect(deserializeAddress(callVault.output.address).stakeCredentialHash).toBe(
          writerA.stakeHash,
        );
      }

      // Buy 30 calls
      const callBuy1 = await clientBuyer.buildBuy({ vaultUtxo: callVault, lots: 30n });
      const callBuy1Tx = await signSubmitWait(provider, callBuy1.built, buyer.address);
      callVault = await findVaultInTx(provider, callBuy1Tx, policyId);

      // Exercise 10 calls (pay 2 tUSDM, receive 10 ADA)
      const callEx = await clientBuyer.buildExercise({ vaultUtxo: callVault, lots: 10n });
      const callExTx = await signSubmitWait(provider, callEx.built, buyer.address);
      callVault = await findVaultInTx(provider, callExTx, policyId);

      // Collect strike + premium proceeds
      const callCollect = await clientA.buildCollect({ vaultUtxo: callVault });
      const callCollectTx = await signSubmitWait(provider, callCollect.built, writerA.address);
      callVault = await findVaultInTx(provider, callCollectTx, policyId);

      // Amend: reduce offered from 70 -> 40, raise premium to 30_000 lovelace
      const nowAmend = clientA.alignSlotStart(await chainTime(provider));
      const callAmend = await clientA.buildAmend({
        vaultUtxo: callVault,
        offered: 40n,
        premiumNum: 30_000n,
        premiumDen: 1n,
        offerUntilMs: BigInt(clientA.alignSlotStart(nowAmend + 1_800_000)),
      });
      const callAmendTx = await signSubmitWait(provider, callAmend.built, writerA.address);
      callVault = await findVaultInTx(provider, callAmendTx, policyId);

      // WriterA buys 20 options (from own vault to test Close!)
      const selfBuy = await clientA.buildBuy({ vaultUtxo: callVault, lots: 20n });
      const selfBuyTx = await signSubmitWait(provider, selfBuy.built, writerA.address);
      callVault = await findVaultInTx(provider, selfBuyTx, policyId);

      // Close 20 open lots by burning options
      const callClose = await clientA.buildClose({ vaultUtxo: callVault, lots: 20n });
      const callCloseTx = await signSubmitWait(provider, callClose.built, writerA.address);
      callVault = await findVaultInTx(provider, callCloseTx, policyId);

      // Withdraw remaining unsold 20 lots via Amend(0)
      const callWithdrawUnsold = await clientA.buildAmend({
        vaultUtxo: callVault,
        offered: 0n,
        premiumNum: 0n,
        premiumDen: 1n,
        offerUntilMs: 0n,
      });
      const callWithdrawTx = await signSubmitWait(
        provider,
        callWithdrawUnsold.built,
        writerA.address,
      );
      callVault = await findVaultInTx(provider, callWithdrawTx, policyId);

      // Buyer exercises remaining 20 open lots -> vault reaches open=0, offered=0
      const callEx2 = await clientBuyer.buildExercise({ vaultUtxo: callVault, lots: 20n });
      const callEx2Tx = await signSubmitWait(provider, callEx2.built, buyer.address);
      callVault = await findVaultInTx(provider, callEx2Tx, policyId);

      // Reclaim vault before expiry since open == 0
      const callReclaim = await clientA.buildReclaim({ vaultUtxo: callVault });
      await signSubmitWait(provider, callReclaim.built, writerA.address);

      // =========================================================================
      // Scenario 2: Put lifecycle (tUSDM collateral, ADA strike)
      // =========================================================================
      const now2 = clientA.alignSlotStart(await chainTime(provider));
      const putTerms: SeriesTerms = {
        collateral: tusdm,
        strike: ADA_ASSET,
        lot: 100_000n,
        strikeNum: 10n,
        strikeDen: 1n,
        expiryMs: BigInt(clientA.alignSlotStart(now2 + 3_600_000)),
      };
      const putWrite = await clientA.buildWrite({
        terms: putTerms,
        lots: 50n,
        premiumAsset: tusdm,
        premiumNum: 10_000n,
        premiumDen: 1n,
        offerUntilMs: BigInt(clientA.alignSlotStart(now2 + 1_800_000)),
      });
      let putVault = await findVaultInTx(
        provider,
        await signSubmitWait(provider, putWrite.built, writerA.address),
        policyId,
      );
      const putBuy = await clientBuyer.buildBuy({ vaultUtxo: putVault, lots: 50n });
      putVault = await findVaultInTx(
        provider,
        await signSubmitWait(provider, putBuy.built, buyer.address),
        policyId,
      );
      const putEx = await clientBuyer.buildExercise({ vaultUtxo: putVault, lots: 50n });
      putVault = await findVaultInTx(
        provider,
        await signSubmitWait(provider, putEx.built, buyer.address),
        policyId,
      );
      const putReclaim = await clientA.buildReclaim({ vaultUtxo: putVault });
      await signSubmitWait(provider, putReclaim.built, writerA.address);

      // =========================================================================
      // Scenario 3 & 4: Two writers, same series — Cross-writer assignment safety (I13)
      // =========================================================================
      const now3 = clientA.alignSlotStart(await chainTime(provider));
      const sharedTerms: SeriesTerms = {
        collateral: ADA_ASSET,
        strike: tusdm,
        lot: 1_000_000n,
        strikeNum: 1n,
        strikeDen: 5n,
        expiryMs: BigInt(clientA.alignSlotStart(now3 + 3_600_000)),
      };
      const vaultAWrite = await clientA.buildWrite({
        terms: sharedTerms,
        lots: 50n,
        premiumAsset: ADA_ASSET,
        premiumNum: 20_000n,
        premiumDen: 1n,
        offerUntilMs: BigInt(clientA.alignSlotStart(now3 + 1_800_000)),
      });
      let vaultA = await findVaultInTx(
        provider,
        await signSubmitWait(provider, vaultAWrite.built, writerA.address),
        policyId,
      );
      const vaultBWrite = await clientB.buildWrite({
        terms: sharedTerms,
        lots: 50n,
        premiumAsset: ADA_ASSET,
        premiumNum: 20_000n,
        premiumDen: 1n,
        offerUntilMs: BigInt(clientB.alignSlotStart(now3 + 1_800_000)),
      });
      let vaultB = await findVaultInTx(
        provider,
        await signSubmitWait(provider, vaultBWrite.built, writerB.address),
        policyId,
      );
      // Buyer buys 20 from B; A has open=0, offered=50
      const buyB = await clientBuyer.buildBuy({ vaultUtxo: vaultB, lots: 20n });
      vaultB = await findVaultInTx(
        provider,
        await signSubmitWait(provider, buyB.built, buyer.address),
        policyId,
      );
      // Exercise against unsold Vault A must fail
      await expect(
        clientBuyer.buildExercise({ vaultUtxo: vaultA, lots: 1n }),
      ).rejects.toThrow();
      // Now A sells 10 -> buyer can exercise 10 against A, not 11!
      const buyA = await clientBuyer.buildBuy({ vaultUtxo: vaultA, lots: 10n });
      vaultA = await findVaultInTx(
        provider,
        await signSubmitWait(provider, buyA.built, buyer.address),
        policyId,
      );
      await expect(
        clientBuyer.buildExercise({ vaultUtxo: vaultA, lots: 11n }),
      ).rejects.toThrow();
      const exA = await clientBuyer.buildExercise({ vaultUtxo: vaultA, lots: 10n });
      vaultA = await findVaultInTx(
        provider,
        await signSubmitWait(provider, exA.built, buyer.address),
        policyId,
      );

      // =========================================================================
      // Scenario 5: Short-lived series — Expiry & Reclaim after expiry
      // =========================================================================
      const nowExp = clientA.alignSlotStart(await chainTime(provider));
      const shortTerms: SeriesTerms = {
        collateral: ADA_ASSET,
        strike: tusdm,
        lot: 1_000_000n,
        strikeNum: 1n,
        strikeDen: 5n,
        expiryMs: BigInt(clientA.alignSlotStart(nowExp + 20_000)),
      };
      const shortWrite = await clientA.buildWrite({
        terms: shortTerms,
        lots: 10n,
        premiumAsset: ADA_ASSET,
        premiumNum: 10_000n,
        premiumDen: 1n,
        offerUntilMs: BigInt(clientA.alignSlotStart(nowExp + 20_000)),
        txWindowMs: 5_000,
      });
      let shortVault = await findVaultInTx(
        provider,
        await signSubmitWait(provider, shortWrite.built, writerA.address),
        policyId,
      );
      const shortBuy = await clientBuyer.buildBuy({ vaultUtxo: shortVault, lots: 5n });
      shortVault = await findVaultInTx(
        provider,
        await signSubmitWait(provider, shortBuy.built, buyer.address),
        policyId,
      );
      // Wait strictly past expiry
      await waitUntil(provider, Number(shortTerms.expiryMs) + 2_000);
      await expect(
        clientBuyer.buildExercise({ vaultUtxo: shortVault, lots: 1n }),
      ).rejects.toThrow();
      const shortReclaim = await clientA.buildReclaim({ vaultUtxo: shortVault });
      await signSubmitWait(provider, shortReclaim.built, writerA.address);

      // =========================================================================
      // Scenario 6: Vested option grant on tPROJ + unmodified library Claim + Exercise!
      // =========================================================================
      const nowGrant = clientA.alignSlotStart(await chainTime(provider));
      const grantTerms: SeriesTerms = {
        collateral: tproj,
        strike: tusdm,
        lot: 1_000_000n,
        strikeNum: 1n,
        strikeDen: 2n,
        expiryMs: BigInt(clientA.alignSlotStart(nowGrant + 120_000)),
      };
      const startMs = BigInt(clientA.alignSlotStart(nowGrant + 8_000));
      const endMs = BigInt(clientA.alignSlotStart(nowGrant + 18_000));
      const recoveryMs = BigInt(clientA.alignSlotStart(nowGrant + 130_000));

      const grantBuilt = await clientA.buildGrant({
        terms: grantTerms,
        lots: 10n,
        beneficiary: { kind: "key", hash: buyer.pubKeyHash },
        schedule: {
          startTimeMs: startMs,
          endTimeMs: endMs,
          recoveryTimeMs: recoveryMs,
        },
        txWindowMs: 5_000,
      });
      const grantTx = await signSubmitWait(provider, grantBuilt.built, writerA.address);
      const grantVault = await findVaultInTx(provider, grantTx, policyId);

      // Wait for vesting to complete, then beneficiary claims using unmodified ContractsLibrary claimParts!
      await waitUntil(provider, Number(endMs) + 2_000);
      const grants = await getGrants(provider, policyId, 0);
      const myGrant = grants.find((g) => g.utxo.input.txHash === grantTx);
      expect(myGrant).toBeDefined();

      const optName = "01" + seriesHash(grantTerms);
      const claimValidFrom = clientBuyer.alignSlotStart(await chainTime(provider));
      const claimBuilt = await clientBuyer.builder.build(
        vestingClaimParts({
          vestingUtxo: myGrant!.utxo,
          datum: {
            beneficiary: myGrant!.beneficiary,
            locker: myGrant!.locker,
            vesting: [{ policyId, assetName: optName, total: 10n }],
            startTime: Number(startMs),
            endTime: Number(endMs),
            recoveryTime: Number(recoveryMs),
          },
          validFrom: claimValidFrom,
        }),
        { payer: buyer.wallet },
      );
      await signSubmitWait(provider, claimBuilt, buyer.address);

      // Beneficiary exercises 5 claimed grant options against grantVault!
      const exGrant = await clientBuyer.buildExercise({
        vaultUtxo: grantVault,
        lots: 5n,
      });
      await signSubmitWait(provider, exGrant.built, buyer.address);

      // =========================================================================
      // Scenario 8: Expired quote while series is still live + Amend renewal (I15)
      // =========================================================================
      const nowQ = clientA.alignSlotStart(await chainTime(provider));
      const quoteTerms: SeriesTerms = {
        collateral: ADA_ASSET,
        strike: tusdm,
        lot: 1_000_000n,
        strikeNum: 1n,
        strikeDen: 5n,
        expiryMs: BigInt(clientA.alignSlotStart(nowQ + 600_000)),
      };
      const shortQuoteDeadline = BigInt(clientA.alignSlotStart(nowQ + 14_000));
      const qWrite = await clientA.buildWrite({
        terms: quoteTerms,
        lots: 20n,
        premiumAsset: ADA_ASSET,
        premiumNum: 15_000n,
        premiumDen: 1n,
        offerUntilMs: shortQuoteDeadline,
        txWindowMs: 5_000,
      });
      let qVault = await findVaultInTx(
        provider,
        await signSubmitWait(provider, qWrite.built, writerA.address),
        policyId,
      );
      // Buy 5 lots before quote deadline
      qVault = await findVaultInTx(
        provider,
        await signSubmitWait(
          provider,
          (await clientBuyer.buildBuy({ vaultUtxo: qVault, lots: 5n, txWindowMs: 5_000 })).built,
          buyer.address,
        ),
        policyId,
      );
      // Wait strictly past offer_until while option expiry is still ~10 min away
      await waitUntil(provider, Number(shortQuoteDeadline) + 2_000);
      await expect(
        clientBuyer.buildBuy({ vaultUtxo: qVault, lots: 5n }),
      ).rejects.toThrow(/QUOTE_EXPIRED|expired/i);
      // Exercise MUST still succeed even though quote expired!
      qVault = await findVaultInTx(
        provider,
        await signSubmitWait(
          provider,
          (await clientBuyer.buildExercise({ vaultUtxo: qVault, lots: 2n })).built,
          buyer.address,
        ),
        policyId,
      );
      // Writer renews quote deadline via Amend -> Buy succeeds again!
      const nowRenew = clientA.alignSlotStart(await chainTime(provider));
      qVault = await findVaultInTx(
        provider,
        await signSubmitWait(
          provider,
          (
            await clientA.buildAmend({
              vaultUtxo: qVault,
              offered: 15n,
              premiumNum: 18_000n,
              premiumDen: 1n,
              offerUntilMs: BigInt(clientA.alignSlotStart(nowRenew + 300_000)),
            })
          ).built,
          writerA.address,
        ),
        policyId,
      );
      qVault = await findVaultInTx(
        provider,
        await signSubmitWait(
          provider,
          (await clientBuyer.buildBuy({ vaultUtxo: qVault, lots: 5n })).built,
          buyer.address,
        ),
        policyId,
      );

      // =========================================================================
      // P1 Scenario A: Secondary Resale Listing (List -> Fill -> Cancel)
      // =========================================================================
      const listingAllowed = [tusdm];
      const adminListingClient = makeClient(admin.wallet, true, listingAllowed);
      const lRefTx = await signSubmitWait(
        provider,
        (await adminListingClient.buildDeployRefScript("listing", admin.address)).built,
        admin.address,
      );
      const listingRefUtxo = (await provider.fetchUTxOs(lRefTx)).find(
        (u) => u.output.scriptRef,
      );
      expect(listingRefUtxo).toBeDefined();

      const buyerListingClient = makeClient(
        buyer.wallet,
        true,
        listingAllowed,
        listingRefUtxo,
      );
      const writerAListingClient = makeClient(
        writerA.wallet,
        true,
        listingAllowed,
        listingRefUtxo,
      );
      // Buyer currently holds 10 options of sharedTerms (bought 20 from B, 10 from A, exercised 10 on A, still has 20!)
      const sharedOptAsset = {
        policyId,
        assetNameHex: optionTokenName(seriesHash(sharedTerms)),
      };
      const listBuilt = await buyerListingClient.buildList({
        offer: sharedOptAsset,
        ask: ADA_ASSET,
        priceNum: 30_000n,
        priceDen: 1n,
        qty: 5n,
      });
      const listTx = await signSubmitWait(provider, listBuilt.built, buyer.address);
      let listings = await discoverListings(provider, buyerListingClient.listingScript!);
      const activeListing = listings.find((l) => l.utxo.input.txHash === listTx);
      expect(activeListing).toBeDefined();

      // WriterA fills 2 of the 5 listed options against live backing vaultB (open=20)
      const fillBuilt = await writerAListingClient.buildFill({
        listingUtxo: activeListing!.utxo,
        vaultRefUtxo: vaultB,
        qty: 2n,
      });
      const fillTx = await signSubmitWait(provider, fillBuilt.built, writerA.address);
      listings = await discoverListings(provider, buyerListingClient.listingScript!);
      const continuedListing = listings.find((l) => l.utxo.input.txHash === fillTx);
      expect(continuedListing?.quote.offeredQty).toBe(3n);

      // Buyer cancels listing and collects remaining 3 options + 60,000 lovelace proceeds
      const cancelBuilt = await buyerListingClient.buildCancelListing({
        listingUtxo: continuedListing!.utxo,
      });
      await signSubmitWait(provider, cancelBuilt.built, buyer.address);

      // =========================================================================
      // P1 Scenario B: Script-Credential Writer (withdraw-0 multisig authorizer)
      // =========================================================================
      const writerAuth = applyWriterAuthScript([writerA.pubKeyHash], 1);
      const regBuilt = await clientA.builder.build(
        [registerWithdrawalScript(writerAuth.script)],
        { payer: writerA.wallet },
      );
      await signSubmitWait(provider, regBuilt, writerA.address);

      const scriptCred = { kind: "script" as const, hash: writerAuth.scriptHash };
      const scriptAuthorizer = { scriptCbor: writerAuth.script.code };
      const nowSw = clientA.alignSlotStart(await chainTime(provider));
      const swTerms: SeriesTerms = {
        collateral: ADA_ASSET,
        strike: tusdm,
        lot: 1_000_000n,
        strikeNum: 1n,
        strikeDen: 5n,
        expiryMs: BigInt(clientA.alignSlotStart(nowSw + 3_600_000)),
      };
      const swWrite = await clientA.buildWrite({
        terms: swTerms,
        lots: 10n,
        premiumAsset: ADA_ASSET,
        premiumNum: 25_000n,
        premiumDen: 1n,
        offerUntilMs: BigInt(clientA.alignSlotStart(nowSw + 1_800_000)),
        writer: scriptCred,
        writerAuthorizer: scriptAuthorizer,
        extraSigners: [writerA.pubKeyHash],
      });
      let swVault = await findVaultInTx(
        provider,
        await signSubmitWait(provider, swWrite.built, writerA.address),
        policyId,
      );
      // Reclaim unsold vault via withdraw-0 script credential (proves script auth on spend too!)
      const swReclaim = await clientA.buildReclaim({
        vaultUtxo: swVault,
        writerAuthorizer: scriptAuthorizer,
        extraSigners: [writerA.pubKeyHash],
      });
      await signSubmitWait(provider, swReclaim.built, writerA.address);

      // =========================================================================
      // Scenario 7 & 9 & 10: Paused Settings, Invalid Settings (W10), Closed
      // Settings & Inline-Script Exit Fallback (no ref script, no Settings)!
      // =========================================================================
      const pauseProp = await settings.proposePaused(true, { ttlMs: 10_000 });
      await signSubmitWait(provider, pauseProp.built, admin.address);
      await waitUntil(provider, pauseProp.applyAfter + 1_000);
      await signSubmitWait(provider, await settings.apply(), admin.address);
      expect((await settings.read()).current.paused).toBe(true);

      // Buy refused while paused
      await expect(
        clientBuyer.buildBuy({ vaultUtxo: vaultB, lots: 1n }),
      ).rejects.toThrow();

      // Existing exit (Exercise) succeeds while paused AND without Settings configured!
      const noSettingsBuyer = makeClient(buyer.wallet, false);
      const exWhilePaused = await noSettingsBuyer.buildExercise({
        vaultUtxo: vaultB,
        lots: 5n,
      });
      vaultB = await findVaultInTx(
        provider,
        await signSubmitWait(provider, exWhilePaused.built, buyer.address),
        policyId,
      );

      // Scenario 9 (W10): Propose invalid negative fee_bps with paused=false;
      // new writes/buys fail on-chain while existing exits still succeed!
      const curState = (await settings.read()).current;
      const badProp = await settings.propose(
        { ...curState, paused: false, feeBps: -1n },
        { ttlMs: 10_000, skipValidationForTest: true },
      );
      await signSubmitWait(provider, badProp.built, admin.address);
      await waitUntil(provider, badProp.applyAfter + 1_000);
      await signSubmitWait(provider, await settings.apply(), admin.address);
      await expect(
        clientBuyer.buildBuy({ vaultUtxo: vaultB, lots: 1n }),
      ).rejects.toThrow();

      // Close Settings completely (burn NFT), verify Collect & Exercise still
      // work with NO Settings AND NO reference scripts (inline script fallback)!
      await signSubmitWait(provider, await settings.close(), admin.address);
      await expect(settings.read()).rejects.toThrow();

      const inlineNoSettingsWriterB = new SeloClient({
        provider,
        network,
        wallet: writerB.wallet,
        settings: undefined,
        vaultParams,
        vaultRefUtxo: undefined, // inline fallback!
      });
      const collectInline = await inlineNoSettingsWriterB.buildCollect({
        vaultUtxo: vaultB,
      });
      vaultB = await findVaultInTx(
        provider,
        await signSubmitWait(provider, collectInline.built, writerB.address),
        policyId,
      );

      const inlineNoSettingsBuyer = new SeloClient({
        provider,
        network,
        wallet: buyer.wallet,
        settings: undefined,
        vaultParams,
        vaultRefUtxo: undefined, // inline fallback!
      });
      const exInline = await inlineNoSettingsBuyer.buildExercise({
        vaultUtxo: vaultB,
        lots: 5n,
      });
      await signSubmitWait(provider, exInline.built, buyer.address);
    },
    600_000,
  );
});
