// Dev-only: builds (never signs) real transactions against Preprod using a funded address as a read-only payer,
// to prove Mesh tx building and script evaluation work in the browser bundle.
import { useState } from "react";
import { IntentView, explainError } from "../components/TxFlow";
import { isStaleVaultError, useMarket, withFreshVault } from "../lib/data";
import { makeClient, manifest } from "../lib/selo";

export function DevBuildTest() {
  const { vaults } = useMarket();
  const [out, setOut] = useState<React.ReactNode>("idle");
  const run = async () => {
    setOut("building…");
    try {
      const watchOnly = { getChangeAddress: async () => manifest.feeAddress, getNetworkId: async () => 0 };
      const client = await makeClient(watchOnly as never);
      const row = (vaults ?? []).find((v) => v.quote.offered > 0n && BigInt(Date.now()) < v.quote.offerUntilMs && v.quote.premiumAsset.policyId === "");
      if (!row) throw new Error("no live ADA-premium offer");
      const t0 = performance.now();
      const tx = await client.buildBuy({ vaultUtxo: row.utxo, lots: 1n });
      setOut(<div id="result">BUILT in {Math.round(performance.now() - t0)} ms, hash {tx.built.txHash}, fee {String(tx.built.fee)}<IntentView intent={tx.intent} fee={BigInt(tx.built.fee)} /></div>);
    } catch (e) {
      console.error(e);
      setOut(<p id="result" className="error">FAILED: {explainError(e)}</p>);
    }
  };
  // Same build, but first against an output of this vault that is already spent on chain, to exercise the retry.
  const runStale = async () => {
    setOut("building against a spent output…");
    try {
      const watchOnly = { getChangeAddress: async () => manifest.feeAddress, getNetworkId: async () => 0 };
      const client = await makeClient(watchOnly as never);
      const row = (vaults ?? []).find((v) => v.quote.offered > 0n && BigInt(Date.now()) < v.quote.offerUntilMs && v.quote.premiumAsset.policyId === "");
      if (!row) throw new Error("no live ADA-premium offer");
      const spent = (manifest.evidence as Record<string, string>).callWrite;
      const stale = { ...row, utxo: { ...row.utxo, input: { txHash: spent, outputIndex: 0 } } };
      let firstError = "";
      const tx = await withFreshVault(stale, async (r) => {
        try { return await client.buildBuy({ vaultUtxo: r.utxo, lots: 1n }); }
        catch (e) { if (!firstError) firstError = `${isStaleVaultError(e) ? "STALE" : "OTHER"}: ${(e as Error).message.slice(0, 160)}`; throw e; }
      });
      setOut(<div id="result">RECOVERED. first error = {firstError || "(none: build did not notice the spent input)"}; rebuilt on {tx.intent.inputs.map((i) => `${i.txHash.slice(0, 10)}#${i.outputIndex}`).join(", ")}</div>);
    } catch (e) {
      console.error(e);
      setOut(<p id="result" className="error">FAILED: {explainError(e)}</p>);
    }
  };
  return <section><button onClick={run} disabled={!vaults}>Build a Buy (no signing)</button> <button onClick={runStale} disabled={!vaults}>Build against a spent vault output</button><div>{out}</div></section>;
}
