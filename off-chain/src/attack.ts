import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  deserializeAddress,
  MeshWallet,
  mint,
  output,
  referenceInput,
  spend,
  toMeshUtxo,
  TxBuilder,
  type UTxO,
  validity,
  YaciProvider,
} from "@meshsdk/core";
import { authorizationParts } from "@contracts-library/meshjs";

import {
  ADA_ASSET,
  applyListingScript,
  beaconTokenName,
  chainTime,
  decodeVaultDatum,
  defaultDevnetSeloParams,
  DEFAULT_MAX_OFFER_WINDOW_MS,
  DEVNET_MIN_GRANT_BUFFER_MS,
  discoverListings,
  getVault,
  launchSettings,
  listingDatumToData,
  listingRedeemerCancel,
  listingRedeemerFill,
  mintRedeemerBurn,
  mintRedeemerIssue,
  mintRedeemerWriteGrant,
  optionTokenName,
  pinnedVestingHash,
  ProtocolSettings,
  SeloClient,
  seriesHash,
  type SeriesTerms,
  unitToAsset,
  vaultDatumToData,
  vaultIdFromSeed,
  vaultRedeemerBuy,
  vaultRedeemerCollect,
  vaultRedeemerExercise,
  vaultRedeemerReclaim,
} from "./index.js";
import { resolveNetwork, topupOnDevnet, waitForTx, waitUntil } from "./node.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function signSubmitWait(
  provider: YaciProvider,
  built: BuiltTx,
  address?: string,
): Promise<string> {
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  return built.txHash;
}

async function createWallet(provider: YaciProvider, topups: string[]) {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  for (const ada of topups) await topupOnDevnet(provider, address, ada);
  for (let i = 0; i < 60; i++) {
    if ((await provider.fetchAddressUTxOs(address)).length >= topups.length) break;
    await wait(1000);
  }
  return { wallet, address, pkh: deserializeAddress(address).pubKeyHash };
}

async function findVault(
  provider: YaciProvider,
  txHash: string,
  policyId: string,
): Promise<UTxO> {
  for (const u of await provider.fetchUTxOs(txHash)) {
    const parsed = await getVault(provider, u.input, policyId);
    if (parsed) return parsed.utxo;
  }
  throw new Error(`Vault not found in tx ${txHash}`);
}

type AttackResult = {
  invariant: string;
  attack: string;
  rejected: boolean;
  reason: string;
};

async function expectAttackRejected(
  invariant: string,
  attack: string,
  fn: () => Promise<BuiltTx>,
): Promise<AttackResult> {
  try {
    const built = await fn();
    await built.sign();
    await built.submit();
    return {
      invariant,
      attack,
      rejected: false,
      reason: `UNEXPECTED ACCEPT: ${built.txHash}`,
    };
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err))
      .replace(/\s+/g, " ")
      .slice(0, 110);
    return { invariant, attack, rejected: true, reason: msg };
  }
}

async function main() {
  const indexerUrl = (process.env.INDEXER_URL ?? "http://localhost:8080/api/v1/").trim();
  const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
  const provider = new YaciProvider(indexerUrl, adminUrl);

  const admin = await createWallet(provider, ["10", "5000", "5000"]);
  const writerA = await createWallet(provider, ["10", "5000", "5000"]);
  const writerB = await createWallet(provider, ["10", "5000", "5000"]);
  const attacker = await createWallet(provider, ["10", "5000", "5000"]);

  const network = await resolveNetwork(
    {
      network: "preprod",
      networkId: 0,
      provider: { kind: "yaci", url: indexerUrl, adminUrl },
      mnemonic: [],
    },
    provider,
  );

  const launch = await launchSettings({
    provider,
    wallet: admin.wallet,
    network,
    applyDelay: 0,
    params: defaultDevnetSeloParams(admin.address),
  });
  await signSubmitWait(provider, launch.built, admin.address);
  const settings = new ProtocolSettings({
    provider,
    wallet: admin.wallet,
    network,
    deployment: launch.deployment,
  });
  const settingsUtxo = (await settings.fetch()).utxo;

  const vaultParams = {
    settingsPolicy: settings.ref.policyId,
    settingsTokenName: settings.ref.tokenName,
    vestingHash: pinnedVestingHash(),
    maxOfferWindowMs: DEFAULT_MAX_OFFER_WINDOW_MS,
    minGrantBufferMs: DEVNET_MIN_GRANT_BUFFER_MS,
  };

  const clientA = new SeloClient({ provider, network, wallet: writerA.wallet, settings: settings.ref, vaultParams });
  const clientB = new SeloClient({ provider, network, wallet: writerB.wallet, settings: settings.ref, vaultParams });
  const clientAttacker = new SeloClient({ provider, network, wallet: attacker.wallet, settings: settings.ref, vaultParams });

  await signSubmitWait(
    provider,
    (await clientAttacker.buildFaucet({ token: "tUSDM", amount: 500_000_000n })).built,
    attacker.address,
  );
  const tusdm = unitToAsset(clientA.faucetScript.tusdmUnit);
  const policyId = clientA.vaultScript.policyId;
  const vaultScript = clientA.vaultScript.script;

  const now = clientA.alignSlotStart(await chainTime(provider));
  const terms: SeriesTerms = {
    collateral: ADA_ASSET,
    strike: tusdm,
    lot: 1_000_000n,
    strikeNum: 1n,
    strikeDen: 5n,
    expiryMs: BigInt(clientA.alignSlotStart(now + 3_600_000)),
  };
  const sh = seriesHash(terms);
  const beaconName = beaconTokenName(sh);
  const optionName = optionTokenName(sh);
  const beaconUnit = policyId + beaconName;
  const optionUnit = policyId + optionName;

  // Seed Vault A (unsold: open=0, offered=50) and Vault B (sold 20: open=20, offered=30)
  const wA = await clientA.buildWrite({
    terms,
    lots: 50n,
    premiumAsset: ADA_ASSET,
    premiumNum: 50_000n,
    premiumDen: 1n,
    offerUntilMs: BigInt(clientA.alignSlotStart(now + 1_800_000)),
  });
  const vaultA = await findVault(provider, await signSubmitWait(provider, wA.built, writerA.address), policyId);

  const wB = await clientB.buildWrite({
    terms,
    lots: 50n,
    premiumAsset: ADA_ASSET,
    premiumNum: 50_000n,
    premiumDen: 1n,
    offerUntilMs: BigInt(clientB.alignSlotStart(now + 1_800_000)),
  });
  let vaultB = await findVault(provider, await signSubmitWait(provider, wB.built, writerB.address), policyId);
  vaultB = await findVault(
    provider,
    await signSubmitWait(provider, (await clientAttacker.buildBuy({ vaultUtxo: vaultB, lots: 20n })).built, attacker.address),
    policyId,
  );

  const datumA = decodeVaultDatum(vaultA.output.plutusData!);
  const datumB = decodeVaultDatum(vaultB.output.plutusData!);
  const lovelaceOf = (u: UTxO): bigint =>
    u.output.amount
      .filter((a) => a.unit === "lovelace")
      .reduce((acc, a) => acc + BigInt(a.quantity), 0n);

  const adaA = lovelaceOf(vaultA); // 50 ADA + 2.5 ADA deposit = 52_500_000
  const adaB = lovelaceOf(vaultB); // 50 ADA + 2.5 ADA deposit + 1 ADA prem = 53_500_000
  const floorB = (datumB.open + datumB.offered) * datumB.terms.lot + datumB.deposit;

  const rawBuilder = new TxBuilder({ network, provider });

  const results: AttackResult[] = [];
  const shortUntil = clientA.alignSlotStart(now + 60_000);

  // Attack 1 (I13): Exercise against unsold Vault A using options bought from Vault B
  results.push(
    await expectAttackRejected("I13", "Exercise against unsold Vault A (open=0)", () =>
      rawBuilder.build(
        [
          spend.plutus({ utxo: vaultA, script: vaultScript, redeemer: { data: vaultRedeemerExercise(1n, 0) } }),
          mint.plutus({ script: vaultScript, policyId, redeemer: { data: mintRedeemerBurn() }, assets: { [optionName]: -1n } }),
          output({
            address: vaultA.output.address,
            value: { lovelace: adaA - 1_000_000n, [beaconUnit]: 1n, [clientA.faucetScript.tusdmUnit]: 200_000n },
            datum: { type: "inline", data: vaultDatumToData(datumA) },
          }),
          validity({ until: shortUntil }),
        ],
        { payer: attacker.wallet },
      ),
    ),
  );

  // Attack 2 (I2): Unbacked Issue mint without spending any vault input
  results.push(
    await expectAttackRejected("I2", "Issue mint without vault spend", () =>
      rawBuilder.build(
        [
          mint.plutus({ script: vaultScript, policyId, redeemer: { data: mintRedeemerIssue() }, assets: { [optionName]: 10n } }),
          output({ address: attacker.address, value: { lovelace: 2_000_000n, [optionUnit]: 10n } }),
        ],
        { payer: attacker.wallet },
      ),
    ),
  );

  // Attack 3 (I2): Authorized writer attempts positive mint beside Collect spend
  results.push(
    await expectAttackRejected("I2", "Positive mint beside writer Collect spend", () =>
      rawBuilder.build(
        [
          ...authorizationParts(datumB.writer, undefined),
          spend.plutus({ utxo: vaultB, script: vaultScript, redeemer: { data: vaultRedeemerCollect(0) } }),
          mint.plutus({ script: vaultScript, policyId, redeemer: { data: mintRedeemerIssue() }, assets: { [optionName]: 5n } }),
          output({
            address: vaultB.output.address,
            value: { lovelace: floorB, [beaconUnit]: 1n },
            datum: { type: "inline", data: vaultDatumToData(datumB) },
          }),
        ],
        { payer: writerB.wallet },
      ),
    ),
  );

  // Attack 4 (I14): Underpay Buy premium by exactly 1 lovelace
  results.push(
    await expectAttackRejected("I14", "Buy underpays premium by 1 lovelace", () =>
      rawBuilder.build(
        [
          referenceInput({ utxo: settingsUtxo }),
          spend.plutus({ utxo: vaultA, script: vaultScript, redeemer: { data: vaultRedeemerBuy(1n, 0) } }),
          mint.plutus({ script: vaultScript, policyId, redeemer: { data: mintRedeemerIssue() }, assets: { [optionName]: 1n } }),
          output({
            address: vaultA.output.address,
            value: { lovelace: adaA + 49_999n, [beaconUnit]: 1n },
            datum: { type: "inline", data: vaultDatumToData({ ...datumA, open: 1n, offered: 49n }) },
          }),
          validity({ until: shortUntil }),
        ],
        { payer: attacker.wallet },
      ),
    ),
  );

  // Attack 5 (I4): Exercise underpays strike by exactly 1 base unit (preserving exact ADA balance)
  results.push(
    await expectAttackRejected("I4", "Exercise underpays strike by 1 unit", () =>
      rawBuilder.build(
        [
          spend.plutus({ utxo: vaultB, script: vaultScript, redeemer: { data: vaultRedeemerExercise(1n, 0) } }),
          mint.plutus({ script: vaultScript, policyId, redeemer: { data: mintRedeemerBurn() }, assets: { [optionName]: -1n } }),
          output({
            address: vaultB.output.address,
            value: { lovelace: adaB - 1_000_000n, [beaconUnit]: 1n, [clientA.faucetScript.tusdmUnit]: 199_999n },
            datum: { type: "inline", data: vaultDatumToData({ ...datumB, open: 19n }) },
          }),
          validity({ until: shortUntil }),
        ],
        { payer: attacker.wallet },
      ),
    ),
  );

  // Attack 6 (I7): Stranger attempts Collect on Vault B (exact valid floor, wrong signer)
  results.push(
    await expectAttackRejected("I7", "Stranger attempts Collect on writerB vault", () =>
      rawBuilder.build(
        [
          spend.plutus({ utxo: vaultB, script: vaultScript, redeemer: { data: vaultRedeemerCollect(0) } }),
          output({
            address: vaultB.output.address,
            value: { lovelace: floorB, [beaconUnit]: 1n },
            datum: { type: "inline", data: vaultDatumToData(datumB) },
          }),
        ],
        { payer: attacker.wallet },
      ),
    ),
  );

  // Attack 7 (I6): Authorized writerB attempts early Reclaim while open=20 > 0
  results.push(
    await expectAttackRejected("I6", "Early Reclaim before expiry with open=20", () =>
      rawBuilder.build(
        [
          ...authorizationParts(datumB.writer, undefined),
          spend.plutus({ utxo: vaultB, script: vaultScript, redeemer: { data: vaultRedeemerReclaim() } }),
          mint.plutus({ script: vaultScript, policyId, redeemer: { data: mintRedeemerBurn() }, assets: { [beaconName]: -1n } }),
          validity({ from: now }),
        ],
        { payer: writerB.wallet },
      ),
    ),
  );

  // Attack 8 (I1): Authorized writerB drains exactly 1 lovelace below ADA backing+deposit floor
  results.push(
    await expectAttackRejected("I1", "Collect drains 1 lovelace below floor", () =>
      rawBuilder.build(
        [
          ...authorizationParts(datumB.writer, undefined),
          spend.plutus({ utxo: vaultB, script: vaultScript, redeemer: { data: vaultRedeemerCollect(0) } }),
          output({
            address: vaultB.output.address,
            value: { lovelace: floorB - 1n, [beaconUnit]: 1n },
            datum: { type: "inline", data: vaultDatumToData(datumB) },
          }),
        ],
        { payer: writerB.wallet },
      ),
    ),
  );

  // Attack 9 (I3): Spend two vaults (A and B) in a single transaction
  results.push(
    await expectAttackRejected("I3", "Two vault spends in one tx (S0 violation)", () =>
      rawBuilder.build(
        [
          spend.plutus({ utxo: vaultA, script: vaultScript, redeemer: { data: vaultRedeemerBuy(1n, 0) } }),
          spend.plutus({ utxo: vaultB, script: vaultScript, redeemer: { data: vaultRedeemerExercise(1n, 1) } }),
          referenceInput({ utxo: settingsUtxo }),
          output({
            address: vaultA.output.address,
            value: { lovelace: adaA + 50_000n, [beaconUnit]: 1n },
            datum: { type: "inline", data: vaultDatumToData({ ...datumA, open: 1n, offered: 49n }) },
          }),
          output({
            address: vaultB.output.address,
            value: { lovelace: adaB - 1_000_000n, [beaconUnit]: 1n, [clientA.faucetScript.tusdmUnit]: 200_000n },
            datum: { type: "inline", data: vaultDatumToData({ ...datumB, open: 19n }) },
          }),
          validity({ until: shortUntil }),
        ],
        { payer: attacker.wallet },
      ),
    ),
  );

  // Attack 10 (I8): Hijack stake credential on Buy continuation (exact valid premium)
  results.push(
    await expectAttackRejected("I8", "Buy changes vault stake credential", () =>
      rawBuilder.build(
        [
          referenceInput({ utxo: settingsUtxo }),
          spend.plutus({ utxo: vaultA, script: vaultScript, redeemer: { data: vaultRedeemerBuy(1n, 0) } }),
          mint.plutus({ script: vaultScript, policyId, redeemer: { data: mintRedeemerIssue() }, assets: { [optionName]: 1n } }),
          output({
            address: clientA.vaultScript.enterpriseAddress,
            value: { lovelace: adaA + 50_000n, [beaconUnit]: 1n },
            datum: { type: "inline", data: vaultDatumToData({ ...datumA, open: 1n, offered: 49n }) },
          }),
          validity({ until: shortUntil }),
        ],
        { payer: attacker.wallet },
      ),
    ),
  );

  // Attack 11 (I15): Buy after quote deadline (offer_until) while series is still live
  const nowQ = clientA.alignSlotStart(await chainTime(provider));
  const shortOfferUntil = BigInt(clientA.alignSlotStart(nowQ + 8_000));
  const wShortQ = await clientA.buildWrite({
    terms,
    lots: 10n,
    premiumAsset: ADA_ASSET,
    premiumNum: 50_000n,
    premiumDen: 1n,
    offerUntilMs: shortOfferUntil,
    txWindowMs: 4_000,
  });
  const vaultShortQ = await findVault(
    provider,
    await signSubmitWait(provider, wShortQ.built, writerA.address),
    policyId,
  );
  const datumShortQ = decodeVaultDatum(vaultShortQ.output.plutusData!);
  const adaShortQ = lovelaceOf(vaultShortQ);
  await waitUntil(provider, Number(shortOfferUntil) + 2_000);
  const afterOfferUntil = clientA.alignSlotStart(Number(shortOfferUntil) + 30_000);
  results.push(
    await expectAttackRejected("I15", "Buy after offer_until while series is live", () =>
      rawBuilder.build(
        [
          referenceInput({ utxo: settingsUtxo }),
          spend.plutus({ utxo: vaultShortQ, script: vaultScript, redeemer: { data: vaultRedeemerBuy(1n, 0) } }),
          mint.plutus({ script: vaultScript, policyId, redeemer: { data: mintRedeemerIssue() }, assets: { [optionName]: 1n } }),
          output({
            address: vaultShortQ.output.address,
            value: { lovelace: adaShortQ + 50_000n, [beaconUnit]: 1n },
            datum: { type: "inline", data: vaultDatumToData({ ...datumShortQ, open: 1n, offered: 9n }) },
          }),
          validity({ until: afterOfferUntil }),
        ],
        { payer: attacker.wallet },
      ),
    ),
  );

  // Attack 12 (I16): WriteGrant delivers options to attacker's address instead of pinned vesting script
  const grantNow = clientA.alignSlotStart(await chainTime(provider));
  const { utxos: writerUtxos } = await rawBuilder.readPayer(writerA.wallet);
  const seedUtxo = toMeshUtxo(writerUtxos[0]!);
  const grantVaultId = vaultIdFromSeed(seedUtxo.input);
  const grantDatum = {
    terms,
    writer: { kind: "key" as const, hash: writerA.pkh },
    vaultId: grantVaultId,
    open: 10n,
    offered: 0n,
    premiumAsset: tusdm,
    premiumNum: 0n,
    premiumDen: 1n,
    offerUntilMs: 0n,
    deposit: 2_500_000n,
  };
  results.push(
    await expectAttackRejected("I16", "WriteGrant diverts options away from vesting script", () =>
      rawBuilder.build(
        [
          ...authorizationParts(grantDatum.writer, undefined),
          spend.pubKey({ utxo: seedUtxo }),
          referenceInput({ utxo: settingsUtxo }),
          mint.plutus({
            script: vaultScript,
            policyId,
            redeemer: {
              data: mintRedeemerWriteGrant({
                seed: seedUtxo.input,
                vaultIx: 0,
                feeIx: 1,
                grantIx: 2,
                beneficiary: { kind: "key", hash: attacker.pkh },
                startTimeMs: BigInt(grantNow + 10_000),
                endTimeMs: BigInt(grantNow + 20_000),
                recoveryTimeMs: terms.expiryMs + 10_000n,
              }),
            },
            assets: { [beaconName]: 1n, [optionName]: 10n },
          }),
          output({
            address: vaultA.output.address,
            value: { lovelace: 12_500_000n, [beaconUnit]: 1n },
            datum: { type: "inline", data: vaultDatumToData(grantDatum) },
          }),
          output({
            address: admin.address,
            value: { lovelace: 1_500_000n },
            datum: { type: "inline", data: grantVaultId },
          }),
          output({
            address: attacker.address, // Malicious: not the pinned ContractsLibrary vesting address!
            value: { lovelace: 2_000_000n, [optionUnit]: 10n },
          }),
          validity({ from: grantNow, until: grantNow + 5_000 }),
        ],
        { payer: writerA.wallet },
      ),
    ),
  );

  // Attack 13 (I11 / F6) & Attack 14 (I11 / Cancel): P1 Secondary Resale Listing attacks
  const listingScript = applyListingScript({
    vaultPolicy: policyId,
    allowedQuotes: [tusdm],
  });
  const listingClientAttacker = new SeloClient({
    provider,
    network,
    wallet: attacker.wallet,
    settings: settings.ref,
    vaultParams,
    listingAllowedQuotes: [tusdm],
  });
  const listBuilt = await listingClientAttacker.buildList({
    offer: { policyId, assetNameHex: optionName },
    ask: ADA_ASSET,
    priceNum: 50_000n,
    priceDen: 1n,
    qty: 5n,
  });
  const listTx = await signSubmitWait(provider, listBuilt.built, attacker.address);
  const listings = await discoverListings(provider, listingScript);
  const liveListing = listings.find((l) => l.utxo.input.txHash === listTx)!;

  results.push(
    await expectAttackRejected("I11", "Listing Fill underpays ask by 1 lovelace (F6)", () =>
      rawBuilder.build(
        [
          referenceInput({ utxo: vaultB, label: "vref" }),
          spend.plutus({
            utxo: liveListing.utxo,
            script: listingScript.script,
            redeemer: {
              data: (tx) => listingRedeemerFill(1n, 0, tx.referenceInput(vaultB.input)),
            },
          }),
          output({
            address: listingScript.address,
            value: {
              lovelace: liveListing.quote.lovelaceBalance + 49_999n,
              [optionUnit]: 4n,
            },
            datum: {
              type: "inline",
              data: listingDatumToData({
                ...liveListing.quote.datum,
                prev: liveListing.utxo.input,
              }),
            },
          }),
          output({
            address: writerA.address,
            value: { lovelace: 2_000_000n, [optionUnit]: 1n },
          }),
          validity({ until: shortUntil }),
        ],
        { payer: writerA.wallet },
      ),
    ),
  );

  results.push(
    await expectAttackRejected("I11", "Stranger attempts to Cancel owner's listing", () =>
      rawBuilder.build(
        [
          spend.plutus({
            utxo: liveListing.utxo,
            script: listingScript.script,
            redeemer: { data: listingRedeemerCancel() },
          }),
        ],
        { payer: writerA.wallet },
      ),
    ),
  );

  console.log("\n=== Selo Devnet Attack Suite Results ===\n");
  console.log("| Invariant | Attack | Outcome | Observed Error |");
  console.log("| --- | --- | --- | --- |");
  for (const r of results) {
    console.log(
      `| ${r.invariant} | ${r.attack} | ${r.rejected ? "REJECTED" : "FAILED (ACCEPTED)"} | ${r.reason} |`,
    );
  }
  const failed = results.filter((r) => !r.rejected);
  if (failed.length > 0) {
    console.error(`\n${failed.length} attack(s) were NOT rejected!`);
    process.exit(1);
  }
  console.log(`\nAll ${results.length}/${results.length} devnet attacks rejected as expected.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
