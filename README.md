# Selo

**Protect capital. Earn premiums. Settle on Cardano.**

[![test](https://github.com/Cage4D/Selo/actions/workflows/test.yml/badge.svg)](https://github.com/Cage4D/Selo/actions/workflows/test.yml)

Selo is fully collateralized, physically settled, American-style options issuance and settlement infrastructure for Cardano. A writer locks collateral in an independent staked vault and names a premium and quote deadline (`offer_until`); a buyer pays the premium and receives fungible native option tokens in the same transaction. Holders exercise before expiry by burning options and paying the strike asset — no price oracle, no centralized batcher, and no admin path to block exits.

## Calls and Puts in One Contract

| | Covered Call (ADA at 0.20 tUSDM) | Cash-Secured Put (ADA at 0.10 tUSDM) |
| --- | --- | --- |
| Writer locks | 1,000 ADA (eligible to remain staked) | 100 tUSDM |
| Holder may | Pay 200 tUSDM, take 1,000 ADA | Deliver 1,000 ADA, take 100 tUSDM |
| On-chain terms | Collateral `ADA`, strike `tUSDM`, lot `1 ADA` | Collateral `tUSDM`, strike `ADA`, lot `0.10 tUSDM` |

- **Mint-on-sale assignment safety:** plain `Write` mints only a vault beacon (`open = 0, offered = k`); option tokens mint only on paid `Buy` or verified `WriteGrant`, so unsold collateral is never assignable.
- **Governance-independent exits:** `Exercise`, `Close`, `Collect`, `Amend`, and `Reclaim` never read protocol Settings; pausing halts new writes, grants, and primary sales only.
- **Native Cardano composability:** options are ordinary native tokens and can be issued directly into an unmodified `ContractsLibrary` linear vesting lock (`WriteGrant`).

## Quick Start

```bash
just build                  # Build Aiken validators -> blueprint/plutus.json -> off-chain SDK
CARDANO_INIT_REQUIRE_DEVNET=1 just test   # 662 Aiken checks + off-chain tests + live Yaci DevKit suite
just replay                 # Run Exercised & Expired endings of a 0.20 Call on Yaci DevKit
just attack                 # Run 10 live Plutus V3 adversarial attacks on Yaci DevKit
```

### Devnet Replay Outcome (`just replay` — 51.8s)

| Metric | Exercised | Expired |
| --- | --- | --- |
| Writer locked | 100 ADA | 100 ADA |
| Premium received by writer | 2.00 ADA | 2.00 ADA |
| Strike received by writer | 20.00 tUSDM | 0 tUSDM |
| Collateral back to writer | 0 ADA | 100 ADA |
| Holder received | 100 ADA | Nothing (void) |
| Protocol fee (5 bps calc / min ADA output) | 0.05 ADA (1.50 ADA min output) | 0.05 ADA (1.50 ADA min output) |

## Preprod Deployment

> **Status:** Backend & CLI deployment pipeline ready (`just deploy-preprod`, `just -f off-chain/Justfile seed-preprod`); Preprod addresses, policy IDs, hosted dApp URL, and evidence tx links will be populated upon Saturday Preprod deployment.

Configure `off-chain/.env.local` from `off-chain/.env.example` (`DEMETER_API_KEY` + Preprod test `MNEMONIC`), then:

```bash
just deploy-preprod                    # Launch Settings (10m delay) + publish vault & faucet ref scripts
just -f off-chain/Justfile faucet tUSDM 1000000000
just -f off-chain/Justfile seed-preprod 500 4
just -f off-chain/Justfile state
```

## Architecture & Toolkit Composition

Built on `cardano-init` (`--on-chain aiken --off-chain meshjs --devnet yaci --contracts-library`):

```
Selo/
├── on-chain/       Aiken Plutus V3 vault (9,343 B) & demo faucet (314 B) + 662 checks
├── off-chain/      Browser-safe MeshJS SDK (`Selo-off-chain`), discovery, Settings & CLI
├── devnet/         Yaci DevKit integration, two-ending replay & adversarial attack harness
├── blueprint/      CIP-57 Plutus blueprint (on-chain -> off-chain contract)
├── spec/selo.md    Normative protocol specification (actors, state, actions, I1–I16)
└── docs/           security.md, budgets.md, devx-feedback.md
```

| ContractsLibrary Component | Version | How Selo Uses It |
| --- | --- | --- |
| `settings_typed` (`get_settings_datum`, `launchParts`, `proposeParts`, `applyParts`) | `v0.2.0` | Governs `paused`, `fee_bps`, `fee_address`, duration bounds, and `min_deposit` for `Write`, `WriteGrant`, and `Buy` only |
| `authorization` (`is_authorized`, `authorizationParts`) | `v0.2.0` | Pluggable key/script writer authorization on `Write`, `WriteGrant`, `Close`, `Collect`, `Amend`, `Reclaim` |
| `vesting` (`VestingDatum`, `lockParts`, `claimParts`, `cancelParts`) | `v0.2.0` | Unmodified linear vesting contract verified on-chain by `WriteGrant` for institutional option grants |
| `dao/utils` (`token_name_from_ref`, `nftNameFromRef`) | `v0.2.0` | Deterministic `vault_id` derivation matching Aiken and TypeScript byte-for-byte |

## Security & Documentation

- **Protocol specification:** [spec/selo.md](spec/selo.md)
- **Security model, invariants I1–I16 & `just attack` transcript:** [docs/security.md](docs/security.md)
- **Execution budgets & measured min-UTxO floors:** [docs/budgets.md](docs/budgets.md)
- **DevX feedback (`cardano-init` & `ContractsLibrary`):** [docs/devx-feedback.md](docs/devx-feedback.md)
- **Implementation status & evidence matrix:** [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md)

## Pre-Existing & Third-Party Components

- **Scaffold:** `cardano-init` (initial scaffold commit `f400700`)
- **Libraries:** `aiken-lang/stdlib v4.0.0`, `aiken-lang/fuzz v3.0.0`, `input-output-hk/contracts-library-aiken v0.2.0`, `@contracts-library/meshjs 0.2.0`, `@meshsdk/core 2.0.1`
- **Design references:** Prior Cardano options work by [Cardano-Options](https://github.com/fallen-icarus/cardano-options) and [Genius Yield options-contracts](https://github.com/geniusyield/options-contracts) is acknowledged; all Selo validators and off-chain code are written fresh. This repository is unrelated to any earlier public repository named `selo` on Enoch's GitHub.

## Limits

Unaudited Preprod / devnet build. Demo assets (`tUSDM`, `tPROJ`, test ADA) have no monetary value. Not for mainnet funds prior to independent security audit and legal review.
