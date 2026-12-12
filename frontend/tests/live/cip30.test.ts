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

const live = it.runIf(process.env.SELO_LIVE);

/** A CIP-30 API for a funded Preprod address, used watch-only: its signTx returns a stranger key's witness set. */
async function watchOnlyWallet() {
  vi.stubGlobal("window", { location: { origin: BASE } });
  const selo = await import("../../src/lib/selo");
  const cst = await import("../../../off-chain/node_modules/@meshsdk/core-cst/dist/index.js");

  const funded = selo.manifest.feeAddress; // has ADA on Preprod; its key is not here
  const utxos = await selo.provider.fetchAddressUTxOs(funded);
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
  const client = await selo.makeClient(api as never);
  return { selo, funded, utxos, api, client, signCalls };
}

/** Submit unsigned through the provider proxy; returns the distinct ledger rule failures the node reports. */
async function submitUnsigned(partialTx: string): Promise<string[]> {
  const res = await fetch(`${BASE}/api/provider/tx/submit`, {
    method: "POST",
    headers: { "content-type": "application/cbor" },
    body: Buffer.from(partialTx, "hex"),
  });
  const text = await res.text();
  expect(res.status).toBe(400);
  return [...new Set(text.match(/[A-Z][A-Za-z]+UTXOW?\b/g) ?? [])];
}

async function liveOffer(selo: typeof import("../../src/lib/selo")) {
  const { discoverVaultsAtAddresses } = await import("Selo-off-chain");
  const vaults = await discoverVaultsAtAddresses(selo.provider, selo.STANDING_ADDRESSES, selo.VAULT_POLICY);
  const row = vaults.find((v) => v.quote.offered > 0n && BigInt(Date.now()) < v.quote.offerUntilMs && v.quote.premiumAsset.policyId === "");
  expect(row, "a live ADA-premium offer").toBeTruthy();
  return row!;
}

live("a CIP-30 wallet's hex CBOR builds a Buy the Preprod node accepts but for the payer's signature", async () => {
  const { selo, funded, utxos, api, client, signCalls } = await watchOnlyWallet();
  const payer = await client.builder.readPayer(api as never);
  expect(payer.changeAddress).toBe(funded);
  expect(payer.utxos).toHaveLength(utxos.length);

  const row = await liveOffer(selo);
  const { built, intent } = await client.buildBuy({ vaultUtxo: row.utxo, lots: 1n, txWindowMs: selo.TX_WINDOW_MS });
  // Long enough to read the review and sign (the SDK's own default is 60 s from a block that may be old).
  expect(Number(intent.validityEndMs) - Date.now()).toBeGreaterThan(5 * 60_000);

  await built.sign();
  expect(signCalls).toEqual([true]);
  expect(built.missing.length).toBeGreaterThan(0); // the stranger's witness was dropped
  expect(built.signedTx).toBeUndefined();
  expect(await submitUnsigned(built.partialTx)).toEqual(["MissingVKeyWitnessesUTXOW"]);
}, 120_000);

live("Write with the page's offer deadline builds a transaction the node accepts but for the signature", async () => {
  const { selo, client } = await watchOnlyWallet();
  const terms = (await liveOffer(selo)).quote.series;
  const write = (offerUntilMs: bigint) => client.buildWrite({
    terms,
    lots: 1n,
    premiumAsset: selo.ADA,
    premiumNum: 20_000n,
    premiumDen: 1n,
    offerUntilMs,
    txWindowMs: selo.TX_WINDOW_MS,
  });

  // The deadline the page used to send: wall clock with milliseconds. The SDK refuses it.
  const ms = Date.now() % 1000 === 0 ? 1 : 0;
  await expect(write(BigInt(Date.now() + 86_400_000 - 60_000 + ms))).rejects.toMatchObject({ code: "INVALID_PARAMS" });

  const { built } = await write(selo.offerDeadline(86_400_000, terms.expiryMs));
  expect(await submitUnsigned(built.partialTx)).toEqual(["MissingVKeyWitnessesUTXOW"]);
}, 120_000);
