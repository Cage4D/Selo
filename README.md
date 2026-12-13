# Selo

Protect capital. Earn premiums. Settle on Cardano.

[![CI](https://github.com/Cage4D/Selo/actions/workflows/test.yml/badge.svg)](https://github.com/Cage4D/Selo/actions/workflows/test.yml)

**Try it:** [selo-kappa.vercel.app](https://selo-kappa.vercel.app). You need a Cardano wallet such as Lace or Eternl, switched to Preprod (Cardano's public test network). Everything there uses test tokens with no real value.

Selo is a way to write and trade fully collateralized options on Cardano, with no middleman and no price feed.

A seller locks up assets in a vault and asks for an upfront payment, the premium. A buyer pays it and gets option tokens in the same transaction. Until the option expires, whoever holds those tokens can swap them for the locked assets at the agreed price (the strike). If nobody does, the seller takes the assets back after expiry.

## How it works

Calls and puts are the same contract with the two assets swapped. Prices below are in tUSDM per ADA (tUSDM is our test stablecoin).

| | Covered call | Cash-secured put |
| --- | --- | --- |
| Seller locks | 1,000 ADA (it can stay staked) | 100 tUSDM |
| Buyer may | Pay 200 tUSDM and take the 1,000 ADA | Hand over 1,000 ADA and take the 100 tUSDM |
| Seller | Keeps the premium; sells ADA at 0.20 if the buyer exercises | Keeps the premium; buys ADA at 0.10 if the buyer exercises |
| Buyer | Profits if ADA goes above 0.20; can lose at most the premium | Protected if ADA falls below 0.10; costs at most the premium |

So the seller earns income and the buyer gets either upside or a price floor. Three ways to use it:

- **Earn.** Sell calls or puts on ADA or stablecoins you already hold and collect the premium.
- **Protect.** Buy a put to set a floor for a treasury without selling your ADA today.
- **Team grants.** A project can lock options on its own token in a vesting contract for a contributor or market maker, so the grant is visible on-chain instead of promised in a side letter.

## Why Cardano

- The September 2026 AlphaGrowth Cardano DeFi audit (August data) scored derivatives at 30.0 / 100 and counted no production options venue.
- A vault can use the seller's own stake key, so ADA locked in it can stay delegated to a stake pool.
- Settlement needs no oracle or operator. The holder decides whether exercising is worth it and settles directly with the vault.

## Run it locally

You need [Aiken](https://aiken-lang.org), Node.js 22+, [`just`](https://just.systems) and [Yaci DevKit](https://devkit.yaci.xyz).

```bash
just build                               # contracts, TypeScript SDK and web app
CARDANO_INIT_REQUIRE_DEVNET=1 just test  # contract, SDK and frontend tests, plus a local devnet run
just replay                              # one option played out both ways on a local devnet
just attack                              # 14 attack transactions; each should be rejected
just benchmark                           # transaction sizes, execution budgets, contention
```

The contracts have 89 Aiken tests: 82 unit tests, including the rejected-attack cases, and 7 property tests that each run 100 random inputs. Aiken reports these as 782 checks.

### The web app

The hosted app at [selo-kappa.vercel.app](https://selo-kappa.vercel.app) needs no setup. With it you can get 1,000 test tUSDM from the faucet, browse the open markets, buy, exercise, sell a call or put, and manage your vaults. Each transaction is described in plain words before you sign it.

To run the same app from [`frontend/`](frontend/):

```bash
PROVIDER_API_KEY=preprod... just frontend    # then open http://localhost:5173
```

Any Blockfrost-compatible Preprod key works; a free Blockfrost project id is enough. For a Demeter port, also set `PROVIDER_URL`. The key stays on the server side and never ships to the browser. See [`frontend/.env.example`](frontend/.env.example).

### Example: one 100 ADA call, two endings (`just replay`)

The seller locks 100 ADA at a strike of 0.20 tUSDM and charges a 2 ADA premium.

| | Buyer exercises | Option expires |
| --- | --- | --- |
| Seller locked | 100 ADA | 100 ADA |
| Premium to seller | 2.00 ADA | 2.00 ADA |
| Strike paid to seller | 20.00 tUSDM | 0 |
| Collateral back to seller | 0 | 100 ADA |
| Buyer received | 100 ADA | nothing |
| Protocol fee | 1.50 ADA | 1.50 ADA |

The fee works out to 0.05 ADA, but Cardano requires every output to hold a minimum amount of ADA, so on a vault this small the seller actually pays 1.50 ADA. On larger vaults the percentage fee dominates.

## Deployed on Preprod

All addresses, policy IDs and transaction hashes are also in [off-chain/deployments/preprod.json](off-chain/deployments/preprod.json).

### Contracts

| Contract | What it does | Policy ID / address | Proof |
| --- | --- | --- | --- |
| Vault | Holds collateral, mints options on sale, settles exercises | Policy `895987408561cd33d7141610d2e59a0728660f5213b303747302c1c8` · `addr_test1wzy4np6qs4su6v7hzstpp5h9ngrjses02gfmxqm5wvpvrjqr56xv4` | [Ref script](https://preprod.cardanoscan.io/transaction/26e84ce0ae44cf3f580dc83188888a973ce615b648a135824ce538cf2b4e862c) |
| Resale listing | Lets holders resell unexpired options at a fixed price | Hash `9bdff0f63a2185663df58c216d44a410826a1c838f709a0af2f563fa` · `addr_test1wzdalu8k8gsc2e3a7kxzzm2y5sggy6susw8hpxs27t6k87slnun4c` | [Ref script](https://preprod.cardanoscan.io/transaction/5c5fafe3fe381c44a4cb39f7a9c9015386703c4f01609c39f6f370624cf7c3e2) |
| Protocol settings | Fee rate, pause switch and duration limits, changed only after a 10-minute timelock | Policy `d2e55564956e563b8d94e6bb2f89069fcbbe87b549e0f6683fe6aada` · `addr_test1wrfw24tyj4h9vwudjnntktufq60uh058k4y7pang8ln24kshk2y27` | [Settings init](https://preprod.cardanoscan.io/transaction/78ff4a3ccec5ceae402ee9b81664e530df47ffdd1bb36978ab3ee8f26102729e) |
| Test token faucet | Free tUSDM and tPROJ test tokens, up to 1,000 per transaction | Policy `ad9a0d579754020f412feae34dbed27dd2f8f6a3cc0ab688475fe9ca` | [Ref script](https://preprod.cardanoscan.io/transaction/68f07a7f64aacf2cb39614a3ae834ce52d4c9320aacc60eb0f8122386ebd4354) |
| Vesting lock | ContractsLibrary's vesting contract, unmodified, used for team grants | Script hash `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1` | Checked on-chain when a grant is created |

### Open test markets (expire 31 January 2027)

We seeded 12 vaults holding 6,000 lots in total, where one lot is one option on 1 ADA. They sit at the staked address `addr_test1zzy4np6qs4su6v7hzstpp5h9ngrjses02gfmxqm5wvpvrjpkm2pzh267gkmp4xvvnx9q830cu9mnqjvwcszda8tqe7asu3u820`.

- **Call at 0.20:** 4 vaults, 1,995 lots for sale and 5 already sold
- **Call at 0.25:** 4 vaults of 500 lots, 2,000 for sale
- **Put at 0.10:** 4 vaults of 500 lots, 2,000 for sale

### Transactions on Preprod (28 confirmed)

| Flow | Cardanoscan links |
| --- | --- |
| Setup and test tokens | [Settings](https://preprod.cardanoscan.io/transaction/78ff4a3ccec5ceae402ee9b81664e530df47ffdd1bb36978ab3ee8f26102729e) · [Vault ref](https://preprod.cardanoscan.io/transaction/26e84ce0ae44cf3f580dc83188888a973ce615b648a135824ce538cf2b4e862c) · [Faucet ref](https://preprod.cardanoscan.io/transaction/68f07a7f64aacf2cb39614a3ae834ce52d4c9320aacc60eb0f8122386ebd4354) · [Listing ref](https://preprod.cardanoscan.io/transaction/5c5fafe3fe381c44a4cb39f7a9c9015386703c4f01609c39f6f370624cf7c3e2) · [Mint tUSDM](https://preprod.cardanoscan.io/transaction/03d4fa487f43b4444d417b0834aa330986d2e34ea222ab2da95fddb98fff1fee) · [Mint tPROJ](https://preprod.cardanoscan.io/transaction/4fbbdae03bdd0a8d00b609ee6a59d35ab036371a6a8ddeb330edf3c0817cda28) |
| Covered call, all seven actions | [Write](https://preprod.cardanoscan.io/transaction/d4241d1f07d99977cad440e45ae131295b9ef897697faf9f904507468e91221b) → [Buy](https://preprod.cardanoscan.io/transaction/2514e0e4c3d04ae0fd1ed7c42dabae254fd75ae5656447989a4b51d6d7c33caa) → [Exercise](https://preprod.cardanoscan.io/transaction/210adad2e8b85f40163743047ea0d7a987d95b873e16258c3af03e2b1f9455ed) → [Collect](https://preprod.cardanoscan.io/transaction/65141567377e5d0706edf714c7fe82846fa20456e9d456e39e1590b2d9e0f1ea) → [Amend](https://preprod.cardanoscan.io/transaction/c41572e38705d7837908bfc0b5c1ba990a9d17bd6ed0704b15415e33aa674ccf) → [Close](https://preprod.cardanoscan.io/transaction/3f8817cdd3a57f46ead18f156edd3d95482a09ffd8c4153776f57a67a38f3f5b) → [Reclaim](https://preprod.cardanoscan.io/transaction/5fee3d37aebf8ce0640c211ec3cf0e1aab4bf7fc1bb61b57952d5aa7cba6cb67) |
| Cash-secured put | [Write](https://preprod.cardanoscan.io/transaction/cf884ec6ebe28952d936aaf59a5ceb85f305eccaacdd2cb230fa66ba171fa93e) → [Buy](https://preprod.cardanoscan.io/transaction/39eed298c2bea54add25a289585833c4e7378b9e200721621686678ef00a3fef) → [Exercise](https://preprod.cardanoscan.io/transaction/1acbabd8788f3ecf443b87bc3a2980d22756b9c496fc7366c1c1e2d6ce07ab28) → [Reclaim](https://preprod.cardanoscan.io/transaction/42256f012acefa15efc4db702968d08d0e7bc829acd4d5273d5a4484d6caf3c8) |
| Vested team grant (tPROJ) | [Issue grant](https://preprod.cardanoscan.io/transaction/a49cf5e2439c76e8fd2d3e9b069673de7e418274174fb283164e0465ce0da517) → [Claim vested](https://preprod.cardanoscan.io/transaction/33e7f97bcfb3f75b3c55f576c9258721f4036280a397a7e4ba5af9be51919b68) → [Exercise](https://preprod.cardanoscan.io/transaction/95121962e1cc1d1a3f4f45dc393e642d31e65f5747c6c71ae4fbab1ec07ceee1) |
| Option expires, seller reclaims | [Write](https://preprod.cardanoscan.io/transaction/81b3a8d046a1e00069956d5ea57dae06784815e0e83be8269ee032402d366d72) → [Buy](https://preprod.cardanoscan.io/transaction/81e620dbb136a78909cf0ca5222769380eb392657bccae8d0b4511cb83ad330a) → [Reclaim after expiry](https://preprod.cardanoscan.io/transaction/8ae9babf4eed6a6b77015901e75d35a0a0d611cc6512af77a83c4ec63c5f94b1) |
| Resale of an option | [List](https://preprod.cardanoscan.io/transaction/78a354e6779381d5c154ccc0e2b456c85f6e541885499ea3e9abf07c56c74c0a) → [Fill](https://preprod.cardanoscan.io/transaction/c49e9f2df3bd7ac43f60b114ef042482c013aa37eed006be36fa66e2912dbcf4) → [Cancel](https://preprod.cardanoscan.io/transaction/2a9e8732d93b68b0f7b2b5288926d7195fb52b90464239d8884dd877ac8e2fed) |
| Fee change through the timelock | [Propose](https://preprod.cardanoscan.io/transaction/c9d963fa63d8aa3598286c3b624091c0e628ccb4f0287bb28064b19b5cae1e3c) → wait 10 minutes → [Apply](https://preprod.cardanoscan.io/transaction/9981e30450b4fefcc1b2982e66e0d9d4302b57380fc8a0933e7504a061282fc7) |

### Using the CLI on Preprod

Copy `off-chain/.env.example` to `off-chain/.env.local` and add a Preprod provider key and a test wallet mnemonic. Then:

```bash
just -f off-chain/Justfile state            # list live markets and vault balances
just -f off-chain/Justfile renew-quotes 23  # extend the open offers by 23 hours
```

The scheduled workflow `.github/workflows/renew-quotes.yml` runs `renew-quotes` every 8 hours for the wallet that wrote the standing offers, so the public market stays stocked. It reads the wallet and provider key from repository secrets.

## Security

What the contracts are designed to enforce. They are not audited.

- **Options are minted only when paid for.** A vault mints option tokens only when a buyer pays it, or when the seller deliberately creates a checked vesting grant. Collateral nobody has bought yet cannot be exercised against.
- **Pausing doesn't block exits.** The settings can pause new offers and sales. Exercising, collecting earnings, changing or withdrawing an offer, and reclaiming after expiry don't read the settings at all, so they keep working even if the settings are paused or gone.
- **Offers go stale on purpose.** A seller's price is valid for at most 24 hours and can be renewed. Options already sold stay valid until their own expiry.
- **Attacks are tested.** The contract tests and the 14 devnet attacks try underpaying, minting unbacked tokens, redirecting stake, diverting grants and cheating resale listings. Each one is rejected.

Details:
- Attack matrix and trust assumptions: [docs/security.md](docs/security.md)
- Protocol specification: [spec/selo.md](spec/selo.md)
- Benchmarks: [docs/BENCHMARKS.md](docs/BENCHMARKS.md)
- Execution budgets and minimum-ADA floors: [docs/budgets.md](docs/budgets.md)
- Each requirement with its test or transaction: [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md)

## Business model

Selo charges a fee when a vault is created: 5 basis points (0.05%) of the locked collateral, capped at 1% on-chain. On Preprod it is currently 6 bps, because we raised it through the timelock as a live test. Buyers pay no protocol fee. Because of Cardano's minimum-ADA rule, small vaults pay more than the headline rate, and the app shows the real amount before you sign. We plan to test a fee charged on premiums instead, but that isn't built.

## Built on `cardano-init` and ContractsLibrary

The repository started from the `cardano-init` scaffold (Aiken, MeshJS, Yaci DevKit). Selo uses ContractsLibrary v0.2.0 instead of writing its own governance and vesting:

| Library piece | What Selo uses it for |
| --- | --- |
| Typed Settings | Fee, fee address, pause switch and duration limits, changed by propose, wait, apply |
| Authorization and withdraw-zero | Checks the vault seller or listing owner; works with a wallet key or a withdraw-zero script |
| Linear vesting | Holds team option grants, unmodified; Selo checks the lock when the grant is created |
| Deterministic token names | Vault IDs computed the same way in Aiken and TypeScript |

Our notes on using both tools: [docs/devx-feedback.md](docs/devx-feedback.md).

## Repository layout

```text
Selo/
├── on-chain/    Aiken contracts (vault, listing, writer_auth, faucet) and their tests
├── off-chain/   TypeScript SDK, chain discovery, CLI, deployments/preprod.json
├── frontend/    React + Vite web app and the provider proxy that hides the API key
├── devnet/      Yaci DevKit integration tests, replay, attack and benchmark scripts
├── blueprint/   Compiled Plutus blueprint shared by on-chain and off-chain
├── spec/        Protocol specification
└── docs/        Security, benchmarks, budgets and tool feedback
```

## Team SELO

- **Falade John (`@Cage4D`):** Aiken contracts, MeshJS SDK and CLI, devnet, attack and benchmark scripts, Preprod deployment
- **Enoch Idowu (`@Enoch208`):** React web app, wallet connection, provider proxy
- **Peter Idowu (`@Peter787-git`):** product, market research, customer interviews, pitch

## Credits

- Scaffold generated by `cardano-init` (first commit `f400700`).
- Libraries: `aiken-lang/stdlib` v4.0.0, `aiken-lang/fuzz` v3.0.0, `input-output-hk/contracts-library-aiken` v0.2.0, `@contracts-library/meshjs` 0.2.0, `@meshsdk/core` 2.0.1.
- Earlier Cardano options designs we learned from: [Cardano-Options](https://github.com/fallen-icarus/cardano-options), [Genius Yield options-contracts](https://github.com/geniusyield/options-contracts), and the `cardano-swaps` pattern. No code was taken from them.
- This repository has nothing to do with an older public repository called `selo` on Enoch's GitHub.

## Limits

This is an unaudited hackathon build for the Cardano DevX Hackathon 2026, running on Preprod and a local devnet. The test tokens (tUSDM, tPROJ, test ADA) are worthless. Don't use it with real funds before an independent security audit and legal review.
