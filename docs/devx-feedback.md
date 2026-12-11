# DevX Feedback — `cardano-init` & `ContractsLibrary`

Concrete observations recorded while building Selo on `cardano-init` (Aiken + MeshJS + Yaci DevKit + `--contracts-library`).

## What Worked Well

1. **Zero-glue component composition (`blueprint/plutus.json` + `.env` seam)**: Keeping on-chain, off-chain, and devnet decoupled behind `blueprint/plutus.json` and `.env` made replacing the gift-card worked example with Selo completely seamless.
2. **MeshJS v2 `TxBuilder` dynamic redeemers (`(tx) => tx.output(LABEL)`)**: Resolving output indices (`vault_ix`, `fee_ix`, `grant_ix`, `cont_ix`) dynamically after balancing eliminated an entire class of off-by-one output-index bugs, matching `ContractsLibrary`'s output-index-in-redeemer convention.
3. **Precompiled `settings_typed` + `linear_vesting` in `@contracts-library/meshjs`**: Composing `WriteGrant` directly into the unmodified `linear_vesting` script (`lockParts`, `claimParts`, `vestingScriptAddress`) worked cleanly with on-chain `VestingDatum` verification in `vault.ak`.
4. **Shared `common.ts` helpers (`addressToData`, `credentialToData`, `nftNameFromRef`, `slotStart`)**: `nftNameFromRef` matched `contracts_library/dao/utils.token_name_from_ref` byte-for-byte on the first run.
5. **Ephemeral Yaci DevKit test harness (`devnet/scripts/devnet-test.sh`)**: Running a real Cardano node + Yaci Store indexer + faucet from a single `just test` with automatic teardown gave high confidence on real ledger rules.

## Friction Points & Concrete Suggestions

1. **Version mismatch in the generated scaffold**: `cardano-init --contracts-library` generated `on-chain/aiken.toml` with `contracts-library-aiken = "v0.1.0"` while `off-chain/package.json` pinned `@contracts-library/meshjs = "0.2.0"`, even though `AGENTS.md` warns they must stay aligned.
   - *Suggestion*: Pin both manifests to the same release (`v0.2.0`) in the template generator and add a `cardano-init doctor` check for version parity.
2. **Demeter endpoint hostname drift in `off-chain/src/node.ts`**: The scaffold hardcodes `https://${apiKey}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`, whereas current Demeter Blockfrost RYO ports issue `https://cardano-preprod.blockfrost-m1.dmtr.host` with header auth (`dmtr-api-key`).
   - *Suggestion*: Support `DEMETER_URL` override and `dmtr-api-key` header auth out of the box in the MeshJS template.
3. **Aiken stdlib v4 type renames (`Assets` vs `Value`, monomorphic `Interval`)**: Minor friction when migrating from older Aiken snippets; clear compiler diagnostics resolved both immediately.
4. **Unvalidated lock creation on `linear_vesting`**: `linear_vesting`'s spend validator cannot prevent malformed locks at creation time (and documents that `start_time >= end_time` permanently locks funds). Protocols minting directly into vesting (like Selo's `WriteGrant`) must validate the `VestingDatum` and asset bundle in their own minting policy. Exporting a reusable `validate_vesting_output` helper in `contracts_library/vesting` would save every downstream integrator ~40 lines of boilerplate.
5. **No `label` option on `vesting.lockParts`**: Because `lockParts` creates the vesting `output(...)` internally without accepting a `label`, composing it with a minting policy that needs `grant_ix = tx.output(LABEL)` requires post-tagging the returned `OutputPart`. Adding an optional `label?: string` field to `LockParams` would make composition cleaner.
6. **Yaci DevKit cold-start binary download timeout**: On a fresh machine where `cardano-node` (~207 MB) and `yaci-store` have not yet been cached in `~/.yaci-cli`, `devnet/scripts/devnet-test.sh`'s 150s readiness timeout can expire mid-download. Running `yaci-devkit download` once beforehand warms the cache so subsequent runs boot in ~15 seconds.
