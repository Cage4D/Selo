# Selo — Implementation Status & Evidence Matrix

Every completed item below links directly to its source file and verified test or command evidence. Items not yet executed on Preprod are explicitly marked **Pending Preprod deployment**.

## P0 Backend Deliverables

| # | Item | Implementation | Verification / Evidence | Status |
| --- | --- | --- | --- | --- |
| 1 | Vault multipurpose Plutus V3 validator (`Write`, `Buy`, `Exercise`, `Close`, `Collect`, `Amend`, `Reclaim`) | `on-chain/validators/vault.ak`, `on-chain/lib/selo/vault.ak`, `value.ak`, `series.ak`, `types.ak` | `aiken check`: 55 unit/attack tests + 6×100 `aiken-lang/fuzz` properties (662 checks, 0 warnings); `blueprint/plutus.json` (9,343 bytes) | **Done (verified on-chain & devnet)** |
| 2 | Assignment safety & exact mint pinning (`open` vs `offered`, no option mint on plain `Write`) | `on-chain/lib/selo/vault.ak` (W7, M1–M2, S0–S2) | `attack_i13_*`, `attack_i2_*`, `just attack`, `integration.test.ts` Scenario 3–4 | **Done (verified on-chain & devnet)** |
| 3 | ContractsLibrary typed Settings integration (`fee_bps`, `fee_address`, `paused`, duration bounds, `min_deposit`) | `on-chain/lib/protocol_settings.ak`, `off-chain/src/settings.ts` | `settings.test.ts` (4 tests), `attack_w3_*`, `attack_w10_*`, `integration.test.ts` Scenario 7 (paused & closed Settings) | **Done (devnet); Preprod pending** |
| 4 | Pluggable writer authorization via ContractsLibrary (`is_authorized` / `authorizationParts`) | `on-chain/lib/selo/vault.ak` (W9, Close/Collect/Amend/Reclaim), `off-chain/src/selo/vault.ts` | `attack_w9_missing_writer_signature_rejected`, `attack_i7_stranger_collect_rejected`, `integration.test.ts` | **Done (key writer P0)** |
| 5 | Calls and Puts through one validator | `on-chain/lib/selo/vault.ak`, `off-chain/src/selo/vault.ts` | `write_call_ok`, `write_put_ok`, `exercise_call_*`, `exercise_put_*`, `integration.test.ts` Scenarios 1 & 2 | **Done (devnet); Preprod pending** |
| 6 | Open demo faucet policy (`tUSDM`, `tPROJ`) | `on-chain/validators/faucet.ak`, `off-chain/src/selo/vault.ts` (`faucetParts`) | `faucet` (5 Aiken tests, 314 bytes), `integration.test.ts` | **Done (devnet); Preprod pending** |
| 7 | Browser-safe off-chain SDK, discovery & CLI | `off-chain/src/index.ts`, `off-chain/src/selo/*`, `off-chain/src/node.ts`, `off-chain/src/cli.ts` | `npm run build` (strict `tsc`), `npm test` (11 unit tests incl. Aiken hash parity) | **Done** |
| 8 | Devnet two-ending replay (`just replay`) | `off-chain/src/replay.ts`, `Justfile`, `devnet/scripts/with-devnet.sh` | Verified via `just replay` on Yaci DevKit (`51.8s`, both Exercised & Expired endings with tx hashes) | **Done (verified on Yaci DevKit)** |
| 9 | Devnet adversarial attack suite (`just attack`) | `off-chain/src/attack.ts`, `Justfile` | Verified via `just attack` on Yaci DevKit (`10/10` Plutus V3 validator rejections; transcript in `docs/security.md`) | **Done (verified on Yaci DevKit)** |
| 10 | Vested option grants (`WriteGrant` → unmodified ContractsLibrary `linear_vesting`) | `on-chain/lib/selo/vault.ak` (W11), `off-chain/src/selo/vault.ts` (`writeGrantParts`), `discovery.ts` (`getGrants`) | `write_grant_ok`, `attack_w11_*` (4 attack tests), `integration.test.ts` Scenario 6 (`tPROJ` grant → `claimParts` → `Exercise`) | **Done (devnet); Preprod pending** |
| 11 | Protocol spec, security note, execution budgets, DevX feedback | `spec/selo.md`, `docs/security.md`, `docs/budgets.md`, `docs/devx-feedback.md` | Populated from real compiler/test runs | **Done** |
| 12 | Preprod deployment (`deployments/preprod.json`, standing series, evidence txs) | `off-chain/src/cli.ts` (`settings-init`, `deploy-refs`, `faucet`, `write`, …) | Waiting on funded Preprod wallet mnemonic & verified Demeter/Blockfrost endpoint | **Pending Preprod deployment** |

## Scope Boundary

- **Frontend (`frontend/`, hosted Vercel proxy)**: Owned by the frontend teammate; consumes `Selo-off-chain` browser-safe root (`off-chain/src/index.ts`) and `off-chain/deployments/preprod.json`.
- **P1/P2 (`listing.ak` resale, script-credential writer, `just benchmark`, `selo_mandate` smart wallet)**: Deferred until P0 is green on Preprod.
