import { useCallback, useEffect, useRef, useState } from "react";
import { discoverAllVaults, summarizeSeries, type Quote, type SeriesSummary } from "Selo-off-chain";
import type { UTxO } from "@meshsdk/core";
import { POLL_MS, STANDING_ADDRESSES, VAULT_POLICY, provider } from "./selo";

export type VaultRow = { utxo: UTxO; quote: Quote };

type Snapshot = { vaults: VaultRow[]; series: SeriesSummary[]; at: number };

// One shared discovery loop for every page, so switching pages never re-scans the chain.
let current: Snapshot | undefined;
let inflight: Promise<Snapshot> | undefined;
const listeners = new Set<(s: Snapshot) => void>();

async function scan(): Promise<Snapshot> {
  inflight ??= (async () => {
    try {
      const vaults = await discoverAllVaults(provider, VAULT_POLICY, { fallbackAddresses: STANDING_ADDRESSES });
      const now = BigInt(Date.now());
      const snap = { vaults, series: summarizeSeries(vaults, VAULT_POLICY, now), at: Date.now() };
      current = snap;
      listeners.forEach((l) => l(snap));
      return snap;
    } finally {
      inflight = undefined;
    }
  })();
  return inflight;
}

/** Live vaults and series, refreshed every 20 s while any page is mounted. */
export function useMarket() {
  const [snap, setSnap] = useState<Snapshot | undefined>(current);
  const [error, setError] = useState<string>();
  const refresh = useCallback(() => scan().then(() => setError(undefined)).catch((e) => setError(String(e?.message ?? e))), []);

  useEffect(() => {
    listeners.add(setSnap);
    if (!current || Date.now() - current.at > POLL_MS) void refresh();
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => {
      listeners.delete(setSnap);
      clearInterval(t);
    };
  }, [refresh]);

  return { vaults: snap?.vaults, series: snap?.series, updatedAt: snap?.at, error, refresh };
}

/** Run an async loader, re-running when deps change; exposes loading/error. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const seq = useRef(0);
  const run = useCallback(() => {
    const n = ++seq.current;
    setState((s) => ({ ...s, loading: true }));
    fn()
      .then((data) => n === seq.current && setState({ data, loading: false }))
      .catch((e) => n === seq.current && setState({ error: String(e?.message ?? e), loading: false }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(run, [run]);
  return { ...state, reload: run };
}
