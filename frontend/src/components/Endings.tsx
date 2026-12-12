import { manifest, short, txLink } from "../lib/selo";

const evidence = manifest.evidence as Record<string, string | undefined>;

/** Recorded Preprod lifecycles: one series exercised, one left to expire and reclaimed. */
const ENDINGS: Array<{ title: string; note: string; steps: Array<[string, string]> }> = [
  {
    title: "Exercised",
    note: "Writer locks ADA, a buyer pays the premium, then exercises: pays tUSDM, receives the ADA. The writer collects.",
    steps: [["Write", "callWrite"], ["Buy", "callBuy"], ["Exercise", "callExercise"], ["Collect", "callCollect"]],
  },
  {
    title: "Expired",
    note: "The option was bought but never exercised. After expiry the writer reclaims the collateral in one transaction.",
    steps: [["Write", "expiredWrite"], ["Buy", "expiredBuy"], ["Reclaim after expiry", "expiredReclaim"]],
  },
];

export function Endings() {
  const endings = ENDINGS.map((e) => ({ ...e, steps: e.steps.filter(([, k]) => evidence[k]) })).filter((e) => e.steps.length);
  if (!endings.length) return null;
  return (
    <section className="endings" aria-labelledby="endings-title">
      <h3 id="endings-title">Both endings, recorded on Preprod</h3>
      <p className="muted">Every option ends one of two ways. These are real transactions from this deployment.</p>
      <div className="endings-grid">
        {endings.map((e) => (
          <article key={e.title}>
            <strong>{e.title}</strong>
            <p className="muted">{e.note}</p>
            <ol>
              {e.steps.map(([label, key]) => (
                <li key={key}>
                  {label}{" "}
                  <a href={txLink(evidence[key]!)} target="_blank" rel="noreferrer"><code>{short(evidence[key]!, 6)}</code></a>
                </li>
              ))}
            </ol>
          </article>
        ))}
      </div>
    </section>
  );
}
