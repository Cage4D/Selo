import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { premiumDue, strikeDue, type Quote } from "Selo-off-chain";
import { LotsInput, toLots } from "../components/LotsInput";
import { Skeleton, LoadingStatus } from "../components/Skeleton";
import ArrowUpRight01Icon from "@hugeicons/core-free-icons/ArrowUpRight01Icon";
import "./series.css";
import { Icon } from "../components/Icon";
import ArrowLeft02Icon from "@hugeicons/core-free-icons/ArrowLeft02Icon";
import { TxFlow } from "../components/TxFlow";
import { useMarket, type VaultRow, withFreshVault } from "../lib/data";
import {
  TX_WINDOW_MS,
  addrLink,
  assetLabel,
  fmt,
  fmtDate,
  kindOf,
  premiumPerLot,
  underlyingOf,
  short,
  strikePrice,
  unitOf,
} from "../lib/selo";
import { useWallet } from "../lib/wallet";

function OfferRowsSkeleton() {
  return [0, 1, 2, 3].map(i => (
    <tr key={i} aria-hidden="true">
      <td data-label="Vault"><Skeleton width="7em" /></td>
      <td data-label="Available"><Skeleton width="3em" /></td>
      <td data-label="Premium per lot"><Skeleton width="5em" /></td>
      <td data-label="Offer closes"><Skeleton width="7em" /><br /><Skeleton width="4em" /></td>
      <td data-label="Lots to buy"><Skeleton width="132px" height="44px" /></td>
      <td data-label="Total premium"><Skeleton width="5em" /></td>
      <td><Skeleton height="44px" /></td>
    </tr>
  ));
}

function BuyRow({ row }: { row: VaultRow }) {
  const { client } = useWallet();
  const q = row.quote;
  const [lots, setLots] = useState("1");
  const n = toLots(lots);
  const live = q.offered > 0n && BigInt(Date.now()) < q.offerUntilMs;
  const valid = n > 0n && n <= q.offered;
  const closes = new Date(Number(q.offerUntilMs));
  const ref = `${short(q.vault.txHash, 5)}#${q.vault.outputIndex}`;
  return (
    <tr>
      <td data-label="Vault">
        <a className="vault-link" href={addrLink(q.address)} target="_blank" rel="noreferrer" title="View vault address on Cardanoscan">
          {ref}<Icon icon={ArrowUpRight01Icon} size={15} />
        </a>
      </td>
      <td data-label="Available">{q.offered.toLocaleString()} {q.offered === 1n ? "lot" : "lots"}</td>
      <td data-label="Premium per lot">{fmt(premiumPerLot(q), q.premiumAsset)}</td>
      <td data-label="Offer closes">
        <time dateTime={closes.toISOString()}>
          {closes.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
          <span>{closes.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</span>
        </time>
      </td>
      <td data-label="Lots to buy">
        {live ? <LotsInput label={`Lots to buy from ${ref}`} value={lots} onChange={setLots} max={q.offered} /> : "—"}
        {live && !valid && <span className="error lot-error">Enter 1–{q.offered.toLocaleString()} lots.</span>}
      </td>
      <td data-label="Total premium" className="total-premium">
        <output aria-label="Total premium">{live && valid ? fmt(premiumDue(n, q.premiumNum, q.premiumDen), q.premiumAsset) : "—"}</output>
      </td>
      <td className="buy-action">
        {live ? (
          <TxFlow
            label="Buy"
            disabled={!valid}
            build={() => withFreshVault(row, (r) => client!.buildBuy({ vaultUtxo: r.utxo, lots: n, txWindowMs: TX_WINDOW_MS }), { samePrice: true })}
          />
        ) : <span className="muted">Offer closed</span>}
      </td>
    </tr>
  );
}

export function ExercisePanel({ seriesHash, held, vaults }: { seriesHash: string; held: bigint; vaults?: VaultRow[] }) {
  const { client } = useWallet();
  const [lots, setLots] = useState("1");
  const n = toLots(lots);
  const backing = (vaults ?? [])
    .filter((v) => v.quote.seriesHash === seriesHash && v.quote.open > 0n)
    .sort((a, b) => Number(b.quote.open - a.quote.open));
  const target = backing.find((v) => v.quote.open >= n);
  if (held === 0n) return null;
  const t = backing[0]?.quote.series;
  const expired = t ? BigInt(Date.now()) >= t.expiryMs : false;
  return (
    <div>
      <p>
        You hold <b>{held.toString()}</b> option(s) of this series.
        {t && n > 0n && (
          <> Exercising {n.toString()} pays {fmt(strikeDue(n, t.lot, t.strikeNum, t.strikeDen), t.strike)} and gives you {fmt(n * t.lot, t.collateral)}.</>
        )}
      </p>
      {expired ? (
        <p className="muted">This series has expired; its options can no longer be exercised.</p>
      ) : (
        <>
          <LotsInput value={lots} onChange={setLots} max={held} />{" "}
          <TxFlow
            label="Exercise"
            disabled={n === 0n || n > held || !target}
            build={() => withFreshVault(target!, (r) => client!.buildExercise({ vaultUtxo: r.utxo, lots: n, txWindowMs: TX_WINDOW_MS }))}
          />
          {!target && n > 0n && <p className="muted">No single vault backs {n.toString()} open lots; try fewer.</p>}
        </>
      )}
    </div>
  );
}

export function Series() {
  const { seriesHash = "" } = useParams();
  const market = useMarket({ preview: true });
  const { vaults, series, error, partial, refresh } = market;
  const { address, balance } = useWallet();
  const s = series?.find(x => x.seriesHash === seriesHash);
  // A direct link may refer to a vault outside the early address set.
  const loading = market.loading || (!s && partial && market.fetching);
  const t = s?.terms;
  const rows = vaults?.filter(v => v.quote.seriesHash === seriesHash)
    .sort((a, b) => sortByPremium(a.quote, b.quote));
  const held = s ? balance.get(s.optionUnit) ?? 0n : 0n;
  const back = <Link className="back-link" to="/markets"><Icon icon={ArrowLeft02Icon} size={18} /> Markets</Link>;

  if (!s && !loading) return (
    <section>{back}
      {error ? <p className="error" role="alert">{error}</p> : <p>This series is no longer listed.</p>}
      <button className="secondary" onClick={() => void refresh()}>Check again</button>
    </section>
  );

  return (
    <section className="series-detail">
      {back}
      {loading && <LoadingStatus>Loading series details and offers</LoadingStatus>}
      <h2>{t ? <>{assetLabel(underlyingOf(t))} <span className={`kind ${kindOf(t)}`}>{kindOf(t)}</span></> : <Skeleton width="3.4em" height="1.13em" />}
        {partial && s && <span className="market-preview" role="status">Partial results</span>}
      </h2>
      {error && <p className="error" role="alert">Showing the last market snapshot. {error}</p>}
      <p className="muted">
        {t ? <>For each lot you exercise, you pay {fmt(strikeDue(1n, t.lot, t.strikeNum, t.strikeDen), t.strike)} and receive {fmt(t.lot, t.collateral)}.</>
          : <Skeleton width="25em" />}
      </p>
      <dl className="series-facts" aria-busy={loading}>
        <div><dt>Strike price</dt><dd>{t ? strikePrice(t) : <Skeleton width="8em" />}</dd></div>
        <div><dt>Expiry</dt><dd>{t ? fmtDate(t.expiryMs) : <Skeleton width="10em" />}</dd></div>
        <div><dt>Open options</dt><dd>{s ? s.issuedBacking.toLocaleString() : <Skeleton width="3em" />}</dd></div>
        <div><dt>Backing</dt><dd>{s ? fmt(s.issuedBacking * s.terms.lot, s.terms.collateral) : <Skeleton width="5em" />}</dd></div>
      </dl>

      <h3>Offers</h3>
      <p className="muted">Choose a vault and the number of lots to buy. You’ll review fees before signing.</p>
      <table className="offers" aria-label="Offers by vault" aria-busy={loading}>
        <thead>
          <tr>
            <th>Vault</th><th>Available</th><th>Premium per lot</th><th>Offer closes</th>
            <th>Lots to buy</th><th>Total premium</th><th aria-label="Action" />
          </tr>
        </thead>
        <tbody>
          {loading ? <OfferRowsSkeleton /> : rows?.map(r => <BuyRow key={r.quote.datum.vaultId} row={r} />)}
        </tbody>
      </table>
      <div className="position-section">
        <h3>Your position</h3>
        {!address ? <p className="muted">Connect a wallet to see your position.</p>
          : loading ? <Skeleton width="14em" />
          : held > 0n ? <ExercisePanel vaults={vaults} seriesHash={seriesHash} held={held} />
          : <p className="muted">You hold no options in this series.</p>}
        {s && <p className="token-id">Option token <code title={s.optionUnit}>{short(s.optionUnit, 12)}</code></p>}
      </div>
    </section>
  );
}

function sortByPremium(a: Quote, b: Quote): number {
  if (unitOf(a.premiumAsset) !== unitOf(b.premiumAsset)) return unitOf(a.premiumAsset) < unitOf(b.premiumAsset) ? -1 : 1;
  const x = premiumPerLot(a), y = premiumPerLot(b);
  return x < y ? -1 : x > y ? 1 : 0;
}
