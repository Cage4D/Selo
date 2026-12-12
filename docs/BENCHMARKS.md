# Selo — Measured Benchmarks & Scalability Report

> **Run metadata:** Commit `f86fa23` · Timestamp `2026-12-12T12:23:27.862Z` · Network `Yaci DevKit (local)` · Node `v26.14.0` · OS `linux x64` (16 vCPUs) · Command `just benchmark`

All numbers below are real measured outputs from an ephemeral Yaci DevKit Cardano node using deployed reference scripts (`vault`, `listing`). No figures are extrapolated to mainnet TPS.

## B01 — Per-Action Serialized Size, Execution Units, Network Fee & Confirmation

| Action | Tx Size | % of 16 KB | Plutus Mem | Plutus CPU | Network Fee | Local Confirm |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Call Write (ref) | 974 B | 5.9% | 644,155 | 249,018,539 | 0.400 ADA | 2103 ms |
| Call Buy (ref) | 928 B | 5.7% | 993,904 | 373,927,943 | 0.427 ADA | 2057 ms |
| Call Exercise (ref) | 1,012 B | 6.2% | 859,288 | 317,192,688 | 0.419 ADA | 2050 ms |
| Call Collect (ref) | 753 B | 4.6% | 597,003 | 225,802,995 | 0.386 ADA | 2104 ms |
| Call Amend (ref) | 690 B | 4.2% | 607,501 | 228,031,792 | 0.384 ADA | 2055 ms |
| Listing List (P1) | 457 B | 2.8% | 0 | 0 | 0.180 ADA | 2086 ms |
| Listing Fill (P1, ref) | 809 B | 4.9% | 478,427 | 180,707,109 | 0.284 ADA | 2056 ms |
| Listing Cancel (P1, ref) | 426 B | 2.6% | 50,143 | 18,469,469 | 0.231 ADA | 2057 ms |
| Call Close (ref) | 788 B | 4.8% | 648,840 | 243,075,290 | 0.391 ADA | 2100 ms |
| Call Reclaim (ref) | 488 B | 3.0% | 461,099 | 171,815,669 | 0.362 ADA | 2058 ms |
| Put Write (ref) | 1,127 B | 6.9% | 707,310 | 269,275,339 | 0.412 ADA | 2076 ms |
| Put Buy (ref) | 1,039 B | 6.3% | 1,113,137 | 409,181,181 | 0.441 ADA | 2047 ms |
| Put Exercise (ref) | 974 B | 5.9% | 934,733 | 340,884,155 | 0.423 ADA | 2041 ms |
| Put Reclaim (ref) | 488 B | 3.0% | 467,616 | 172,115,690 | 0.363 ADA | 2038 ms |

## B02–B05 — Discovery, Parallelism, Contention & Bounds

| Workload | Measured Result | Notes |
| --- | --- | --- |
| **B02 — Multi-vault discovery (10 vaults, duplicate addresses)** | `10` authentic vaults across `2` series in **56 ms** | Zero duplicate UTxOs; best-ask sorted within currency |
| **B03 — Parallel independent purchases (5 distinct vaults & wallets)** | **5/5 confirmed** in **4588 ms** total | Independent vaults + shared Settings reference input progress concurrently |
| **B04 — Same-vault UTxO contention (2 concurrent buys on 1 UTxO)** | **1 confirmed / 1 rejected** | At most 1 spend succeeds; conflicting buyer gets clean stale-UTxO rejection |
| **B05 — Large-quantity Put vault (1,000 lots)** | **1,129 B** (6.9% of 16 KB) in **2086 ms** | Constant-size inline `VaultDatum` regardless of lot count |

## Architectural Scaling Notes & Limits

- **Independent vaults:** Writing and buying across distinct vaults do not contend on any global mutable state; Settings is read as a CIP-31 reference input.
- **Per-vault contention:** A single vault UTxO can be spent once per block/mempool chain (demonstrated in B04). Seeding multiple vaults per series mitigates hot-spot contention.
- **Execution budgets:** See [docs/budgets.md](budgets.md) for Aiken Plutus V3 memory/CPU measurements (peak 8.6% mem / 4.5% CPU on `vault`, 5.6% mem / 3.0% CPU on `listing`).
