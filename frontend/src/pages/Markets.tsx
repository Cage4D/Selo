import { Link } from "react-router-dom";
import { bestAsksByCurrency, type SeriesSummary } from "Selo-off-chain";
import { useMarket } from "../lib/data";
import { assetLabel, fmt, fmtDate, kindOf, premiumPerLot, strikePrice, underlyingOf } from "../lib/selo";

export function SeriesTable({ series, filter }: { series: SeriesSummary[]; filter?: (s: SeriesSummary) => boolean }) {
  const now = BigInt(Date.now());
  const rows = series
    .filter((s) => s.terms.expiryMs > now) // expired series can no longer be bought or exercised
    .filter((s) => (filter ? filter(s) : true))
    .sort((a, b) => Number(a.terms.expiryMs - b.terms.expiryMs));
  if (rows.length === 0) return <p>No series yet.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>Underlying</th><th>Type</th><th>Strike</th><th>Expiry</th><th>Lots for sale</th><th>Best premium / lot</th><th>Vaults</th><th></th>
        </tr>
      </thead>
      <tbody>
        {rows.map((s) => {
          const best = [...bestAsksByCurrency(s.liveOffers).values()];
          return (
            <tr key={s.seriesHash}>
              <td>{assetLabel(underlyingOf(s.terms))}</td>
              <td>{kindOf(s.terms)}</td>
              <td>{strikePrice(s.terms)}</td>
              <td>{fmtDate(s.terms.expiryMs)}</td>
              <td>{s.lotsForSale.toString()}</td>
              <td>{best.length ? best.map((q) => fmt(premiumPerLot(q), q.premiumAsset)).join(" or ") : "—"}</td>
              <td>{s.vaultCount}</td>
              <td><Link to={`/series/${s.seriesHash}`}>Open →</Link></td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function Markets() {
  const { series, error, updatedAt } = useMarket();
  return (
    <section>
      <h2>Markets</h2>
      <p className="muted">
        Every option series on Selo with its live offers. A series is one set of terms (underlying, strike, expiry);
        many writers can sell into the same series and their option tokens are interchangeable.
      </p>
      {error && <p className="error">Could not load markets: {error}</p>}
      {!series ? <p>Scanning the chain for vaults…</p> : <SeriesTable series={series} />}
      {updatedAt && <p className="muted">Updated {new Date(updatedAt).toLocaleTimeString()} · refreshes every 20 s</p>}
    </section>
  );
}

export function Protect() {
  const { series, error } = useMarket();
  return (
    <section>
      <h2>Protect: buy a put</h2>
      <p className="muted">
        A put gives you the right to sell ADA at the strike price until expiry. If ADA falls below the strike, exercise
        it: you deliver ADA and receive tUSDM at the strike price. If ADA stays above, you just let it expire.
      </p>
      {error && <p className="error">{error}</p>}
      {!series ? <p>Scanning the chain for vaults…</p> : <SeriesTable series={series} filter={(s) => kindOf(s.terms) === "Put"} />}
    </section>
  );
}
