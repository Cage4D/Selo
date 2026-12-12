# Selo

**Protect capital. Earn premiums. Settle on Cardano.**

[![CI](https://github.com/Cage4D/Selo/actions/workflows/test.yml/badge.svg)](https://github.com/Cage4D/Selo/actions/workflows/test.yml)

**Try it on Preprod: [selo-kappa.vercel.app](https://selo-kappa.vercel.app)** — connect a CIP-30 wallet (Lace, Eternl) set to Preprod. Test assets only; nothing has real value.

Selo lets anyone on Cardano create, buy, and settle **fully backed options** — without a middleman or a price feed.

A seller locks the assets they are willing to trade inside a vault and names an upfront fee (a **premium**). A buyer pays that premium and receives standard Cardano option tokens right away. Before the expiration date, any holder can trade those tokens for the locked assets at the agreed price; if they don't, the seller simply takes their assets back.

---

## How It Works (Calls & Puts in One Contract)

| | Covered Call (Earn income on ADA) | Cash-Secured Put (Buy downside protection) |
| --- | --- | --- |
| **Seller locks up** | 1,000 ADA (can keep staking while locked) | 100 tUSDM (stablecoin) |
| **Buyer gets the right to** | Pay 200 tUSDM to buy that 1,000 ADA | Sell 1,000 ADA and receive that 100 tUSDM |
| **Seller's outcome** | Keeps the upfront premium either way; sells ADA at 0.20 if exercised | Keeps the upfront premium either way; buys ADA at 0.10 if exercised |
| **Buyer's outcome** | Gains if ADA rises above 0.20; risk limited to the premium paid | Protected if ADA drops below 0.10; cost limited to the premium paid |

The same contract powers three everyday use cases:
- **Earn:** Collect upfront premiums on ADA or stablecoins you already hold.
- **Protect:** Lock in a floor price for a treasury or portfolio without selling your ADA today.
- **Team Grants:** Issue fully backed, gradually vesting token options to contributors or market makers — visible on-chain instead of promised on paper.

---

## Why Build This on Cardano?

- **A real gap:** The September 2026 AlphaGrowth Cardano DeFi Audit (August data) scored Cardano derivatives at `30.0 / 100` with zero production options venues counted.
- **ADA can stay staked:** Vaults can use the seller's own stake key, so locked ADA can remain delegated to a stake pool while waiting for a buyer or expiry.
- **No price oracle or central operator:** Holders decide for themselves whether exercising is worthwhile, and settle directly against the vault on-chain.

---

## Try It Yourself

Make sure you have [Aiken](https://aiken-lang.org), Node.js 22+, [`just`](https://just.systems), and [Yaci DevKit](https://devkit.yaci.xyz) installed.

```bash
# 1. Build the smart contracts, TypeScript SDK, and web app
just build

# 2. Run the full test suite (782 contract checks, 13 SDK tests, 16 frontend tests, and live local devnet)
CARDANO_INIT_REQUIRE_DEVNET=1 just test

# 3. Watch a full option play out both ways — Exercised and Expired — on a local devnet
just replay

# 4. Run 14 live attack attempts against a local devnet and watch the contracts block every one
just attack

# 5. Measure real transaction sizes, execution budgets, parallelism, and contention
just benchmark
```

### Use the dApp on Preprod

The web app in [`frontend/`](frontend/) runs the whole loop against the live Preprod deployment: connect a CIP-30 wallet (Lace, Eternl) on Preprod, get 1,000 test tUSDM from the faucet, browse the standing series, buy, exercise, write a covered call or cash-secured put, and manage your vaults. Every transaction is decoded in plain words before you sign it.

**Hosted:** [https://selo-kappa.vercel.app](https://selo-kappa.vercel.app) — no setup or key needed. To run it locally instead:

```bash
# Any Blockfrost-compatible Preprod key; a free Blockfrost project id works as-is
PROVIDER_API_KEY=preprod... just frontend    # then open http://localhost:5173
```

The key stays in the local dev server (and in a server-side function when hosted); it never reaches the browser bundle. A Demeter port also works: set `PROVIDER_URL` to it. See [`frontend/.env.example`](frontend/.env.example).

### Example Run: Two Endings for a 100 ADA Call (`just replay`)

The seller locks 100 ADA at a 0.20 tUSDM strike and charges a 2 ADA upfront premium:

| What happened | Ending 1: Buyer Exercises | Ending 2: Option Expires |
| --- | --- | --- |
| **Seller locked up** | 100 ADA | 100 ADA |
| **Upfront premium earned by seller** | 2.00 ADA | 2.00 ADA |
| **Payment received by seller on exercise** | 20.00 tUSDM | 0 tUSDM |
| **Collateral returned to seller** | 0 ADA | 100 ADA |
| **Buyer received** | 100 ADA | Nothing (option expired) |
| **Protocol creation fee** | 0.05 ADA *(1.50 ADA min output)* | 0.05 ADA *(1.50 ADA min output)* |

---

## Live on Cardano Preprod

Selo is deployed and verified on Cardano Preprod. Every address, policy ID, and transaction hash is stored in [off-chain/deployments/preprod.json](off-chain/deployments/preprod.json).

### Deployed Contracts

| Component | What it does | Preprod Policy ID / Address | Proof Tx |
| --- | --- | --- | --- |
| **Vault Contract** | Holds collateral, mints options on sale, settles exercises | Policy `895987408561cd33d7141610d2e59a0728660f5213b303747302c1c8` · `addr_test1wzy4np6qs4su6v7hzstpp5h9ngrjses02gfmxqm5wvpvrjqr56xv4` | [Ref script](https://preprod.cardanoscan.io/transaction/26e84ce0ae44cf3f580dc83188888a973ce615b648a135824ce538cf2b4e862c) |
| **Resale Listing Contract** | Lets option holders resell unexpired options at a fixed price | Hash `9bdff0f63a2185663df58c216d44a410826a1c838f709a0af2f563fa` · `addr_test1wzdalu8k8gsc2e3a7kxzzm2y5sggy6susw8hpxs27t6k87slnun4c` | [Ref script](https://preprod.cardanoscan.io/transaction/5c5fafe3fe381c44a4cb39f7a9c9015386703c4f01609c39f6f370624cf7c3e2) |
| **Protocol Settings** | Stores fee rate, pause switch, and duration limits (`10 min` timelock) | Policy `d2e55564956e563b8d94e6bb2f89069fcbbe87b549e0f6683fe6aada` · `addr_test1wrfw24tyj4h9vwudjnntktufq60uh058k4y7pang8ln24kshk2y27` | [Settings init](https://preprod.cardanoscan.io/transaction/78ff4a3ccec5ceae402ee9b81664e530df47ffdd1bb36978ab3ee8f26102729e) |
| **Demo Token Faucet** | Free valueless `tUSDM` and `tPROJ` test tokens (up to 1,000 per tx) | Policy `ad9a0d579754020f412feae34dbed27dd2f8f6a3cc0ab688475fe9ca` | [Ref script](https://preprod.cardanoscan.io/transaction/68f07a7f64aacf2cb39614a3ae834ce52d4c9320aacc60eb0f8122386ebd4354) |
| **Vesting Lock** | Unmodified `ContractsLibrary` vesting for team option grants | Script hash `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1` | Verified on-chain |

### Standing Test Markets (Expiring 31 January 2027)

We seeded 12 live Preprod vaults totaling **6,000 lots** across three markets (at staked address `addr_test1zzy4np6qs4su6v7hzstpp5h9ngrjses02gfmxqm5wvpvrjpkm2pzh267gkmp4xvvnx9q830cu9mnqjvwcszda8tqe7asu3u820`):

- **ADA / tUSDM Call @ 0.20** — 4 vaults (1,995 lots on offer + 5 issued & circulating)
- **ADA / tUSDM Call @ 0.25** — 4 vaults × 500 lots (2,000 lots on offer)
- **ADA / tUSDM Put @ 0.10** — 4 vaults × 500 lots (2,000 lots on offer)

### Verified End-to-End Preprod Transactions (28 Confirmed)

| User Journey | Cardanoscan Links |
| --- | --- |
| **Setup & Free Test Tokens** | [Settings](https://preprod.cardanoscan.io/transaction/78ff4a3ccec5ceae402ee9b81664e530df47ffdd1bb36978ab3ee8f26102729e) · [Vault Ref](https://preprod.cardanoscan.io/transaction/26e84ce0ae44cf3f580dc83188888a973ce615b648a135824ce538cf2b4e862c) · [Faucet Ref](https://preprod.cardanoscan.io/transaction/68f07a7f64aacf2cb39614a3ae834ce52d4c9320aacc60eb0f8122386ebd4354) · [Listing Ref](https://preprod.cardanoscan.io/transaction/5c5fafe3fe381c44a4cb39f7a9c9015386703c4f01609c39f6f370624cf7c3e2) · [Mint tUSDM](https://preprod.cardanoscan.io/transaction/03d4fa487f43b4444d417b0834aa330986d2e34ea222ab2da95fddb98fff1fee) · [Mint tPROJ](https://preprod.cardanoscan.io/transaction/4fbbdae03bdd0a8d00b609ee6a59d35ab036371a6a8ddeb330edf3c0817cda28) |
| **Covered Call (All 7 Actions)** | [Write](https://preprod.cardanoscan.io/transaction/d4241d1f07d99977cad440e45ae131295b9ef897697faf9f904507468e91221b) → [Buy](https://preprod.cardanoscan.io/transaction/2514e0e4c3d04ae0fd1ed7c42dabae254fd75ae5656447989a4b51d6d7c33caa) → [Exercise](https://preprod.cardanoscan.io/transaction/210adad2e8b85f40163743047ea0d7a987d95b873e16258c3af03e2b1f9455ed) → [Collect](https://preprod.cardanoscan.io/transaction/65141567377e5d0706edf714c7fe82846fa20456e9d456e39e1590b2d9e0f1ea) → [Amend](https://preprod.cardanoscan.io/transaction/c41572e38705d7837908bfc0b5c1ba990a9d17bd6ed0704b15415e33aa674ccf) → [Close](https://preprod.cardanoscan.io/transaction/3f8817cdd3a57f46ead18f156edd3d95482a09ffd8c4153776f57a67a38f3f5b) → [Reclaim](https://preprod.cardanoscan.io/transaction/5fee3d37aebf8ce0640c211ec3cf0e1aab4bf7fc1bb61b57952d5aa7cba6cb67) |
| **Cash-Secured Put** | [Write](https://preprod.cardanoscan.io/transaction/cf884ec6ebe28952d936aaf59a5ceb85f305eccaacdd2cb230fa66ba171fa93e) → [Buy](https://preprod.cardanoscan.io/transaction/39eed298c2bea54add25a289585833c4e7378b9e200721621686678ef00a3fef) → [Exercise](https://preprod.cardanoscan.io/transaction/1acbabd8788f3ecf443b87bc3a2980d22756b9c496fc7366c1c1e2d6ce07ab28) → [Reclaim](https://preprod.cardanoscan.io/transaction/42256f012acefa15efc4db702968d08d0e7bc829acd4d5273d5a4484d6caf3c8) |
| **Vested Team Grant (`tPROJ`)** | [Issue Grant](https://preprod.cardanoscan.io/transaction/a49cf5e2439c76e8fd2d3e9b069673de7e418274174fb283164e0465ce0da517) → [Claim Vested](https://preprod.cardanoscan.io/transaction/33e7f97bcfb3f75b3c55f576c9258721f4036280a397a7e4ba5af9be51919b68) → [Exercise](https://preprod.cardanoscan.io/transaction/95121962e1cc1d1a3f4f45dc393e642d31e65f5747c6c71ae4fbab1ec07ceee1) |
| **Expired Option Reclaim** | [Write](https://preprod.cardanoscan.io/transaction/81b3a8d046a1e00069956d5ea57dae06784815e0e83be8269ee032402d366d72) → [Buy](https://preprod.cardanoscan.io/transaction/81e620dbb136a78909cf0ca5222769380eb392657bccae8d0b4511cb83ad330a) → [Reclaim After Expiry](https://preprod.cardanoscan.io/transaction/8ae9babf4eed6a6b77015901e75d35a0a0d611cc6512af77a83c4ec63c5f94b1) |
| **Secondary Resale (P1)** | [List](https://preprod.cardanoscan.io/transaction/78a354e6779381d5c154ccc0e2b456c85f6e541885499ea3e9abf07c56c74c0a) → [Fill](https://preprod.cardanoscan.io/transaction/c49e9f2df3bd7ac43f60b114ef042482c013aa37eed006be36fa66e2912dbcf4) → [Cancel](https://preprod.cardanoscan.io/transaction/2a9e8732d93b68b0f7b2b5288926d7195fb52b90464239d8884dd877ac8e2fed) |
| **Timelocked Governance (P1)** | [Propose Fee Change](https://preprod.cardanoscan.io/transaction/c9d963fa63d8aa3598286c3b624091c0e628ccb4f0287bb28064b19b5cae1e3c) → *(wait 10 min)* → [Apply](https://preprod.cardanoscan.io/transaction/9981e30450b4fefcc1b2982e66e0d9d4302b57380fc8a0933e7504a061282fc7) |

### Running CLI Commands Against Preprod

Copy `off-chain/.env.example` to `off-chain/.env.local`, add a Preprod provider key and test wallet mnemonic, then:

```bash
just -f off-chain/Justfile state           # View live Preprod markets and vault balances
just -f off-chain/Justfile renew-quotes 23 # Refresh standing offer deadlines (23-hour window)
```

---

## Safety Guarantees

1. **Every option is 100% backed:** Option tokens are only minted at the exact moment a buyer pays the vault (or a writer explicitly creates a verified vesting grant). Unsold collateral can never be exercised against.
2. **Admins can never freeze your exit:** The protocol's Settings switch can pause *new* offers and sales, but exercising, collecting earnings, updating/canceling offers, and reclaiming expired collateral never check Settings — even if Settings is paused or removed.
3. **Offers expire separately from options:** Sellers pick a short offer window (up to 24 hours) so quotes don't go stale, while sold options stay valid until their full expiration date.
4. **Tested against attacks:** 782 smart-contract checks (including 700 fuzz tests) and 14 live devnet attack attempts verify that underpaying, minting unbacked tokens, stealing stake rewards, diverting grants, or cheating resale listings all fail on-chain.

For the full rulebook, attack transcripts, and measured benchmarks, see:
- **Security & Attack Matrix:** [docs/security.md](docs/security.md)
- **Protocol Specification:** [spec/selo.md](spec/selo.md)
- **Measured Scalability Benchmarks:** [docs/BENCHMARKS.md](docs/BENCHMARKS.md)
- **Execution Budgets & Min-ADA Floors:** [docs/budgets.md](docs/budgets.md)
- **Implementation Status & Evidence:** [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md)

---

## Business Model

Selo charges a small fee on the collateral locked when a vault is created — starting at **0.05% (5 basis points)**, currently **0.06% (6 bps)** on Preprod following our live timelocked governance test, and hard-capped at 1% on-chain (buyers pay no protocol fee). Because Cardano requires a small minimum ADA balance on any transaction output, very small test vaults pay a higher effective percentage — the SDK and web app surface this clearly before signing. Demo tokens (`tUSDM`, `tPROJ`) and test ADA are completely free and have no real-world value.

---

## How Selo Uses `cardano-init` & `ContractsLibrary`

Selo starts directly from the `cardano-init` scaffold (`Aiken + MeshJS + Yaci DevKit`) and uses `ContractsLibrary v0.2.0` on core flows rather than reinventing governance or vesting:

| Library Building Block | How Selo Uses It |
| --- | --- |
| **Typed Settings** | Stores the protocol fee, fee recipient, pause switch, and duration limits behind a timelock (`propose` → wait → `apply`). |
| **Authorization & Withdraw-0** | Verifies the vault writer or listing owner — works with both regular wallet keys and multisig withdraw-0 scripts (`accept_registration`). |
| **Linear Vesting** | Holds gradually unlocking option grants for teams and contributors — used completely unmodified and verified on-chain at creation. |
| **Deterministic Token IDs** | Generates matching vault IDs identically in Aiken and TypeScript. |

Read our hands-on feedback on both tools in [docs/devx-feedback.md](docs/devx-feedback.md).

---

## Repository Layout

```text
Selo/
├── on-chain/       Aiken smart contracts (vault, listing, writer_auth, faucet) and 782 unit/fuzz tests
├── off-chain/      Browser-safe TypeScript SDK, discovery, CLI, and deployments/preprod.json
├── frontend/       Vite + React dApp on Preprod, with a key-hiding provider proxy
├── devnet/         Automated Yaci DevKit integration, replay, and attack scripts
├── blueprint/      Compiled CIP-57 Plutus blueprint connecting on-chain and off-chain
├── spec/           Plain-Markdown protocol specification
└── docs/           Security matrix, scalability benchmarks, execution budgets, and DevX feedback
```

---

## Team — cracked2hack

- **Falade John (`@Cage4D`)** — On-chain Aiken smart contracts, off-chain MeshJS SDK & CLI, devnet/attack/benchmark harnesses, and Cardano Preprod deployment.
- **Enoch Idowu (`@Enoch208`)** — Frontend React + Vite dApp, CIP-30 wallet integration, and key-hiding provider proxy.
- **Peter Idowu** — Product strategy, market research, customer validation, and pitch.

---

## Credits & Third-Party Components

- **Scaffold:** Generated with `cardano-init` (initial scaffold commit `f400700`).
- **Libraries:** `aiken-lang/stdlib v4.0.0`, `aiken-lang/fuzz v3.0.0`, `input-output-hk/contracts-library-aiken v0.2.0`, `@contracts-library/meshjs 0.2.0`, and `@meshsdk/core 2.0.1`.
- **Prior design credit:** We acknowledge prior Cardano options work by [Cardano-Options](https://github.com/fallen-icarus/cardano-options) and [Genius Yield options-contracts](https://github.com/geniusyield/options-contracts), as well as the `cardano-swaps` pattern. All Selo smart contracts and off-chain code were written fresh for this project.
- **Repository note:** This repository is completely unrelated to an earlier public repository named `selo` on Enoch's GitHub.

---

## Limits

This is an **unaudited Cardano Preprod / local devnet build** created for the Cardano DevX Hackathon 2026. All test tokens (`tUSDM`, `tPROJ`, test ADA) have zero monetary value. Do not use with real mainnet funds prior to an independent security audit and legal review.
