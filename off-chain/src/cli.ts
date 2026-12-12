import { deserializeAddress } from "@meshsdk/core";

import {
  ADA_ASSET,
  applyListingScript,
  applyVaultScript,
  beaconTokenName,
  chainTime,
  defaultDevnetSeloParams,
  defaultPreprodSeloParams,
  type DeploymentManifest,
  discoverAllVaults,
  discoverListings,
  discoverVaultsAtAddresses,
  getBundledSeloValidators,
  getFaucetScript,
  getSeriesActivity,
  getVault,
  hasBundledBlueprint,
  launchSettings,
  optionTokenName,
  pinnedVestingHash,
  reduceFraction,
  seriesHash,
  settingsRefFor,
  summarizeSeries,
  toJsonDto,
  unitToAsset,
  validateSeloParams,
  type SeriesTerms,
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

/** Standing Preprod series expiry: 31 January 2027 08:00:00 UTC. */
const STANDING_EXPIRY_MS = 1_801_382_400_000n;
const TWENTY_THREE_HOURS_MS = 23 * 3_600_000;
/**
 * Validity window for renewals. The SDK's 60 s default is measured from the latest block, which can already be
 * 20 to 60 s old, so a renewal can lapse in the mempool before any block includes it and be dropped silently.
 * The offer deadline is hours away, so the window still ends well before it, as the validator requires.
 */
const RENEW_TX_WINDOW_MS = 10 * 60_000;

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
    network: isDevnet ? "devnet" : env.network === "preview" ? "preview" : "preprod",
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

async function cmdSettingsPropose(args: string[]): Promise<void> {
  const [feeBpsStr, minDurStr, maxDurStr, minDepStr, pausedStr] = args;
  if (!feeBpsStr) {
    throw new Error(
      "usage: settings-propose <feeBps> [minDurationMs] [maxDurationMs] [minDepositLovelace] [paused=false]",
    );
  }
  const { settings, provider, wallet } = await connectManifest();
  const state = await settings.read();
  const nextParams = {
    ...state.current,
    feeBps: BigInt(feeBpsStr),
    minDurationMs: minDurStr ? BigInt(minDurStr) : state.current.minDurationMs,
    maxDurationMs: maxDurStr ? BigInt(maxDurStr) : state.current.maxDurationMs,
    minDepositLovelace: minDepStr
      ? BigInt(minDepStr)
      : state.current.minDepositLovelace,
    paused: pausedStr !== undefined ? pausedStr === "true" : state.current.paused,
  };
  validateSeloParams(nextParams);

  const proposal = await settings.propose(nextParams);
  await proposal.built.sign();
  await proposal.built.submit();
  await waitForTx(provider, proposal.built.txHash, await wallet.getChangeAddress());
  console.log(`Settings change proposed: ${proposal.built.txHash}`);
  console.log(
    `  Earliest apply time: ${new Date(proposal.applyAfter).toISOString()} (${proposal.applyAfter})`,
  );
  console.log("  Proposed params:", toJsonDto(nextParams));
}

async function cmdSettingsApply(): Promise<void> {
  const { settings, provider, wallet } = await connectManifest();
  const state = await settings.read();
  if (!state.pending) {
    throw new Error("No pending Settings proposal to apply.");
  }
  const now = await chainTime(provider);
  if (now < state.pending.applyAfter) {
    console.log(
      `Waiting until ${new Date(state.pending.applyAfter).toISOString()} to apply pending proposal…`,
    );
    await waitUntil(provider, state.pending.applyAfter);
  }
  const built = await settings.apply();
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, await wallet.getChangeAddress());
  console.log(`Settings change applied: ${built.txHash}`);
  console.log("  Current params:", toJsonDto((await settings.read()).current));
}

async function cmdDeployRefs(): Promise<void> {
  const { client, provider, wallet, env, manifest, path } = await connectManifest();
  const address = await wallet.getChangeAddress();

  const holderAddr =
    env.provider.kind === "yaci"
      ? address
      : "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t";

  const vaultRef = await client.buildDeployRefScript("vault", holderAddr);
  await vaultRef.built.sign();
  await vaultRef.built.submit();
  await waitForTx(provider, vaultRef.built.txHash, address);
  const vaultUtxos = await provider.fetchUTxOs(vaultRef.built.txHash);
  const vOut = vaultUtxos.find((u) => u.output.scriptRef);
  if (!vOut) throw new Error("Failed to locate deployed vault reference script UTxO.");
  manifest.vault.refUtxo = vOut.input;

  const faucetRef = await client.buildDeployRefScript("faucet", holderAddr);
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
  if (kind !== "call" && kind !== "put") {
    throw new Error(`Invalid option kind "${kind}" (expected "call" or "put")`);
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

async function cmdGrant(args: string[]): Promise<void> {
  const [
    beneficiaryAddr,
    lotsStr,
    strikeNumStr,
    strikeDenStr,
    startSecStr,
    endSecStr,
    expirySecStr,
    recoverySecStr,
  ] = args;
  if (!beneficiaryAddr || !lotsStr || !strikeNumStr || !strikeDenStr) {
    throw new Error(
      "usage: grant <beneficiaryBech32> <lots> <strikeNum> <strikeDen> [startOffsetSec=120] [endOffsetSec=900] [expiryOffsetSec=2400] [recoveryOffsetSec=3000]",
    );
  }
  const { client, provider, wallet, manifest } = await connectManifest();
  const { pubKeyHash } = deserializeAddress(beneficiaryAddr);
  if (!pubKeyHash) {
    throw new Error("Beneficiary address must carry a payment key hash.");
  }
  const now = client.alignSlotStart(await chainTime(provider));
  const startTimeMs = BigInt(client.alignSlotStart(now + Number(startSecStr ?? "120") * 1000));
  const endTimeMs = BigInt(client.alignSlotStart(now + Number(endSecStr ?? "900") * 1000));
  const expiryMs = BigInt(client.alignSlotStart(now + Number(expirySecStr ?? "2400") * 1000));
  const recoveryTimeMs = BigInt(
    client.alignSlotStart(now + Number(recoverySecStr ?? "3000") * 1000),
  );
  const { num: strikeNum, den: strikeDen } = reduceFraction(
    BigInt(strikeNumStr),
    BigInt(strikeDenStr),
  );
  const tproj = unitToAsset(manifest.faucet.tprojUnit);
  const tusdm = unitToAsset(manifest.faucet.tusdmUnit);
  const terms: SeriesTerms = {
    collateral: tproj,
    strike: tusdm,
    lot: 1_000_000n,
    strikeNum,
    strikeDen,
    expiryMs,
  };

  const { built, intent } = await client.buildGrant({
    terms,
    lots: BigInt(lotsStr),
    beneficiary: { kind: "key", hash: pubKeyHash },
    schedule: { startTimeMs, endTimeMs, recoveryTimeMs },
  });
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, await wallet.getChangeAddress());
  console.log(`Verified tPROJ WriteGrant confirmed: ${built.txHash}`);
  console.log(JSON.stringify(toJsonDto(intent), null, 2));
}

async function cmdSeedPreprod(args: string[]): Promise<void> {
  const lotsPerVault = BigInt(args[0] ?? "500");
  const vaultsPerSeries = Number(args[1] ?? "4");
  const { client, provider, wallet, manifest, path } = await connectManifest();
  const address = await wallet.getChangeAddress();
  const { stakeCredentialHash } = deserializeAddress(address);
  const vaultAddr = client.vaultScript.addressWithStake(
    stakeCredentialHash || undefined,
    client.networkId,
  );
  const tusdm = unitToAsset(manifest.faucet.tusdmUnit);

  const defs: Array<{
    label: string;
    terms: SeriesTerms;
    premiumAsset: typeof ADA_ASSET;
    premiumNum: bigint;
  }> = [
    {
      label: "ADA-tUSDM Call 0.20 (31 Jan 2027)",
      terms: {
        collateral: ADA_ASSET,
        strike: tusdm,
        lot: 1_000_000n,
        strikeNum: 1n,
        strikeDen: 5n,
        expiryMs: STANDING_EXPIRY_MS,
      },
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
      },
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
      },
      premiumAsset: tusdm,
      premiumNum: 5_000n,
    },
  ];

  const standing: DeploymentManifest["standing"] = [];
  for (const def of defs) {
    const sh = seriesHash(def.terms);
    const bName = beaconTokenName(sh);
    const oName = optionTokenName(sh);
    console.log(`Seeding ${def.label} (${vaultsPerSeries} vaults x ${lotsPerVault} lots)…`);

    for (let i = 0; i < vaultsPerSeries; i++) {
      const now = client.alignSlotStart(await chainTime(provider));
      const offerUntilMs = BigInt(client.alignSlotStart(now + TWENTY_THREE_HOURS_MS));
      const { built } = await client.buildWrite({
        terms: def.terms,
        lots: lotsPerVault,
        premiumAsset: def.premiumAsset,
        premiumNum: def.premiumNum,
        premiumDen: 1n,
        offerUntilMs,
      });
      await built.sign();
      await built.submit();
      await waitForTx(provider, built.txHash, address);
      console.log(`  vault ${i + 1}/${vaultsPerSeries}: ${built.txHash}`);
    }

    standing.push({
      label: def.label,
      seriesHash: sh,
      optionUnit: manifest.vault.policyId + oName,
      beaconUnit: manifest.vault.policyId + bName,
      terms: toJsonDto(def.terms) as Record<string, unknown>,
      vaultAddresses: [vaultAddr],
    });
  }

  manifest.standing = standing;
  saveManifest(manifest, path);
  console.log(`Standing series recorded in ${path}.`);
}

async function cmdRenewQuotes(hoursArg?: string): Promise<void> {
  const hours = hoursArg ? Number(hoursArg) : 23;
  if (!Number.isFinite(hours) || hours <= 0 || hours > 24) {
    throw new Error("usage: renew-quotes [hours=23] (must be between 1 and 24)");
  }
  const renewWindowMs = Math.min(Math.floor(hours * 3_600_000), TWENTY_THREE_HOURS_MS + 3_000_000);
  const { client, provider, wallet, manifest } = await connectManifest();
  const address = await wallet.getChangeAddress();
  const { pubKeyHash, stakeCredentialHash } = deserializeAddress(address);
  const myVaultAddr = client.vaultScript.addressWithStake(
    stakeCredentialHash || undefined,
    client.networkId,
  );
  const vaults = await discoverVaultsAtAddresses(
    provider,
    [myVaultAddr],
    manifest.vault.policyId,
  );
  let renewed = 0;
  for (const { utxo, quote } of vaults) {
    if (
      quote.datum.writer.kind !== "key" ||
      quote.datum.writer.hash !== pubKeyHash ||
      quote.offered === 0n
    ) {
      continue;
    }
    const now = client.alignSlotStart(await chainTime(provider));
    const maxUntil = BigInt(client.alignSlotStart(now + renewWindowMs));
    const nextUntil =
      maxUntil < quote.series.expiryMs ? maxUntil : quote.series.expiryMs;
    if (nextUntil <= BigInt(now + RENEW_TX_WINDOW_MS + 120_000)) continue;

    const { built } = await client.buildAmend({
      vaultUtxo: utxo,
      offered: quote.offered,
      premiumNum: quote.premiumNum,
      premiumDen: quote.premiumDen,
      offerUntilMs: nextUntil,
      txWindowMs: RENEW_TX_WINDOW_MS,
    });
    await built.sign();
    await built.submit();
    // Wait out the whole validity window: until it closes, the transaction can still land.
    await waitForTx(provider, built.txHash, address, RENEW_TX_WINDOW_MS + 60_000);
    console.log(
      `Renewed ${utxo.input.txHash}#${utxo.input.outputIndex} -> ${built.txHash} (until ${new Date(Number(nextUntil)).toISOString()})`,
    );
    renewed += 1;
  }
  console.log(`Renewed ${renewed} vault quote(s).`);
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

async function cmdDeployListing(): Promise<void> {
  const { provider, wallet, env, manifest, path } = await connectManifest();
  const address = await wallet.getChangeAddress();
  const tusdm = unitToAsset(manifest.faucet.tusdmUnit);
  const allowedQuotes = [tusdm];
  const appliedListing = applyListingScript(
    { vaultPolicy: manifest.vault.policyId, allowedQuotes },
    env.networkId,
  );
  manifest.listing = {
    scriptHash: appliedListing.scriptHash,
    address: appliedListing.address,
    allowedQuotes,
  };
  const { client } = await createSeloClientFromManifest({ env, manifest });
  const holderAddr =
    env.provider.kind === "yaci"
      ? address
      : "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t";
  const refBuilt = await client.buildDeployRefScript("listing", holderAddr);
  await refBuilt.built.sign();
  await refBuilt.built.submit();
  await waitForTx(provider, refBuilt.built.txHash, address);
  const utxos = await provider.fetchUTxOs(refBuilt.built.txHash);
  const lOut = utxos.find((u) => u.output.scriptRef);
  if (!lOut) throw new Error("Failed to locate deployed listing reference script UTxO.");
  manifest.listing.refUtxo = lOut.input;
  manifest.evidence.deployListingRef = refBuilt.built.txHash;
  saveManifest(manifest, path);
  console.log(`Deployed P1 listing script and updated ${path}:`);
  console.log(`  scriptHash: ${appliedListing.scriptHash}`);
  console.log(`  address:    ${appliedListing.address}`);
  console.log(`  refUtxo:    ${lOut.input.txHash}#${lOut.input.outputIndex}`);
}

async function cmdList(args: string[]): Promise<void> {
  const [seriesHashArg, qtyStr, askKind, priceNumStr, priceDenStr] = args;
  if (!seriesHashArg || !qtyStr || !askKind || !priceNumStr) {
    throw new Error("usage: list <seriesHash> <qty> <ada|tusdm> <priceNum> [priceDen=1]");
  }
  const { client, provider, wallet, manifest } = await connectManifest();
  const ask = askKind === "ada" ? ADA_ASSET : unitToAsset(manifest.faucet.tusdmUnit);
  const offer = {
    policyId: manifest.vault.policyId,
    assetNameHex: optionTokenName(seriesHashArg),
  };
  const { built } = await client.buildList({
    offer,
    ask,
    priceNum: BigInt(priceNumStr),
    priceDen: BigInt(priceDenStr ?? "1"),
    qty: BigInt(qtyStr),
  });
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, await wallet.getChangeAddress());
  console.log(`Listing created: ${built.txHash}`);
}

async function cmdFill(args: string[]): Promise<void> {
  const [listingRefStr, vaultRefStr, qtyStr] = args;
  if (!listingRefStr || !vaultRefStr || !qtyStr) {
    throw new Error("usage: fill <listingTx#ix> <vaultRefTx#ix> <qty>");
  }
  const { client, provider, wallet, manifest } = await connectManifest();
  const lRef = parseOutRef(listingRefStr);
  const lUtxos = await provider.fetchUTxOs(lRef.txHash, lRef.outputIndex);
  const listingUtxo = lUtxos.find((u) => u.input.outputIndex === lRef.outputIndex);
  if (!listingUtxo) throw new Error(`Listing UTxO not found at ${listingRefStr}`);
  const vault = await getVault(provider, parseOutRef(vaultRefStr), manifest.vault.policyId);
  if (!vault) throw new Error(`Authentic vault not found at ${vaultRefStr}`);
  const { built } = await client.buildFill({
    listingUtxo,
    vaultRefUtxo: vault.utxo,
    qty: BigInt(qtyStr),
  });
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, await wallet.getChangeAddress());
  console.log(`Listing filled: ${built.txHash}`);
}

async function cmdCancel(refStr: string): Promise<void> {
  const { client, provider, wallet } = await connectManifest();
  const lRef = parseOutRef(refStr);
  const lUtxos = await provider.fetchUTxOs(lRef.txHash, lRef.outputIndex);
  const listingUtxo = lUtxos.find((u) => u.input.outputIndex === lRef.outputIndex);
  if (!listingUtxo) throw new Error(`Listing UTxO not found at ${refStr}`);
  const { built } = await client.buildCancelListing({ listingUtxo });
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, await wallet.getChangeAddress());
  console.log(`Listing canceled: ${built.txHash}`);
}

async function cmdActivity(seriesHashArg?: string): Promise<void> {
  const { client, provider, manifest } = await connectManifest();
  const hashes = seriesHashArg
    ? [seriesHashArg]
    : manifest.standing.map((s) => s.seriesHash);
  const activities = await Promise.all(
    hashes.map((sh) => getSeriesActivity(provider, manifest.vault.policyId, sh)),
  );
  const listings = client.listingScript
    ? await discoverListings(provider, client.listingScript)
    : [];
  console.log(
    JSON.stringify(
      toJsonDto({
        seriesActivity: activities,
        activeListingCount: listings.length,
      }),
      null,
      2,
    ),
  );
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
    case "settings-propose":
      await cmdSettingsPropose(args);
      break;
    case "settings-apply":
      await cmdSettingsApply();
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
    case "grant":
      await cmdGrant(args);
      break;
    case "seed-preprod":
      await cmdSeedPreprod(args);
      break;
    case "renew-quotes":
      await cmdRenewQuotes(args[0]);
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
    case "deploy-listing":
      await cmdDeployListing();
      break;
    case "list":
      await cmdList(args);
      break;
    case "fill":
      await cmdFill(args);
      break;
    case "cancel":
      if (args.length < 1) throw new Error("usage: cancel <listingTx#ix>");
      await cmdCancel(args[0]!);
      break;
    case "activity":
      await cmdActivity(args[0]);
      break;
    case "state":
      await cmdState();
      break;
    default:
      throw new Error(
        `Unknown command "${command}". Use: status | settings-init | settings-propose | settings-apply | pause | unpause | deploy-refs | deploy-listing | faucet | write | grant | seed-preprod | renew-quotes | buy | exercise | close | collect | amend | reclaim | list | fill | cancel | activity | state`,
      );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
