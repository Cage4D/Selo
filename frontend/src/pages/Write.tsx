import { useMemo, useState } from "react";
import { reduceFraction, strikeDue, type SeriesTerms } from "Selo-off-chain";
import { TxFlow } from "../components/TxFlow";
import { useMarket } from "../lib/data";
import { ADA, TUSDM, fmt, kindOf, lotSentence, manifest, parseAmount, seriesTitle, unitOf } from "../lib/selo";
import { useWallet } from "../lib/wallet";

const MAX_OFFER_HOURS = Number(manifest.vault.params.maxOfferWindowMs) / 3_600_000;

/** A decimal price string as an exact fraction: "0.25" → 1/4. */
function priceFraction(text: string): [bigint, bigint] {
  if (!/^\d+(\.\d+)?$/.test(text.trim())) throw new Error("Enter the strike as a number, e.g. 0.25");
  const [w, f = ""] = text.trim().split(".");
  const den = 10n ** BigInt(f.length);
  const num = BigInt(w + f);
  if (num === 0n) throw new Error("Strike must be above zero");
  const r = reduceFraction(num, den);
  return [r.num, r.den];
}

/** Build series terms for an ADA/tUSDM call or put at `price` tUSDM per ADA, 1 ADA of underlying per lot. */
function customTerms(kind: "Call" | "Put", price: string, expiryMs: bigint): SeriesTerms {
  const [pn, pd] = priceFraction(price);
  if (kind === "Call") {
    // Lock 1 ADA per lot; holder pays price tUSDM (same 6 decimals) per lot.
    return { collateral: ADA, strike: TUSDM, lot: 1_000_000n, strikeNum: pn, strikeDen: pd, expiryMs };
  }
  // Lock `price` tUSDM per lot; holder delivers 1 ADA per lot.
  const lot = (1_000_000n * pn) / pd;
  if (lot * pd !== 1_000_000n * pn) throw new Error("Put strike must have at most 6 decimals");
  // strikeDue per lot = lot * num / den must equal 1 ADA (1_000_000 lovelace).
  const r = reduceFraction(1_000_000n, lot);
  return { collateral: TUSDM, strike: ADA, lot, strikeNum: r.num, strikeDen: r.den, expiryMs };
}

export function Write() {
  const { client, balance } = useWallet();
  const { series, refresh } = useMarket();
  const [mode, setMode] = useState<string>("existing:0");
  const [kind, setKind] = useState<"Call" | "Put">("Call");
  const [strike, setStrike] = useState("0.30");
  const [expiry, setExpiry] = useState("2027-01-31");
  const [lots, setLots] = useState("5");
  const [premium, setPremium] = useState("0.02");
  const [hours, setHours] = useState(String(MAX_OFFER_HOURS));

  const existing = useMemo(() => (series ?? []).filter((s) => BigInt(Date.now()) < s.terms.expiryMs), [series]);

  let terms: SeriesTerms | undefined;
  let termsError: string | undefined;
  try {
    if (mode.startsWith("existing:")) terms = existing[Number(mode.slice(9))]?.terms;
    else terms = customTerms(kind, strike, BigInt(Date.parse(`${expiry}T00:00:00Z`)));
  } catch (e) {
    termsError = e instanceof Error ? e.message : String(e);
  }

  const n = /^\d+$/.test(lots) ? BigInt(lots) : 0n;
  let premiumBase = 0n;
  let premiumError: string | undefined;
  try {
    premiumBase = parseAmount(premium, unitOf(TUSDM));
  } catch (e) {
    premiumError = e instanceof Error ? e.message : String(e);
  }
  const offerMs = Math.min(Number(hours) || 0, MAX_OFFER_HOURS) * 3_600_000;
  const lockAmount = terms && n > 0n ? n * terms.lot : 0n;
  const have = terms ? balance.get(unitOf(terms.collateral)) ?? 0n : 0n;

  return (
    <section>
      <h2>Write options</h2>
      <p className="muted">
        Lock collateral in your own vault and offer option lots for a premium. Nothing is minted until someone buys:
        a <b>covered call</b> locks ADA (the buyer may later pay you tUSDM at the strike for it); a{" "}
        <b>cash-secured put</b> locks tUSDM (the buyer may later sell you ADA at the strike).
      </p>

      <fieldset>
        <legend>Series</legend>
        <select value={mode} onChange={(e) => setMode(e.target.value)}>
          {existing.map((s, i) => (
            <option key={s.seriesHash} value={`existing:${i}`}>Join: {seriesTitle(s.terms)}</option>
          ))}
          <option value="custom">New series (custom strike and expiry)</option>
        </select>
        {mode === "custom" && (
          <div className="grid">
            <label>Type <select value={kind} onChange={(e) => setKind(e.target.value as "Call" | "Put")}><option>Call</option><option>Put</option></select></label>
            <label>Strike (tUSDM per ADA) <input value={strike} onChange={(e) => setStrike(e.target.value)} /></label>
            <label>Expiry (00:00 UTC) <input type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} /></label>
          </div>
        )}
        {termsError && <p className="error">{termsError}</p>}
        {terms && <p>{kindOf(terms)}: {lotSentence(terms)}. Strike paid per lot: {fmt(strikeDue(1n, terms.lot, terms.strikeNum, terms.strikeDen), terms.strike)}.</p>}
      </fieldset>

      <fieldset>
        <legend>Offer</legend>
        <div className="grid">
          <label>Lots to offer <input type="number" min={1} value={lots} onChange={(e) => setLots(e.target.value)} /></label>
          <label>Premium per lot (tUSDM) <input value={premium} onChange={(e) => setPremium(e.target.value)} /></label>
          <label>Offer open for (hours, max {MAX_OFFER_HOURS}) <input type="number" min={1} max={MAX_OFFER_HOURS} value={hours} onChange={(e) => setHours(e.target.value)} /></label>
        </div>
        {premiumError && <p className="error">{premiumError}</p>}
        {terms && n > 0n && (
          <p>
            You lock <b>{fmt(lockAmount, terms.collateral)}</b> (you hold {fmt(have, terms.collateral)}). If all {n.toString()} lots sell you
            earn {fmt(n * premiumBase, TUSDM)} in premium, minus the protocol fee.
          </p>
        )}
      </fieldset>

      <TxFlow
        label="Write"
        disabled={!terms || n === 0n || premiumBase === 0n || offerMs <= 0}
        build={() =>
          client!.buildWrite({
            terms: terms!,
            lots: n,
            premiumAsset: TUSDM,
            premiumNum: premiumBase,
            premiumDen: 1n,
            offerUntilMs: BigInt(Math.min(Date.now() + offerMs - 60_000, Number(terms!.expiryMs) - 60_000)),
          })
        }
        onDone={refresh}
      />
    </section>
  );
}
