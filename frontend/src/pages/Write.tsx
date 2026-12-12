import { useMemo, useState } from "react";
import { reduceFraction, type SeriesTerms } from "Selo-off-chain";
import { TxFlow } from "../components/TxFlow";
import { useMarket } from "../lib/data";
import { ADA, TUSDM, fmt, fmtDate, lotSentence, manifest, parseAmount, seriesTitle, unitOf } from "../lib/selo";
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
  const { series, error } = useMarket();
  const [selected, setSelected] = useState<string>();
  const [kind, setKind] = useState<"Call" | "Put">("Call");
  const [strike, setStrike] = useState("0.30");
  const [expiry, setExpiry] = useState("2027-01-31");
  const [lots, setLots] = useState("5");
  const [premium, setPremium] = useState("0.02");
  const [hours, setHours] = useState(String(MAX_OFFER_HOURS));

  const existing = useMemo(() => (series ?? []).filter((s) => BigInt(Date.now()) < s.terms.expiryMs), [series]);

  // Keep the chosen series stable if a refresh changes the order of vaults.
  const mode = selected ?? existing[0]?.seriesHash ?? "";
  let terms: SeriesTerms | undefined;
  let termsError: string | undefined;
  try {
    if (mode !== "custom") terms = existing.find(s => s.seriesHash === mode)?.terms;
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
    <section className="write-options">
      <h2>Write options</h2>
      <p className="muted">
        Lock ADA for a <b>covered call</b> or tUSDM for a <b>cash-secured put</b>. Set the premium per lot. Your vault issues tokens only when someone buys.
      </p>

      <fieldset>
        <legend>Series</legend>
        {error && <p className="error" role="alert">Could not load series. {error}</p>}
        <select aria-label="Option series" value={mode} onChange={(e) => setSelected(e.target.value)}>
          {mode !== "custom" && !terms && <option disabled value={mode}>
            {selected ? "Selected series unavailable" : series || error ? "No series available" : "Loading series…"}
          </option>}
          {existing.map((s) => (
            <option key={s.seriesHash} value={s.seriesHash}>{seriesTitle(s.terms)}</option>
          ))}
          <option value="custom">Create a new series</option>
        </select>
        {mode === "custom" && (
          <div className="grid">
            <label>Type <select value={kind} onChange={(e) => setKind(e.target.value as "Call" | "Put")}><option>Call</option><option>Put</option></select></label>
            <label>Strike (tUSDM per ADA) <input inputMode="decimal" value={strike} onChange={(e) => setStrike(e.target.value)} /></label>
            <label>Expiry (00:00 UTC) <input type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} /></label>
          </div>
        )}
        {termsError && <p className="error">{termsError}</p>}
        {terms && <p className="muted">{lotSentence(terms)}. Expires {fmtDate(terms.expiryMs)}.</p>}
      </fieldset>

      <fieldset>
        <legend>Offer</legend>
        <div className="grid">
          <label>Lots to offer <input type="number" min={1} value={lots} onChange={(e) => setLots(e.target.value)} /></label>
          <label>Premium per lot (tUSDM) <input inputMode="decimal" value={premium} onChange={(e) => setPremium(e.target.value)} /></label>
          <label>Hours on sale (max {MAX_OFFER_HOURS}) <input type="number" min={1} max={MAX_OFFER_HOURS} value={hours} onChange={(e) => setHours(e.target.value)} /></label>
        </div>
        {premiumError && <p className="error">{premiumError}</p>}
        {terms && n > 0n && (
          <dl className="offer-summary">
            <div><dt>Collateral required</dt><dd>{fmt(lockAmount, terms.collateral)}</dd></div>
            {client && <div><dt>Wallet balance</dt><dd>{fmt(have, terms.collateral)}</dd></div>}
            <div><dt>Premium if all lots sell, before fees</dt><dd>{premiumError ? "—" : fmt(n * premiumBase, TUSDM)}</dd></div>
          </dl>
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

      />
    </section>
  );
}
