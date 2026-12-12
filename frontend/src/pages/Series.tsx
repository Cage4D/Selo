import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { premiumDue, strikeDue, type Quote } from "Selo-off-chain";
import { TxFlow } from "../components/TxFlow";
import { useMarket, type VaultRow } from "../lib/data";
import {
  addrLink,
  fmt,
  fmtDate,
  kindOf,
  lotSentence,
  premiumPerLot,
  seriesTitle,
  short,
  strikePrice,
  unitOf,
} from "../lib/selo";
import { useWallet } from "../lib/wallet";

function LotsInput({ value, onChange, max }: { value: string; onChange: (v: string) => void; max: bigint }) {
  return (
    <input
      type="number"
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

function BuyRow({ row, refresh }: { row: VaultRow; refresh: () => void }) {
  const { client } = useWallet();
  const q = row.quote;
  const [lots, setLots] = useState("1");
  const n = toLots(lots);
  const live = q.offered > 0n && BigInt(Date.now()) < q.offerUntilMs;
  return (
    <tr>
      <td><a href={addrLink(q.address)} target="_blank" rel="noreferrer">{short(q.vault.txHash)}#{q.vault.outputIndex}</a></td>
      <td>{q.offered.toString()}</td>
      <td>{fmt(premiumPerLot(q), q.premiumAsset)}</td>
      <td>{fmtDate(q.offerUntilMs)}</td>
      <td>
        {live ? (
          <>
            <LotsInput value={lots} onChange={setLots} max={q.offered} /> lots ={" "}
            {n > 0n ? fmt(premiumDue(n, q.premiumNum, q.premiumDen), q.premiumAsset) : "—"}{" "}
            <TxFlow
              label="Buy"
              disabled={n === 0n || n > q.offered}
              build={() => client!.buildBuy({ vaultUtxo: row.utxo, lots: n })}
              onDone={refresh}
            />
          </>
        ) : (
          <span className="muted">Offer closed</span>
        )}
      </td>
    </tr>
  );
}

export function ExercisePanel({ seriesHash, held }: { seriesHash: string; held: bigint }) {
  const { client } = useWallet();
  const { vaults, refresh } = useMarket();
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
            build={() => client!.buildExercise({ vaultUtxo: target!.utxo, lots: n })}
            onDone={refresh}
          />
          {!target && n > 0n && <p className="muted">No single vault backs {n.toString()} open lots; try fewer.</p>}
        </>
      )}
    </div>
  );
}

export function Series() {
  const { seriesHash = "" } = useParams();
  const { vaults, series, refresh, error } = useMarket();
  const { balance } = useWallet();
  const s = series?.find((x) => x.seriesHash === seriesHash);
  if (error) return <p className="error">{error}</p>;
  if (!series) return <p>Scanning the chain for vaults…</p>;
  if (!s) return <p>Series not found. <Link to="/markets">Back to markets</Link></p>;

  const rows = (vaults ?? [])
    .filter((v) => v.quote.seriesHash === seriesHash)
    .sort((a, b) => sortByPremium(a.quote, b.quote));
  const held = balance.get(s.optionUnit) ?? 0n;
  const t = s.terms;

  return (
    <section>
      <p><Link to="/markets">← Markets</Link></p>
      <h2>{seriesTitle(t)}</h2>
      <table className="kv">
        <tbody>
          <tr><th>Type</th><td>{kindOf(t)} ({lotSentence(t)})</td></tr>
          <tr><th>Strike</th><td>{strikePrice(t)}</td></tr>
          <tr><th>Expiry</th><td>{fmtDate(t.expiryMs)}</td></tr>
          <tr><th>Settlement</th><td>Physical: the holder pays the strike and receives the locked collateral from a vault.</td></tr>
          <tr><th>Options issued so far</th><td>{s.issuedBacking.toString()} (backed by {fmt(s.issuedBacking * t.lot, t.collateral)} locked in vaults)</td></tr>
          <tr><th>Option token</th><td><code>{short(s.optionUnit, 12)}</code></td></tr>
        </tbody>
      </table>

      <h3>Your position</h3>
      {held > 0n ? <ExercisePanel seriesHash={seriesHash} held={held} /> : <p className="muted">You hold no options of this series.</p>}

      <h3>Offers</h3>
      <p className="muted">
        Each writer's vault holds the collateral. Options are minted only when you buy, so every token is fully backed.
        Premium goes to the writer; Selo adds its protocol fee in the transaction.
      </p>
      <table>
        <thead>
          <tr><th>Vault</th><th>Lots offered</th><th>Premium / lot</th><th>Offer open until</th><th>Buy</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => <BuyRow key={`${r.quote.vault.txHash}#${r.quote.vault.outputIndex}`} row={r} refresh={refresh} />)}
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
