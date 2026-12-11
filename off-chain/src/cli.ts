import { deserializeAddress } from "@meshsdk/core";

import {
  ADA_ASSET,
  applyVaultScript,
  chainTime,
  defaultDevnetSeloParams,
  defaultPreprodSeloParams,
  type DeploymentManifest,
  discoverAllVaults,
  getBundledSeloValidators,
  getFaucetScript,
  getVault,
  hasBundledBlueprint,
  launchSettings,
  pinnedVestingHash,
  reduceFraction,
  settingsRefFor,
  summarizeSeries,
  toJsonDto,
  unitToAsset,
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
  type SeloEnv,
  topupOnDevnet,
  waitForTx,
  waitUntil,
} from "./node.js";

function manifestPath(env: SeloEnv): string {
  return env.provider.kind === "yaci"
    ? "deployments/devnet.json"
    : DEPLOYMENT_FILE;
}

function requireEnv(): SeloEnv {
  if (!hasBundledBlueprint()) {
    throw new Error("No blueprint bundled. Run `just build` first.");
  }
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(
      `Missing required configuration: ${env.missing.join(", ")}. See .env.example.`,
    );
  }
  return env.env;
}

function parseOutRef(refStr: string): { txHash: string; outputIndex: number } {
  const [txHash, ix] = refStr.split("#");
  if (!txHash || ix === undefined || !Number.isInteger(Number(ix))) {
    throw new Error(`Invalid OutRef "${refStr}" (expected <txHash>#<index>)`);
  }
  return { txHash, outputIndex: Number(ix) };
}

async function cmdStatus(): Promise<void> {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled. Run `just build` first.");
    return;
  }
  const { vault, faucet } = getBundledSeloValidators();
  console.log("Selo bundled blueprint:");
  console.log(`  vault  (mint+spend): ${vault.length / 2} bytes`);
  console.log(`  faucet (mint):       ${faucet.length / 2} bytes`);
  console.log(`  pinned vesting hash: ${pinnedVestingHash()}`);
  console.log("");

  const env = loadEnv();
  if (!env.ok) {
    console.log("Missing environment vars (see off-chain/.env.example):");
    for (const m of env.missing) console.log(`  - ${m}`);
    return;
  }
  const path = manifestPath(env.env);
  const manifest = loadManifest(path);
  if (!manifest) {
    console.log(`Environment ready (${env.env.provider.kind}). No manifest at ${path}.`);
    console.log("Run `npx tsx src/cli.ts settings-init [applyDelayMs]` to initialize.");
    return;
  }
  const { settings } = await createSeloClientFromManifest({ env: env.env, manifest });
  console.log(`Manifest: ${path}`);
  console.log(`Vault policy ID: ${manifest.vault.policyId}`);
  console.log(`Faucet policy ID: ${manifest.faucet.policyId}`);
  try {
    const state = await settings.read();
    console.log("Settings current:", toJsonDto(state.current));
    if (state.pending) {
      console.log("Settings pending:", toJsonDto(state.pending));
    }
  } catch (err) {
    console.log("Settings unreadable:", err instanceof Error ? err.message : String(err));
  }
}

async function cmdSettingsInit(applyDelay: number): Promise<void> {
  const env = requireEnv();
  const { wallet, provider } = await createWalletFromEnv(env);
  const address = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, address, "10000")) {
    console.log(`Funded ${address.slice(0, 24)}… from Yaci devnet faucet.`);
  }
  const isDevnet = env.provider.kind === "yaci";
  const initialParams = isDevnet
    ? defaultDevnetSeloParams(address)
    : defaultPreprodSeloParams(address);

  const { built, deployment, params } = await launchSettings({
    provider,
    wallet,
    network: await resolveNetwork(env, provider),
    applyDelay,
    params: initialParams,
  });
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, address);

  const ref = settingsRefFor(deployment, env.networkId);
  const vaultParams = defaultVaultParamsFor(deployment, env.networkId, isDevnet, true);
  const appliedVault = applyVaultScript(vaultParams, env.networkId);
  const appliedFaucet = getFaucetScript();

  const manifest: DeploymentManifest = {
    network: isDevnet ? "devnet" : (env.network === "preview" ? "preview" : "preprod"),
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
    evidence: { settingsInit: built.txHash },
  };
  const path = manifestPath(env);
  saveManifest(manifest, path);
  console.log(`Settings initialized. tx=${built.txHash}`);
  console.log(`Manifest saved to ${path}`);
  console.log(`  Vault policy:  ${appliedVault.policyId}`);
  console.log(`  Faucet policy: ${appliedFaucet.policyId}`);
}

async function connectManifest() {
  const env = requireEnv();
  const path = manifestPath(env);
  const manifest = loadManifest(path);
  if (!manifest) {
    throw new Error(`Manifest missing at ${path}. Run settings-init first.`);
  }
  const ctx = await createSeloClientFromManifest({ env, manifest });
  return { ...ctx, env, manifest, path };
}

async function cmdSetPaused(paused: boolean): Promise<void> {
  const { settings, provider, wallet } = await connectManifest();
  const address = await wallet.getChangeAddress();
  const state = await settings.read();
  if (state.current.paused === paused && state.pending === null) {
    console.log(`Protocol already paused=${paused}.`);
    return;
  }
  let applyAfter: number;
  if (state.pending?.params.paused === paused) {
    applyAfter = state.pending.applyAfter;
  } else {
    const proposal = await settings.proposePaused(paused);
    await proposal.built.sign();
    await proposal.built.submit();
    console.log(`Proposed paused=${paused}: ${proposal.built.txHash}`);
    await waitForTx(provider, proposal.built.txHash, address);
    applyAfter = proposal.applyAfter;
  }
  await waitUntil(provider, applyAfter);
  const applyTx = await settings.apply();
  await applyTx.sign();
  await applyTx.submit();
  await waitForTx(provider, applyTx.txHash, address);
  console.log(`Applied paused=${paused}: ${applyTx.txHash}`);
}

async function cmdDeployRefs(): Promise<void> {
  const { client, provider, wallet, manifest, path } = await connectManifest();
  const address = await wallet.getChangeAddress();

  const vaultRef = await client.buildDeployRefScript("vault", address);
  await vaultRef.built.sign();
  await vaultRef.built.submit();
  await waitForTx(provider, vaultRef.built.txHash, address);
  const vaultUtxos = await provider.fetchUTxOs(vaultRef.built.txHash);
  const vOut = vaultUtxos.find((u) => u.output.scriptRef);
  if (!vOut) throw new Error("Failed to locate deployed vault reference script UTxO.");
  manifest.vault.refUtxo = vOut.input;

  const faucetRef = await client.buildDeployRefScript("faucet", address);
  await faucetRef.built.sign();
  await faucetRef.built.submit();
  await waitForTx(provider, faucetRef.built.txHash, address);
  const faucetUtxos = await provider.fetchUTxOs(faucetRef.built.txHash);
  const fOut = faucetUtxos.find((u) => u.output.scriptRef);
  if (!fOut) throw new Error("Failed to locate deployed faucet reference script UTxO.");
  manifest.faucet.refUtxo = fOut.input;

  saveManifest(manifest, path);
  console.log(`Deployed reference scripts and updated ${path}:`);
  console.log(`  vault ref:  ${vOut.input.txHash}#${vOut.input.outputIndex}`);
  console.log(`  faucet ref: ${fOut.input.txHash}#${fOut.input.outputIndex}`);
}

async function cmdFaucet(token: "tUSDM" | "tPROJ", amount: bigint): Promise<void> {
  const { client, provider, wallet } = await connectManifest();
  const address = await wallet.getChangeAddress();
  const { built } = await client.buildFaucet({ token, amount, recipientAddress: address });
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  console.log(`Minted ${amount} base units of ${token}. tx=${built.txHash}`);
}

async function cmdState(): Promise<void> {
  const { client, provider, manifest, wallet } = await connectManifest();
  const now = BigInt(await chainTime(provider));
  const addr = await wallet.getChangeAddress();
  const { stakeCredentialHash } = deserializeAddress(addr);
  const myVaultAddr = client.vaultScript.addressWithStake(
    stakeCredentialHash || undefined,
    client.networkId,
  );
  const fallbacks = [
    myVaultAddr,
    manifest.vault.enterpriseAddress,
    ...manifest.standing.flatMap((s) => s.vaultAddresses),
  ];
  const vaults = await discoverAllVaults(provider, manifest.vault.policyId, {
    fallbackAddresses: fallbacks,
  });
  const series = summarizeSeries(vaults, manifest.vault.policyId, now);
  console.log(JSON.stringify(toJsonDto({ vaultCount: vaults.length, series }), null, 2));
}

async function cmdWrite(args: string[]): Promise<void> {
  const [kind, lotsStr, strikeNumStr, strikeDenStr, premNumStr, expiryOffsetSecStr, offerSecStr] = args;
  if (!kind || !lotsStr || !strikeNumStr || !strikeDenStr || !premNumStr) {
    throw new Error(
      "usage: write <call|put> <lots> <strikeNum> <strikeDen> <premiumPerLot> [expiryOffsetSec=3600] [offerSec=3600]",
    );
  }
  const { client, provider, wallet, manifest } = await connectManifest();
  const now = client.alignSlotStart(await chainTime(provider));
  const expiryMs = BigInt(
    client.alignSlotStart(now + Number(expiryOffsetSecStr ?? "3600") * 1000),
  );
  const offerUntilMs = BigInt(
    client.alignSlotStart(now + Number(offerSecStr ?? "3600") * 1000),
  );
  const { num: strikeNum, den: strikeDen } = reduceFraction(
    BigInt(strikeNumStr),
    BigInt(strikeDenStr),
  );
  const tusdm = unitToAsset(manifest.faucet.tusdmUnit);
  const isCall = kind === "call";
  const terms = isCall
    ? { collateral: ADA_ASSET, strike: tusdm, lot: 1_000_000n, strikeNum, strikeDen, expiryMs }
    : { collateral: tusdm, strike: ADA_ASSET, lot: 100_000n, strikeNum, strikeDen, expiryMs };

  const { built, intent } = await client.buildWrite({
    terms,
    lots: BigInt(lotsStr),
    premiumAsset: isCall ? ADA_ASSET : tusdm,
    premiumNum: BigInt(premNumStr),
    premiumDen: 1n,
    offerUntilMs,
  });
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, await wallet.getChangeAddress());
  console.log(`Write (${kind}) confirmed: ${built.txHash}`);
  console.log(JSON.stringify(toJsonDto(intent), null, 2));
}

async function cmdBuy(refStr: string, lotsStr: string): Promise<void> {
  const { client, provider, wallet, manifest } = await connectManifest();
  const found = await getVault(provider, parseOutRef(refStr), manifest.vault.policyId);
  if (!found) throw new Error(`Authentic vault not found at ${refStr}`);
  const { built } = await client.buildBuy({
    vaultUtxo: found.utxo,
    lots: BigInt(lotsStr),
  });
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, await wallet.getChangeAddress());
  console.log(`Buy confirmed: ${built.txHash}`);
}

async function cmdExercise(refStr: string, lotsStr: string): Promise<void> {
  const { client, provider, wallet, manifest } = await connectManifest();
  const found = await getVault(provider, parseOutRef(refStr), manifest.vault.policyId);
  if (!found) throw new Error(`Authentic vault not found at ${refStr}`);
  const { built } = await client.buildExercise({
    vaultUtxo: found.utxo,
    lots: BigInt(lotsStr),
  });
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, await wallet.getChangeAddress());
  console.log(`Exercise confirmed: ${built.txHash}`);
}

async function cmdClose(refStr: string, lotsStr: string): Promise<void> {
  const { client, provider, wallet, manifest } = await connectManifest();
  const found = await getVault(provider, parseOutRef(refStr), manifest.vault.policyId);
  if (!found) throw new Error(`Authentic vault not found at ${refStr}`);
  const { built } = await client.buildClose({
    vaultUtxo: found.utxo,
    lots: BigInt(lotsStr),
  });
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, await wallet.getChangeAddress());
  console.log(`Close confirmed: ${built.txHash}`);
}

async function cmdCollect(refStr: string): Promise<void> {
  const { client, provider, wallet, manifest } = await connectManifest();
  const found = await getVault(provider, parseOutRef(refStr), manifest.vault.policyId);
  if (!found) throw new Error(`Authentic vault not found at ${refStr}`);
  const { built } = await client.buildCollect({ vaultUtxo: found.utxo });
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, await wallet.getChangeAddress());
  console.log(`Collect confirmed: ${built.txHash}`);
}

async function cmdAmend(args: string[]): Promise<void> {
  const [refStr, offeredStr, premNumStr, offerSecStr] = args;
  if (!refStr || !offeredStr || !premNumStr) {
    throw new Error("usage: amend <txHash#ix> <offered> <premiumPerLot> [offerSec=3600]");
  }
  const { client, provider, wallet, manifest } = await connectManifest();
  const found = await getVault(provider, parseOutRef(refStr), manifest.vault.policyId);
  if (!found) throw new Error(`Authentic vault not found at ${refStr}`);
  const offered = BigInt(offeredStr);
  const now = client.alignSlotStart(await chainTime(provider));
  const offerUntilMs =
    offered > 0n
      ? BigInt(client.alignSlotStart(now + Number(offerSecStr ?? "3600") * 1000))
      : 0n;
  const { built } = await client.buildAmend({
    vaultUtxo: found.utxo,
    offered,
    premiumNum: BigInt(premNumStr),
    premiumDen: 1n,
    offerUntilMs,
  });
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, await wallet.getChangeAddress());
  console.log(`Amend confirmed: ${built.txHash}`);
}

async function cmdReclaim(refStr: string): Promise<void> {
  const { client, provider, wallet, manifest } = await connectManifest();
  const found = await getVault(provider, parseOutRef(refStr), manifest.vault.policyId);
  if (!found) throw new Error(`Authentic vault not found at ${refStr}`);
  const { built } = await client.buildReclaim({ vaultUtxo: found.utxo });
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, await wallet.getChangeAddress());
  console.log(`Reclaim confirmed: ${built.txHash}`);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case undefined:
    case "status":
      await cmdStatus();
      break;
    case "settings-init":
      await cmdSettingsInit(Number(args[0] ?? "0"));
      break;
    case "pause":
      await cmdSetPaused(true);
      break;
    case "unpause":
      await cmdSetPaused(false);
      break;
    case "deploy-refs":
      await cmdDeployRefs();
      break;
    case "faucet": {
      const tok = args[0] as "tUSDM" | "tPROJ";
      if (tok !== "tUSDM" && tok !== "tPROJ") {
        throw new Error("usage: faucet <tUSDM|tPROJ> [amountBaseUnits=1000000000]");
      }
      await cmdFaucet(tok, BigInt(args[1] ?? "1000000000"));
      break;
    }
    case "write":
      await cmdWrite(args);
      break;
    case "buy":
      if (args.length < 2) throw new Error("usage: buy <txHash#ix> <lots>");
      await cmdBuy(args[0]!, args[1]!);
      break;
    case "exercise":
      if (args.length < 2) throw new Error("usage: exercise <txHash#ix> <lots>");
      await cmdExercise(args[0]!, args[1]!);
      break;
    case "close":
      if (args.length < 2) throw new Error("usage: close <txHash#ix> <lots>");
      await cmdClose(args[0]!, args[1]!);
      break;
    case "collect":
      if (args.length < 1) throw new Error("usage: collect <txHash#ix>");
      await cmdCollect(args[0]!);
      break;
    case "amend":
      await cmdAmend(args);
      break;
    case "reclaim":
      if (args.length < 1) throw new Error("usage: reclaim <txHash#ix>");
      await cmdReclaim(args[0]!);
      break;
    case "state":
      await cmdState();
      break;
    default:
      throw new Error(
        `Unknown command "${command}". Use: status | settings-init | pause | unpause | deploy-refs | faucet | write | buy | exercise | close | collect | amend | reclaim | state`,
      );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
