import "./workspace.css";
import { useRef, useState, type ReactNode } from "react";
import { Link, Route, Routes } from "react-router-dom";
import { OpenWalletDialog } from "./components/WalletPrompt";
import { Navigation } from "./components/Navigation";
import { Icon } from "./components/Icon";
import Wallet01Icon from "@hugeicons/core-free-icons/Wallet01Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import CheckmarkCircle02Icon from "@hugeicons/core-free-icons/CheckmarkCircle02Icon";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient, useMarket } from "./lib/data";
import { TUSDM, VAULT_POLICY, fmt, short, unitOf } from "./lib/selo";
import { WalletProvider, installedWallets, useWallet } from "./lib/wallet";
import { Faucet } from "./pages/Faucet";
import { Dashboard, Markets } from "./pages/Markets";
import { Portfolio } from "./pages/Portfolio";
import { Protocol } from "./pages/Protocol";
import { Series } from "./pages/Series";
import { Write } from "./pages/Write";
import { DevBuildTest } from "./pages/DevBuildTest";

function WalletMenu({ children }: { children: ReactNode }) {
  const { address, balance, connect, disconnect, connecting, error, walletId } = useWallet();
  const dialog = useRef<HTMLDialogElement>(null);
  const [wallets, setWallets] = useState(installedWallets);
  const open = () => {
    setWallets(installedWallets());
    dialog.current?.showModal();
  };
  return (
    <OpenWalletDialog.Provider value={open}>
      <Navigation>
        <div className="wallet">
          <button aria-haspopup="dialog" onClick={open}>
            <Icon icon={Wallet01Icon} size={18} />{address ? short(address, 5) : connecting ? "Connecting…" : <span>Connect<span className="wallet-label"> wallet</span></span>}
          </button>
        </div>
      </Navigation>
      <dialog className="wallet-dialog" ref={dialog} aria-labelledby="wallet-title">
        <button className="icon-button close-wallet" aria-label="Close" onClick={() => dialog.current?.close()}><Icon icon={Cancel01Icon} /></button>
        <h3 id="wallet-title">{address ? "Your wallet" : "Connect wallet"}</h3>
        {address ? (
          <>
            <p>{walletId} · <code>{short(address, 10)}</code></p>
            <p>{fmt(balance.get("lovelace") ?? 0n, "lovelace")} · {fmt(balance.get(unitOf(TUSDM)) ?? 0n, TUSDM)}</p>
            <button className="secondary" onClick={() => { disconnect(); dialog.current?.close(); }}>Disconnect</button>
          </>
        ) : wallets.length === 0 ? (
          <p>No Cardano wallet found. Install <a href="https://www.lace.io" target="_blank" rel="noreferrer">Lace</a> or <a href="https://eternl.io" target="_blank" rel="noreferrer">Eternl</a> and switch it to Preprod.</p>
        ) : (
          <>
            <p>Choose a Cardano wallet set to the Preprod testnet.</p>
            {wallets.map((w) => (
              <button className="secondary" key={w.id} disabled={connecting} onClick={() => connect(w.id)}>
                {w.icon && <img src={w.icon} alt="" width={22} height={22} />} {w.name}
              </button>
            ))}
          </>
        )}
        {error && <p className="error" role="alert">{error}</p>}
      </dialog>
      {children}
    </OpenWalletDialog.Provider>
  );
}

function Step({ done, n, children }: { done: boolean; n: number; children: React.ReactNode }) {
  return <li className={done ? "done" : ""}><span className="check">{done ? <Icon icon={CheckmarkCircle02Icon} /> : n}</span><div>{children}</div></li>;
}

function Guide() {
  const { address, balance, hasCollateral } = useWallet();
  const { series } = useMarket();
  const ada = balance.get("lovelace") ?? 0n;
  const tusdm = balance.get(unitOf(TUSDM)) ?? 0n;
  const holdsOption = [...balance.entries()].some(([u, q]) => u.startsWith(VAULT_POLICY + "01") && q > 0n);
  return (
    <section>
      <h2>Preprod setup guide</h2>
      <p>
        Selo lets anyone write <b>covered calls</b> and <b>cash-secured puts</b> from their own vault, and lets anyone buy
        them. Option tokens are minted only when a buyer pays, so every token is backed by collateral locked on chain.
        Settlement is physical: exercise pays the strike and releases the collateral. This deployment runs on the{" "}
        <b>Preprod testnet</b> with test tokens.
      </p>
      <h3>Try it in seven steps</h3>
      <ol className="steps">
        <Step n={1} done={!!address}>Install Lace or Eternl, switch it to <b>Preprod</b>, and connect it above.</Step>
        <Step n={2} done={ada >= 10_000_000n && hasCollateral === true}>
          Get test ADA from the <a href="https://docs.cardano.org/cardano-testnets/tools/faucet" target="_blank" rel="noreferrer">Cardano testnet faucet</a> and set ~5 ADA as collateral in the wallet.
        </Step>
        <Step n={3} done={tusdm > 0n}>Mint test tUSDM on the <Link to="/faucet">Faucet</Link> page.</Step>
        <Step n={4} done={!!series && series.length > 0}>Browse live series in <Link to="/markets">Markets</Link>.</Step>
        <Step n={5} done={holdsOption}>Open a call series and <b>buy 1 lot</b>. You will see exactly what the transaction does before you sign.</Step>
        <Step n={6} done={false}><b>Exercise</b> it from <Link to="/portfolio">Portfolio</Link>: pay the strike in tUSDM, receive the ADA from the vault.</Step>
        <Step n={7} done={false}><Link to="/write">Write</Link> your own covered call. Then see the other ending: an option that expired unexercised and its reclaim, under <Link to="/markets">Markets</Link> → Both endings, with the contracts and live settings under <Link to="/protocol">Protocol</Link>.</Step>
      </ol>
    </section>
  );
}

function Layout() {
  const { address, hasCollateral } = useWallet();
  return (
    <WalletMenu>
      <main>
        {address && hasCollateral === false && <p className="warn">Set about 5 ADA as collateral in your wallet before buying or exercising.</p>}
        <Routes>
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/guide" element={<Guide />} />
          <Route path="/markets" element={<Markets />} />
          <Route path="/protect" element={<Markets key="protect" protect />} />
          <Route path="/series/:seriesHash" element={<Series />} />
          <Route path="/write" element={<Write />} />
          <Route path="/portfolio" element={<Portfolio />} />
          <Route path="/faucet" element={<Faucet />} />
          <Route path="/protocol" element={<Protocol />} />
          {import.meta.env.DEV && <Route path="/dev/build-test" element={<DevBuildTest />} />}
          <Route path="*" element={<p>Page not found. <Link to="/">Home</Link></p>} />
        </Routes>
      </main>
      <footer className="muted">
        Preprod testnet only. Never send mainnet funds or share your seed phrase.
      </footer>
    </WalletMenu>
  );
}

export default function Workspace() {
  return (
    <QueryClientProvider client={queryClient}>
      <WalletProvider><div className="workspace"><Layout /></div></WalletProvider>
    </QueryClientProvider>
  );
}
