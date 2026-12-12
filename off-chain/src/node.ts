import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { config as loadDotenv } from "dotenv";
import {
  BlockfrostProvider,
  customNetwork,
  MeshWallet,
  type NetworkInput,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";

import {
  DEFAULT_MAX_OFFER_WINDOW_MS,
  type DeploymentManifest,
  DEVNET_MIN_GRANT_BUFFER_MS,
  PREPROD_MIN_GRANT_BUFFER_MS,
  type VaultScriptParams,
} from "./selo/types.js";
import { pinnedVestingHash } from "./selo/scripts.js";
import { SeloClient } from "./selo/vault.js";
import {
  chainTime,
  ProtocolSettings,
  type SettingsDeployment,
  settingsRefFor,
} from "./settings.js";

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

// Demeter's Blockfrost RYO endpoint. Supports both newer `dmtr.host` (header
// auth `dmtr-api-key`) and legacy `demeter.run` (subdomain auth).
const DEFAULT_DEMETER_BASE = (network: Network) =>
  `https://cardano-${network}.blockfrost-m1.dmtr.host`;

export type ChainProvider = BlockfrostProvider | YaciProvider;

export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "demeter"; url: string; apiKey: string }
  | { kind: "blockfrost"; projectId: string };

export type SeloEnv = {
  network: Network;
  networkId: 0 | 1;
  provider: ProviderConfig;
  mnemonic: string[];
};

export type EnvResult =
  | { ok: true; env: SeloEnv }
  | { ok: false; missing: string[] };

/**
 * Load environment configuration following the cardano-init `.env` seam:
 * 1. `INDEXER_URL` set (local devnet, e.g. Yaci DevKit) -> YaciProvider.
 * 2. `BLOCKFROST_API_KEY` set -> standard BlockfrostProvider.
 * 3. `DEMETER_API_KEY` set -> Demeter Blockfrost RYO (`dmtr.host` or custom `DEMETER_URL`).
 */
export function loadEnv(
  envFiles = [".env.local", ".env", "../.env"],
): EnvResult {
  for (const path of envFiles) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }

  const network = (process.env.CARDANO_NETWORK ?? "preprod") as Network;
  const mnemonicRaw = process.env.MNEMONIC ?? "";
  const indexerUrl = (process.env.INDEXER_URL ?? "").trim();

  const missing: string[] = [];
  if (!(network in NETWORK_IDS)) {
    missing.push("CARDANO_NETWORK (one of preview|preprod|mainnet)");
  }

  const resolvedNet: Network = network in NETWORK_IDS ? network : "preprod";
  let provider: ProviderConfig;

  if (indexerUrl) {
    const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
    provider = { kind: "yaci", url: indexerUrl, adminUrl: adminUrl || undefined };
  } else if ((process.env.BLOCKFROST_API_KEY ?? "").trim()) {
    provider = {
      kind: "blockfrost",
      projectId: process.env.BLOCKFROST_API_KEY!.trim(),
    };
  } else {
    const apiKey = (process.env.DEMETER_API_KEY ?? "").trim();
    if (!apiKey) {
      missing.push(
        "DEMETER_API_KEY or BLOCKFROST_API_KEY (or start a local devnet: INDEXER_URL)",
      );
    }
    const baseUrl = (
      process.env.DEMETER_URL ?? DEFAULT_DEMETER_BASE(resolvedNet)
    )
      .trim()
      .replace(/\/+$/, "");
    provider = {
      kind: "demeter",
      url: baseUrl,
      apiKey,
    };
  }

  if (!mnemonicRaw.trim()) missing.push("MNEMONIC");
  if (missing.length > 0) return { ok: false, missing };

  return {
    ok: true,
    env: {
      network: resolvedNet,
      networkId: NETWORK_IDS[resolvedNet],
      provider,
      mnemonic: mnemonicRaw.trim().split(/\s+/),
    },
  };
}

export function createProvider(config: ProviderConfig): ChainProvider {
  if (config.kind === "yaci") {
    return config.adminUrl
      ? new YaciProvider(config.url, config.adminUrl)
      : new YaciProvider(config.url);
  }
  if (config.kind === "blockfrost") {
    return new BlockfrostProvider(config.projectId);
  }
  // Demeter Blockfrost RYO (`dmtr.host` expects `dmtr-api-key` header;
  // passing both `dmtr-api-key` and `project_id` supports either proxy mode).
  const provider = new BlockfrostProvider(config.url);
  const axios = (provider as unknown as { _axiosInstance?: { defaults?: { headers?: Record<string, string> } } })
    ._axiosInstance;
  if (axios?.defaults?.headers) {
    axios.defaults.headers["dmtr-api-key"] = config.apiKey;
    axios.defaults.headers["project_id"] = config.apiKey;
  }
  return provider;
}

export async function resolveNetwork(
  env: SeloEnv,
  provider: ChainProvider,
): Promise<NetworkInput> {
  if (env.provider.kind !== "yaci") return env.network;

  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) {
      slotLengthMs = Number(genesis.slot_length) * 1000;
    }
    if (Number(genesis?.epoch_length) > 0) {
      epochLength = Number(genesis.epoch_length);
    }
    if (Number.isSafeInteger(genesis?.network_magic)) {
      magic = genesis.network_magic;
    }
  } catch {
    // Yaci Store may not serve /genesis; default 1s slots.
  }
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("The devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

export const DEPLOYMENT_FILE = "deployments/preprod.json";

export function loadManifest(path = DEPLOYMENT_FILE): DeploymentManifest | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf-8")) as DeploymentManifest;
}

export function saveManifest(
  manifest: DeploymentManifest,
  path = DEPLOYMENT_FILE,
): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
}

export async function createWalletFromEnv(env: SeloEnv): Promise<{
  wallet: MeshWallet;
  provider: ChainProvider;
}> {
  const provider = createProvider(env.provider);
  const wallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: env.mnemonic },
  });
  await wallet.init();
  return { wallet, provider };
}

export function defaultVaultParamsFor(
  settingsDeployment: SettingsDeployment,
  networkId: 0 | 1,
  isDevnet: boolean,
  enableGrants = true,
): VaultScriptParams {
  const ref = settingsRefFor(settingsDeployment, networkId);
  return {
    settingsPolicy: ref.policyId,
    settingsTokenName: ref.tokenName,
    vestingHash: enableGrants ? pinnedVestingHash() : null,
    maxOfferWindowMs: DEFAULT_MAX_OFFER_WINDOW_MS,
    minGrantBufferMs: isDevnet
      ? DEVNET_MIN_GRANT_BUFFER_MS
      : PREPROD_MIN_GRANT_BUFFER_MS,
  };
}

export async function createSeloClientFromManifest(options: {
  env: SeloEnv;
  manifest: DeploymentManifest;
}): Promise<{
  client: SeloClient;
  settings: ProtocolSettings;
  wallet: MeshWallet;
  provider: ChainProvider;
}> {
  const { env, manifest } = options;
  const { wallet, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);

  const settingsDeployment: SettingsDeployment = {
    seedUtxo: manifest.settings.seedUtxo,
    authKeyHash: manifest.settings.authKeyHash,
    applyDelay: manifest.settings.applyDelay,
  };
  const settings = new ProtocolSettings({
    provider,
    wallet,
    network,
    deployment: settingsDeployment,
  });

  const vaultParams: VaultScriptParams = {
    settingsPolicy: manifest.settings.policyId,
    settingsTokenName: manifest.settings.tokenName,
    vestingHash: manifest.vault.params.vestingHash,
    maxOfferWindowMs: BigInt(manifest.vault.params.maxOfferWindowMs),
    minGrantBufferMs: BigInt(manifest.vault.params.minGrantBufferMs),
  };

  let vaultRefUtxo: UTxO | undefined;
  if (manifest.vault.refUtxo) {
    try {
      const utxos = await provider.fetchUTxOs(
        manifest.vault.refUtxo.txHash,
        manifest.vault.refUtxo.outputIndex,
      );
      vaultRefUtxo = utxos.find(
        (u) => u.input.outputIndex === manifest.vault.refUtxo!.outputIndex,
      );
    } catch {
      // Fallback to inline script when reference UTxO cannot be fetched.
    }
  }

  let faucetRefUtxo: UTxO | undefined;
  if (manifest.faucet.refUtxo) {
    try {
      const utxos = await provider.fetchUTxOs(
        manifest.faucet.refUtxo.txHash,
        manifest.faucet.refUtxo.outputIndex,
      );
      faucetRefUtxo = utxos.find(
        (u) => u.input.outputIndex === manifest.faucet.refUtxo!.outputIndex,
      );
    } catch {
      // Fallback to inline script.
    }
  }

  let listingRefUtxo: UTxO | undefined;
  if (manifest.listing?.refUtxo) {
    try {
      const utxos = await provider.fetchUTxOs(
        manifest.listing.refUtxo.txHash,
        manifest.listing.refUtxo.outputIndex,
      );
      listingRefUtxo = utxos.find(
        (u) => u.input.outputIndex === manifest.listing!.refUtxo!.outputIndex,
      );
    } catch {
      // Fallback to inline script.
    }
  }

  const client = new SeloClient({
    provider,
    network,
    wallet,
    settings: settings.ref,
    vaultParams,
    vaultRefUtxo,
    faucetRefUtxo,
    listingAllowedQuotes: manifest.listing?.allowedQuotes,
    listingRefUtxo,
  });

  return { client, settings, wallet, provider };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitForTx(
  provider: ChainProvider,
  txHash: string,
  address?: string,
  timeoutMs = 180_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const utxos = await provider.fetchUTxOs(txHash);
      if (
        utxos.length > 0 &&
        (address === undefined ||
          (await provider.fetchAddressUTxOs(address)).some(
            (u) => u.input.txHash === txHash,
          ))
      ) {
        return;
      }
    } catch {
      // Not indexed yet.
    }
    await wait(2000);
  }
  throw new Error(`tx ${txHash} was not confirmed in time`);
}

export async function waitUntil(
  provider: ChainProvider,
  timeMs: number,
  timeoutMs = 600_000,
): Promise<void> {
  const ms = timeMs - Date.now();
  if (ms > 0) await wait(ms);
  const deadline = Date.now() + timeoutMs;
  while ((await chainTime(provider)) < timeMs) {
    if (Date.now() > deadline) {
      throw new Error("The chain did not advance in time");
    }
    await wait(2000);
  }
}

export async function topupOnDevnet(
  provider: ChainProvider,
  address: string,
  ada: string,
  maxAttempts = 8,
): Promise<boolean> {
  if (!(provider instanceof YaciProvider)) return false;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await provider.addressTopup(address, ada);
      return true;
    } catch (err) {
      lastErr = err;
      // Yaci's single-UTxO genesis faucet returns HTTP 500 if a prior topup tx
      // is still confirming; wait one block and retry cleanly.
      if (attempt < maxAttempts) await wait(2_000);
    }
  }
  throw lastErr;
}
