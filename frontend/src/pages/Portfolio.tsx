import { useState } from "react";
import { Link } from "react-router-dom";
import { deserializeAddress } from "@meshsdk/core";
import { WalletPrompt } from "../components/WalletPrompt";
import { LoadingStatus, Skeleton } from "../components/Skeleton";
import { TxFlow } from "../components/TxFlow";
import { useMarket, withFreshVault, type VaultRow } from "../lib/data";
import { TX_WINDOW_MS, offerDeadline, VAULT_POLICY, assetLabel, fmt, fmtAmount, fmtDate, manifest, parseAmount, premiumPerLot, seriesTitle, short, unitOf } from "../lib/selo";
import { useWallet } from "../lib/wallet";
import { ExercisePanel } from "./Series";

function freeLots(row: VaultRow): bigint {
  const q = row.quote;
  const capacity = q.series.lot > 0n ? q.collateralBalance / q.series.lot : 0n;
  return capacity > q.open ? capacity - q.open : 0n;
}

const MAX_OFFER_MS = Number(manifest.vault.params.maxOfferWindowMs);

/** Change the premium and/or reopen the quote for the longest window Settings allow (capped at expiry). */
function RenewOffer({ row, free }: { row: VaultRow; free: bigint }) {
  const { client } = useWallet();
  const q = row.quote;
  const unit = unitOf(q.premiumAsset);
  const [price, setPrice] = useState(fmtAmount(premiumPerLot(q), unit).replace(/,/g, ""));
  const lots = q.offered > 0n ? q.offered : free;
  let premiumNum = 0n;
  try { premiumNum = parseAmount(price, unit); } catch { /* shown as disabled */ }
  if (lots === 0n) return null;
  return (
    <div>
      <input aria-label={`Premium per lot in ${assetLabel(unit)}`} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} style={{ width: "6em" }} />{" "}
      {assetLabel(unit)} / lot{" "}
      <TxFlow
        label={q.offerUntilMs > BigInt(Date.now()) ? "Update offer" : "Renew offer"}
        disabled={premiumNum === 0n}
        build={() => withFreshVault(row, (r) => client!.buildAmend({
          vaultUtxo: r.utxo,
          offered: lots,
          premiumNum,
          premiumDen: 1n,
          offerUntilMs: offerDeadline(MAX_OFFER_MS, q.series.expiryMs),
          txWindowMs: TX_WINDOW_MS,
        }))}
      />
    </div>
  );
}

function WriterVault({ row }: { row: VaultRow }) {
  const { client } = useWallet();
  const q = row.quote;
  const expired = BigInt(Date.now()) >= q.series.expiryMs;
  const free = freeLots(row);
  const [closeLots, setCloseLots] = useState(free.toString());
  const n = /^\d+$/.test(closeLots) ? BigInt(closeLots) : 0n;
  return (
    <tr>
      <td>
        <Link to={`/series/${q.seriesHash}`}>{seriesTitle(q.series)}</Link>
        <div className="muted">{short(q.vault.txHash)}#{q.vault.outputIndex}</div>
      </td>
      <td data-label="Collateral">{fmt(q.collateralBalance, q.series.collateral)}</td>
      <td>{q.open.toString()} issued · {q.offered.toString()} offered · {free.toString()} free</td>
      <td>
        {q.strikeBalance > 0n ? <div>{fmt(q.strikeBalance, q.series.strike)} strike received</div> : null}
        <div className="muted">{q.offerUntilMs > BigInt(Date.now()) ? `offer open until ${fmtDate(q.offerUntilMs)}` : "offer closed: renew to sell more"}</div>
      </td>
      <td className="actions">
        {expired ? (
          <TxFlow label="Reclaim everything" build={() => withFreshVault(row, (r) => client!.buildReclaim({ vaultUtxo: r.utxo }))} />
        ) : (
          <>
            <TxFlow label="Collect proceeds" build={() => withFreshVault(row, (r) => client!.buildCollect({ vaultUtxo: r.utxo }))} />
            <RenewOffer row={row} free={free} />
            {free > 0n && (
              <div>
                <input aria-label="Free lots to withdraw" type="number" min={1} max={Number(free)} value={closeLots} onChange={(e) => setCloseLots(e.target.value)} style={{ width: "5em" }} />{" "}
                <TxFlow
                  label="Withdraw free lots"
                  disabled={n === 0n || n > free}
                  build={() => withFreshVault(row, (r) => client!.buildClose({ vaultUtxo: r.utxo, lots: n }))}

                />
              </div>
            )}
          </>
        )}
      </td>
    </tr>
  );
}

export function Portfolio() {
  const { address, balance, client } = useWallet();
  const { vaults, series, error, loading } = useMarket({ enabled: !!address });
  if (!client || !address) return (
    <section>
      <h2>Portfolio</h2>
      <div className="portfolio-start">
        <img src="/art/put-small.webp" alt="" width="480" height="320" />
        <h3>See your positions</h3>
        <p>Connect a Preprod wallet to track balances, exercise options and manage your vaults.</p>
        <WalletPrompt />
        <Link to="/markets">Browse markets</Link>
      </div>
    </section>
  );

  const optionUnits = [...balance.entries()].filter(([u, q]) => u.startsWith(VAULT_POLICY + "01") && q > 0n);
  let pkh = "";
  try {
    pkh = deserializeAddress(address).pubKeyHash;
  } catch {
    /* script or unusual address */
  }
  const mine = (vaults ?? []).filter((v) => pkh && JSON.stringify(v.quote.datum.writer).includes(pkh));

  return (
    <section>
      <h2>Portfolio</h2>
      <h3>Balances</h3>
      <table>
        <thead><tr><th>Asset</th><th>Amount</th></tr></thead>
        <tbody>
          {["lovelace", ...[...balance.keys()].filter((u) => u !== "lovelace" && !u.startsWith(VAULT_POLICY))].map((u) => (
            <tr key={u}><td>{assetLabel(u)}</td><td>{fmt(balance.get(u) ?? 0n, u)}</td></tr>
          ))}
        </tbody>
      </table>

      <h3>Options you hold</h3>
      {optionUnits.length === 0 ? (
        <p className="muted">None yet. <Link to="/markets">Buy one in Markets.</Link></p>
      ) : (
        optionUnits.map(([unit, qty]) => {
          const s = series?.find((x) => x.optionUnit === unit);
          return (
            <div key={unit} className="card">
              <h4>{s ? <Link to={`/series/${s.seriesHash}`}>{seriesTitle(s.terms)}</Link> : assetLabel(unit)}</h4>
              {s ? <ExercisePanel vaults={vaults} seriesHash={s.seriesHash} held={qty} /> : <p>{qty.toString()} held · {loading ? <Skeleton width="9em" /> : error ? "Series unavailable" : "Series no longer listed"}</p>}
            </div>
          );
        })
      )}

      <h3>Vaults you wrote</h3>
      {error && <p className="error" role="alert">{error}</p>}
      {!vaults ? (loading && <>
        <LoadingStatus>Loading positions and vaults</LoadingStatus>
        <table className="stack" aria-hidden="true">
          <tbody>{[0, 1].map(i => <tr key={i}>
            <td><Skeleton width="11em" /><br /><Skeleton width="6em" /></td>
            <td data-label="Collateral"><Skeleton width="5em" /></td>
            <td><Skeleton width="8em" /></td>
            <td><Skeleton width="9em" /></td>
            <td><Skeleton height="44px" width="8em" round /></td>
          </tr>)}</tbody>
        </table>
      </>) : mine.length === 0 ? (
        <p className="muted">None yet. <Link to="/write">Write a covered call or cash-secured put.</Link></p>
      ) : (
        <table className="stack">
          <thead><tr><th>Series</th><th>Collateral locked</th><th>Lots</th><th>Proceeds</th><th></th></tr></thead>
          <tbody>{mine.map((r) => <WriterVault key={r.quote.datum.vaultId} row={r} />)}</tbody>
        </table>
      )}
    </section>
  );
}
