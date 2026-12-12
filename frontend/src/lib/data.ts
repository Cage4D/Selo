import { QueryClient, queryOptions, useQuery } from "@tanstack/react-query";
import { discoverAllVaults, discoverVaultsAtAddresses, summarizeSeries, type Quote } from "Selo-off-chain";
import type { UTxO } from "@meshsdk/core";
import { NETWORK, POLL_MS, STANDING_ADDRESSES, VAULT_POLICY, provider } from "./selo";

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
    fetching: full.isFetching,
    error: full.isPaused ? "Waiting for a network connection." : full.error?.message,
    refresh: () => full.refetch({ cancelRefetch: false }),
  };
}

export function balanceQuery(address?: string) {
  return queryOptions({
    queryKey: ["balance", NETWORK, address],
    enabled: !!address,
    // Discard balances as soon as the wallet disconnects or switches accounts.
    gcTime: 0,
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
