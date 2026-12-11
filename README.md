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

## Preprod Deployment (Live)

Canonical deployment manifest: [off-chain/deployments/preprod.json](off-chain/deployments/preprod.json)

### Deployed Contracts & Reference Scripts

| Component | Identifier / Address | Reference / Init Tx |
| --- | --- | --- |
| **Settings** (`ContractsLibrary v0.2.0`) | Policy `d2e55564956e563b8d94e6bb2f89069fcbbe87b549e0f6683fe6aada` · Address `addr_test1wrfw24tyj4h9vwudjnntktufq60uh058k4y7pang8ln24kshk2y27` (`apply_delay = 10m`) | [`78ff4a3c…`](https://preprod.cardanoscan.io/transaction/78ff4a3ccec5ceae402ee9b81664e530df47ffdd1bb36978ab3ee8f26102729e) |
| **Vault** (`vault.ak`, Plutus V3, 9,343 B) | Policy `895987408561cd33d7141610d2e59a0728660f5213b303747302c1c8` · Enterprise `addr_test1wzy4np6qs4su6v7hzstpp5h9ngrjses02gfmxqm5wvpvrjqr56xv4` | Ref UTxO [`26e84ce0…#0`](https://preprod.cardanoscan.io/transaction/26e84ce0ae44cf3f580dc83188888a973ce615b648a135824ce538cf2b4e862c) |
| **Demo Faucet** (`faucet.ak`, 314 B) | Policy `ad9a0d579754020f412feae34dbed27dd2f8f6a3cc0ab688475fe9ca` (`tUSDM`, `tPROJ`) | Ref UTxO [`68f07a7f…#0`](https://preprod.cardanoscan.io/transaction/68f07a7f64aacf2cb39614a3ae834ce52d4c9320aacc60eb0f8122386ebd4354) |
| **Linear Vesting** (`ContractsLibrary v0.2.0`) | Script hash `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1` | Verified on-chain in `WriteGrant` |

### Standing Preprod Series (31 Jan 2027 08:00 UTC · 6,000 Live Lots)

| Series | Series Hash | Vaults × Lots | Staked Vault Address |
| --- | --- | --- | --- |
| ADA-tUSDM Call 0.20 | `280a3c36e8aec2f9ce02989c13ed5185826f8cc739a559889a48b66e` | 4 × 500 = 2,000 | `addr_test1zzy4np6qs4su6v7hzstpp5h9ngrjses02gfmxqm5wvpvrjpkm2pzh267gkmp4xvvnx9q830cu9mnqjvwcszda8tqe7asu3u820` |
| ADA-tUSDM Call 0.25 | `2764addeb0a0623548b2756accbc2a46674a019ce48998ac73147c75` | 4 × 500 = 2,000 | `addr_test1zzy4np6qs4su6v7hzstpp5h9ngrjses02gfmxqm5wvpvrjpkm2pzh267gkmp4xvvnx9q830cu9mnqjvwcszda8tqe7asu3u820` |
| ADA-tUSDM Put 0.10 | `c2e7f1a741fc54bd2f2af1d1cf92cf2288e44caa64a0876f37c55240` | 4 × 500 = 2,000 | `addr_test1zzy4np6qs4su6v7hzstpp5h9ngrjses02gfmxqm5wvpvrjpkm2pzh267gkmp4xvvnx9q830cu9mnqjvwcszda8tqe7asu3u820` |

### Live Preprod Evidence Transactions (22 Confirmed)

| Lifecycle Flow | Transactions (Preprod Cardanoscan) |
| --- | --- |
| **Setup & Faucet** | Settings init [`78ff4a3c`](https://preprod.cardanoscan.io/transaction/78ff4a3ccec5ceae402ee9b81664e530df47ffdd1bb36978ab3ee8f26102729e) · Vault ref [`26e84ce0`](https://preprod.cardanoscan.io/transaction/26e84ce0ae44cf3f580dc83188888a973ce615b648a135824ce538cf2b4e862c) · Faucet ref [`68f07a7f`](https://preprod.cardanoscan.io/transaction/68f07a7f64aacf2cb39614a3ae834ce52d4c9320aacc60eb0f8122386ebd4354) · `tUSDM` [`03d4fa48`](https://preprod.cardanoscan.io/transaction/03d4fa487f43b4444d417b0834aa330986d2e34ea222ab2da95fddb98fff1fee) · `tPROJ` [`4fbbdae0`](https://preprod.cardanoscan.io/transaction/4fbbdae03bdd0a8d00b609ee6a59d35ab036371a6a8ddeb330edf3c0817cda28) |
| **Covered Call (Full 7-Action)** | Write [`d4241d1f`](https://preprod.cardanoscan.io/transaction/d4241d1f07d99977cad440e45ae131295b9ef897697faf9f904507468e91221b) → Buy [`2514e0e4`](https://preprod.cardanoscan.io/transaction/2514e0e4c3d04ae0fd1ed7c42dabae254fd75ae5656447989a4b51d6d7c33caa) → Exercise [`210adad2`](https://preprod.cardanoscan.io/transaction/210adad2e8b85f40163743047ea0d7a987d95b873e16258c3af03e2b1f9455ed) → Collect [`65141567`](https://preprod.cardanoscan.io/transaction/65141567377e5d0706edf714c7fe82846fa20456e9d456e39e1590b2d9e0f1ea) → Amend [`c41572e3`](https://preprod.cardanoscan.io/transaction/c41572e38705d7837908bfc0b5c1ba990a9d17bd6ed0704b15415e33aa674ccf) → Close [`3f8817cd`](https://preprod.cardanoscan.io/transaction/3f8817cdd3a57f46ead18f156edd3d95482a09ffd8c4153776f57a67a38f3f5b) → Reclaim [`5fee3d37`](https://preprod.cardanoscan.io/transaction/5fee3d37aebf8ce0640c211ec3cf0e1aab4bf7fc1bb61b57952d5aa7cba6cb67) |
| **Cash-Secured Put** | Write [`cf884ec6`](https://preprod.cardanoscan.io/transaction/cf884ec6ebe28952d936aaf59a5ceb85f305eccaacdd2cb230fa66ba171fa93e) → Buy [`39eed298`](https://preprod.cardanoscan.io/transaction/39eed298c2bea54add25a289585833c4e7378b9e200721621686678ef00a3fef) → Exercise [`1acbabd8`](https://preprod.cardanoscan.io/transaction/1acbabd8788f3ecf443b87bc3a2980d22756b9c496fc7366c1c1e2d6ce07ab28) → Reclaim [`42256f01`](https://preprod.cardanoscan.io/transaction/42256f012acefa15efc4db702968d08d0e7bc829acd4d5273d5a4484d6caf3c8) |
| **Vested `tPROJ` Grant** | WriteGrant [`a49cf5e2`](https://preprod.cardanoscan.io/transaction/a49cf5e2439c76e8fd2d3e9b069673de7e418274174fb283164e0465ce0da517) → Vesting Claim [`33e7f97b`](https://preprod.cardanoscan.io/transaction/33e7f97bcfb3f75b3c55f576c9258721f4036280a397a7e4ba5af9be51919b68) → Exercise [`95121962`](https://preprod.cardanoscan.io/transaction/95121962e1cc1d1a3f4f45dc393e642d31e65f5747c6c71ae4fbab1ec07ceee1) |
| **Post-Expiry Reclaim** | Write [`81b3a8d0`](https://preprod.cardanoscan.io/transaction/81b3a8d046a1e00069956d5ea57dae06784815e0e83be8269ee032402d366d72) → Buy [`81e620db`](https://preprod.cardanoscan.io/transaction/81e620dbb136a78909cf0ca5222769380eb392657bccae8d0b4511cb83ad330a) → Reclaim after expiry [`8ae9babf`](https://preprod.cardanoscan.io/transaction/8ae9babf4eed6a6b77015901e75d35a0a0d611cc6512af77a83c4ec63c5f94b1) |

### Operator Commands (`off-chain/.env.local`)

```bash
just -f off-chain/Justfile state            # Inspect live Preprod Settings & vaults
just -f off-chain/Justfile renew-quotes 23  # Refresh standing vault quotes (every ~20h)
just -f off-chain/Justfile preprod-evidence # Idempotent deploy + full evidence + seed runner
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
