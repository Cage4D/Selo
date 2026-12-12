# DevX Feedback — `cardano-init` & `ContractsLibrary`

Concrete observations recorded from hour one while building Selo on `cardano-init` (Aiken + MeshJS + Yaci DevKit + `--contracts-library`) across Linux (WSL2, Node 26, Aiken `v1.1.24+bacbeb3`, Yaci DevKit `0.12.0`) and macOS Apple Silicon (Node 24, Homebrew Aiken `v1.1.24+unknown`, Yaci DevKit `0.12.0`).

## What Worked Well

1. **Zero-glue component composition (`blueprint/plutus.json` + `.env` seam)**: Keeping on-chain, off-chain, and devnet decoupled behind `blueprint/plutus.json` and `.env` made replacing the gift-card worked example with Selo clean and predictable.
2. **`CARDANO_INIT_REQUIRE_DEVNET=1` CI guard**: Turning the devnet test's graceful skip into a hard failure guarantees that every green CI run actually booted a live Yaci node and executed Plutus V3 transactions.
3. **MeshJS v2 `TxBuilder` dynamic redeemers (`(tx) => tx.output(LABEL)`)**: Resolving output indices (`vault_ix`, `fee_ix`, `grant_ix`, `cont_ix`) dynamically after balancing eliminated off-by-one output-index bugs and pairs naturally with `ContractsLibrary`'s output-index-in-redeemer convention.
4. **Precompiled `settings_typed` + `linear_vesting` in `@contracts-library/meshjs`**: Composing `WriteGrant` directly into the unmodified `linear_vesting` script (`lockParts`, `claimParts`, `vestingScriptAddress`) worked cleanly with on-chain `VestingDatum` verification in `vault.ak`.
5. **Shared `common.ts` helpers (`addressToData`, `credentialToData`, `nftNameFromRef`, `slotStart`)**: `nftNameFromRef` matched `contracts_library/dao/utils.token_name_from_ref` byte-for-byte on the first run.

## Friction Points

1. **Library version mismatch at generation**: `cardano-init --contracts-library` generated `on-chain/aiken.toml` with `contracts-library-aiken = "v0.1.0"` while `off-chain/package.json` pinned `@contracts-library/meshjs = "0.2.0"`, despite `AGENTS.md` warning they must stay aligned.
2. **Yaci DevKit cold-start download timeout & partial archive corruption**: On a fresh machine, the first `yaci-devkit up` downloads ~650 MB (`cardano-node`, `yaci-store`, `ogmios`, `kupo`, `yano`), exceeding `devnet/scripts/devnet-test.sh`'s 150s readiness timeout. Killing the process mid-download can leave a corrupt partial `~/.yaci-cli/components/store/yaci-store-n2c.zip` that must be deleted manually; running `yaci-devkit download` once beforehand warms the cache cleanly.
3. **Yaci CLI runtime files & UX quirks**: Yaci writes `logs/`, `devnet/logs/`, `devnet/.yaci-devnet.log`, and `yaci-cli.history` into the working directory (not covered by the scaffold's `.gitignore`), `yaci-devkit --help` launches the CLI instead of printing help, and on Apple Silicon the `cardano-node` binary is `x86_64` (requiring Rosetta).
4. **Hard-coded `PROPOSE_TTL_MS = 180_000` in scaffold `settings.ts`**: Because `ContractsLibrary` sets `nextApply = validFrom + ttl + applyDelay`, two Settings proposals in a devnet test idled 360s even with `applyDelay = 0` — pushing GitHub runners past vitest's 600s timeout. Making `ttlMs` configurable on `propose()` / `proposePaused()` (using `10–30s` on devnet) resolved this cleanly.
5. **Demeter endpoint hostname drift in `off-chain/src/node.ts`**: The scaffold hardcodes `https://${apiKey}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`, whereas current Demeter Blockfrost RYO ports serve `https://cardano-preprod.blockfrost-m1.dmtr.host` with `dmtr-api-key` header auth.
6. **Homebrew Aiken compiler tag drift**: Homebrew's Aiken reports `v1.1.24+unknown` vs `aikup`'s `v1.1.24+bacbeb3`, causing noisy `plutus.json` diffs across teammates even when script hashes are identical.
7. **Unvalidated lock creation & missing `label` on `vesting.lockParts`**: `linear_vesting` cannot validate locks on creation (and documents that `start_time >= end_time` permanently locks funds), requiring downstream minting policies like Selo's `WriteGrant` to validate `VestingDatum` manually; `lockParts` also lacks an optional `label` field for `tx.output(LABEL)` resolution.
8. **Min-UTxO headroom for multi-field `Settings` datums**: `launchParts` defaults to `1.5 ADA`, which is below the ledger minimum (`1.586 ADA` initial, `> 2 ADA` during `propose`) once `ProtocolSettings` holds more than a single `Bool`.
9. **Mesh 2.0.1 `KoiosProvider.fetchCollectionAssets` builds broken units**: it returns `"undefined" + assetName` instead of `policyId + assetName`, so beacon-based vault discovery through Koios finds nothing. A small subclass that rebuilds the unit from the policy id fixes it; Blockfrost-compatible providers are unaffected.
10. **Consuming the SDK from a browser app in a sibling package**: Node built-ins (`buffer`, `stream`, `util`, `events`, `process`) that Mesh needs could not be shimmed with `vite-plugin-node-polyfills`, because its shim ids are resolved from `off-chain/node_modules` (the importer's package), where they are not installed. Mapping each built-in to an absolute path in the frontend's own `node_modules` worked. A browser-ready entry in the scaffold's off-chain package would save every dApp team this step.
11. **No key-hiding pattern for browser dApps**: the scaffold's provider setup assumes a Node process holding the key. A dApp has to add its own proxy (we use Vite's dev proxy locally and a small Edge function when hosted, with a path allowlist) so a Blockfrost or Demeter key never ships in the bundle. Blockfrost authenticates with `project_id` and Demeter's ports with `dmtr-api-key`, which a proxy also has to handle.

## Concrete Suggestions

- Generate both `contracts-library` pins from one version source, and make `cardano-init doctor` fail on mismatch.
- Ship a `just -f devnet/Justfile fetch` / `yaci-devkit download` pre-warm step, verify download checksums, and add Yaci runtime artifacts to the generated `.gitignore`.
- Make `propose` TTL configurable in the scaffold `ProtocolSettings` class and use a short window in devnet tests.
- Support `DEMETER_URL` and `dmtr-api-key` header auth out of the box in `off-chain/src/node.ts`.
- Export a reusable `validate_vesting_output` Aiken helper and add `label?: string` to `vesting.lockParts`.
- Fix the unit construction in Mesh `KoiosProvider.fetchCollectionAssets`.
- Offer a `--frontend` option that generates a browser dApp with the Node built-ins mapped and a key-hiding provider proxy.
