import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  MeshWallet,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";

import {
  ADA_ASSET,
  chainTime,
  defaultDevnetSeloParams,
  DEFAULT_MAX_OFFER_WINDOW_MS,
  DEVNET_MIN_GRANT_BUFFER_MS,
  getVault,
  launchSettings,
  pinnedVestingHash,
  ProtocolSettings,
  SeloClient,
  type SeriesTerms,
  unitToAsset,
} from "./index.js";
import { resolveNetwork, topupOnDevnet, waitForTx, waitUntil } from "./node.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function signSubmitWait(
  provider: YaciProvider,
  built: BuiltTx,
  address?: string,
): Promise<string> {
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  return built.txHash;
}

async function createWallet(provider: YaciProvider, topups: string[]) {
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
  for (const ada of topups) await topupOnDevnet(provider, address, ada);
  for (let i = 0; i < 60; i++) {
    if ((await provider.fetchAddressUTxOs(address)).length >= topups.length) break;
    await wait(1000);
  }
  return { wallet, address };
}

async function findVault(
  provider: YaciProvider,
  txHash: string,
  policyId: string,
): Promise<UTxO> {
  for (const u of await provider.fetchUTxOs(txHash)) {
    const parsed = await getVault(provider, u.input, policyId);
    if (parsed) return parsed.utxo;
  }
  throw new Error(`Vault not found in tx ${txHash}`);
}

async function main() {
  const startedAt = Date.now();
  const indexerUrl = (process.env.INDEXER_URL ?? "http://localhost:8080/api/v1/").trim();
  const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
  const provider = new YaciProvider(indexerUrl, adminUrl);

  const admin = await createWallet(provider, ["10", "5000", "5000"]);
  const writer = await createWallet(provider, ["10", "5000", "5000"]);
  const holder = await createWallet(provider, ["10", "5000", "5000"]);

  const network = await resolveNetwork(
    {
      network: "preprod",
      networkId: 0,
      provider: { kind: "yaci", url: indexerUrl, adminUrl },
      mnemonic: [],
    },
    provider,
  );

  // Setup Settings + Reference Scripts
  const launch = await launchSettings({
    provider,
    wallet: admin.wallet,
    network,
    applyDelay: 0,
    params: defaultDevnetSeloParams(admin.address),
  });
  await signSubmitWait(provider, launch.built, admin.address);
  const settings = new ProtocolSettings({
    provider,
    wallet: admin.wallet,
    network,
    deployment: launch.deployment,
  });

  const vaultParams = {
    settingsPolicy: settings.ref.policyId,
    settingsTokenName: settings.ref.tokenName,
    vestingHash: pinnedVestingHash(),
    maxOfferWindowMs: DEFAULT_MAX_OFFER_WINDOW_MS,
    minGrantBufferMs: DEVNET_MIN_GRANT_BUFFER_MS,
  };

  const adminClient = new SeloClient({
    provider,
    network,
    wallet: admin.wallet,
    settings: settings.ref,
    vaultParams,
  });
  const vRefTx = await signSubmitWait(
    provider,
    (await adminClient.buildDeployRefScript("vault", admin.address)).built,
    admin.address,
  );
  const vaultRefUtxo = (await provider.fetchUTxOs(vRefTx)).find((u) => u.output.scriptRef);

  const writerClient = new SeloClient({
    provider,
    network,
    wallet: writer.wallet,
    settings: settings.ref,
    vaultParams,
    vaultRefUtxo,
  });
  const holderClient = new SeloClient({
    provider,
    network,
    wallet: holder.wallet,
    settings: settings.ref,
    vaultParams,
    vaultRefUtxo,
  });

  // Mint 100 tUSDM to holder
  await signSubmitWait(
    provider,
    (await holderClient.buildFaucet({ token: "tUSDM", amount: 100_000_000n })).built,
    holder.address,
  );
  const tusdm = unitToAsset(writerClient.faucetScript.tusdmUnit);
  const policyId = writerClient.vaultScript.policyId;

  const now = writerClient.alignSlotStart(await chainTime(provider));
  const expiryMs = BigInt(writerClient.alignSlotStart(now + 24_000));
  const terms: SeriesTerms = {
    collateral: ADA_ASSET,
    strike: tusdm,
    lot: 1_000_000n,
    strikeNum: 1n,
    strikeDen: 5n, // 0.20 tUSDM per ADA
    expiryMs,
  };

  // --- Ending A: Exercised (100 ADA call at 0.20 tUSDM, 2 ADA premium) ---
  const wA = await writerClient.buildWrite({
    terms,
    lots: 100n,
    premiumAsset: ADA_ASSET,
    premiumNum: 20_000n,
    premiumDen: 1n,
    offerUntilMs: expiryMs,
    txWindowMs: 5_000,
  });
  const txWriteA = await signSubmitWait(provider, wA.built, writer.address);
  let vaultA = await findVault(provider, txWriteA, policyId);

  const bA = await holderClient.buildBuy({ vaultUtxo: vaultA, lots: 100n });
  const txBuyA = await signSubmitWait(provider, bA.built, holder.address);
  vaultA = await findVault(provider, txBuyA, policyId);

  const eA = await holderClient.buildExercise({ vaultUtxo: vaultA, lots: 100n });
  const txExA = await signSubmitWait(provider, eA.built, holder.address);
  vaultA = await findVault(provider, txExA, policyId);

  const rA = await writerClient.buildReclaim({ vaultUtxo: vaultA });
  const txRecA = await signSubmitWait(provider, rA.built, writer.address);

  // --- Ending B: Expired (100 ADA call at 0.20 tUSDM, 2 ADA premium, unexercised) ---
  const nowB = writerClient.alignSlotStart(await chainTime(provider));
  const expiryB = BigInt(writerClient.alignSlotStart(nowB + 22_000));
  const termsB: SeriesTerms = { ...terms, expiryMs: expiryB };

  const wB = await writerClient.buildWrite({
    terms: termsB,
    lots: 100n,
    premiumAsset: ADA_ASSET,
    premiumNum: 20_000n,
    premiumDen: 1n,
    offerUntilMs: expiryB,
    txWindowMs: 5_000,
  });
  const txWriteB = await signSubmitWait(provider, wB.built, writer.address);
  let vaultB = await findVault(provider, txWriteB, policyId);

  const bB = await holderClient.buildBuy({ vaultUtxo: vaultB, lots: 100n });
  const txBuyB = await signSubmitWait(provider, bB.built, holder.address);
  vaultB = await findVault(provider, txBuyB, policyId);

  await waitUntil(provider, Number(expiryB) + 2_000);
  const rB = await writerClient.buildReclaim({ vaultUtxo: vaultB });
  const txRecB = await signSubmitWait(provider, rB.built, writer.address);

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log("\n=== Selo Devnet Replay — 0.20 tUSDM Call on 100 ADA ===");
  console.log(`Elapsed: ${elapsedSec}s | Vault Policy: ${policyId}\n`);
  console.log("| Metric | Exercised | Expired |");
  console.log("| --- | --- | --- |");
  console.log("| Writer locked | 100 ADA | 100 ADA |");
  console.log("| Premium received by writer | 2.00 ADA | 2.00 ADA |");
  console.log("| Strike received by writer | 20.00 tUSDM | 0 tUSDM |");
  console.log("| Collateral back to writer | 0 ADA | 100 ADA |");
  console.log("| Holder received | 100 ADA | Nothing (void) |");
  console.log(
    `| Protocol fee (5 bps calc / min ADA) | ${Number(wA.intent.fee) / 1e6} ADA (1.50 ADA min output) | ${Number(wB.intent.fee) / 1e6} ADA (1.50 ADA min output) |`,
  );
  console.log(`| Write tx | \`${txWriteA}\` | \`${txWriteB}\` |`);
  console.log(`| Buy tx | \`${txBuyA}\` | \`${txBuyB}\` |`);
  console.log(`| Exercise tx | \`${txExA}\` | *(not exercised)* |`);
  console.log(`| Reclaim tx | \`${txRecA}\` | \`${txRecB}\` |`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
