import { QueryClient, queryOptions, useQuery } from "@tanstack/react-query";
import { decodeSettings, discoverAllVaults, discoverVaultsAtAddresses, findSettingsUtxo, summarizeSeries, type Quote } from "Selo-off-chain";
import type { UTxO } from "@meshsdk/core";
import { NETWORK, POLL_MS, STANDING_ADDRESSES, TPROJ, TUSDM, VAULT_POLICY, manifest, provider, unitOf } from "./selo";

export type VaultRow = { utxo: UTxO; quote: Quote };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: POLL_MS, gcTime: 5 * 60_000, retry: 1 },
    mutations: { retry: false },
  },
});

export const marketKey = ["market", NETWORK, VAULT_POLICY] as const;

/**
 * The vault contract accepts any asset as collateral, strike or premium, so anyone can write an authentic vault whose
 * strike is a look-alike "tUSDM" under their own policy, which nobody could ever pay. List only vaults built from the
 * assets this deployment knows.
 */
const KNOWN_UNITS = new Set(["lovelace", unitOf(TUSDM), unitOf(TPROJ)]);

export function knownAssetsOnly(vaults: VaultRow[]): VaultRow[] {
  return vaults.filter(({ quote }) =>
    [quote.series.collateral, quote.series.strike, quote.premiumAsset].every((a) => KNOWN_UNITS.has(unitOf(a))),
  );
}

function snapshot(all: VaultRow[]) {
  const vaults = knownAssetsOnly(all);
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

/** True when two quotes ask the same premium per lot in the same asset. */
export function samePremium(a: Quote, b: Quote): boolean {
  return unitOf(a.premiumAsset) === unitOf(b.premiumAsset) && a.premiumNum * b.premiumDen === b.premiumNum * a.premiumDen;
}

/**
 * Build against `row`; if the vault was spent since the page read it (another buyer, an exercise, a renewal),
 * re-read it by its stable vault id and build once more against the fresh output. With `samePrice`, refuse to
 * switch to a fresh output whose writer changed the premium: the buyer chose the price they saw.
 */
export async function withFreshVault<T>(
  row: VaultRow,
  build: (row: VaultRow) => Promise<T>,
  { samePrice = false }: { samePrice?: boolean } = {},
): Promise<T> {
  const refreshed = async () => {
    const fresh = await freshVault(row.quote.datum.vaultId);
    if (!fresh) throw new Error("This vault was closed or sold out a moment ago. Pick another offer.");
    if (samePrice && !samePremium(row.quote, fresh.quote))
      throw new Error("The writer changed this offer's price a moment ago. Check the new price, then buy again.");
    return fresh;
  };
  // The SDK evaluates scripts locally, so a spent input only fails at submission, after the user signed.
  // Check the vault output is still unspent first (one request); if the check itself fails, carry on.
  if (!(await stillUnspent(row).catch(() => true))) row = await refreshed();
  try {
    return await build(row);
  } catch (e) {
    if (!isStaleVaultError(e)) throw e;
    return build(await refreshed());
  }
}
