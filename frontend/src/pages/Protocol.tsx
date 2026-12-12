import { useQuery } from "@tanstack/react-query";
import { LoadingStatus, Skeleton } from "../components/Skeleton";
import { settingsQuery } from "../lib/data";
import { addrLink, fmt, fmtDate, manifest, short, txLink } from "../lib/selo";

const days = (ms: bigint) => `${(Number(ms) / 86_400_000).toLocaleString(undefined, { maximumFractionDigits: 2 })} days`;

function LiveSettings() {
  const { data, error, isLoading, isPaused } = useQuery(settingsQuery);
  const ev = manifest.evidence as Record<string, string | undefined>;
  const history: Array<[string, string | undefined]> = [
    ["Settings launched", ev.settingsInit],
    ["Change proposed (timelocked)", ev.settingsPropose],
    ["Change applied after the delay", ev.settingsApply],
  ];
  return (
    <>
      <h3>Live settings</h3>
      <p className="muted">
        Read now from the ContractsLibrary Settings UTxO. Changes must be proposed and wait out a timelock before they apply;
        a pause stops new offers and sales but never blocks exercise, collect, close or reclaim.
      </p>
      {isLoading && <>
        <LoadingStatus>Loading protocol settings</LoadingStatus>
        <table className="kv" aria-hidden="true">
          <tbody>
            {["Status", "Protocol fee", "Fee address", "Option duration allowed", "Refundable vault deposit", "Pending change", "Settings UTxO"].map((label, i) =>
              <tr key={label}><th>{label}</th><td><Skeleton width={["5em", "19em", "14em", "11em", "6em", "4em", "13em"][i]} /></td></tr>)}
          </tbody>
        </table>
      </>}
      {isPaused && <p role="status">Waiting for a network connection.</p>}
      {error && <p className="error" role="alert">Could not read settings. {error.message}</p>}
      {data && (
        <table className="kv">
          <tbody>
            <tr><th>Status</th><td>{data.current.paused ? <span className="error">Paused: new writes and buys refused</span> : "Active"}</td></tr>
            <tr><th>Protocol fee</th><td>{data.current.feeBps.toString()} bps ({Number(data.current.feeBps) / 100}% of collateral, once at vault creation)</td></tr>
            <tr><th>Fee address</th><td><a href={addrLink(data.current.feeAddress)} target="_blank" rel="noreferrer"><code>{short(data.current.feeAddress, 14)}</code></a></td></tr>
            <tr><th>Option duration allowed</th><td>{days(data.current.minDurationMs)} to {days(data.current.maxDurationMs)}</td></tr>
            <tr><th>Refundable vault deposit</th><td>{fmt(data.current.minDepositLovelace, "lovelace")}</td></tr>
            <tr><th>Pending change</th><td>{data.pending ? <>fee {data.pending.params.feeBps.toString()} bps, paused {String(data.pending.params.paused)}, applies after {fmtDate(data.pending.applyAfter)}</> : "None"}</td></tr>
            <tr><th>Settings UTxO</th><td><a href={txLink(data.utxo.txHash)} target="_blank" rel="noreferrer"><code>{short(data.utxo.txHash, 10)}#{data.utxo.outputIndex}</code></a></td></tr>
          </tbody>
        </table>
      )}
      <h3>Settings history</h3>
      <table>
        <thead><tr><th>Event</th><th>Transaction</th></tr></thead>
        <tbody>
          {history.filter(([, h]) => h).map(([label, h]) => (
            <tr key={label}><td>{label}</td><td><a href={txLink(h!)} target="_blank" rel="noreferrer"><code>{short(h!, 10)}</code></a></td></tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

const LABELS: Record<string, string> = {};

export function Protocol() {
  const rows: Array<[string, string, string?]> = [
    ["Network", manifest.network],
    ["Vault validator (multipurpose: spend + mint)", manifest.vault.policyId],
    ["Vault address (no stake part)", manifest.vault.enterpriseAddress, addrLink(manifest.vault.enterpriseAddress)],
    ["Settings policy (ContractsLibrary)", manifest.settings.policyId],
    ["Settings address", manifest.settings.address, addrLink(manifest.settings.address)],
    ["Protocol fee address", manifest.feeAddress, addrLink(manifest.feeAddress)],
    ["Faucet policy (tUSDM, tPROJ)", manifest.faucet.policyId],
    ["Vesting script hash (vested grants)", manifest.vault.params.vestingHash],
    ["Max offer window", `${Number(manifest.vault.params.maxOfferWindowMs) / 3_600_000} hours`],
  ];
  if (manifest.listing) rows.push(["Resale listing validator", manifest.listing.scriptHash]);
  return (
    <section>
      <h2>Protocol</h2>
      <p className="muted">
        Everything here comes from <code>off-chain/deployments/preprod.json</code> in the repository, and every value can
        be checked on the explorer.
      </p>
      <table className="kv">
        <tbody>
          {rows.map(([k, v, link]) => (
            <tr key={k}>
              <th>{k}</th>
              <td>{link ? <a href={link} target="_blank" rel="noreferrer"><code>{short(v, 14)}</code></a> : <code>{v}</code>}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <LiveSettings />

      <h3>Standing series</h3>
      <table>
        <thead><tr><th>Series</th><th>Hash</th></tr></thead>
        <tbody>
          {manifest.standing.map((s) => (
            <tr key={s.seriesHash}><td>{s.label}</td><td><code>{short(s.seriesHash, 10)}</code></td></tr>
          ))}
        </tbody>
      </table>

      <h3>Live evidence on Preprod</h3>
      <p className="muted">Transactions recorded when the protocol was deployed and exercised end to end.</p>
      <table>
        <thead><tr><th>Step</th><th>Transaction</th></tr></thead>
        <tbody>
          {Object.entries(manifest.evidence as Record<string, unknown>)
            .filter(([, v]) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v))
            .map(([k, v]) => (
              <tr key={k}>
                <td>{LABELS[k] ?? k.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()}</td>
                <td><a href={txLink(v as string)} target="_blank" rel="noreferrer"><code>{short(v as string, 10)}</code></a></td>
              </tr>
            ))}
        </tbody>
      </table>
    </section>
  );
}
