import { type BuiltTx, deserializeAddress, type UTxO } from "@meshsdk/core";

import {
  ADA_ASSET,
  applyListingScript,
  chainTime,
  discoverListings,
  discoverVaultsAtAddresses,
  getSeriesActivity,
  optionTokenName,
  parseAuthenticVault,
  SeloClient,
  unitToAsset,
} from "./index.js";
import {
  createSeloClientFromManifest,
  DEPLOYMENT_FILE,
  loadEnv,
  loadManifest,
  saveManifest,
  waitForTx,
  waitUntil,
} from "./node.js";

const UNSPENDABLE_PREPROD_HOLDER =
  "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t";
const SETTLE_WAIT_MS = 18_000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function signSubmitWait(
  provider: Awaited<ReturnType<typeof createSeloClientFromManifest>>["provider"],
  built: BuiltTx,
  address: string,
  label: string,
): Promise<string> {
  console.log(`  [${label}] signing & submitting tx=${built.txHash} …`);
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, address, 300_000);
  // Allow Demeter CDN address-UTxO cache (~15s TTL) to refresh cleanly.
  await wait(SETTLE_WAIT_MS);
  console.log(`  [${label}] CONFIRMED: ${built.txHash}`);
  return built.txHash;
}

async function main() {
  const envRes = loadEnv();
  if (!envRes.ok) {
    throw new Error(`Missing env: ${envRes.missing.join(", ")}`);
  }
  const env = envRes.env;
  const manifest = loadManifest(DEPLOYMENT_FILE);
  if (!manifest) {
    throw new Error(`Missing ${DEPLOYMENT_FILE}`);
  }

  let { client, settings, wallet, provider } = await createSeloClientFromManifest({
    env,
    manifest,
  });
  const address = await wallet.getChangeAddress();
  console.log(`Deployer address: ${address}`);

  // 1. Propose Preprod Settings fee change first so the 10-minute timelock ticks
  //    while we deploy P1 listing and run the secondary-resale evidence flow!
  let applyAfter: number | null = null;
  if (!manifest.evidence.settingsApply) {
    const state = await settings.read();
    if (state.pending) {
      applyAfter = state.pending.applyAfter;
      console.log(
        `Settings proposal already pending (applyAfter=${new Date(applyAfter).toISOString()})`,
      );
    } else {
      const nextFeeBps = state.current.feeBps === 5n ? 6n : 5n;
      console.log(`\n=== Step 1: Propose Settings change (feeBps ${state.current.feeBps} -> ${nextFeeBps}) ===`);
      const proposal = await settings.propose({
        ...state.current,
        feeBps: nextFeeBps,
      });
      const propTx = await signSubmitWait(
        provider,
        proposal.built,
        address,
        "settings-propose",
      );
      manifest.evidence.settingsPropose = propTx;
      saveManifest(manifest, DEPLOYMENT_FILE);
      applyAfter = proposal.applyAfter;
      console.log(
        `  Pending applyAfter: ${new Date(applyAfter).toISOString()} (${applyAfter})`,
      );
    }
  }

  // 2. Deploy P1 Secondary Resale Listing reference script (locked at unspendable holder)
  const tusdm = unitToAsset(manifest.faucet.tusdmUnit);
  const allowedQuotes = [tusdm];
  if (!manifest.listing?.refUtxo) {
    console.log("\n=== Step 2: Deploy P1 Listing Reference Script ===");
    const appliedListing = applyListingScript(
      { vaultPolicy: manifest.vault.policyId, allowedQuotes },
      env.networkId,
    );
    manifest.listing = {
      scriptHash: appliedListing.scriptHash,
      address: appliedListing.address,
      allowedQuotes,
    };
    ({ client, settings, wallet, provider } = await createSeloClientFromManifest({
      env,
      manifest,
    }));
    const refBuilt = await client.buildDeployRefScript(
      "listing",
      UNSPENDABLE_PREPROD_HOLDER,
    );
    const refTx = await signSubmitWait(
      provider,
      refBuilt.built,
      address,
      "deploy-listing-ref",
    );
    let refOut: UTxO | undefined;
    for (let i = 0; i < 15; i++) {
      try {
        const utxos = await provider.fetchUTxOs(refTx);
        refOut = utxos.find((u) => u.output.scriptRef);
        if (refOut) break;
      } catch {
        // retry
      }
      await wait(4_000);
    }
    if (!refOut) throw new Error("Failed to locate listing reference script UTxO.");
    manifest.listing.refUtxo = refOut.input;
    manifest.evidence.deployListingRef = refTx;
    saveManifest(manifest, DEPLOYMENT_FILE);
  }

  // Reload client with listingRefUtxo attached
  ({ client, settings, wallet, provider } = await createSeloClientFromManifest({
    env,
    manifest,
  }));

  // 3. Execute live Preprod P1 Secondary Resale flow:
  //    Buy 5 options from standing Call 0.20 vault -> List 5 -> Fill 2 -> Cancel 3
  if (!manifest.evidence.listingCancel) {
    console.log("\n=== Step 3: Live Preprod P1 Secondary Resale (Buy -> List -> Fill -> Cancel) ===");
    const standingCall = manifest.standing[0]!;
    const vaults = await discoverVaultsAtAddresses(
      provider,
      standingCall.vaultAddresses,
      manifest.vault.policyId,
    );
    const callVaultEntry = vaults.find(
      (v) => v.quote.seriesHash === standingCall.seriesHash && v.quote.offered >= 5n,
    );
    if (!callVaultEntry) {
      throw new Error("Could not find live standing Call 0.20 vault with >= 5 offered lots.");
    }

    // Buy 5 lots so the standing vault has open >= 5 (live backing ref for Fill!)
    // and we hold 5 authentic Call 0.20 option tokens to resell.
    const buyBuilt = await client.buildBuy({
      vaultUtxo: callVaultEntry.utxo,
      lots: 5n,
      txWindowMs: 180_000,
    });
    const buyTx = await signSubmitWait(provider, buyBuilt.built, address, "listing-seed-buy");

    // Locate the updated standing vault UTxO (now has open >= 5)
    let backingVault: UTxO | undefined;
    for (let i = 0; i < 15; i++) {
      try {
        const utxos = await provider.fetchUTxOs(buyTx);
        backingVault = utxos.find(
          (u) => parseAuthenticVault(u, manifest.vault.policyId) !== null,
        );
        if (backingVault) break;
      } catch {
        // retry
      }
      await wait(4_000);
    }
    if (!backingVault) throw new Error("Failed to locate updated backing vault after buy.");

    // List 5 options at 0.025 ADA each
    const optAsset = {
      policyId: manifest.vault.policyId,
      assetNameHex: optionTokenName(standingCall.seriesHash),
    };
    const listBuilt = await client.buildList({
      offer: optAsset,
      ask: ADA_ASSET,
      priceNum: 25_000n,
      priceDen: 1n,
      qty: 5n,
    });
    const listTx = await signSubmitWait(provider, listBuilt.built, address, "listing-create");
    manifest.evidence.listingCreate = listTx;
    saveManifest(manifest, DEPLOYMENT_FILE);

    let liveListing: UTxO | undefined;
    for (let i = 0; i < 15; i++) {
      const found = await discoverListings(provider, client.listingScript!);
      liveListing = found.find((l) => l.utxo.input.txHash === listTx)?.utxo;
      if (liveListing) break;
      await wait(4_000);
    }
    if (!liveListing) throw new Error("Failed to discover created Preprod listing.");

    // Fill 2 of 5 options against the live backing Call 0.20 vault reference
    const fillBuilt = await client.buildFill({
      listingUtxo: liveListing,
      vaultRefUtxo: backingVault,
      qty: 2n,
      txWindowMs: 180_000,
    });
    const fillTx = await signSubmitWait(provider, fillBuilt.built, address, "listing-fill");
    manifest.evidence.listingFill = fillTx;
    saveManifest(manifest, DEPLOYMENT_FILE);

    let contListing: UTxO | undefined;
    for (let i = 0; i < 15; i++) {
      const found = await discoverListings(provider, client.listingScript!);
      contListing = found.find((l) => l.utxo.input.txHash === fillTx)?.utxo;
      if (contListing) break;
      await wait(4_000);
    }
    if (!contListing) throw new Error("Failed to discover continued Preprod listing.");

    // Cancel remaining 3 options & recover 0.05 ADA proceeds
    const cancelBuilt = await client.buildCancelListing({
      listingUtxo: contListing,
    });
    const cancelTx = await signSubmitWait(
      provider,
      cancelBuilt.built,
      address,
      "listing-cancel",
    );
    manifest.evidence.listingCancel = cancelTx;
    saveManifest(manifest, DEPLOYMENT_FILE);
  }

  // 4. Verify live Preprod P1 mint-history activity (getSeriesActivity)
  console.log("\n=== Step 4: Live Preprod Mint-History Activity Check ===");
  const act = await getSeriesActivity(
    provider,
    manifest.vault.policyId,
    manifest.standing[0]!.seriesHash,
  );
  console.log("  Call 0.20 mint history:", act);

  // 5. Refresh standing vault quotes if any are under 20h remaining
  console.log("\n=== Step 5: Check & Renew Standing Vault Quotes ===");
  const { pubKeyHash, stakeCredentialHash } = deserializeAddress(address);
  const myVaultAddr = client.vaultScript.addressWithStake(
    stakeCredentialHash || undefined,
    client.networkId,
  );
  const myVaults = await discoverVaultsAtAddresses(
    provider,
    [myVaultAddr],
    manifest.vault.policyId,
  );
  const nowCheck = BigInt(await chainTime(provider));
  let renewed = 0;
  for (const { utxo, quote } of myVaults) {
    if (
      quote.datum.writer.kind === "key" &&
      quote.datum.writer.hash === pubKeyHash &&
      quote.offered > 0n &&
      quote.offerUntilMs - nowCheck < 20n * 3_600_000n
    ) {
      const nowR = client.alignSlotStart(await chainTime(provider));
      const nextUntil = BigInt(client.alignSlotStart(nowR + 23 * 3_600_000));
      const amend = await client.buildAmend({
        vaultUtxo: utxo,
        offered: quote.offered,
        premiumNum: quote.premiumNum,
        premiumDen: quote.premiumDen,
        offerUntilMs: nextUntil < quote.series.expiryMs ? nextUntil : quote.series.expiryMs,
        txWindowMs: 180_000,
      });
      await signSubmitWait(provider, amend.built, address, `renew-${renewed + 1}`);
      renewed += 1;
    }
  }
  console.log(`  Renewed ${renewed} standing vault quote(s).`);

  // 6. Wait for 10-minute Settings timelock & apply governance change on Preprod!
  if (!manifest.evidence.settingsApply && applyAfter !== null) {
    console.log(
      `\n=== Step 6: Wait for Settings Timelock (${new Date(applyAfter).toISOString()}) & Apply ===`,
    );
    await waitUntil(provider, applyAfter + 15_000, 900_000);
    const applyBuilt = await settings.apply();
    const applyTx = await signSubmitWait(
      provider,
      applyBuilt,
      address,
      "settings-apply",
    );
    manifest.evidence.settingsApply = applyTx;
    saveManifest(manifest, DEPLOYMENT_FILE);
    const finalState = await settings.read();
    console.log("  Applied Settings current params:", finalState.current);
  }

  console.log("\nAll P1 Preprod deployment & governance steps completed!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
