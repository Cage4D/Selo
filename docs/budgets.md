# Selo — Execution Budgets & Script Sizes

Measured directly from `aiken check` (`v1.1.24`, Plutus V3, `aiken-lang/stdlib v4.0.0`, `contracts-library-aiken v0.2.0`) against Cardano mainnet/Preprod per-transaction execution limits (`14,000,000` memory units, `10,000,000,000` CPU steps, `16,384` bytes max tx size).

## Compiled Script Sizes (`blueprint/plutus.json`)

| Validator | Purpose | Unapplied Size | Fits Inline (< 16 KB)? |
| --- | --- | ---: | --- |
| `vault.vault` | Multipurpose `mint` + `spend` | 9,343 bytes | Yes (also deployed as reference script) |
| `listing.listing` | P1 secondary resale `spend` | 3,090 bytes | Yes (also deployed as reference script) |
| `writer_auth.writer_auth` | P1 M-of-N withdraw-0 `withdraw` + `publish` | 375 bytes | Yes |
| `faucet.faucet` | Demo `tUSDM` / `tPROJ` `mint` | 314 bytes | Yes |

## Per-Action Execution Units

All actions are well below the 40% per-transaction optimization threshold (peak action uses 8.6% memory and 4.5% CPU).

| Action | Aiken Test | Memory Units | % of 14M Limit | CPU Steps | % of 10B Limit |
| --- | --- | ---: | ---: | ---: | ---: |
| Write (Call) | `write_call_ok` | 809,220 | 5.8% | 310,980,000 | 3.1% |
| Write (Put) | `write_put_ok` | 884,580 | 6.3% | 331,920,000 | 3.3% |
| WriteGrant (tPROJ → Vesting) | `write_grant_ok` | 1,140,000 | 8.1% | 415,270,000 | 4.2% |
| Buy (Spend + Issue Mint) | `buy_partial_ok` | 1,200,000 | 8.6% | 447,590,000 | 4.5% |
| Exercise Call (Spend + Burn) | `exercise_call_partial_no_settings_ok` | 964,680 | 6.9% | 361,350,000 | 3.6% |
| Exercise Put (Spend + Burn) | `exercise_put_ada_strike_preserves_deposit_ok` | 1,070,000 | 7.6% | 393,750,000 | 3.9% |
| Close (Spend + Burn) | `close_ok_no_settings` | 730,300 | 5.2% | 281,820,000 | 2.8% |
| Collect (Spend) | `collect_surplus_ok_no_settings` | 705,230 | 5.0% | 271,820,000 | 2.7% |
| Amend (Spend) | `amend_reprice_and_reduce_offer_ok` | 722,340 | 5.2% | 279,900,000 | 2.8% |
| Reclaim (Spend + Beacon Burn) | `reclaim_after_expiry_with_open_positive_ok` | 442,980 | 3.2% | 185,690,000 | 1.9% |
| Voluntary Option Burn | `voluntary_option_burn_outside_vault_ok` | 73,470 | 0.5% | 35,460,000 | 0.4% |
| Listing Fill (ADA ask, P1) | `fill_listing_for_ada_ok` | 667,060 | 4.8% | 259,410,000 | 2.6% |
| Listing Fill (tUSDM fractional ask, P1) | `fill_listing_for_tusdm_fractional_ceil_ok` | 788,610 | 5.6% | 297,330,000 | 3.0% |
| Listing Cancel (P1) | `cancel_listing_by_owner_ok` | 59,480 | 0.4% | 32,590,000 | 0.3% |
| Script Writer Auth (2-of-3 withdraw-0, P1) | `writer_auth_2_of_3_ok` | 83,810 | 0.6% | 24,920,000 | 0.25% |
| Faucet Mint (`tUSDM`) | `faucet_mint_tusdm_ok` | 31,680 | 0.2% | 10,330,000 | 0.1% |

## Measured Ledger Min-UTxO Floors (Yaci DevKit / Conway Parameters)

| Output | Measured Min-ADA | Configured Default | Note |
| --- | ---: | ---: | --- |
| Staked vault continuation (`beacon` + `tUSDM` + inline `VaultDatum`) | 2,133,450 lovelace | 2,500,000 lovelace (2.5 ADA) | Fully returned to writer on `Reclaim` |
| ContractsLibrary Settings UTxO (6-field `SeloParams`, plus `next` during `propose`) | 1,586,080 lovelace (initial) | 3,000,000 lovelace (3.0 ADA) | Gives headroom for simultaneous `current` + `next` during `propose` |
| Protocol fee output (ADA + 32-byte inline `vault_id` datum) | ~1,140,000 lovelace | 1,500,000 lovelace floor | Warning surfaced when effective fee > 1% of collateral |

## Measured Devnet Replay Timing (`just replay`)

- **Two-ending Call replay (Exercised + Expired, 100 ADA at 0.20 tUSDM):** `56.4s` end-to-end excluding cold node boot (target `< 180s`).
- **Full live scalability & contention benchmarks (`just benchmark`):** see [docs/BENCHMARKS.md](BENCHMARKS.md).
