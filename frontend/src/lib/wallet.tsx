import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { SeloClient } from "Selo-off-chain";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { balanceQuery } from "./data";
import { makeClient } from "./selo";

/** The subset of a CIP-30 wallet API we use. */
type Cip30Api = {
  getNetworkId(): Promise<number>;
  getChangeAddress(): Promise<string>;
  getUtxos(): Promise<string[] | undefined>;
  getCollateral?(): Promise<string[] | undefined>;
  experimental?: { getCollateral?(): Promise<string[] | undefined> };
  signTx(tx: string, partial?: boolean): Promise<string>;
  submitTx(tx: string): Promise<string>;
};
type Cip30Entry = { name: string; icon: string; apiVersion?: string; enable(): Promise<Cip30Api> };

/** window.cardano, typed for what we read (Mesh declares its own narrower type). */
const cardano = () => (window as unknown as { cardano?: Record<string, Cip30Entry | undefined> }).cardano;

export type InstalledWallet = { id: string; name: string; icon: string };

export function installedWallets(): InstalledWallet[] {
  const c = cardano() ?? {};
  return Object.entries(c)
    .filter(([, w]) => w && typeof w === "object" && typeof w.enable === "function" && w.name)
    .map(([id, w]) => ({ id, name: w!.name, icon: w!.icon }))
    .filter((w, i, all) => all.findIndex((x) => x.name === w.name) === i);
}

export type Balance = Map<string, bigint>;

type WalletState = {
  walletId?: string;
  address?: string;
  networkId?: number;
  client?: SeloClient;
  balance: Balance;
  hasCollateral?: boolean;
  error?: string;
  connecting: boolean;
  connect(id: string): Promise<void>;
  disconnect(): void;
  refresh(): Promise<void>;
};

const Ctx = createContext<WalletState | null>(null);
const STORAGE_KEY = "selo.wallet";
const emptyBalance: Balance = new Map();

export function WalletProvider({ children }: { children: ReactNode }) {
  const [walletId, setWalletId] = useState<string>();
  const [address, setAddress] = useState<string>();
  const [networkId, setNetworkId] = useState<number>();
  const [client, setClient] = useState<SeloClient>();
  const cache = useQueryClient();
  const { data: balance = emptyBalance, error: balanceError } = useQuery(balanceQuery(address));
  const [hasCollateral, setHasCollateral] = useState<boolean>();
  const [error, setError] = useState<string>();
  const [connecting, setConnecting] = useState(false);

  const connect = useCallback(
    async (id: string) => {
      setConnecting(true);
      setError(undefined);
      try {
        const entry = cardano()?.[id];
        if (!entry) throw new Error(`Wallet "${id}" is not installed in this browser.`);
        const api = await entry.enable();
        const net = await api.getNetworkId();
        setNetworkId(net);
        if (net !== 0) {
          // Refuse mainnet outright: Selo here is a Preprod demo.
          throw new Error("This wallet is on Mainnet. Switch it to Preprod (testnet) and connect again.");
        }
        const c = await makeClient(api as never);
        const payer = await c.builder.readPayer(api as never);
        // Lace exposes collateral under `experimental`; call each method on its own object, as Mesh does.
        const collateral =
          (await (api.getCollateral
            ? api.getCollateral()
            : api.experimental?.getCollateral?.call(api.experimental)
          )?.catch(() => undefined)) ?? [];
        await cache.fetchQuery(balanceQuery(payer.changeAddress));
        setHasCollateral(collateral.length > 0);
        setClient(c);
        setAddress(payer.changeAddress);
        setWalletId(id);
        localStorage.setItem(STORAGE_KEY, id);
      } catch (e) {
        setClient(undefined);
        setAddress(undefined);
        setWalletId(undefined);
        const msg = e instanceof Error ? e.message : String(e);
        setError(/refus|reject|declin|cancel/i.test(msg) ? "Connection was declined in the wallet." : msg);
      } finally {
        setConnecting(false);
      }
    },
    [cache],
  );

  const disconnect = useCallback(() => {
    localStorage.removeItem(STORAGE_KEY);
    if (address) cache.removeQueries({ queryKey: balanceQuery(address).queryKey });
    setWalletId(undefined);
    setAddress(undefined);
    setClient(undefined);
    setNetworkId(undefined);
    setHasCollateral(undefined);
  }, [address, cache]);

  const refresh = useCallback(async () => {
    if (address) await cache.invalidateQueries({ queryKey: balanceQuery(address).queryKey });
  }, [address, cache]);

  // Reconnect silently to the last wallet (extensions inject window.cardano shortly after load).
  useEffect(() => {
    const last = localStorage.getItem(STORAGE_KEY);
    if (!last) return;
    const t = setTimeout(() => {
      if (cardano()?.[last]) void connect(last);
    }, 400);
    return () => clearTimeout(t);
  }, [connect]);

  const value = useMemo(
    () => ({ walletId, address, networkId, client, balance, hasCollateral, error: error ?? balanceError?.message, connecting, connect, disconnect, refresh }),
    [walletId, address, networkId, client, balance, hasCollateral, error, balanceError, connecting, connect, disconnect, refresh],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet(): WalletState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWallet outside WalletProvider");
  return v;
}
