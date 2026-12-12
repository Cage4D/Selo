# Selo — Protocol Specification

## 1. Overview

Selo is a fully collateralized, physically settled, American-style options issuance and settlement protocol for Cardano. Calls and puts share one multipurpose Plutus V3 validator (`vault`): a covered call locks ADA as collateral with a stablecoin strike, and a cash-secured put locks the stablecoin as collateral with ADA as strike.

Options sharing the same five canonical terms (`collateral`, `strike`, `lot`, `strike_num / strike_den` in lowest terms, `expiry`) mint under one fungible native token name under the applied vault policy, regardless of which writer backed them.

## 2. Actors

| Actor | Capabilities |
| --- | --- |
| **Writer** | Locks collateral in an independent vault UTxO under a chosen stake credential; sets premium and quote deadline (`offer_until`); collects accumulated premiums and strike proceeds; amends or withdraws unsold lots; closes open lots by burning option tokens; reclaims after expiry or when `open == 0`; optionally issues vested grants via `WriteGrant`. |
| **Buyer** | Purchases offered lots before `min(offer_until, expiry)` while Settings is valid and unpaused, paying premium into the vault and receiving freshly minted option tokens atomically. |
| **Option Holder** | Holds ordinary Cardano native option tokens; may transfer, voluntarily burn, or exercise before `expiry` against any authentic vault of the same series that has `open > 0`, paying the strike asset and taking collateral. |
| **Grant Beneficiary** | Named in a verified `WriteGrant` ContractsLibrary linear vesting lock; claims vested option tokens using the unmodified library validator and exercises like any holder. |
| **Settings Authority** | Governs `SeloParams` via ContractsLibrary `settings_typed` timelocked `propose` → `apply`. Can pause or adjust parameters for *new* `Write`, `WriteGrant`, and `Buy` actions only; cannot confiscate funds, alter existing obligations, or block any exit. |

## 3. Assets and Identity

- **Applied Vault Policy (`own_policy`)**: The script hash of `vault` parameterized by `(settings_policy, settings_token_name, vesting_hash, max_offer_window_ms, min_grant_buffer_ms)`. Serves as both the vault payment credential and the minting policy.
- **`series_hash`**: `take_28(blake2b_256(serialise_data(Terms)))`.
- **Series Beacon**: `0x00 || series_hash` (29 bytes). Exactly 1 per authentic vault UTxO; burned on `Reclaim`.
- **Fungible Option Token**: `0x01 || series_hash` (29 bytes). Minted only on `Buy` (`Issue`) or verified `WriteGrant`; burned on `Exercise`, `Close`, or voluntary holder burn.
- **`vault_id`**: `token_name_from_ref(seed)` (`blake2b_256(serialise_data(OutputReference))`), 32 bytes, uniquely identifying a vault and tagging its protocol fee output.
- **Settings NFT**: One-shot NFT from ContractsLibrary `settings_typed`, read as a reference input by `Write`, `WriteGrant`, and `Buy` only.
- **Demo Faucet Assets (`faucet`)**: Open test minting policy for valueless `tUSDM` and `tPROJ` (capped at 1,000 tokens per tx at 6 decimals; unrestricted burn). Not part of the settlement protocol.

## 4. State Model

### `VaultDatum` (inline only)

| Field | Type | Mutability | Meaning |
| --- | --- | --- | --- |
| `terms` | `Terms` | Immutable | Canonical series `(collateral, strike, lot, strike_num, strike_den, expiry)` |
| `writer` | `Credential` | Immutable | Key or script credential authorizing writer actions via `contracts_library/authorization` |
| `vault_id` | `ByteArray` | Immutable | 32-byte seed hash |
| `open` | `Int` | Mutable (`>= 0`) | Remaining issued backing lots (sold or granted); only these may be exercised |
| `offered` | `Int` | Mutable (`>= 0`, non-increasing) | Reserved unissued lots for sale; never assignable |
| `premium_asset` | `Asset` | Immutable | Must equal `terms.collateral` or `terms.strike` |
| `premium_num / den` | `Int / Int` | Mutable by `Amend` | Per-lot premium fraction (`> 0` when `offered > 0`) |
| `offer_until` | `Int` | Mutable by `Amend`; cleared on sell-out | Independent quote deadline (POSIX ms, whole second; `0` when `offered == 0`) |
| `deposit` | `Int` | Immutable | Lovelace support deposit (`>= min_deposit` at creation) retained until `Reclaim` |

### Backing Floor

For each asset `a` in a vault holding `N = open`, `O = offered`, `L = lot`, `D = deposit`:

- `beacon`: `qty == 1`
- If `collateral == ADA`: `qty(ADA) >= (N + O) * L + D`
- If `collateral != ADA`: `qty(collateral) >= (N + O) * L` and `qty(ADA) >= D`
- Allowed asset set: `[ADA, collateral, beacon]` at creation; `[ADA, collateral, strike, beacon]` on continuations.

### Rounding & Fees

- `strike_due(n) = ceil(n * lot * strike_num / strike_den)`
- `premium_due(n) = ceil(n * premium_num / premium_den)`
- `protocol_fee(k) = ceil(k * lot * min(fee_bps, 100) / 10_000)` in `collateral` base units (`0` when `fee_bps == 0`; negative `fee_bps` fails W10).

## 5. Action Set

| Action | Handler | Own-Policy Mint | Reads Settings | Validity Bounds | Authorization |
| --- | --- | --- | --- | --- | --- |
| `Write` | `mint` | `+1 beacon` | Yes (W3, W10) | Finite `lo < hi`; `hi + min_duration <= expiry <= lo + max_duration`; `hi < offer_until <= min(expiry, lo + max_offer_window_ms)` | `datum.writer` |
| `WriteGrant` | `mint` | `+1 beacon, +k option` | Yes (W3, W10) | Finite `lo < hi`; W6 duration bounds; `hi <= start < end < recovery`; `end + min_grant_buffer_ms <= expiry <= recovery` | `datum.writer` |
| `Buy(n)` | `spend` + `mint(Issue)` | `+n option` | Yes (W3, W10) | Finite `hi <= min(offer_until, expiry)` | Permissionless |
| `Exercise(n)` | `spend` + `mint(Burn)` | `-n option` | **No** | Finite `hi <= expiry` | Holder (burns `n` options) |
| `Close(n)` | `spend` + `mint(Burn)` | `-n option` | **No** | None required | `datum.writer` |
| `Collect` | `spend` | None (`[]`) | **No** | None required | `datum.writer` |
| `Amend(...)` | `spend` | None (`[]`) | **No** | If `offered' > 0`: finite `lo < hi`, `hi < offer_until' <= min(expiry, lo + max_offer_window_ms)`; if `offered' == 0`: none | `datum.writer` |
| `Reclaim` | `spend` + `mint(Burn)` | `-1 beacon` | **No** | If `open > 0`: `is_entirely_after(range, expiry)`; if `open == 0`: none | `datum.writer` |
| Voluntary `Burn` | `mint(Burn)` | Strictly negative `0x01` option tokens only | **No** | None required | Holder |
| `Fill(qty)` *(P1)* | `listing.spend` | None | **No** (reads live vault ref) | Finite `hi <= vault.terms.expiry` | Permissionless |
| `Cancel` *(P1)* | `listing.spend` | None | **No** | None required | `datum.owner` |

## 6. Protocol Invariants

| ID | Invariant | On-Chain Enforcement |
| --- | --- | --- |
| I1 | Collateral and ADA floor conserved | `vault_floor` on creation (W8) and every continuation (S1, S3), summing overlapping ADA components |
| I2 | Unexpired option supply `<= sum(open)` | Exact own-policy mint pinning on every branch (W7, M1–M2, S2); no option mint on plain `Write` or non-`Buy` spends |
| I3 | Single vault per spend transaction | S0 (`vault_inputs == [own_input]`) and W1 (`vault_inputs == []`) |
| I4 | Exercise pays full rounded-up strike | Exact per-asset delta checks on `Exercise` (`+strike_due(n)`, `-n * lot`, preserving unrelated ADA/assets) |
| I5 | Exercise strictly within option window | Finite upper bound `hi <= terms.expiry` with non-inverted lower bound |
| I6 | Issued backing protected until burn or expiry | `Amend` cannot increase `offered` or alter `open`; `Reclaim` with `open > 0` requires `is_entirely_after(range, expiry)` |
| I7 | Writer-authorized exits and amendments | `contracts_library/authorization.is_authorized(datum.writer, ...)` on `Write`, `WriteGrant`, `Close`, `Collect`, `Amend`, `Reclaim` |
| I8 | Immutable series terms, identity and address | `expect_vault_continuation` preserves exact `address` (including stake credential), `terms`, `writer`, `vault_id`, `premium_asset`, `deposit` |
| I9 | Allowed asset set enforced | Valid asset IDs, `collateral != strike`, own policy banned as collateral/strike, foreign native tokens rejected |
| I10 | Beacon authenticity and lifecycle | Exactly 1 beacon minted at creation, preserved on continuations, burned on `Reclaim`; voluntary burns outside vault spends cannot burn beacons |
| I11 | Secondary resale bounded and authentic *(P1)* | `listing.ak` F1–F9 & `Cancel`: canonical `0x01` option under `vault_policy`, permitted quote asset, authenticated live backing vault ref with `open > 0`, `hi <= expiry`, `prev = Some(own_ref)`, ceiling ask payment, ADA support conservation, owner-authorized cancel |
| I12 | Governance cannot block exits or alter obligations | `Exercise`, `Close`, `Collect`, `Amend`, `Reclaim` never read Settings; invalid Settings fail W10 on new writes/grants/buys only |
| I13 | Only issued (`open`) lots are assignable | `Exercise` checks `0 < lots <= datum.open`; `Write` sets `open = 0` |
| I14 | Full rounded-up premium paid before option mint | `Buy` checks exact `+n` mint and continuation balance `>= input + premium_due(n)` on `premium_asset` |
| I15 | Independent quote deadline enforced | `Buy` enforces `hi <= min(offer_until, expiry)`; `Amend` renews/reprices unsold lots only; sell-out clears `offer_until = 0` |
| I16 | Verified vested grant delivery | `WriteGrant` checks pinned `vesting_hash` (`None` disables grants), exact enterprise address, inline `VestingDatum`, schedule/buffer/recovery bounds, and exact single-asset bundle |
| I17 | User transaction accounting and confirmation integrity | Off-chain SDK uses exact `bigint` math, validates vault authenticity & parameters before building, previews decoded `TxIntent` outputs/fees/support ADA, and separates `pending` vs `confirmed` vs `unknown` status |
| I18 | Honest market activity and capacity reporting | Discovery separates `lotsForSale` (`offered`) from `issuedBacking` (`open`), sorts comparable currencies only (`bestAsksByCurrency`), and labels team-seeded capacity separately from organic volume |

## 7. Threat Model & Trust Boundaries

- **Untrusted frontend & provider**: All economic, authorization, and timing invariants are enforced on-chain by `vault.ak`. Discovery validates beacon authenticity, terms hash parity, and backing floors client-side before display.
- **Stale quotes & adverse selection**: `offer_until` bounds quote staleness without an oracle; writers remain exposed inside an active window until confirmed `Amend` or `Reclaim`.
- **Governance limits**: Settings authority can halt *new* writes, grants, and primary sales, or update fees (capped at 100 bps) for *future* vaults. Existing positions remain unconditionally exitable even if Settings is paused, malformed, or permanently closed.
- **No audit**: This protocol is an unaudited Preprod/devnet implementation using valueless test assets.
