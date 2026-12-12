import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isStaleVaultError, marketKey } from "../lib/data";
import { SeloError, getTxStatus, type BuiltIntentTx, type TxIntent } from "Selo-off-chain";
import { Icon } from "./Icon";
import CheckmarkCircle02Icon from "@hugeicons/core-free-icons/CheckmarkCircle02Icon";
import HourglassIcon from "@hugeicons/core-free-icons/HourglassIcon";
import { WalletPrompt } from "./WalletPrompt";
import { useWallet } from "../lib/wallet";
import { NETWORK, assetLabel, fmt, fmtDate, manifest, provider, short, txLink } from "../lib/selo";

type Phase =
  | { kind: "idle" }
  | { kind: "building" }
  | { kind: "review"; tx: BuiltIntentTx }
  | { kind: "signing"; tx: BuiltIntentTx }
  | { kind: "submitted"; hash: string; until?: bigint }
  | { kind: "error"; message: string; stale?: boolean };

const ACTION_LABEL: Record<TxIntent["action"], string> = {
  write: "Write options",
  write_grant: "Write vested grant",
  buy: "Buy options",
  exercise: "Exercise options",
  close: "Close vault",
  collect: "Collect proceeds",
  amend: "Amend offer",
  reclaim: "Reclaim after expiry",
  burn: "Burn options",
  faucet: "Mint test tokens",
  deploy_ref: "Deploy reference script",
  list: "List for resale",
  fill: "Buy resale listing",
  cancel_listing: "Cancel listing",
  register_script_writer: "Register script writer",
};

/** Plain-language error messages for the SDK's typed errors and common wallet failures. */
export function explainError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (e instanceof SeloError || (e as { code?: string })?.code) {
    const code = (e as { code: string }).code;
    const hints: Record<string, string> = {
      WRONG_NETWORK: "Your wallet is on the wrong network. Switch it to Preprod.",
      STALE_INPUT: "Someone else used this vault first. The page will refresh; try again.",
      QUOTE_EXPIRED: "This offer's quote window has closed.",
      SERIES_EXPIRED: "This option series has expired.",
      SETTINGS_UNAVAILABLE: "The protocol settings could not be read right now. Try again shortly.",
      INSUFFICIENT_FUNDS: "Your wallet does not hold enough for this. Use the Faucet for test tokens.",
      SIGNATURE_REJECTED: "You declined to sign in the wallet.",
      PROVIDER_UNAVAILABLE: "The chain data provider is unavailable. Try again shortly.",
      SUBMISSION_UNKNOWN: "Submission result is unknown; check the explorer before retrying.",
      INVALID_PARAMS: "Some of the values are not valid.",
    };
    if (hints[code]) return `${hints[code]} (${msg})`;
  }
  if (/declin|reject|cancel|user/i.test(msg) && /sign/i.test(msg)) return "You declined to sign in the wallet.";
  if (/collateral/i.test(msg)) return `Your wallet needs collateral (about 5 ADA set as collateral in the wallet settings). (${msg})`;
  if (/insufficient|not enough|UTxO Balance Insufficient|INSUFFICIENT/i.test(msg))
    return `Your wallet does not hold enough for this. Use the Faucet for test tokens. (${msg})`;
  return msg;
}

function addressRole(addr: string, me?: string): string {
  if (me && addr === me) return "You";
  if (addr === manifest.feeAddress) return "Protocol fee";
  if (manifest.standing.some((s) => s.vaultAddresses.includes(addr)) || addr.startsWith("addr_test1z") || addr.startsWith("addr_test1w"))
    return "Script (vault)";
  return short(addr, 10);
}

export function IntentView({ intent, fee }: { intent: TxIntent; fee?: bigint }) {
  const { address } = useWallet();
  return (
    <div className="intent">
      <p>
        <b>{ACTION_LABEL[intent.action] ?? intent.action}</b> on {intent.network}
        {intent.validityEndMs ? <> · valid until {fmtDate(intent.validityEndMs)}</> : null}
      </p>
      {intent.mint.length > 0 && (
        <table>
          <thead>
            <tr><th>Minted (+) / burned (−)</th><th>Amount</th></tr>
          </thead>
          <tbody>
            {intent.mint.map((m) => (
              <tr key={m.unit}><td>{assetLabel(m.unit)}</td><td>{m.quantity > 0n ? "+" : ""}{fmt(m.quantity, m.unit)}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      {intent.outputs.length > 0 && (
        <table>
          <thead>
            <tr><th>Goes to</th><th>What</th><th>Amount</th></tr>
          </thead>
          <tbody>
            {intent.outputs.flatMap((o, i) =>
              Object.entries(o.value).map(([unit, q], j) => (
                <tr key={`${i}-${unit}`}>
                  <td>{j === 0 ? `${addressRole(o.address, address)}${o.label ? ` (${o.label})` : ""}` : ""}</td>
                  <td>{assetLabel(unit)}</td>
                  <td>{fmt(q, unit)}</td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      )}
      <p className="muted">
        Network fee: {fmt(fee ?? intent.fee, "lovelace")}
        {intent.supportAda > 0n ? <> · min-ADA locked with outputs: {fmt(intent.supportAda, "lovelace")}</> : null}
        {intent.inputs.length > 0 ? <> · spends {intent.inputs.length} script input(s)</> : null}
      </p>
      {intent.warnings.length > 0 && (
        <ul className="warn">{intent.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
      )}
    </div>
  );
}

/** A transaction still unseen this long after its validity window closed can no longer reach a block. */
const EXPIRY_GRACE_MS = 90_000;

function Submission({ hash, until, done }: { hash: string; until?: bigint; done(): void }) {
  const cache = useQueryClient();
  const { refresh } = useWallet();
  const [now, setNow] = useState(() => Date.now());
  const lapsed = until !== undefined && now > Number(until) + EXPIRY_GRACE_MS;
  const { data: status } = useQuery({
    queryKey: ["transaction", NETWORK, hash],
    queryFn: () => getTxStatus(provider, hash),
    refetchInterval: (query) => query.state.data === "confirmed" || lapsed ? false : 5_000,
    staleTime: Infinity,
    retry: false,
  });
  const confirmed = status === "confirmed";
  const expired = lapsed && !confirmed;
  useEffect(() => {
    if (confirmed || expired || until === undefined) return;
    const id = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(id);
  }, [confirmed, expired, until]);
  useEffect(() => {
    if (!confirmed) return;
    void refresh();
    void cache.invalidateQueries({ queryKey: marketKey });
  }, [confirmed, refresh, cache]);

  if (expired) {
    return (
      <div className="review">
        <p className="error">
          This transaction did not reach a block before its validity window closed, so nothing was spent.{" "}
          <a href={txLink(hash)} target="_blank" rel="noreferrer">Check {short(hash)} on Cardanoscan</a>, then build it again.
        </p>
        <button className="secondary" onClick={done}>Start again</button>
      </div>
    );
  }

  return (
    <div className="review">
      <p>
        <Icon icon={confirmed ? CheckmarkCircle02Icon : HourglassIcon} />{" "}
        {confirmed ? "Confirmed on chain." : status === "unknown" ? "Checking transaction status…" : "Submitted, waiting for a block…"}{" "}
        <a href={txLink(hash)} target="_blank" rel="noreferrer">View {short(hash)} on Cardanoscan</a>
      </p>
      {confirmed && <button className="secondary" onClick={done}>Done</button>}
    </div>
  );
}

/**
 * The one transaction flow every action uses: build → show the decoded effect → wallet signs → submit → track.
 * Nothing is signed before the user has seen what the transaction does.
 */
export function TxFlow({
  label,
  build,
  disabled,
}: {
  label: string;
  build: () => Promise<BuiltIntentTx>;
  disabled?: boolean;
}) {
  const { client } = useWallet();
  const cache = useQueryClient();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });

  if (!client) return <WalletPrompt action={label} />;

  const start = async () => {
    setPhase({ kind: "building" });
    try {
      setPhase({ kind: "review", tx: await build() });
    } catch (e) {
      console.error(e);
      setPhase({ kind: "error", message: explainError(e) });
    }
  };

  const sign = async (tx: BuiltIntentTx) => {
    setPhase({ kind: "signing", tx });
    try {
      await tx.built.sign();
      const hash = await client.submitSigned(tx.built);
      setPhase({ kind: "submitted", hash, until: tx.intent.validityEndMs ?? undefined });
    } catch (e) {
      console.error(e);
      if (isStaleVaultError(e)) {
        // Someone spent the vault while the wallet was open: nothing was sent. Refresh and offer a rebuild.
        void cache.invalidateQueries({ queryKey: marketKey });
        setPhase({
          kind: "error",
          stale: true,
          message:
            "An input of this transaction was already spent, so nothing was sent. Someone may have used this vault while you were signing, or your wallet has not yet seen your last transaction: wait a few seconds, then rebuild.",
        });
      } else {
        setPhase({ kind: "error", message: explainError(e) });
      }
    }
  };

  switch (phase.kind) {
    case "idle":
      return <button disabled={disabled} onClick={start}>{label}</button>;
    case "building":
      return <button disabled>Building transaction…</button>;
    case "review":
    case "signing":
      return (
        <div className="review">
          <h4>Review before signing</h4>
          <IntentView intent={phase.tx.intent} fee={BigInt(phase.tx.built.fee)} />
          <button disabled={phase.kind === "signing"} onClick={() => sign(phase.tx)}>
            {phase.kind === "signing" ? "Waiting for your wallet…" : "Sign and submit"}
          </button>{" "}
          <button className="secondary" disabled={phase.kind === "signing"} onClick={() => setPhase({ kind: "idle" })}>
            Cancel
          </button>
        </div>
      );
    case "submitted":
      return <Submission hash={phase.hash} until={phase.until} done={() => setPhase({ kind: "idle" })} />;
    case "error":
      return (
        <div className="review">
          <p className="error">{phase.message}</p>
          {phase.stale
            ? <button onClick={start}>Rebuild with the latest vault</button>
            : <button className="secondary" onClick={() => setPhase({ kind: "idle" })}>Try again</button>}
        </div>
      );
  }
}
