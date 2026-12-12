import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { protocolFee, reduceFraction, strikeDue, type Asset, type SeriesTerms } from "Selo-off-chain";
import PlusSignIcon from "@hugeicons/core-free-icons/PlusSignIcon";
import ArrowLeft02Icon from "@hugeicons/core-free-icons/ArrowLeft02Icon";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import Clock01Icon from "@hugeicons/core-free-icons/Clock01Icon";
import ArrowDataTransferHorizontalIcon from "@hugeicons/core-free-icons/ArrowDataTransferHorizontalIcon";
import { Icon } from "../components/Icon";
import { LotsInput, toLots } from "../components/LotsInput";
import { LoadingStatus, Skeleton } from "../components/Skeleton";
import { TxFlow } from "../components/TxFlow";
import { settingsQuery, useMarket } from "../lib/data";
import { TX_WINDOW_MS, offerDeadline, ADA, TUSDM, assetLabel, fmt, fmtDate, kindOf, manifest, parseAmount, seriesTitle, strikePrice, underlyingOf, unitOf } from "../lib/selo";
import { useWallet } from "../lib/wallet";
import "./write.css";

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
  const { series, error, loading, partial, refresh } = useMarket({ preview: true });
  const [selected, setSelected] = useState<string>();
  const [custom, setCustom] = useState(false);
  const [kind, setKind] = useState<"Call" | "Put">("Call");
  const [strike, setStrike] = useState("0.30");
  const [expiry, setExpiry] = useState("2027-01-31");
  const [lots, setLots] = useState("5");
  const [premium, setPremium] = useState("0.02");
  const [hours, setHours] = useState(String(MAX_OFFER_HOURS));
  const [premiumIn, setPremiumIn] = useState<"ADA" | "tUSDM">("ADA");
  const premiumAsset: Asset = premiumIn === "ADA" ? ADA : TUSDM;
  const settingsRead = useQuery(settingsQuery);
  const settings = settingsRead.data?.current;

  const existing = useMemo(() => (series ?? []).filter((s) => BigInt(Date.now()) < s.terms.expiryMs), [series]);

  // Pin the initial choice too, even if the writer edits just the lot count.
  const firstSeries = existing[0]?.seriesHash;
  useEffect(() => {
    if (firstSeries) setSelected(current => current ?? firstSeries);
  }, [firstSeries]);
  const mode = selected ?? firstSeries ?? "";
  let terms: SeriesTerms | undefined;
  let termsError: string | undefined;
  try {
    if (!custom) terms = existing.find(s => s.seriesHash === mode)?.terms;
    else if (!expiry || !(Date.parse(`${expiry}T00:00:00Z`) > Date.now())) termsError = "Choose a future expiry date.";
    else terms = customTerms(kind, strike, BigInt(Date.parse(`${expiry}T00:00:00Z`)));
  } catch (e) {
    termsError = e instanceof Error ? e.message : String(e);
  }

  const n = toLots(lots);
  let premiumBase = 0n;
  let premiumError: string | undefined;
  try {
    premiumBase = parseAmount(premium, unitOf(premiumAsset));
  } catch (e) {
    premiumError = e instanceof Error ? e.message : String(e);
  }
  const validHours = Number.isInteger(Number(hours)) && Number(hours) >= 1 && Number(hours) <= MAX_OFFER_HOURS;
  const offerMs = Number(hours) * 3_600_000;
  const have = terms ? balance.get(unitOf(terms.collateral)) ?? 0n : 0n;
  const fee = terms && n > 0n && settings ? protocolFee(n, terms.lot, settings.feeBps) : undefined;
  const feePct = settings ? Number(settings.feeBps > 100n ? 100n : settings.feeBps) / 100 : undefined;
  const pending = loading && !custom;
  const type = terms ? kindOf(terms) : custom ? kind : undefined;
  const settingsPending = settingsRead.isLoading;
  const seriesMissing = !custom && !loading && !terms;
  const premiumValid = premiumBase > 0n;
  const total = premiumValid && n > 0n ? fmt(n * premiumBase, premiumAsset) : "—";

  return (
    <section className="write-options">
      <h2>Create an offer</h2>
      <p className="muted">Choose a series and set the premium you’ll earn for each lot sold.</p>
      <div className="write-layout">
        <div className="write-fields">
          <div className="write-row">
            <h3 id="series-label">
              {custom ? "New series" : "Option series"}
              {!custom && partial && <span className="market-preview" role="status" title="Showing series from known vaults only">Partial</span>}
            </h3>
            <button type="button" className="series-switch" onClick={() => setCustom(!custom)}>
              <Icon icon={custom ? ArrowLeft02Icon : PlusSignIcon} size={16} />
              {custom ? "Existing series" : "New series"}
            </button>
          </div>
          {custom ? (
            <div className="write-inputs custom-terms">
              <label>Type
                <span className="select-wrap">
                  <select value={kind} onChange={e => setKind(e.target.value as "Call" | "Put")}>
                    <option>Call</option><option>Put</option>
                  </select>
                  <Icon icon={ArrowDown01Icon} size={16} />
                </span>
              </label>
              <label>Strike (tUSDM per ADA)
                <input inputMode="decimal" value={strike} onChange={e => setStrike(e.target.value)} />
              </label>
              <label>Expiry (00:00 UTC)
                <input type="date" value={expiry} onChange={e => setExpiry(e.target.value)} />
              </label>
              {termsError && <p className="error" role="alert">{termsError}</p>}
            </div>
          ) : (
            <>
              {error && <p className="error" role="alert">{series ? "Showing the last available series." : "Could not load series."} {error} <button className="series-switch" onClick={() => void refresh()}>Retry</button></p>}
              {seriesMissing && !error && <p className="muted" role="status">{selected ? "That series is no longer available. Choose another series." : "No active series. Create a new series to get started."}</p>}
              {pending && <LoadingStatus>Loading available option series</LoadingStatus>}
              <div className="series-choices" role="radiogroup" aria-labelledby="series-label" aria-busy={pending}>
                {pending && [0, 1, 2].map(i => (
                  <div key={i} className="series-choice" aria-hidden="true">
                    <Skeleton width="18px" height="18px" round />
                    <Skeleton width="80px" height="20px" />
                    <Skeleton width="8em" />
                    <Skeleton width="11em" />
                  </div>
                ))}
                {existing.map(({ seriesHash, terms: option }) => (
                  <label key={seriesHash} className="series-choice">
                    <input name="series" type="radio" aria-label={seriesTitle(option)}
                      checked={mode === seriesHash} onChange={() => setSelected(seriesHash)} />
                    <span className="series-name">{assetLabel(underlyingOf(option))}
                      <span className={`kind ${kindOf(option)}`}>{kindOf(option)}</span>
                    </span>
                    <span className="choice-price">{strikePrice(option)}</span>
                    <span className="choice-expiry">Expires {fmtDate(option.expiryMs)}</span>
                  </label>
                ))}
              </div>
            </>
          )}

          <div className="write-row terms-heading"><h3>Offer terms</h3></div>
          <div className="write-inputs">
            <div className="write-field">
              <label htmlFor="write-lots">Lots to offer</label>
              <LotsInput id="write-lots" label="Lots to offer" value={lots} onChange={setLots} />
              {n === 0n ? <span className="field-error error">Enter at least 1 lot.</span> : null}
            </div>
            <div className="write-field">
              <label htmlFor="write-premium">Premium per lot</label>
              <div className="joined-input">
                <input id="write-premium" inputMode="decimal" value={premium} aria-invalid={!premiumValid}
                  onChange={e => setPremium(e.target.value)} />
                <span className="select-wrap">
                  <select aria-label="Premium currency" value={premiumIn} onChange={e => setPremiumIn(e.target.value as "ADA" | "tUSDM")}>
                    <option>ADA</option><option>tUSDM</option>
                  </select>
                  <Icon icon={ArrowDown01Icon} size={15} />
                </span>
              </div>
              {!premiumValid && <span className="field-error error">{premiumError || "Enter a positive premium."}</span>}
            </div>
            <div className="write-field">
              <label htmlFor="write-hours">Offer duration</label>
              <div className="joined-input">
                <input id="write-hours" type="number" inputMode="numeric" min={1} max={MAX_OFFER_HOURS}
                  aria-invalid={!validHours} value={hours} onChange={e => setHours(e.target.value)} />
                <span className="unit">{Number(hours) === 1 ? "hour" : "hours"}</span>
              </div>
              {!validHours && <span className="field-error error">Enter 1 to {MAX_OFFER_HOURS} whole hours.</span>}
            </div>
          </div>
          <p className="duration-hint">Offers can stay open for up to {MAX_OFFER_HOURS} hours and close before the option expires.</p>

          <div className="settlement-notes">
            <div>
              <Icon icon={ArrowDataTransferHorizontalIcon} size={19} />
              <div><h4>If exercised</h4>
                <p>{terms ? <>For each lot, you deliver {fmt(terms.lot, terms.collateral)} and receive {fmt(strikeDue(1n, terms.lot, terms.strikeNum, terms.strikeDen), terms.strike)}.</>
                  : pending ? <Skeleton width="78%" /> : "Choose a valid series to see the exchange per lot."}</p>
              </div>
            </div>
            <div>
              <Icon icon={Clock01Icon} size={19} />
              <div><h4>After expiry</h4><p>Reclaim any unused collateral and keep the premiums you earned.</p></div>
            </div>
          </div>
        </div>

        <div className="write-summary" role="region" aria-labelledby="summary-title">
          <div className="summary-top">
            <div className="write-row">
              <h3 id="summary-title">Offer summary</h3>
              {type ? <span className={`kind ${type}`}>{type === "Call" ? "Covered call" : "Cash-secured put"}</span>
                : pending && <Skeleton width="5em" height="22px" round />}
            </div>
            <div className="summary-premium">
              <span>{n === 1n ? "Premium if the lot sells" : n > 1n ? `Premium if all ${n.toLocaleString()} lots sell` : "Total premium"}</span>
              <output htmlFor="write-lots write-premium" aria-label="Total premium">{total}</output>
              {type && <img src={type === "Call" ? "/art/call-small.webp" : "/art/put-small.webp"} alt="" width="480" height="320" />}
            </div>
          </div>
          <div className="summary-body">
            {settingsPending && <LoadingStatus>Loading the protocol fee and deposit</LoadingStatus>}
            <dl className="offer-summary">
              <div><dt>Collateral to lock</dt>
                <dd>{pending ? <Skeleton width="4em" /> : terms && n > 0n ? fmt(n * terms.lot, terms.collateral) : "—"}</dd>
              </div>
              {client && <div><dt>Wallet balance</dt><dd>{pending ? <Skeleton width="5em" /> : terms ? fmt(have, terms.collateral) : "—"}</dd></div>}
              <div><dt>Protocol fee{feePct !== undefined && ` (${feePct}%)`}</dt>
                <dd>{settingsPending || pending ? <Skeleton width="6em" /> : terms && fee !== undefined ? fmt(fee, terms.collateral) : "—"}</dd>
              </div>
              {(settingsPending || (settings && settings.minDepositLovelace > 0n)) && (
                <div><dt>Refundable deposit</dt>
                  <dd>{settings ? fmt(settings.minDepositLovelace, "lovelace") : <Skeleton width="5em" />}</dd>
                </div>
              )}
            </dl>
            {(settingsRead.isPaused || settingsRead.error) && <p role="alert" className="error">
              {settings ? "Fee information may be out of date." : "Fee information is unavailable."} <button className="series-switch" onClick={() => void settingsRead.refetch()}>Retry</button>
            </p>}
            {settings?.paused && <p role="alert" className="warn">New offers are paused.</p>}
            <p className="summary-note">You pay the fee once when you create the vault.{settings && settings.minDepositLovelace > 0n && " Your deposit is returned when the vault closes."}</p>
            <div className="write-action">
              <TxFlow
                label="Write"
                disabled={!terms || n === 0n || !premiumValid || !validHours || settings?.paused}
                build={() =>
                  client!.buildWrite({
                    terms: terms!,
                    lots: n,
                    premiumAsset,
                    premiumNum: premiumBase,
                    premiumDen: 1n,
                    offerUntilMs: offerDeadline(offerMs, terms!.expiryMs),
                    txWindowMs: TX_WINDOW_MS,
                  })
                }
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
