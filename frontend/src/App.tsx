import { BrowserRouter, Link, NavLink, Route, Routes } from "react-router-dom";
import { useMarket } from "./lib/data";
import { TUSDM, VAULT_POLICY, fmt, short, unitOf } from "./lib/selo";
import { WalletProvider, installedWallets, useWallet } from "./lib/wallet";
import { Faucet } from "./pages/Faucet";
import { Markets, Protect } from "./pages/Markets";
import { Portfolio } from "./pages/Portfolio";
import { Protocol } from "./pages/Protocol";
import { Series } from "./pages/Series";
import { Write } from "./pages/Write";
import { DevBuildTest } from "./pages/DevBuildTest";

function WalletBar() {
  const { address, balance, connect, disconnect, connecting, error, walletId, hasCollateral } = useWallet();
  const wallets = installedWallets();
  if (address) {
    return (
      <div className="wallet">
        <span>
          {walletId} · <code>{short(address, 10)}</code> · {fmt(balance.get("lovelace") ?? 0n, "lovelace")}
          {" · "}{fmt(balance.get(unitOf(TUSDM)) ?? 0n, TUSDM)}
        </span>{" "}
        <button className="secondary" onClick={disconnect}>Disconnect</button>
        {hasCollateral === false && <div className="warn">No collateral set in this wallet: enable it (about 5 ADA) in the wallet settings before buying or exercising.</div>}
      </div>
    );
  }
  return (
    <div className="wallet">
      {wallets.length === 0 ? (
        <span>No Cardano wallet found. Install <a href="https://www.lace.io" target="_blank" rel="noreferrer">Lace</a> or <a href="https://eternl.io" target="_blank" rel="noreferrer">Eternl</a> and switch it to Preprod.</span>
      ) : (
        wallets.map((w) => (
          <button key={w.id} disabled={connecting} onClick={() => connect(w.id)}>
            {w.icon && <img src={w.icon} alt="" width={16} height={16} />} Connect {w.name}
          </button>
        ))
      )}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

function Step({ done, n, children }: { done: boolean; n: number; children: React.ReactNode }) {
  return <li className={done ? "done" : ""}><span className="check">{done ? "✓" : n}</span> {children}</li>;
}

function Home() {
  const { address, balance, hasCollateral } = useWallet();
  const { series } = useMarket();
  const ada = balance.get("lovelace") ?? 0n;
  const tusdm = balance.get(unitOf(TUSDM)) ?? 0n;
  const holdsOption = [...balance.entries()].some(([u, q]) => u.startsWith(VAULT_POLICY + "01") && q > 0n);
  return (
    <section>
      <h2>Options on Cardano, fully collateralised</h2>
      <p>
        Selo lets anyone write <b>covered calls</b> and <b>cash-secured puts</b> from their own vault, and lets anyone buy
        them. Option tokens are minted only when a buyer pays, so every token is backed by collateral locked on chain.
        Settlement is physical: exercise pays the strike and releases the collateral. This deployment runs on the{" "}
        <b>Preprod testnet</b> with test tokens.
      </p>
      <h3>Try it in seven steps</h3>
      <ol className="steps">
        <Step n={1} done={!!address}>Install Lace or Eternl, switch it to <b>Preprod</b>, and connect it (top right).</Step>
        <Step n={2} done={ada >= 10_000_000n && hasCollateral === true}>
          Get test ADA from the <a href="https://docs.cardano.org/cardano-testnets/tools/faucet" target="_blank" rel="noreferrer">Cardano testnet faucet</a> and set ~5 ADA as collateral in the wallet.
        </Step>
        <Step n={3} done={tusdm > 0n}>Mint test tUSDM on the <Link to="/faucet">Faucet</Link> page.</Step>
        <Step n={4} done={!!series && series.length > 0}>Browse live series in <Link to="/markets">Markets</Link>.</Step>
        <Step n={5} done={holdsOption}>Open a call series and <b>buy 1 lot</b>. You will see exactly what the transaction does before you sign.</Step>
        <Step n={6} done={false}><b>Exercise</b> it from <Link to="/portfolio">Portfolio</Link>: pay the strike in tUSDM, receive the ADA from the vault.</Step>
        <Step n={7} done={false}><Link to="/write">Write</Link> your own covered call, then check the contracts and live evidence under <Link to="/protocol">Protocol</Link>.</Step>
      </ol>
    </section>
  );
}

function Layout() {
  return (
    <>
      <header>
        <h1><Link to="/">Selo</Link> <small>Preprod</small></h1>
        <nav>
          {[["/markets", "Markets"], ["/protect", "Protect"], ["/write", "Write"], ["/portfolio", "Portfolio"], ["/faucet", "Faucet"], ["/protocol", "Protocol"]].map(([to, label]) => (
            <NavLink key={to} to={to}>{label}</NavLink>
          ))}
        </nav>
        <WalletBar />
      </header>
      <main>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/markets" element={<Markets />} />
          <Route path="/protect" element={<Protect />} />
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
        Testnet only: never send mainnet funds, and never share your seed phrase. Source:{" "}
        <a href="https://github.com/Cage4D/Selo" target="_blank" rel="noreferrer">github.com/Cage4D/Selo</a>
      </footer>
    </>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <WalletProvider>
        <Layout />
      </WalletProvider>
    </BrowserRouter>
  );
}
