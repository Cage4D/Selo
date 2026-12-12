# Selo — Security Note, Invariant Matrix & Threat Model

> **Status:** Unaudited Preprod / local devnet implementation. All demo assets (`tUSDM`, `tPROJ`, test ADA) have no monetary value. Do not deploy with real funds prior to independent security audit and legal review.

## 1. Security Model & Trust Boundaries

- **On-chain enforcement (`on-chain/lib/selo/vault.ak`)**: Every economic, solvency, authorization, minting, and time-boundary rule is enforced by a single applied Plutus V3 multipurpose validator (`vault`). Neither the frontend nor any data provider is trusted for settlement correctness.
- **No settlement oracle**: Holders decide when to exercise; the validator enforces exact token burn (`-n`) and ceiling-rounded strike delivery (`+strike_due(n)`).
- **No admin confiscation or exit lock**: `ContractsLibrary` typed `Settings` is read **only** on `Write`, `WriteGrant`, and `Buy`. All existing exits (`Exercise`, `Close`, `Collect`, `Amend`, `Reclaim`) never read Settings and remain executable even if Settings is paused, misconfigured, or permanently closed.
- **Same-protocol double satisfaction eliminated by S0 / W1**: Every `Write` / `WriteGrant` forbids vault inputs (`W1`), and every spend permits strictly one vault input (`S0`).
- **Staking preservation**: Vault UTxOs may sit at a staked script address chosen by the writer; `expect_vault_continuation` preserves the complete `Address` (payment + stake credential) across every transition.

## 2. Invariant → Enforcement → Attack Test Matrix

Every protocol invariant has at least one attack-first negative test in `on-chain/lib/selo/vault.test.ak` (Aiken UPLC evaluation) and live node rejection in `just attack` (`off-chain/src/attack.ts` against Yaci DevKit).

| ID | Invariant | On-Chain Rule | Aiken Attack Test(s) | Devnet Attack (`just attack`) |
| --- | --- | --- | --- | --- |
| I1 | Collateral & ADA deposit floor conserved | W8, S1, S3 (`vault_floor`) | `attack_w8_underfunded_ada_floor_by_1_lovelace_rejected` | `Collect drains 1 lovelace below floor` |
| I2 | Unexpired supply `<= sum(open)` | W7, M1–M2, S2 (`expect_exact_mint`) | `attack_w7_plain_write_cannot_mint_options`, `attack_i2_issue_without_vault_input_rejected`, `attack_i2_buy_mints_extra_option_rejected`, `attack_i2_mint_beside_collect_rejected` | `Issue mint without vault spend`, `Positive mint beside writer Collect spend` |
| I3 | One vault per spend transaction | W1, S0 (`vault_inputs`) | `attack_w1_write_with_vault_input_rejected`, `attack_i3_two_vault_spends_in_one_tx_rejected` | `Two vault spends in one tx (S0 violation)` |
| I4 | Exercise pays full rounded-up strike | `Exercise` delta + `strike_due` | `attack_i4_exercise_short_strike_by_1_rejected`, `prop_p1_strike_due_ceil_rounding` | `Exercise underpays strike by 1 unit` |
| I5 | Exercise strictly within option window | `has_valid_upper_bound(range, expiry)` | `attack_i5_exercise_after_expiry_rejected` | Verified in `integration.test.ts` (Scenario 5) |
| I6 | Issued backing protected until burn or expiry | `Amend` non-increasing `offered`, `Reclaim` `is_entirely_after` | `attack_i6_amend_cannot_increase_offered`, `attack_i6_reclaim_at_exact_expiry_boundary_with_open_positive_rejected` | `Early Reclaim before expiry with open=20` |
| I7 | Writer-authorized exits & amendments | `contracts_library/authorization.is_authorized` | `attack_w9_missing_writer_signature_rejected`, `attack_i7_stranger_collect_rejected` | `Stranger attempts Collect on writerB vault` |
| I8 | Immutable terms, identity & full address | `expect_vault_continuation` exact equality | `attack_i8_buy_cannot_change_stake_credential` | `Buy changes vault stake credential` |
| I9 | Allowed asset set enforced | W5, W8, S1, S3 (`is_valid_terms`, `allowed_assets_only`) | `attack_w5_own_policy_collateral_rejected`, `attack_w5_non_reduced_strike_rejected`, `attack_w8_foreign_token_rejected` | Enforced on-chain & in `parseAuthenticVault` |
| I10 | Beacon authenticity & lifecycle | W7, S1–S3, `Burn` option-prefix guard | `attack_i10_reclaim_without_beacon_burn_rejected`, `attack_i10_voluntary_beacon_burn_outside_vault_rejected` | Enforced on-chain & in discovery |
| I11 | Optional resale bounded & authentic *(P1)* | `listing.ak` F1–F9 & `Cancel` | `attack_f1_*`…`attack_f9_*`, `attack_cancel_stranger_rejected`, `prop_p7_listing_fill_conservation` (100 fuzz tests) | `Listing Fill underpays ask by 1 lovelace (F6)`, `Stranger attempts to Cancel owner's listing` |
| I12 | Governance cannot block exits or alter obligations | Settings read only on `Write`/`WriteGrant`/`Buy` + W10 | `attack_w3_write_when_paused_rejected`, `attack_w3_write_missing_settings_rejected`, `attack_w10_negative_fee_settings_rejected`, `attack_w10_negative_deposit_settings_rejected`, `attack_w10_inverted_durations_rejected`, `attack_i12_buy_blocked_when_paused` | Verified in `integration.test.ts` (Scenario 7 & 9–10: paused, invalid & closed Settings) |
| I13 | Only issued (`open`) lots are assignable | `Write` `open == 0`, `Exercise` `lots <= open` | `attack_w7_plain_write_with_open_positive_rejected`, `attack_i13_exercise_unsold_vault_rejected`, `attack_i13_exercise_exceeding_open_rejected` | `Exercise against unsold Vault A (open=0)` + Scenario 3/4 |
| I14 | Full rounded-up premium before option mint | `Buy` delta + `premium_due` + M1–M2 | `attack_i14_buy_short_premium_by_1_rejected`, `prop_p3_buy_premium_and_open_accounting` | `Buy underpays premium by 1 lovelace` |
| I15 | Independent quote deadline enforced | W12, `Buy` `min(offer_until, expiry)`, `Amend` | `attack_w12_quote_window_exceeded_rejected`, `attack_i15_buy_after_quote_deadline_while_series_live_rejected` | `Buy after offer_until while series is live` + Scenario 8 |
| I16 | Verified vested grant delivery | W11 pinned `vesting_hash`, `VestingDatum`, exact bundle | `attack_w11_grant_disabled_when_vesting_none`, `attack_w11_grant_wrong_vesting_script_rejected`, `attack_w11_grant_buffer_too_short_rejected`, `attack_w11_grant_early_recovery_rejected` | `WriteGrant diverts options away from vesting script` + Scenario 6 |
| I17 | User transaction accounting & confirmation integrity | SDK `bigint` math, pre-build validation, `TxIntent`, `getTxStatus` | `selo.test.ts` (bounds, auth, status 404 vs network) | Verified across `integration.test.ts` & Preprod evidence |
| I18 | Honest market activity & capacity reporting | `summarizeSeries`, `bestAsksByCurrency`, explicit `offered` vs `open` | `selo.test.ts` (`bestAsksByCurrency`, `summarizeSeries`) | Verified on live Preprod `state` |

## 3. Known Limits & Residual Risks

1. **Adverse selection inside an active quote window**: `offer_until` bounds staleness without an oracle, but a writer remains exposed until `offer_until` passes or an `Amend` / `Reclaim` confirms on-chain.
2. **Single-UTxO contention**: Each vault UTxO can be consumed by at most one transaction per block/mempool chain; multiple independent vaults per series mitigate hot-spot contention.
3. **Voluntary burns & lost keys**: Voluntary holder burns or lost keys reduce circulating supply without reducing `VaultDatum.open`; writers may wait until `expiry` to reclaim unexercised backing.
4. **External asset & stablecoin risk**: On-chain rules verify exact policy ID and asset name (and ban Selo's own policy), not off-chain solvency or regulatory status of arbitrary native tokens.
5. **No formal verification or third-party audit**: Both Selo and `ContractsLibrary` v0.2.0 are pre-release and unaudited.

## 4. Devnet Attack Transcript (`just attack`)

Recorded from `just attack` against an ephemeral Yaci DevKit Cardano node (`cardano-node 11.0.1`, Plutus V3). Every attack reached actual Plutus V3 script evaluation and failed the targeted invariant:

| Invariant | Attack | Outcome | Observed Validator Rejection |
| --- | --- | --- | --- |
| I13 | Exercise against unsold Vault A (`open=0`) | REJECTED | `spend: script evaluation failed: Spend[2] failed` |
| I2 | `Issue` mint without vault spend | REJECTED | `mint: script evaluation failed: Mint[0] failed` |
| I2 | Positive mint beside writer `Collect` spend | REJECTED | `spend: script evaluation failed: Spend[0] failed` |
| I14 | `Buy` underpays premium by 1 lovelace | REJECTED | `spend: script evaluation failed: Spend[1] failed` |
| I4 | `Exercise` underpays strike by 1 unit | REJECTED | `spend: script evaluation failed: Spend[1] failed` |
| I7 | Stranger attempts `Collect` on writerB vault | REJECTED | `spend: script evaluation failed: Spend[0] failed` |
| I6 | Early `Reclaim` before expiry with `open=20` | REJECTED | `spend: script evaluation failed: Spend[0] failed` |
| I1 | `Collect` drains 1 lovelace below floor | REJECTED | `spend: script evaluation failed: Spend[0] failed` |
| I3 | Two vault spends in one tx (S0 violation) | REJECTED | `spend: script evaluation failed: Spend[1] failed` |
| I8 | `Buy` changes vault stake credential | REJECTED | `spend: script evaluation failed: Spend[1] failed` |
| I15 | `Buy` after `offer_until` while series is live | REJECTED | `spend: script evaluation failed: Spend[1] failed` |
| I16 | `WriteGrant` diverts options away from vesting script | REJECTED | `mint: script evaluation failed: Mint[0] failed` |
| I11 | Listing `Fill` underpays ask by 1 lovelace (`F6`) | REJECTED | `spend: script evaluation failed: Spend[0] failed` |
| I11 | Stranger attempts to `Cancel` owner's listing | REJECTED | `spend: script evaluation failed: Spend[0] failed` |

**Result:** `14/14` devnet attacks rejected at Plutus V3 script evaluation.
