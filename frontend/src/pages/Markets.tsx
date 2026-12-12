import { Link } from "react-router-dom";
import { Icon } from "../components/Icon";
import { LoadingStatus, Skeleton } from "../components/Skeleton";
import { Endings } from "../components/Endings";
import ArrowRight02Icon from "@hugeicons/core-free-icons/ArrowRight02Icon";
import ArrowUpRight01Icon from "@hugeicons/core-free-icons/ArrowUpRight01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import Layers02Icon from "@hugeicons/core-free-icons/Layers02Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import Ticket01Icon from "@hugeicons/core-free-icons/Ticket01Icon";
import SafeBoxIcon from "@hugeicons/core-free-icons/SafeBoxIcon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import { bestAsksByCurrency, type SeriesSummary } from "Selo-off-chain";
import { optionTypes, useUi } from "../lib/ui";
import { useMarket } from "../lib/data";
import { assetLabel, fmt, fmtDate, kindOf, premiumPerLot, seriesTitle, strikePrice, underlyingOf } from "../lib/selo";
import "./markets.css";

function currentSeries(series?: SeriesSummary[]) {
  const now = BigInt(Date.now());
  return series?.filter(s => s.terms.expiryMs > now).sort((a, b) => Number(a.terms.expiryMs - b.terms.expiryMs));
}

function Refresh({ market }: { market: ReturnType<typeof useMarket> }) {
  const { updatedAt, refresh, error, fetching, partial } = market;
  return (
    <div className="refresh">
      {partial ? (
        <span className="market-preview" role="status" title="Showing known vaults only">
          Partial<span> results</span>
        </span>
      ) : updatedAt && (
        <time dateTime={new Date(updatedAt).toISOString()} title="Refreshes every 20 seconds">
          <span>{error ? "Last updated" : "Updated"} </span>
          {new Date(updatedAt).toLocaleTimeString(undefined, { hourCycle: "h23" })}
        </time>
      )}
      <button className="icon-button" disabled={fetching} aria-busy={fetching}
        aria-label="Refresh markets" title="Refresh markets" onClick={() => void refresh()}>
        <Icon icon={Refresh01Icon} size={18} />
      </button>
    </div>
  );
}

function MarketStatus({ market }: { market: ReturnType<typeof useMarket> }) {
  if (market.error) return <p className="error" role="alert">
    {market.partial ? "Showing known vaults only." : market.series ? "Showing the last market snapshot." : "Markets unavailable."} {market.error}
  </p>;
  if (market.loading) return (
    <>
      <LoadingStatus>Loading option series</LoadingStatus>
      <SeriesTable partial={false} />
    </>
  );
  if (!market.series) return null;
  if (!market.series.length) return (
    <div className="loading-series">
      No series returned by the latest Preprod scan. Refresh to check again.
    </div>
  );
  return null;
}

function Asset({ label }: { label: string }) {
  return (
    <span className="asset">
      {label === "ADA" && (
        <svg viewBox="-16 -16 32 32" width="28" height="28" aria-hidden="true">
          <circle r="16" fill="var(--accent)" />
          {Array.from({ length: 6 }, (_, i) => (
            <g key={i} fill="white" transform={`rotate(${i * 60})`}>
              <circle cy="-4.4" r="1.8" />
              <circle cy="-8" r="1.1" transform="rotate(30)" />
              <circle cy="-10.7" r=".9" transform="rotate(13)" />
              <circle cy="-10.7" r=".9" transform="rotate(-13)" />
              <circle cy="-12.7" r=".65" transform="rotate(30)" />
            </g>
          ))}
        </svg>
      )}
      {label}
    </span>
  );
}

function SeriesTable({ rows, filtered = false, partial }: { rows?: SeriesSummary[]; filtered?: boolean; partial: boolean }) {
  if (rows?.length === 0 && partial) return <div className="loading-series">No matches in the known vaults yet.</div>;
  if (rows?.length === 0) return <div className="loading-series">
    {filtered ? "No series match these filters." : "No active option series."}
  </div>;
  return (
    <table className="series-table" aria-busy={!rows}>
      <thead>
        <tr>
          <th>Asset</th><th>Type</th><th>Strike</th><th>Expiry</th><th>Lots for sale</th>
          <th>Best premium / lot</th><th>Vaults</th><th aria-label="Open series" />
        </tr>
      </thead>
      <tbody>
        {!rows && [0, 1, 2].map(i => (
          <tr key={i} aria-hidden="true">
            <td><span className="asset"><Skeleton width="28px" height="28px" round /><Skeleton width="34px" /></span></td>
            <td><Skeleton width="44px" height="22px" round /></td>
            <td data-label="Strike"><Skeleton width="7em" /></td>
            <td data-label="Expiry"><Skeleton width="10em" /></td>
            <td data-label="Lots for sale"><Skeleton width="3em" /></td>
            <td data-label="Best premium / lot"><Skeleton width="5em" /></td>
            <td data-label="Vaults"><Skeleton width="1.4em" /></td>
            <td />
          </tr>
        ))}
        {rows?.map((s) => {
          const best = [...bestAsksByCurrency(s.liveOffers).values()];
          const kind = kindOf(s.terms);
          return (
            <tr key={s.seriesHash}>
              <td><Asset label={assetLabel(underlyingOf(s.terms))} /></td>
              <td><span className={`kind ${kind}`}>{kind}</span></td>
              <td data-label="Strike">{strikePrice(s.terms)}</td>
              <td data-label="Expiry">{fmtDate(s.terms.expiryMs)}</td>
              <td data-label="Lots for sale">{s.lotsForSale.toLocaleString()}</td>
              <td data-label="Best premium / lot">{best.length ? best.map(q => fmt(premiumPerLot(q), q.premiumAsset)).join(" or ") : "—"}</td>
              <td data-label="Vaults">{s.vaultCount}</td>
              <td><Link to={`/series/${s.seriesHash}`} aria-label={`Open ${seriesTitle(s.terms)}`}><Icon icon={ArrowRight01Icon} size={18} /></Link></td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function Dashboard() {
  const market = useMarket({ preview: true });
  const rows = currentSeries(market.series);
  const stats = [
    { label: "Active series", value: rows?.length, icon: Layers02Icon },
    { label: "Lots for sale", value: rows?.reduce((n, s) => n + s.lotsForSale, 0n), icon: Ticket01Icon },
    { label: "Vaults", value: rows?.reduce((n, s) => n + s.vaultCount, 0), icon: SafeBoxIcon },
  ];

  return (
    <section className="overview">
      <div className="title-row">
        <h2>Market overview</h2>
        <Refresh market={market} />
      </div>
      <dl className="statistics" aria-busy={market.loading}>
        {stats.map(({ label, value, icon }) => (
          <div key={label}>
            <dt><Icon icon={icon} size={18} />{label}</dt>
            <dd>{market.loading ? <Skeleton width="1.65em" height=".76em" /> : value?.toLocaleString() ?? "—"}</dd>
          </div>
        ))}
      </dl>
      <div className="shortcuts">
        <Link to="/write">
          <img alt="" src="/art/call-small.webp" width="480" height="320" />
          <strong>Write options</strong>
          <span>Offer a call or put for a premium.</span>
          <span className="shortcut-link">Start writing <Icon icon={ArrowUpRight01Icon} size={18} /></span>
        </Link>
        <Link to="/protect">
          <img alt="" src="/art/put-small.webp" width="480" height="320" />
          <strong>Protect ADA</strong>
          <span>Set a floor price with a put.</span>
          <span className="shortcut-link">Browse puts <Icon icon={ArrowUpRight01Icon} size={18} /></span>
        </Link>
      </div>
      <div className="title-row">
        <h3>Option series</h3>
        <Link to="/markets">View markets <Icon icon={ArrowRight02Icon} size={18} /></Link>
      </div>
      <MarketStatus market={market} />
      {rows && !!market.series?.length && <SeriesTable rows={rows.slice(0, 5)} partial={market.partial} />}
    </section>
  );
}

export function Markets({ protect = false }: { protect?: boolean }) {
  const market = useMarket({ preview: true });
  const kind = useUi((state) => state.kind);
  const setKind = useUi((state) => state.setKind);
  const query = useUi((state) => state.search);
  const setQuery = useUi((state) => state.setSearch);
  const rows = currentSeries(market.series)?.filter(s => {
    const type = kindOf(s.terms);
    if (protect) return type === "Put";
    return (kind === "All" || type === kind) && seriesTitle(s.terms).toLowerCase().includes(query.trim().toLowerCase());
  });
  return (
    <section>
      <div className="title-row">
        <h2>{protect ? "Buy a put" : "Markets"}</h2>
        <Refresh market={market} />
      </div>
      <p className="muted">
        {protect
          ? "A put gives you the right to sell ADA for tUSDM at the strike price before expiry. You decide whether to exercise it."
          : "Compare calls and puts by strike, expiry and premium. Select a series to see offers."}
      </p>
      {!protect && (
        <div className="market-tools">
          <div role="group" aria-label="Option type">
            {optionTypes.map(option => (
              <button key={option} aria-pressed={kind === option} onClick={() => setKind(option)}>
                {option === "All" ? option : option + "s"}
              </button>
            ))}
          </div>
          <div className="series-search">
            <Icon icon={Search01Icon} size={18} />
            <input type="text" aria-label="Search series" placeholder="Search series" value={query} onChange={e => setQuery(e.target.value)} />
            {query && <button className="icon-button" aria-label="Clear search" onClick={() => setQuery("")}><Icon icon={Cancel01Icon} size={18} /></button>}
          </div>
        </div>
      )}
      <MarketStatus market={market} />
      {rows && !!market.series?.length && <SeriesTable rows={rows} partial={market.partial} filtered={protect || kind !== "All" || !!query.trim()} />}
      {!protect && <Endings />}
    </section>
  );
}
