import { expect, it, vi } from "vitest";
import { MeshWallet } from "@meshsdk/core";

/**
 * Live check of the wallet path, opt-in: `npm run test:live` (needs the dev server on :5173 with a provider key,
 * or SELO_BASE=https://<hosted app>). A browser extension hands the dApp hex CBOR: addresses, UTxOs, and a witness
 * set from signTx. This drives the dApp's own makeClient with exactly that shape for a funded Preprod address,
 * builds a real Buy against a live vault, asks the wallet to sign, then submits the result unsigned through the
 * provider proxy. The node must refuse it for the missing payer signature and for nothing else, which proves
 * decoding, building, script evaluation, fees and the submit path end to end without spending anything.
 */
const BASE = process.env.SELO_BASE ?? "http://localhost:5173";

it.runIf(process.env.SELO_LIVE)("a CIP-30 wallet's hex CBOR builds a Buy the Preprod node accepts but for the payer's signature", async () => {
  vi.stubGlobal("window", { location: { origin: BASE } });
  const { makeClient, manifest, provider, STANDING_ADDRESSES, VAULT_POLICY } = await import("../../src/lib/selo");
  const { discoverVaultsAtAddresses } = await import("Selo-off-chain");
  const cst = await import("../../../off-chain/node_modules/@meshsdk/core-cst/dist/index.js");

  const funded = manifest.feeAddress; // has ADA on Preprod; used watch-only, its key is not here
  const utxos = await provider.fetchAddressUTxOs(funded);
  const hexAddress = cst.Address.fromBech32(funded).toBytes();
  const pureAda = utxos.filter((u) => u.output.amount.length === 1 && BigInt(u.output.amount[0].quantity) >= 5_000_000n);
  const stranger = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await stranger.init();

  const signCalls: Array<boolean | undefined> = [];
  const api = {
    getNetworkId: async () => 0,
    getChangeAddress: async () => hexAddress,
    getUtxos: async () => utxos.map((u) => cst.toTxUnspentOutput(u).toCbor()),
    getCollateral: async () => pureAda.slice(0, 1).map((u) => cst.toTxUnspentOutput(u).toCbor()),
    signTx: async (tx: string, partial?: boolean) => {
      signCalls.push(partial);
      // A wallet holding some other key: its witness must not be taken as the payer's.
      return cst.Transaction.fromCbor((await stranger.signTx(tx, false)) as never).witnessSet().toCbor();
    },
    submitTx: async () => { throw new Error("submission goes through the provider proxy, not the wallet"); },
  };

  const client = await makeClient(api as never);
  const payer = await client.builder.readPayer(api as never);
  expect(payer.changeAddress).toBe(funded);
  expect(payer.utxos).toHaveLength(utxos.length);

  const vaults = await discoverVaultsAtAddresses(provider, STANDING_ADDRESSES, VAULT_POLICY);
  const row = vaults.find((v) => v.quote.offered > 0n && BigInt(Date.now()) < v.quote.offerUntilMs && v.quote.premiumAsset.policyId === "");
  expect(row, "a live ADA-premium offer").toBeTruthy();
  const { built } = await client.buildBuy({ vaultUtxo: row!.utxo, lots: 1n });

  await built.sign();
  expect(signCalls).toEqual([true]);
  expect(built.missing.length).toBeGreaterThan(0); // the stranger's witness was dropped
  expect(built.signedTx).toBeUndefined();

  const res = await fetch(`${BASE}/api/provider/tx/submit`, {
    method: "POST",
    headers: { "content-type": "application/cbor" },
    body: Buffer.from(built.partialTx, "hex"),
  });
  const text = await res.text();
  expect(res.status).toBe(400);
  const failures = [...new Set(text.match(/[A-Z][A-Za-z]+UTXOW?\b/g) ?? [])];
  expect(failures).toEqual(["MissingVKeyWitnessesUTXOW"]);
}, 120_000);
