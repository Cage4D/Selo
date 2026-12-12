import { QueryClient, queryOptions, useQuery } from "@tanstack/react-query";
import { decodeSettings, discoverAllVaults, discoverVaultsAtAddresses, findSettingsUtxo, summarizeSeries, type Quote } from "Selo-off-chain";
import type { UTxO } from "@meshsdk/core";
import { NETWORK, POLL_MS, STANDING_ADDRESSES, VAULT_POLICY, manifest, provider } from "./selo";

export type VaultRow = { utxo: UTxO; quote: Quote };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: POLL_MS, gcTime: 5 * 60_000, retry: 1 },
    mutations: { retry: false },
  },
});

export const marketKey = ["market", NETWORK, VAULT_POLICY] as const;

function snapshot(vaults: VaultRow[]) {
  return { vaults, series: summarizeSeries(vaults, VAULT_POLICY, BigInt(Date.now())) };
}

// Discovery looks up asset holders before reading their vaults. On a cold
// visit the known addresses give us a verified, explicitly partial view first.
// The full scan reads those addresses again at the end for up-to-date terms.
export const previewQuery = queryOptions({
  queryKey: [...marketKey, "standing", STANDING_ADDRESSES],
  queryFn: async () => snapshot(await discoverVaultsAtAddresses(provider, STANDING_ADDRESSES, VAULT_POLICY)),
  retry: false,
  refetchOnWindowFocus: false,
});

export const marketQuery = queryOptions({
  queryKey: [...marketKey, "all"],
  queryFn: async () => snapshot(await discoverAllVaults(provider, VAULT_POLICY, {
    fallbackAddresses: STANDING_ADDRESSES,
  })),
  refetchInterval: POLL_MS,
  refetchIntervalInBackground: false,
});

export function preloadMarket() {
  if (STANDING_ADDRESSES.length && !queryClient.getQueryData(marketQuery.queryKey)) {
    void queryClient.prefetchQuery(previewQuery);
  }
  void queryClient.prefetchQuery(marketQuery);
}

export function useMarket({ preview = false, enabled = true } = {}) {
  const full = useQuery({ ...marketQuery, enabled });
  const early = useQuery({
    ...previewQuery,
    enabled: enabled && preview && !full.data && STANDING_ADDRESSES.length > 0,
  });
  const partial = preview && !full.data && !!early.data?.vaults.length;
  const data = partial ? early.data : full.data;
  return {
    vaults: data?.vaults,
    series: data?.series,
    updatedAt: (partial ? early.dataUpdatedAt : full.dataUpdatedAt) || undefined,
    partial,
    loading: !data && full.isLoading,
    fetching: full.isFetching,
    error: full.isPaused ? "Waiting for a network connection." : full.error?.message,
    refresh: () => full.refetch({ cancelRefetch: false }),
  };
}

export function balanceQuery(address?: string) {
  return queryOptions({
    queryKey: ["balance", NETWORK, address],
    enabled: !!address,
    // Allow time for the connected wallet to subscribe after the first read.
    gcTime: POLL_MS,
    queryFn: async () => {
      if (!address) throw new Error("No wallet connected.");
      const utxos = await provider.fetchAddressUTxOs(address);
      const balance = new Map<string, bigint>();
      for (const { output } of utxos) {
        for (const { unit, quantity } of output.amount) {
          balance.set(unit, (balance.get(unit) ?? 0n) + BigInt(quantity));
        }
      }
      return balance;
    },
  });
}

/** Live protocol Settings (fee, pause, bounds, any pending change) read from the ContractsLibrary Settings UTxO. */
export const settingsQuery = queryOptions({
  queryKey: ["settings", NETWORK, manifest.settings.policyId],
  queryFn: async () => {
    const utxo = await findSettingsUtxo(provider, {
      policyId: manifest.settings.policyId,
      tokenName: manifest.settings.tokenName,
      address: manifest.settings.address,
    });
    if (!utxo?.output.plutusData) throw new Error("Settings UTxO not found.");
    return { ...decodeSettings(utxo.output.plutusData, 0).state, utxo: utxo.input };
  },
  staleTime: 60_000,
});

/** True when an error means a vault UTxO was spent (bought from, exercised, amended) after we read it. */
export function isStaleVaultError(e: unknown): boolean {
  const code = (e as { code?: string })?.code;
  const msg = e instanceof Error ? e.message : String(e);
  return code === "STALE_INPUT" || /BadInputsUTxO|already (been )?spent|UTxO.*(not found|unknown)|unknown (transaction )?input|input.*(missing|spent)/i.test(msg);
}

async function stillUnspent(row: VaultRow): Promise<boolean> {
  const { txHash, outputIndex } = row.utxo.input;
  const utxos = await provider.fetchAddressUTxOs(row.quote.address);
  return utxos.some((u) => u.input.txHash === txHash && u.input.outputIndex === outputIndex);
}

/** Re-scan the market and return the latest UTxO of the vault with this stable id (undefined if it closed). */
export async function freshVault(vaultId: string): Promise<VaultRow | undefined> {
  await queryClient.refetchQueries({ queryKey: marketQuery.queryKey });
  return queryClient.getQueryData(marketQuery.queryKey)?.vaults.find((v) => v.quote.datum.vaultId === vaultId);
}

/**
 * Build against `row`; if the vault was spent since the page read it (another buyer, an exercise, a renewal),
 * re-read it by its stable vault id and build once more against the fresh output.
 */
export async function withFreshVault<T>(row: VaultRow, build: (row: VaultRow) => Promise<T>): Promise<T> {
  // The SDK evaluates scripts locally, so a spent input only fails at submission, after the user signed.
  // Check the vault output is still unspent first (one request); if the check itself fails, carry on.
  if (!(await stillUnspent(row).catch(() => true))) {
    const fresh = await freshVault(row.quote.datum.vaultId);
    if (!fresh) throw new Error("This vault was closed or sold out a moment ago. Pick another offer.");
    row = fresh;
  }
  try {
    return await build(row);
  } catch (e) {
    if (!isStaleVaultError(e)) throw e;
    const fresh = await freshVault(row.quote.datum.vaultId);
    if (!fresh) throw new Error("This vault was closed or sold out a moment ago. Pick another offer.");
    return build(fresh);
  }
}
