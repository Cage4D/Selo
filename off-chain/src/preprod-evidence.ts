import {
  type BuiltTx,
  deserializeAddress,
  output,
  TxBuilder,
  type UTxO,
} from "@meshsdk/core";

import {
  ADA_ASSET,
  applyVaultScript,
  beaconTokenName,
  chainTime,
  decodeVaultDatum,
  defaultPreprodSeloParams,
  type DeploymentManifest,
  getFaucetScript,
  getGrants,
  hasBundledBlueprint,
  launchSettings,
  optionTokenName,
  parseAuthenticVault,
  SeloClient,
  seriesHash,
  type SeriesTerms,
  settingsRefFor,
  toJsonDto,
  unitToAsset,
  vestingClaimParts,
} from "./index.js";
import {
  createSeloClientFromManifest,
  createWalletFromEnv,
  defaultVaultParamsFor,
  DEPLOYMENT_FILE,
  loadEnv,
  loadManifest,
  resolveNetwork,
  saveManifest,
  waitForTx,
  waitUntil,
} from "./node.js";

/** Standing Preprod series expiry: 31 January 2027 08:00:00 UTC. */
const STANDING_EXPIRY_MS = 1_801_382_400_000n;
const TWENTY_THREE_HOURS_MS = 23 * 3_600_000;
/** Unspendable Preprod enterprise holder address so reference scripts can never be consumed by wallet coin selection. */
const PREPROD_REF_HOLDER_ADDR =
  "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function signSubmitWait(
  provider: Awaited<ReturnType<typeof createWalletFromEnv>>["provider"],
  built: BuiltTx,
  address: string,
  label: string,
): Promise<string> {
  await built.sign();
  try {
    await built.submit();
  } catch (err) {
    const cause = (err as { cause?: unknown })?.cause;
    console.error(
      `  [${label}] submit error cause:`,
      cause instanceof Error ? cause.message : JSON.stringify(cause),
    );
    throw err;
  }
  console.log(`  [${label}] submitted: ${built.txHash} (waiting for Preprod block…)`);
  await waitForTx(provider, built.txHash, address, 300_000);
  // Wait for Demeter's Cloudflare edge cache (~15s TTL) so the next build
  // never selects already-spent wallet UTxOs.
  await sleep(16_000);
  console.log(`  [${label}] confirmed!`);
  return built.txHash;
}

async function withStaleRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (attempt < 3 && /refused|BadInputs|UTxO|404|stale/i.test(msg)) {
        console.log(`  [${label}] transient/stale ledger state on attempt ${attempt}; waiting 15s and retrying…`);
        await sleep(15_000);
        continue;
      }
      throw err;
    }
  }
  throw new Error(`${label} failed after retries`);
}

async function findVault(
  provider: Awaited<ReturnType<typeof createWalletFromEnv>>["provider"],
  txHash: string,
  policyId: string,
): Promise<UTxO> {
  for (let attempt = 1; attempt <= 15; attempt++) {
    try {
      const utxos = await provider.fetchUTxOs(txHash);
      for (const u of utxos) {
        if (parseAuthenticVault(u, policyId)) return u;
      }
    } catch {
      // Transient CDN 404 while indexer edge catches up.
    }
    if (attempt < 15) await sleep(3000);
  }
  throw new Error(`Authentic vault UTxO not found in tx ${txHash}`);
}

async function main() {
  if (!hasBundledBlueprint()) {
    throw new Error("No blueprint bundled. Run `just build` first.");
  }
  const envRes = loadEnv();
  if (!envRes.ok) {
    throw new Error(`Missing env vars: ${envRes.missing.join(", ")}`);
  }
  const env = envRes.env;
  if (env.provider.kind === "yaci") {
    throw new Error("INDEXER_URL is set (local devnet). Clear INDEXER_URL to deploy to Preprod.");
  }

  const { wallet, provider } = await createWalletFromEnv(env);
  const address = await wallet.getChangeAddress();
  const { pubKeyHash, stakeCredentialHash } = deserializeAddress(address);
  const network = await resolveNetwork(env, provider);

  const utxos = await provider.fetchAddressUTxOs(address);
  const totalLovelace = utxos
    .flatMap((u) => u.output.amount)
    .filter((a) => a.unit === "lovelace")
    .reduce((s, a) => s + BigInt(a.quantity), 0n);

  console.log(`Preprod deployer address: ${address}`);
  console.log(`Balance: ${(Number(totalLovelace) / 1e6).toFixed(2)} tADA across ${utxos.length} UTxO(s)`);

  if (totalLovelace < 200_000_000n) {
    throw new Error(
      `Need at least 200 tADA on Preprod to deploy and run evidence flows (found ${Number(totalLovelace) / 1e6} tADA). ` +
        `Fund ${address} at https://docs.cardano.org/cardano-testnets/tools/faucet`,
    );
  }

  // Ensure a clean 10 tADA pure-ADA collateral UTxO exists if wallet has < 2 UTxOs.
  if (utxos.length < 2) {
    console.log("Splitting a dedicated 10 tADA collateral UTxO…");
    const splitBuilder = new TxBuilder({ network, provider });
    const splitBuilt = await splitBuilder.build(
      [output({ address, value: { lovelace: 10_000_000n } })],
      { payer: wallet },
    );
    await signSubmitWait(provider, splitBuilt, address, "split-collateral");
  }

  // 1. Launch Settings (if no manifest yet)
  let manifest = loadManifest(DEPLOYMENT_FILE);
  if (!manifest) {
    console.log("\n=== Step 1: Launch Settings (applyDelay = 600,000 ms / 10m) ===");
    const initialParams = defaultPreprodSeloParams(address);
    const { built, deployment, params } = await launchSettings({
      provider,
      wallet,
      network,
      applyDelay: 600_000,
      params: initialParams,
    });
    const settingsTx = await signSubmitWait(provider, built, address, "settings-init");
    const ref = settingsRefFor(deployment, env.networkId);
    const vaultParams = defaultVaultParamsFor(deployment, env.networkId, false, true);
    const appliedVault = applyVaultScript(vaultParams, env.networkId);
    const appliedFaucet = getFaucetScript();

    manifest = {
      network: "preprod",
      settings: {
        seedUtxo: deployment.seedUtxo,
        authKeyHash: deployment.authKeyHash,
        applyDelay: deployment.applyDelay,
        policyId: ref.policyId,
        tokenName: ref.tokenName,
        address: ref.address,
      },
      vault: {
        policyId: appliedVault.policyId,
        enterpriseAddress: appliedVault.enterpriseAddress,
        params: {
          vestingHash: vaultParams.vestingHash,
          maxOfferWindowMs: vaultParams.maxOfferWindowMs.toString(),
          minGrantBufferMs: vaultParams.minGrantBufferMs.toString(),
        },
      },
      faucet: {
        policyId: appliedFaucet.policyId,
        tusdmTokenName: appliedFaucet.tusdmTokenName,
        tprojTokenName: appliedFaucet.tprojTokenName,
        tusdmUnit: appliedFaucet.tusdmUnit,
        tprojUnit: appliedFaucet.tprojUnit,
      },
      feeAddress: params.feeAddress,
      standing: [],
      evidence: { settingsInit: settingsTx },
    };
    saveManifest(manifest, DEPLOYMENT_FILE);
  } else {
    console.log(`\nLoaded existing manifest at ${DEPLOYMENT_FILE} (vault policy ${manifest.vault.policyId}).`);
  }

  // 2. Publish Reference Scripts to permanent unspendable holder address
  let ctx = await createSeloClientFromManifest({ env, manifest });
  if (!manifest.vault.refUtxo) {
    console.log("\n=== Step 2a: Deploy Vault Reference Script ===");
    const vRef = await ctx.client.buildDeployRefScript("vault", PREPROD_REF_HOLDER_ADDR);
    const vTx = await signSubmitWait(provider, vRef.built, address, "deploy-vault-ref");
    const vOut = (await provider.fetchUTxOs(vTx)).find((u) => u.output.scriptRef);
    if (!vOut) throw new Error("Failed to locate vault reference script UTxO.");
    manifest.vault.refUtxo = vOut.input;
    manifest.evidence.deployVaultRef = vTx;
    saveManifest(manifest, DEPLOYMENT_FILE);
  }
  if (!manifest.faucet.refUtxo) {
    console.log("\n=== Step 2b: Deploy Faucet Reference Script ===");
    const fRef = await ctx.client.buildDeployRefScript("faucet", PREPROD_REF_HOLDER_ADDR);
    const fTx = await signSubmitWait(provider, fRef.built, address, "deploy-faucet-ref");
    const fOut = (await provider.fetchUTxOs(fTx)).find((u) => u.output.scriptRef);
    if (!fOut) throw new Error("Failed to locate faucet reference script UTxO.");
    manifest.faucet.refUtxo = fOut.input;
    manifest.evidence.deployFaucetRef = fTx;
    saveManifest(manifest, DEPLOYMENT_FILE);
  }

  // Reload client with active reference script UTxOs
  ctx = await createSeloClientFromManifest({ env, manifest });
  const { client } = ctx;
  const policyId = manifest.vault.policyId;
  const tusdm = unitToAsset(manifest.faucet.tusdmUnit);
  const tproj = unitToAsset(manifest.faucet.tprojUnit);

  // 3. Mint demo test assets tUSDM & tPROJ via faucet
  console.log("\n=== Step 3: Mint Demo Test Assets (tUSDM & tPROJ) ===");
  if (!manifest.evidence.faucetTusdm) {
    const f1 = await client.buildFaucet({ token: "tUSDM", amount: 1_000_000_000n, recipientAddress: address });
    manifest.evidence.faucetTusdm = await signSubmitWait(provider, f1.built, address, "faucet-tUSDM");
    saveManifest(manifest, DEPLOYMENT_FILE);
  }
  if (!manifest.evidence.faucetTproj) {
    const f2 = await client.buildFaucet({ token: "tPROJ", amount: 1_000_000_000n, recipientAddress: address });
    manifest.evidence.faucetTproj = await signSubmitWait(provider, f2.built, address, "faucet-tPROJ");
    saveManifest(manifest, DEPLOYMENT_FILE);
  }

  // 4. Kick off time-dependent flows FIRST (Expired Call & Vested tPROJ Grant)
  //    so their timers tick down while Call, Put, and Standing series run!
  const nowStart = client.alignSlotStart(await chainTime(provider));

  console.log("\n=== Step 4a: Start Short-Lived Expired Call Series (expiry = +14 min) ===");
  let expTerms: SeriesTerms = {
    collateral: ADA_ASSET,
    strike: tusdm,
    lot: 1_000_000n,
    strikeNum: 1n,
    strikeDen: 5n,
    expiryMs: BigInt(client.alignSlotStart(nowStart + 840_000)),
  };
  let expVault: UTxO | null = null;
  if (!manifest.evidence.expiredReclaim) {
    if (manifest.evidence.expiredBuy) {
      expVault = await findVault(provider, manifest.evidence.expiredBuy, policyId);
      expTerms = decodeVaultDatum(expVault.output.plutusData!).terms;
      console.log(
        `  Resuming existing expired-series vault (${manifest.evidence.expiredBuy}, expiry ${new Date(Number(expTerms.expiryMs)).toISOString()}).`,
      );
    } else {
      const ew = await client.buildWrite({
        terms: expTerms,
        lots: 10n,
        premiumAsset: ADA_ASSET,
        premiumNum: 20_000n,
        premiumDen: 1n,
        offerUntilMs: expTerms.expiryMs,
        txWindowMs: 120_000,
      });
      const ewTx = await signSubmitWait(provider, ew.built, address, "expired-write");
      manifest.evidence.expiredWrite = ewTx;
      saveManifest(manifest, DEPLOYMENT_FILE);
      expVault = await findVault(provider, ewTx, policyId);

      const eb = await client.buildBuy({ vaultUtxo: expVault, lots: 5n, txWindowMs: 180_000 });
      const ebTx = await signSubmitWait(provider, eb.built, address, "expired-buy");
      manifest.evidence.expiredBuy = ebTx;
      saveManifest(manifest, DEPLOYMENT_FILE);
      expVault = await findVault(provider, ebTx, policyId);
    }
  }

  console.log("\n=== Step 4b: Start Verified tPROJ Vested Grant (vests +2.5m..+5m, expiry +25m) ===");
  let grantVault: UTxO | null = null;
  let grantTxHash = manifest.evidence.grantWrite ?? "";
  let grantStartMs = 0n;
  let grantEndMs = 0n;
  let grantRecoveryMs = 0n;
  let grantTerms: SeriesTerms | null = null;
  if (!manifest.evidence.grantExercise) {
    if (manifest.evidence.grantWrite) {
      grantVault = await findVault(provider, manifest.evidence.grantWrite, policyId);
      grantTerms = decodeVaultDatum(grantVault.output.plutusData!).terms;
      const liveGrants = await getGrants(provider, policyId, 0);
      const foundGrant = liveGrants.find((g) => g.utxo.input.txHash === manifest!.evidence.grantWrite);
      if (!foundGrant) {
        throw new Error(`Could not locate vesting UTxO for grant ${manifest.evidence.grantWrite}`);
      }
      grantStartMs = foundGrant.startTimeMs;
      grantEndMs = foundGrant.endTimeMs;
      grantRecoveryMs = foundGrant.recoveryTimeMs;
      console.log(
        `  Resuming existing tPROJ grant (${manifest.evidence.grantWrite}, vests until ${new Date(Number(grantEndMs)).toISOString()}).`,
      );
    } else {
      const nowG = client.alignSlotStart(await chainTime(provider));
      grantStartMs = BigInt(client.alignSlotStart(nowG + 150_000));
      grantEndMs = BigInt(client.alignSlotStart(nowG + 300_000));
      const grantExpiryMs = BigInt(client.alignSlotStart(nowG + 1_500_000));
      grantRecoveryMs = BigInt(client.alignSlotStart(nowG + 1_560_000));
      grantTerms = {
        collateral: tproj,
        strike: tusdm,
        lot: 1_000_000n,
        strikeNum: 1n,
        strikeDen: 2n,
        expiryMs: grantExpiryMs,
      };
      grantTxHash = await withStaleRetry("grant-write", async () => {
        const gw = await client.buildGrant({
          terms: grantTerms!,
          lots: 10n,
          beneficiary: { kind: "key", hash: pubKeyHash },
          schedule: {
            startTimeMs: grantStartMs,
            endTimeMs: grantEndMs,
            recoveryTimeMs: grantRecoveryMs,
          },
          txWindowMs: 120_000,
        });
        return signSubmitWait(provider, gw.built, address, "grant-write");
      });
      manifest.evidence.grantWrite = grantTxHash;
      grantVault = await findVault(provider, grantTxHash, policyId);
      saveManifest(manifest, DEPLOYMENT_FILE);
    }
  }

  // 5. Complete Call Evidence Lifecycle (Write, Buy, Exercise, Collect, Amend, Close, Reclaim)
  if (!manifest.evidence.callReclaim) {
    console.log("\n=== Step 5: Full Call Evidence Lifecycle ===");
    const nowC = client.alignSlotStart(await chainTime(provider));
    const callTerms: SeriesTerms = {
      collateral: ADA_ASSET,
      strike: tusdm,
      lot: 1_000_000n,
      strikeNum: 1n,
      strikeDen: 5n,
      expiryMs: BigInt(client.alignSlotStart(nowC + 3_600_000)),
    };
    const cwTx = await withStaleRetry("call-write", async () => {
      const cw = await client.buildWrite({
        terms: callTerms,
        lots: 20n,
        premiumAsset: ADA_ASSET,
        premiumNum: 20_000n,
        premiumDen: 1n,
        offerUntilMs: BigInt(client.alignSlotStart(nowC + 1_800_000)),
        txWindowMs: 180_000,
      });
      return signSubmitWait(provider, cw.built, address, "call-write");
    });
    manifest.evidence.callWrite = cwTx;
    let cVault = await findVault(provider, cwTx, policyId);

    const cb = await client.buildBuy({ vaultUtxo: cVault, lots: 10n, txWindowMs: 180_000 });
    const cbTx = await signSubmitWait(provider, cb.built, address, "call-buy");
    manifest.evidence.callBuy = cbTx;
    cVault = await findVault(provider, cbTx, policyId);

    const ce = await client.buildExercise({ vaultUtxo: cVault, lots: 5n, txWindowMs: 180_000 });
    const ceTx = await signSubmitWait(provider, ce.built, address, "call-exercise");
    manifest.evidence.callExercise = ceTx;
    cVault = await findVault(provider, ceTx, policyId);

    const ccol = await client.buildCollect({ vaultUtxo: cVault });
    const ccolTx = await signSubmitWait(provider, ccol.built, address, "call-collect");
    manifest.evidence.callCollect = ccolTx;
    cVault = await findVault(provider, ccolTx, policyId);

    const nowA = client.alignSlotStart(await chainTime(provider));
    const cam = await client.buildAmend({
      vaultUtxo: cVault,
      offered: 5n,
      premiumNum: 25_000n,
      premiumDen: 1n,
      offerUntilMs: BigInt(client.alignSlotStart(nowA + 1_800_000)),
      txWindowMs: 180_000,
    });
    const camTx = await signSubmitWait(provider, cam.built, address, "call-amend");
    manifest.evidence.callAmend = camTx;
    cVault = await findVault(provider, camTx, policyId);

    const ccl = await client.buildClose({ vaultUtxo: cVault, lots: 5n });
    const cclTx = await signSubmitWait(provider, ccl.built, address, "call-close");
    manifest.evidence.callClose = cclTx;
    cVault = await findVault(provider, cclTx, policyId);

    const crec = await client.buildReclaim({ vaultUtxo: cVault });
    const crecTx = await signSubmitWait(provider, crec.built, address, "call-reclaim");
    manifest.evidence.callReclaim = crecTx;
    saveManifest(manifest, DEPLOYMENT_FILE);
  }

  // 6. Complete Put Evidence Lifecycle (Write, Buy, Exercise, Reclaim)
  if (!manifest.evidence.putReclaim) {
    console.log("\n=== Step 6: Full Put Evidence Lifecycle ===");
    const nowP = client.alignSlotStart(await chainTime(provider));
    const putTerms: SeriesTerms = {
      collateral: tusdm,
      strike: ADA_ASSET,
      lot: 100_000n,
      strikeNum: 10n,
      strikeDen: 1n,
      expiryMs: BigInt(client.alignSlotStart(nowP + 3_600_000)),
    };
    const pw = await client.buildWrite({
      terms: putTerms,
      lots: 20n,
      premiumAsset: tusdm,
      premiumNum: 5_000n,
      premiumDen: 1n,
      offerUntilMs: BigInt(client.alignSlotStart(nowP + 1_800_000)),
      txWindowMs: 180_000,
    });
    const pwTx = await signSubmitWait(provider, pw.built, address, "put-write");
    manifest.evidence.putWrite = pwTx;
    let pVault = await findVault(provider, pwTx, policyId);

    const pb = await client.buildBuy({ vaultUtxo: pVault, lots: 20n, txWindowMs: 180_000 });
    const pbTx = await signSubmitWait(provider, pb.built, address, "put-buy");
    manifest.evidence.putBuy = pbTx;
    pVault = await findVault(provider, pbTx, policyId);

    const pe = await client.buildExercise({ vaultUtxo: pVault, lots: 20n, txWindowMs: 180_000 });
    const peTx = await signSubmitWait(provider, pe.built, address, "put-exercise");
    manifest.evidence.putExercise = peTx;
    pVault = await findVault(provider, peTx, policyId);

    const prec = await client.buildReclaim({ vaultUtxo: pVault });
    const precTx = await signSubmitWait(provider, prec.built, address, "put-reclaim");
    manifest.evidence.putReclaim = precTx;
    saveManifest(manifest, DEPLOYMENT_FILE);
  }

  // 7. Seed Standing Series (sized automatically to available tADA balance)
  if (manifest.standing.length === 0) {
    console.log("\n=== Step 7: Seed Standing Series (31 Jan 2027 08:00 UTC) ===");
    const balNow = (await provider.fetchAddressUTxOs(address))
      .flatMap((u) => u.output.amount)
      .filter((a) => a.unit === "lovelace")
      .reduce((s, a) => s + BigInt(a.quantity), 0n);

    // 2 Call series x vaultsPerSeries x lotsPerVault ADA needed + buffer
    const lotsPerVault =
      balNow >= 5_000_000_000n ? 500n : balNow >= 1_200_000_000n ? 100n : 25n;
    const vaultsPerSeries = balNow >= 5_000_000_000n ? 4 : 2;
    console.log(
      `Sizing standing series to ${vaultsPerSeries} vaults x ${lotsPerVault} lots per series based on ${(Number(balNow) / 1e6).toFixed(0)} tADA balance.`,
    );

    const myVaultAddr = client.vaultScript.addressWithStake(
      stakeCredentialHash || undefined,
      client.networkId,
    );
    const defs = [
      {
        label: "ADA-tUSDM Call 0.20 (31 Jan 2027)",
        terms: {
          collateral: ADA_ASSET,
          strike: tusdm,
          lot: 1_000_000n,
          strikeNum: 1n,
          strikeDen: 5n,
          expiryMs: STANDING_EXPIRY_MS,
        } as SeriesTerms,
        premiumAsset: ADA_ASSET,
        premiumNum: 20_000n,
      },
      {
        label: "ADA-tUSDM Call 0.25 (31 Jan 2027)",
        terms: {
          collateral: ADA_ASSET,
          strike: tusdm,
          lot: 1_000_000n,
          strikeNum: 1n,
          strikeDen: 4n,
          expiryMs: STANDING_EXPIRY_MS,
        } as SeriesTerms,
        premiumAsset: ADA_ASSET,
        premiumNum: 15_000n,
      },
      {
        label: "ADA-tUSDM Put 0.10 (31 Jan 2027)",
        terms: {
          collateral: tusdm,
          strike: ADA_ASSET,
          lot: 100_000n,
          strikeNum: 10n,
          strikeDen: 1n,
          expiryMs: STANDING_EXPIRY_MS,
        } as SeriesTerms,
        premiumAsset: tusdm,
        premiumNum: 5_000n,
      },
    ];

    for (const def of defs) {
      const sh = seriesHash(def.terms);
      for (let i = 0; i < vaultsPerSeries; i++) {
        const nowS = client.alignSlotStart(await chainTime(provider));
        const w = await client.buildWrite({
          terms: def.terms,
          lots: lotsPerVault,
          premiumAsset: def.premiumAsset,
          premiumNum: def.premiumNum,
          premiumDen: 1n,
          offerUntilMs: BigInt(client.alignSlotStart(nowS + TWENTY_THREE_HOURS_MS)),
          txWindowMs: 180_000,
        });
        await signSubmitWait(provider, w.built, address, `seed-${def.label.slice(0, 18)}-${i + 1}`);
      }
      manifest.standing.push({
        label: def.label,
        seriesHash: sh,
        optionUnit: policyId + optionTokenName(sh),
        beaconUnit: policyId + beaconTokenName(sh),
        terms: toJsonDto(def.terms) as Record<string, unknown>,
        vaultAddresses: [myVaultAddr],
      });
    }
    saveManifest(manifest, DEPLOYMENT_FILE);
  }

  // 8. Finish Vested Grant (Claim + Exercise once vested)
  if (grantVault && grantTerms && !manifest.evidence.grantExercise) {
    console.log("\n=== Step 8: Complete Vested Grant (Claim + Exercise) ===");
    const waitMs = Number(grantEndMs) + 20_000;
    console.log(`Waiting for grant vesting end (${new Date(waitMs).toISOString()})…`);
    await waitUntil(provider, waitMs, 600_000);
    const grants = await getGrants(provider, policyId, 0);
    const myGrant = grants.find((g) => g.utxo.input.txHash === grantTxHash);
    if (!myGrant) throw new Error(`Grant UTxO not found for tx ${grantTxHash}`);

    const optName = optionTokenName(seriesHash(grantTerms));
    const claimValidFrom = client.alignSlotStart(await chainTime(provider));
    const claimBuilt = await client.builder.build(
      vestingClaimParts({
        vestingUtxo: myGrant.utxo,
        datum: {
          beneficiary: myGrant.beneficiary,
          locker: myGrant.locker,
          vesting: [{ policyId, assetName: optName, total: 10n }],
          startTime: Number(grantStartMs),
          endTime: Number(grantEndMs),
          recoveryTime: Number(grantRecoveryMs),
        },
        validFrom: claimValidFrom,
      }),
      { payer: wallet },
    );
    manifest.evidence.grantClaim = await signSubmitWait(provider, claimBuilt, address, "grant-claim");

    const gEx = await client.buildExercise({ vaultUtxo: grantVault, lots: 5n, txWindowMs: 180_000 });
    manifest.evidence.grantExercise = await signSubmitWait(provider, gEx.built, address, "grant-exercise");
    saveManifest(manifest, DEPLOYMENT_FILE);
  }

  // 9. Finish Expired Series Reclaim
  if (expVault && !manifest.evidence.expiredReclaim) {
    console.log("\n=== Step 9: Reclaim Expired Series After Expiry ===");
    const waitMs = Number(expTerms.expiryMs) + 25_000;
    console.log(`Waiting strictly past expiry (${new Date(waitMs).toISOString()})…`);
    await waitUntil(provider, waitMs, 900_000);
    const rec = await client.buildReclaim({ vaultUtxo: expVault });
    manifest.evidence.expiredReclaim = await signSubmitWait(provider, rec.built, address, "expired-reclaim");
    saveManifest(manifest, DEPLOYMENT_FILE);
  }

  console.log("\n=== Preprod Deployment & Evidence Complete ===");
  console.log(`Manifest written to off-chain/${DEPLOYMENT_FILE}\n`);
  console.log("| Flow | Transaction (Preprod Cardanoscan) |");
  console.log("| --- | --- |");
  for (const [k, hash] of Object.entries(manifest.evidence)) {
    console.log(`| ${k} | [${hash.slice(0, 12)}…](https://preprod.cardanoscan.io/transaction/${hash}) |`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
