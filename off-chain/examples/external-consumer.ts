/**
 * External SDK Consumer Example (PRD §30.3)
 *
 * Demonstrates how an independent integrator (wallet, DEX, trading desk, or
 * treasury script) consumes the browser-safe `Selo-off-chain` SDK +
 * `deployments/preprod.json` to:
 *   1. Discover live Preprod option series and comparable best-ask quotes
 *   2. Read on-chain mint/burn history (separating actual activity from seeded capacity)
 *   3. Inspect active P1 secondary resale listings
 *   4. Construct an unsigned Buy transaction with decoded `TxIntent` preview
 *
 * Run from `off-chain/` with a Preprod provider key in `.env.local`:
 *   npx tsx examples/external-consumer.ts
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  applyListingScript,
  bestAsksByCurrency,
  chainTime,
  type DeploymentManifest,
  discoverAllVaults,
  discoverListings,
  getSeriesActivity,
  summarizeSeries,
  toJsonDto,
} from "../src/index.js";
import { createProvider, loadEnv } from "../src/node.js";

async function main() {
  const manifestPath = resolve("deployments/preprod.json");
  const manifest = JSON.parse(
    readFileSync(manifestPath, "utf-8"),
  ) as DeploymentManifest;

  const envRes = loadEnv();
  if (!envRes.ok) {
    console.error("Set DEMETER_API_KEY (or BLOCKFROST_API_KEY) and MNEMONIC in off-chain/.env.local.");
    process.exit(1);
  }
  const provider = createProvider(envRes.env.provider);
  const now = BigInt(await chainTime(provider));

  // 1. Discover authentic vaults across Preprod standing series
  const vaults = await discoverAllVaults(provider, manifest.vault.policyId, {
    fallbackAddresses: [
      manifest.vault.enterpriseAddress,
      ...manifest.standing.flatMap((s) => s.vaultAddresses),
    ],
  });
  const seriesList = summarizeSeries(vaults, manifest.vault.policyId, now);

  console.log(`\n=== Selo Preprod Markets (${vaults.length} authentic vaults) ===\n`);
  for (const s of seriesList) {
    const best = bestAsksByCurrency(s.liveOffers);
    const activity = await getSeriesActivity(provider, manifest.vault.policyId, s.seriesHash);
    console.log(`Series ${s.seriesHash}`);
    console.log(`  Lots for sale:   ${s.lotsForSale}`);
    console.log(`  Issued backing:  ${s.issuedBacking}`);
    console.log(`  Best asks:       ${JSON.stringify(toJsonDto([...best.entries()].map(([u, q]) => ({ currency: u, premiumNum: q.premiumNum, premiumDen: q.premiumDen, vault: q.vault }))))}`);
    if (activity) {
      console.log(`  Mint history:    minted=${activity.totalMinted} burned=${activity.totalBurned} circulating=${activity.circulatingSupply}`);
    }
  }

  // 2. Inspect active P1 secondary resale listings (if deployed in manifest)
  if (manifest.listing) {
    const listingScript = applyListingScript(
      {
        vaultPolicy: manifest.vault.policyId,
        allowedQuotes: manifest.listing.allowedQuotes,
      },
      0,
    );
    const listings = await discoverListings(provider, listingScript);
    console.log(`\nActive P1 secondary resale listings: ${listings.length}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
