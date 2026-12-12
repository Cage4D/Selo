import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { premiumDue, strikeDue, type Quote } from "Selo-off-chain";
import { Icon } from "../components/Icon";
import ArrowLeft02Icon from "@hugeicons/core-free-icons/ArrowLeft02Icon";
import { TxFlow } from "../components/TxFlow";
import { useMarket, type VaultRow, withFreshVault } from "../lib/data";
import {
  addrLink,
  assetLabel,
  fmt,
  fmtDate,
  kindOf,
  lotSentence,
  premiumPerLot,
  underlyingOf,
  short,
  strikePrice,
  unitOf,
} from "../lib/selo";
import { useWallet } from "../lib/wallet";

function LotsInput({ value, onChange, max }: { value: string; onChange: (v: string) => void; max: bigint }) {
  return (
    <input
      type="number"
      aria-label="Number of lots"
      min={1}
      max={Number(max)}
      step={1}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      style={{ width: "6em" }}
    />
  );
}

const toLots = (v: string) => (/^\d+$/.test(v) && BigInt(v) > 0n ? BigInt(v) : 0n);

function BuyRow({ row }: { row: VaultRow }) {
  const { client } = useWallet();
  const q = row.quote;
  const [lots, setLots] = useState("1");
  const n = toLots(lots);
  const live = q.offered > 0n && BigInt(Date.now()) < q.offerUntilMs;
  return (
    <tr>
      <td data-label="Vault"><a href={addrLink(q.address)} target="_blank" rel="noreferrer">{short(q.vault.txHash)}#{q.vault.outputIndex}</a></td>
      <td data-label="Lots offered">{q.offered.toString()}</td>
      <td data-label="Premium / lot">{fmt(premiumPerLot(q), q.premiumAsset)}</td>
      <td data-label="Offer open until">{fmtDate(q.offerUntilMs)}</td>
      <td>
        {live ? (
          <>
            <div className="offer-size">
              <LotsInput value={lots} onChange={setLots} max={q.offered} />
              <span>{n === 1n ? "lot" : "lots"} for {n > 0n ? fmt(premiumDue(n, q.premiumNum, q.premiumDen), q.premiumAsset) : "—"}</span>
            </div>
            <TxFlow
              label="Buy"
              disabled={n === 0n || n > q.offered}
              build={() => withFreshVault(row, (r) => client!.buildBuy({ vaultUtxo: r.utxo, lots: n }))}

            />
          </>
        ) : (
          <span className="muted">Offer closed</span>
        )}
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
            build={() => withFreshVault(target!, (r) => client!.buildExercise({ vaultUtxo: r.utxo, lots: n }))}

          />
          {!target && n > 0n && <p className="muted">No single vault backs {n.toString()} open lots; try fewer.</p>}
        </>
      )}
    </div>
  );
}

export function Series() {
  const { seriesHash = "" } = useParams();
  const { vaults, series, error } = useMarket();
  const { address, balance } = useWallet();
  const s = series?.find((x) => x.seriesHash === seriesHash);
  if (error && !series) return <p role="alert" className="error">{error}</p>;
  if (!series) return <p>Scanning the chain for vaults…</p>;
  if (!s) return <p>Series not found. <Link to="/markets">Back to markets</Link></p>;

  const rows = (vaults ?? [])
    .filter((v) => v.quote.seriesHash === seriesHash)
    .sort((a, b) => sortByPremium(a.quote, b.quote));
  const held = balance.get(s.optionUnit) ?? 0n;
  const t = s.terms;

  return (
    <section>
      <Link className="back-link" to="/markets"><Icon icon={ArrowLeft02Icon} size={18} /> Markets</Link>
      <h2>{assetLabel(underlyingOf(t))} {kindOf(t)}</h2>
      {error && <p className="error" role="alert">Showing the last market snapshot. {error}</p>}
      <table className="kv">
        <tbody>
          <tr><th>Type</th><td>{kindOf(t)} ({lotSentence(t)})</td></tr>
          <tr><th>Strike</th><td>{strikePrice(t)}</td></tr>
          <tr><th>Expiry</th><td>{fmtDate(t.expiryMs)}</td></tr>
          <tr><th>Settlement</th><td>The holder pays the strike and receives the locked collateral from a vault.</td></tr>
          <tr><th>Open options</th><td>{s.issuedBacking.toString()} (backed by {fmt(s.issuedBacking * t.lot, t.collateral)} locked in vaults)</td></tr>
          <tr><th>Option token</th><td><code>{short(s.optionUnit, 12)}</code></td></tr>
        </tbody>
      </table>

      <h3>Your position</h3>
      {!address ? <p className="muted">Connect a wallet to see your position.</p> : held > 0n ? <ExercisePanel vaults={vaults} seriesHash={seriesHash} held={held} /> : <p className="muted">You hold no options of this series.</p>}

      <h3>Offers</h3>
      <p className="muted">
        Each writer locks collateral in a vault. When you buy, the writer receives the premium and you receive the option tokens. The transaction includes a protocol fee.
      </p>
      <table className="stack">
        <thead>
          <tr><th>Vault</th><th>Lots offered</th><th>Premium / lot</th><th>Offer open until</th><th>Buy</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => <BuyRow key={r.quote.datum.vaultId} row={r} />)}
        </tbody>
      </table>
    </section>
  );
}

function sortByPremium(a: Quote, b: Quote): number {
  if (unitOf(a.premiumAsset) !== unitOf(b.premiumAsset)) return unitOf(a.premiumAsset) < unitOf(b.premiumAsset) ? -1 : 1;
  const x = premiumPerLot(a), y = premiumPerLot(b);
  return x < y ? -1 : x > y ? 1 : 0;
}
