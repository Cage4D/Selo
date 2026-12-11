use aiken/collection/list
use aiken/crypto.{ScriptHash}
use aiken/interval.{Finite, Interval, is_entirely_after}
use aiken/math
use cardano/address.{Address, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction,
}
use contracts_library/authorization.{is_authorized}
use contracts_library/dao/utils.{token_name_from_ref}
use contracts_library/vesting/types.{VestedAsset, VestingDatum} as vesting_types
use protocol_settings
use selo/series.{
  ada_asset, beacon_token_name, option_token_name, premium_due, protocol_fee,
  series_hash, strike_due,
}
use selo/types.{
  Amend, Asset, Burn, Buy, Close, Collect, Exercise, Issue, MintRedeemer,
  Reclaim, VaultDatum, VaultRedeemer, Write, WriteGrant, max_fraction_cap,
  no_fee_ix,
}
use selo/value.{
  allowed_assets_only, expect_exact_mint, is_exact_grant_value,
  is_only_negative_mint, is_only_negative_option_burn, is_valid_static_datum,
  own_policy_mint, qty_of, vault_floor,
}

/// Extract finite `(lo, hi)` bounds and require `lo < hi`.
fn expect_finite_window(range: Interval) -> (Int, Int) {
  expect Finite(lo) = range.lower_bound.bound_type
  expect Finite(hi) = range.upper_bound.bound_type
  expect lo < hi
  (lo, hi)
}

/// Require a finite upper bound `hi <= deadline` and a non-inverted lower bound.
fn has_valid_upper_bound(range: Interval, deadline: Int) -> Bool {
  expect Finite(hi) = range.upper_bound.bound_type
  let lower_ok =
    when range.lower_bound.bound_type is {
      Finite(lo) -> lo <= hi
      _ -> True
    }
  lower_ok && hi <= deadline
}

/// All inputs locked at the applied vault script payment credential.
fn vault_inputs(inputs: List<Input>, own_policy: PolicyId) -> List<Input> {
  list.filter(
    inputs,
    fn(i) { i.output.address.payment_credential == Script(own_policy) },
  )
}

/// Shared creation checks W1–W6, W8–W10 for `Write` and `WriteGrant`.
/// Returns `(datum, sh, beacon, option, fee, lo, hi)` on success.
fn validate_creation_common(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  own_policy: PolicyId,
  seed: OutputReference,
  vault_ix: Int,
  fee_ix: Int,
  tx: Transaction,
) -> (VaultDatum, ByteArray, AssetName, AssetName, Int, Int, Int) {
  // W1: no input at this payment script.
  expect vault_inputs(tx.inputs, own_policy) == []

  // W2: seed UTxO consumed.
  expect list.any(tx.inputs, fn(i) { i.output_reference == seed })

  // W3 + W10: read valid, unpaused Settings.
  let params =
    protocol_settings.require_live_params(
      tx,
      settings_policy,
      settings_token_name,
    )

  // W4: vault output at vault_ix with inline datum, no reference script.
  expect vault_ix >= 0
  expect Some(vault_out) = list.at(tx.outputs, vault_ix)
  expect vault_out.address.payment_credential == Script(own_policy)
  expect vault_out.reference_script == None
  expect InlineDatum(raw_datum) = vault_out.datum
  expect datum: VaultDatum = raw_datum

  // W2 continued: vault_id matches seed.
  expect datum.vault_id == token_name_from_ref(seed)

  // W5: static field bounds, positive total lots, min_deposit.
  expect is_valid_static_datum(datum, own_policy)
  let total_lots = datum.open + datum.offered
  expect total_lots > 0
  expect datum.deposit >= params.min_deposit

  // W6: finite nonempty bounds and series duration within Settings limits.
  let (lo, hi) = expect_finite_window(tx.validity_range)
  expect hi + params.min_duration <= datum.terms.expiry
  expect datum.terms.expiry <= lo + params.max_duration

  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let option = option_token_name(sh)
  let beacon_asset = Asset { policy: own_policy, name: beacon }

  // W8: vault holds only ADA, collateral, and exactly one authentic beacon,
  // covering the combined collateral + deposit floor.
  expect
    allowed_assets_only(
      vault_out.value,
      [ada_asset, datum.terms.collateral, beacon_asset],
    )
  expect
    vault_floor(
      vault_out.value,
      datum.terms.collateral,
      beacon_asset,
      total_lots,
      datum.terms.lot,
      datum.deposit,
    )

  // W9 + W13: writer authorization and protocol fee output.
  expect is_authorized(datum.writer, tx.extra_signatories, tx.withdrawals)
  let fee = protocol_fee(total_lots, datum.terms.lot, params.fee_bps)
  let fee_ok =
    if fee > 0 {
      expect fee_ix >= 0 && fee_ix != vault_ix
      expect Some(fee_out) = list.at(tx.outputs, fee_ix)
      expect fee_out.address == params.fee_address
      expect fee_out.reference_script == None
      expect InlineDatum(raw_fee) = fee_out.datum
      expect fee_vid: ByteArray = raw_fee
      fee_vid == datum.vault_id && qty_of(fee_out.value, datum.terms.collateral) >= fee
    } else {
      fee_ix == no_fee_ix
    }
  expect fee_ok

  (datum, sh, beacon, option, fee, lo, hi)
}

/// Top-level mint predicate dispatching Write, WriteGrant, Issue, Burn.
pub fn validate_mint(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  vesting_hash: Option<ScriptHash>,
  max_offer_window_ms: Int,
  min_grant_buffer_ms: Int,
  rdmr: MintRedeemer,
  own_policy: PolicyId,
  tx: Transaction,
) -> Bool {
  when rdmr is {
    Write { seed, vault_ix, fee_ix } -> {
      let (datum, _sh, beacon, _option, _fee, lo, hi) =
        validate_creation_common(
          settings_policy,
          settings_token_name,
          own_policy,
          seed,
          vault_ix,
          fee_ix,
          tx,
        )
      // W7: plain Write has open == 0, offered > 0, and mints exactly +1 beacon.
      // W12: quote deadline within finite window and <= expiry.
      and {
        datum.open == 0,
        datum.offered > 0,
        expect_exact_mint(tx.mint, own_policy, [Pair(beacon, 1)]),
        hi < datum.offer_until,
        datum.offer_until <= datum.terms.expiry,
        datum.offer_until <= lo + max_offer_window_ms,
        datum.offer_until % 1000 == 0,
      }
    }

    WriteGrant {
      seed,
      vault_ix,
      fee_ix,
      grant_ix,
      beneficiary,
      start_time,
      end_time,
      recovery_time,
    } -> {
      // W11: vesting_hash must be enabled (Some).
      expect Some(v_hash) = vesting_hash
      let (datum, _sh, beacon, option, fee, _lo, hi) =
        validate_creation_common(
          settings_policy,
          settings_token_name,
          own_policy,
          seed,
          vault_ix,
          fee_ix,
          tx,
        )

      // W7 + W12: WriteGrant has open == k > 0, offered == 0, offer_until == 0,
      // and mints exactly +1 beacon and +k options (note 0x00 || sh < 0x01 || sh).
      expect datum.open > 0
      expect datum.offered == 0
      expect datum.offer_until == 0
      expect
        expect_exact_mint(
          tx.mint,
          own_policy,
          [Pair(beacon, 1), Pair(option, datum.open)],
        )

      // W11: distinct designated grant output at pinned ContractsLibrary
      // linear vesting enterprise address with canonical inline VestingDatum.
      expect grant_ix >= 0 && grant_ix != vault_ix
      expect fee == 0 || grant_ix != fee_ix
      expect Some(grant_out) = list.at(tx.outputs, grant_ix)
      let expected_vesting_addr =
        Address { payment_credential: Script(v_hash), stake_credential: None }
      expect grant_out.address == expected_vesting_addr
      expect grant_out.reference_script == None
      expect InlineDatum(raw_vesting) = grant_out.datum
      expect v_datum: VestingDatum = raw_vesting

      let expected_vesting =
        VestingDatum {
          beneficiary,
          locker: datum.writer,
          vesting: [
            VestedAsset { policy: own_policy, name: option, total: datum.open },
          ],
          start_time,
          end_time,
          recovery_time,
        }

      and {
        v_datum == expected_vesting,
        hi <= start_time,
        start_time < end_time,
        end_time < recovery_time,
        end_time + min_grant_buffer_ms <= datum.terms.expiry,
        recovery_time >= datum.terms.expiry,
        is_exact_grant_value(grant_out.value, own_policy, option, datum.open),
      }
    }

    Issue -> {
      // M1: exactly one input at the applied vault script with valid inline
      // VaultDatum and its authentic series beacon.
      expect [vault_in] = vault_inputs(tx.inputs, own_policy)
      expect InlineDatum(raw_datum) = vault_in.output.datum
      expect datum: VaultDatum = raw_datum
      let sh = series_hash(datum.terms)
      let beacon = beacon_token_name(sh)
      let option = option_token_name(sh)
      expect assets.quantity_of(vault_in.output.value, own_policy, beacon) == 1

      // M2: own-policy mint map is strictly one positive quantity of the
      // matching series option. The spend handler on vault_in independently
      // verifies Buy (the only spend branch admitting a positive mint).
      expect [Pair(minted_name, minted_qty)] =
        own_policy_mint(tx.mint, own_policy)
      minted_name == option && minted_qty > 0
    }

    Burn -> {
      let v_ins = vault_inputs(tx.inputs, own_policy)
      if v_ins == [] {
        // Voluntary holder burn outside any vault spend: strictly negative
        // option tokens only (never beacons).
        is_only_negative_option_burn(tx.mint, own_policy)
      } else {
        // Vault spend (Exercise, Close, or Reclaim) independently pins the
        // exact token name and negative quantity.
        is_only_negative_mint(tx.mint, own_policy)
      }
    }
  }
}

/// Verify continuation output for S3 (same full address including stake
/// credential, exact expected inline VaultDatum, no reference script, allowed
/// asset set, and combined backing + deposit + beacon floor).
fn expect_vault_continuation(
  outputs: List<Output>,
  own_input: Input,
  cont_ix: Int,
  expected_datum: VaultDatum,
  beacon_asset: Asset,
) -> Output {
  expect cont_ix >= 0
  expect Some(cont_out) = list.at(outputs, cont_ix)
  expect cont_out.address == own_input.output.address
  expect cont_out.reference_script == None
  expect InlineDatum(raw_cont) = cont_out.datum
  expect cont_datum: VaultDatum = raw_cont
  expect cont_datum == expected_datum
  let allowed =
    [
      ada_asset,
      expected_datum.terms.collateral,
      expected_datum.terms.strike,
      beacon_asset,
    ]
  expect allowed_assets_only(cont_out.value, allowed)
  expect
    vault_floor(
      cont_out.value,
      expected_datum.terms.collateral,
      beacon_asset,
      expected_datum.open + expected_datum.offered,
      expected_datum.terms.lot,
      expected_datum.deposit,
    )
  cont_out
}

/// Top-level spend predicate enforcing S0–S4 and dispatching VaultRedeemer.
pub fn validate_spend(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  max_offer_window_ms: Int,
  opt_datum: Option<VaultDatum>,
  rdmr: VaultRedeemer,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  // Locate own input to derive own applied script hash (also policy ID).
  expect Some(own_input) = transaction.find_input(tx.inputs, own_ref)
  expect Script(own_policy) = own_input.output.address.payment_credential

  // S0: exactly one consumed input at this payment credential.
  expect [single_input] = vault_inputs(tx.inputs, own_policy)
  expect single_input.output_reference == own_ref

  // S1: inline datum, static field validity, authentic series beacon, allowed
  // asset set, and sufficient combined floor.
  expect InlineDatum(_) = own_input.output.datum
  expect Some(datum) = opt_datum
  expect is_valid_static_datum(datum, own_policy)
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let option = option_token_name(sh)
  let beacon_asset = Asset { policy: own_policy, name: beacon }
  expect
    allowed_assets_only(
      own_input.output.value,
      [ada_asset, datum.terms.collateral, datum.terms.strike, beacon_asset],
    )
  expect
    vault_floor(
      own_input.output.value,
      datum.terms.collateral,
      beacon_asset,
      datum.open + datum.offered,
      datum.terms.lot,
      datum.deposit,
    )

  when rdmr is {
    Buy { lots, cont_ix } -> {
      // Buy requires authentic, valid, unpaused Settings (W3 + W10).
      expect _params =
        protocol_settings.require_live_params(
          tx,
          settings_policy,
          settings_token_name,
        )
      expect lots > 0 && lots <= datum.offered
      let deadline = math.min(datum.offer_until, datum.terms.expiry)
      expect has_valid_upper_bound(tx.validity_range, deadline)
      expect expect_exact_mint(tx.mint, own_policy, [Pair(option, lots)])

      let new_offered = datum.offered - lots
      let expected_datum =
        VaultDatum {
          ..datum,
          open: datum.open + lots,
          offered: new_offered,
          offer_until: if new_offered == 0 {
            0
          } else {
            datum.offer_until
          },
        }
      let cont_out =
        expect_vault_continuation(
          tx.outputs,
          own_input,
          cont_ix,
          expected_datum,
          beacon_asset,
        )

      let prem = premium_due(lots, datum.premium_num, datum.premium_den)
      let assets_to_check =
        [ada_asset, datum.terms.collateral, datum.terms.strike]
      list.all(
        assets_to_check,
        fn(a) {
          let delta =
            if a == datum.premium_asset {
              prem
            } else {
              0
            }
          qty_of(cont_out.value, a) >= qty_of(own_input.output.value, a) + delta
        },
      )
    }

    Exercise { lots, cont_ix } -> {
      // Governance-independent: never reads Settings.
      expect lots > 0 && lots <= datum.open
      expect has_valid_upper_bound(tx.validity_range, datum.terms.expiry)
      expect expect_exact_mint(tx.mint, own_policy, [Pair(option, -lots)])

      let expected_datum = VaultDatum { ..datum, open: datum.open - lots }
      let cont_out =
        expect_vault_continuation(
          tx.outputs,
          own_input,
          cont_ix,
          expected_datum,
          beacon_asset,
        )

      let coll_out = lots * datum.terms.lot
      let strike_in =
        strike_due(
          lots,
          datum.terms.lot,
          datum.terms.strike_num,
          datum.terms.strike_den,
        )
      let assets_to_check =
        [ada_asset, datum.terms.collateral, datum.terms.strike]
      list.all(
        assets_to_check,
        fn(a) {
          let delta =
            if a == datum.terms.collateral {
              -coll_out
            } else if a == datum.terms.strike {
              strike_in
            } else {
              0
            }
          qty_of(cont_out.value, a) >= qty_of(own_input.output.value, a) + delta
        },
      )
    }

    Close { lots, cont_ix } -> {
      // Governance-independent: writer burns options to reduce open backing.
      expect is_authorized(datum.writer, tx.extra_signatories, tx.withdrawals)
      expect lots > 0 && lots <= datum.open
      expect expect_exact_mint(tx.mint, own_policy, [Pair(option, -lots)])

      let expected_datum = VaultDatum { ..datum, open: datum.open - lots }
      expect _cont_out =
        expect_vault_continuation(
          tx.outputs,
          own_input,
          cont_ix,
          expected_datum,
          beacon_asset,
        )
      True
    }

    Collect { cont_ix } -> {
      // Governance-independent: writer withdraws surplus above backing floor.
      expect is_authorized(datum.writer, tx.extra_signatories, tx.withdrawals)
      expect expect_exact_mint(tx.mint, own_policy, [])
      expect _cont_out =
        expect_vault_continuation(
          tx.outputs,
          own_input,
          cont_ix,
          datum,
          beacon_asset,
        )
      True
    }

    Amend { offered, premium_num, premium_den, offer_until, cont_ix } -> {
      // Governance-independent: writer reduces unsold offer, reprices, or renews quote.
      expect is_authorized(datum.writer, tx.extra_signatories, tx.withdrawals)
      expect expect_exact_mint(tx.mint, own_policy, [])
      expect offered >= 0 && offered <= datum.offered
      expect premium_den > 0 && premium_den <= max_fraction_cap

      let quote_ok =
        if offered > 0 {
          let (lo, hi) = expect_finite_window(tx.validity_range)
          and {
            premium_num > 0,
            premium_num <= max_fraction_cap,
            hi < offer_until,
            offer_until <= datum.terms.expiry,
            offer_until <= lo + max_offer_window_ms,
            offer_until % 1000 == 0,
          }
        } else {
          premium_num >= 0 && premium_num <= max_fraction_cap && offer_until == 0
        }
      expect quote_ok

      let expected_datum =
        VaultDatum { ..datum, offered, premium_num, premium_den, offer_until }
      expect _cont_out =
        expect_vault_continuation(
          tx.outputs,
          own_input,
          cont_ix,
          expected_datum,
          beacon_asset,
        )
      True
    }

    Reclaim -> {
      // Governance-independent: writer burns beacon and reclaims vault when
      // nothing is open OR strictly after series expiry.
      expect is_authorized(datum.writer, tx.extra_signatories, tx.withdrawals)
      expect expect_exact_mint(tx.mint, own_policy, [Pair(beacon, -1)])
      datum.open == 0 || is_entirely_after(tx.validity_range, datum.terms.expiry)
    }
  }
}
