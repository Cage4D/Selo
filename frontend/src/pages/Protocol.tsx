import { addrLink, manifest, short, txLink } from "../lib/selo";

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
