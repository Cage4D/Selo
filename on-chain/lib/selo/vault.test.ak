use aiken/interval.{Finite, Interval, IntervalBound, NegativeInfinity, PositiveInfinity}
use cardano/address.{Address, Inline, Script, VerificationKey}
use cardano/assets.{Assets, add, from_asset, from_lovelace, zero}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  placeholder,
}
use contracts_library/dao/utils.{token_name_from_ref}
use contracts_library/settings/types.{SettingsDatum} as settings_types
use contracts_library/vesting/types.{VestedAsset, VestingDatum} as vesting_types
use selo/series.{
  ada_asset, beacon_token_name, option_token_name, premium_due, protocol_fee,
  series_hash, strike_due,
}
use selo/types.{
  Amend, Asset, Burn, Buy, Close, Collect, Exercise, Issue, ProtocolSettings,
  Reclaim, SeloParams, Terms, VaultDatum, Write, WriteGrant,
  max_duration_cap_ms, no_fee_ix,
}
use selo/vault as selo_vault

// --- Test fixtures ---

const own_policy =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const settings_policy =
  #"11111111111111111111111111111111111111111111111111111111"

const settings_token = "settings"

const vesting_hash =
  #"22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1"

const tusdm_policy =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const tproj_policy =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const writer_pkh =
  #"01010101010101010101010101010101010101010101010101010101"

const writer_stake_pkh =
  #"02020202020202020202020202020202020202020202020202020202"

const stranger_pkh =
  #"03030303030303030303030303030303030303030303030303030303"

const fee_pkh =
  #"04040404040404040404040404040404040404040404040404040404"

const beneficiary_pkh =
  #"05050505050505050505050505050505050505050505050505050505"

const tusdm: Asset = Asset { policy: tusdm_policy, name: "tUSDM" }

const tproj: Asset = Asset { policy: tproj_policy, name: "tPROJ" }

const max_offer_window: Int = 86_400_000

const min_grant_buffer: Int = 600_000

const t0: Int = 1_765_500_000_000

const t1: Int = 1_765_500_060_000

const quote_deadline: Int = 1_765_503_600_000

const expiry_ts: Int = 1_766_000_000_000

fn mk_ref(ix: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"9999999999999999999999999999999999999999999999999999999999999999",
    output_index: ix,
  }
}

fn vault_addr() -> Address {
  Address {
    payment_credential: Script(own_policy),
    stake_credential: Some(Inline(VerificationKey(writer_stake_pkh))),
  }
}

fn fee_addr() -> Address {
  Address {
    payment_credential: VerificationKey(fee_pkh),
    stake_credential: None,
  }
}

fn vesting_addr() -> Address {
  Address {
    payment_credential: Script(vesting_hash),
    stake_credential: None,
  }
}

fn default_params() -> SeloParams {
  SeloParams {
    paused: False,
    fee_bps: 5,
    fee_address: fee_addr(),
    min_duration: 600_000,
    max_duration: max_duration_cap_ms,
    min_deposit: 2_000_000,
  }
}

fn settings_ref_input(params: SeloParams) -> Input {
  let current: Data = ProtocolSettings { params }
  Input {
    output_reference: mk_ref(99),
    output: Output {
      address: Address {
        payment_credential: Script(settings_policy),
        stake_credential: None,
      },
      value: from_lovelace(2_000_000)
        |> add(settings_policy, settings_token, 1),
      datum: InlineDatum(SettingsDatum { current, next: None, next_apply: None }),
      reference_script: None,
    },
  }
}

fn wallet_input(ref: OutputReference) -> Input {
  Input {
    output_reference: ref,
    output: Output {
      address: Address {
        payment_credential: VerificationKey(writer_pkh),
        stake_credential: None,
      },
      value: from_lovelace(500_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

fn call_terms() -> Terms {
  Terms {
    collateral: ada_asset,
    strike: tusdm,
    lot: 1_000_000,
    strike_num: 1,
    strike_den: 5,
    expiry: expiry_ts,
  }
}

fn put_terms() -> Terms {
  Terms {
    collateral: tusdm,
    strike: ada_asset,
    lot: 100_000,
    strike_num: 10,
    strike_den: 1,
    expiry: expiry_ts,
  }
}

fn grant_terms() -> Terms {
  Terms {
    collateral: tproj,
    strike: tusdm,
    lot: 1_000_000,
    strike_num: 1,
    strike_den: 2,
    expiry: expiry_ts,
  }
}

fn window(lo: Int, hi: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound { bound_type: Finite(lo), is_inclusive: True },
    upper_bound: IntervalBound { bound_type: Finite(hi), is_inclusive: False },
  }
}

fn before_only(hi: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound {
      bound_type: NegativeInfinity,
      is_inclusive: True,
    },
    upper_bound: IntervalBound { bound_type: Finite(hi), is_inclusive: False },
  }
}

fn after_only(lo: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound { bound_type: Finite(lo), is_inclusive: True },
    upper_bound: IntervalBound {
      bound_type: PositiveInfinity,
      is_inclusive: True,
    },
  }
}

fn mk_vault_output(datum: VaultDatum, val: Assets) -> Output {
  Output {
    address: vault_addr(),
    value: val,
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

fn base_call_datum(open: Int, offered: Int) -> VaultDatum {
  let seed = mk_ref(0)
  VaultDatum {
    terms: call_terms(),
    writer: VerificationKey(writer_pkh),
    vault_id: token_name_from_ref(seed),
    open,
    offered,
    premium_asset: ada_asset,
    premium_num: 20_000,
    premium_den: 1,
    offer_until: if offered > 0 {
      quote_deadline
    } else {
      0
    },
    deposit: 2_000_000,
  }
}

fn run_mint(rdmr, tx: Transaction) -> Bool {
  selo_vault.validate_mint(
    settings_policy,
    settings_token,
    Some(vesting_hash),
    max_offer_window,
    min_grant_buffer,
    rdmr,
    own_policy,
    tx,
  )
}

fn run_spend(datum: VaultDatum, rdmr, own_ref: OutputReference, tx: Transaction) -> Bool {
  selo_vault.validate_spend(
    settings_policy,
    settings_token,
    max_offer_window,
    Some(datum),
    rdmr,
    own_ref,
    tx,
  )
}

fn valid_write_call_tx() -> (Transaction, VaultDatum) {
  let seed = mk_ref(0)
  let datum = base_call_datum(0, 100)
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let fee = protocol_fee(100, datum.terms.lot, 5)
  let vault_val =
    from_lovelace(100 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let fee_out =
    Output {
      address: fee_addr(),
      value: from_lovelace(1_000_000 + fee),
      datum: InlineDatum(datum.vault_id),
      reference_script: None,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(seed)],
      reference_inputs: [settings_ref_input(default_params())],
      outputs: [mk_vault_output(datum, vault_val), fee_out],
      mint: from_asset(own_policy, beacon, 1),
      validity_range: window(t0, t1),
      extra_signatories: [writer_pkh],
    }
  (tx, datum)
}

// =============================================================================
// 1. WRITE TESTS (W1–W13)
// =============================================================================

test write_call_ok() {
  let (tx, _) = valid_write_call_tx()
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: 1 }, tx)
}

test write_put_ok() {
  let seed = mk_ref(0)
  let terms = put_terms()
  let sh = series_hash(terms)
  let beacon = beacon_token_name(sh)
  let datum =
    VaultDatum {
      terms,
      writer: VerificationKey(writer_pkh),
      vault_id: token_name_from_ref(seed),
      open: 0,
      offered: 50,
      premium_asset: tusdm,
      premium_num: 10_000,
      premium_den: 1,
      offer_until: quote_deadline,
      deposit: 2_000_000,
    }
  let fee = protocol_fee(50, terms.lot, 5)
  let vault_val =
    from_lovelace(datum.deposit)
      |> add(tusdm_policy, "tUSDM", 50 * terms.lot)
      |> add(own_policy, beacon, 1)
  let fee_out =
    Output {
      address: fee_addr(),
      value: from_lovelace(1_200_000) |> add(tusdm_policy, "tUSDM", fee),
      datum: InlineDatum(datum.vault_id),
      reference_script: None,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(seed)],
      reference_inputs: [settings_ref_input(default_params())],
      outputs: [mk_vault_output(datum, vault_val), fee_out],
      mint: from_asset(own_policy, beacon, 1),
      validity_range: window(t0, t1),
      extra_signatories: [writer_pkh],
    }
  run_mint(Write { seed, vault_ix: 0, fee_ix: 1 }, tx)
}

test write_zero_fee_uses_sentinel_ok() {
  let (tx0, datum) = valid_write_call_tx()
  let zero_params = SeloParams { ..default_params(), fee_bps: 0 }
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let vault_val =
    from_lovelace(100 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let tx =
    Transaction {
      ..tx0,
      reference_inputs: [settings_ref_input(zero_params)],
      outputs: [mk_vault_output(datum, vault_val)],
    }
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: no_fee_ix }, tx)
}

test write_fee_clamped_at_100bps_ok() {
  let (tx0, datum) = valid_write_call_tx()
  let high_params = SeloParams { ..default_params(), fee_bps: 500 }
  let capped_fee = protocol_fee(100, datum.terms.lot, 100)
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let vault_val =
    from_lovelace(100 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let fee_out =
    Output {
      address: fee_addr(),
      value: from_lovelace(capped_fee),
      datum: InlineDatum(datum.vault_id),
      reference_script: None,
    }
  let tx =
    Transaction {
      ..tx0,
      reference_inputs: [settings_ref_input(high_params)],
      outputs: [mk_vault_output(datum, vault_val), fee_out],
    }
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: 1 }, tx)
}

test attack_w1_write_with_vault_input_rejected() fail {
  let (tx0, datum) = valid_write_call_tx()
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let vault_in =
    Input {
      output_reference: mk_ref(5),
      output: mk_vault_output(
        datum,
        from_lovelace(102_000_000) |> add(own_policy, beacon, 1),
      ),
    }
  let tx = Transaction { ..tx0, inputs: [wallet_input(mk_ref(0)), vault_in] }
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: 1 }, tx)
}

test attack_w2_missing_seed_rejected() fail {
  let (tx0, _) = valid_write_call_tx()
  let tx = Transaction { ..tx0, inputs: [wallet_input(mk_ref(1))] }
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: 1 }, tx)
}

test attack_w3_write_when_paused_rejected() fail {
  let (tx0, _) = valid_write_call_tx()
  let paused = SeloParams { ..default_params(), paused: True }
  let tx =
    Transaction { ..tx0, reference_inputs: [settings_ref_input(paused)] }
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: 1 }, tx)
}

test attack_w3_write_missing_settings_rejected() fail {
  let (tx0, _) = valid_write_call_tx()
  let tx = Transaction { ..tx0, reference_inputs: [] }
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: 1 }, tx)
}

test attack_w4_datum_hash_rejected() fail {
  let (tx0, datum) = valid_write_call_tx()
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let bad_out =
    Output {
      address: vault_addr(),
      value: from_lovelace(102_000_000) |> add(own_policy, beacon, 1),
      datum: DatumHash(datum.vault_id),
      reference_script: None,
    }
  expect [_, fee_out] = tx0.outputs
  let tx = Transaction { ..tx0, outputs: [bad_out, fee_out] }
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: 1 }, tx)
}

test attack_w5_own_policy_collateral_rejected() fail {
  let (tx0, datum0) = valid_write_call_tx()
  let bad_terms =
    Terms {
      ..datum0.terms,
      collateral: Asset { policy: own_policy, name: "FAKE" },
    }
  let bad_datum =
    VaultDatum { ..datum0, terms: bad_terms, premium_asset: tusdm }
  let sh = series_hash(bad_terms)
  let beacon = beacon_token_name(sh)
  let vault_val =
    from_lovelace(bad_datum.deposit)
      |> add(own_policy, "FAKE", 100_000_000)
      |> add(own_policy, beacon, 1)
  expect [_, fee_out] = tx0.outputs
  let tx =
    Transaction {
      ..tx0,
      outputs: [mk_vault_output(bad_datum, vault_val), fee_out],
      mint: from_asset(own_policy, beacon, 1),
    }
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: 1 }, tx)
}

test attack_w5_non_reduced_strike_rejected() fail {
  let (tx0, datum0) = valid_write_call_tx()
  let bad_terms = Terms { ..datum0.terms, strike_num: 2, strike_den: 10 }
  let bad_datum = VaultDatum { ..datum0, terms: bad_terms }
  let sh = series_hash(bad_terms)
  let beacon = beacon_token_name(sh)
  let vault_val =
    from_lovelace(102_000_000) |> add(own_policy, beacon, 1)
  expect [_, fee_out] = tx0.outputs
  let tx =
    Transaction {
      ..tx0,
      outputs: [mk_vault_output(bad_datum, vault_val), fee_out],
      mint: from_asset(own_policy, beacon, 1),
    }
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: 1 }, tx)
}

test attack_w7_plain_write_cannot_mint_options() fail {
  let (tx0, datum) = valid_write_call_tx()
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let opt = option_token_name(sh)
  let tx =
    Transaction {
      ..tx0,
      mint: from_asset(own_policy, beacon, 1) |> add(own_policy, opt, 10),
    }
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: 1 }, tx)
}

test attack_w7_plain_write_with_open_positive_rejected() fail {
  let (tx0, datum0) = valid_write_call_tx()
  let bad_datum = VaultDatum { ..datum0, open: 10, offered: 90 }
  let sh = series_hash(bad_datum.terms)
  let beacon = beacon_token_name(sh)
  expect [_, fee_out] = tx0.outputs
  let tx =
    Transaction {
      ..tx0,
      outputs: [
        mk_vault_output(
          bad_datum,
          from_lovelace(102_000_000) |> add(own_policy, beacon, 1),
        ),
        fee_out,
      ],
    }
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: 1 }, tx)
}

test attack_w8_underfunded_ada_floor_by_1_lovelace_rejected() fail {
  let (tx0, datum) = valid_write_call_tx()
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let short_val = from_lovelace(101_999_999) |> add(own_policy, beacon, 1)
  expect [_, fee_out] = tx0.outputs
  let tx =
    Transaction {
      ..tx0,
      outputs: [mk_vault_output(datum, short_val), fee_out],
    }
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: 1 }, tx)
}

test attack_w8_foreign_token_rejected() fail {
  let (tx0, datum) = valid_write_call_tx()
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let junk_val =
    from_lovelace(102_000_000)
      |> add(own_policy, beacon, 1)
      |> add(tproj_policy, "JUNK", 1)
  expect [_, fee_out] = tx0.outputs
  let tx =
    Transaction {
      ..tx0,
      outputs: [mk_vault_output(datum, junk_val), fee_out],
    }
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: 1 }, tx)
}

test attack_w9_missing_writer_signature_rejected() fail {
  let (tx0, _) = valid_write_call_tx()
  let tx = Transaction { ..tx0, extra_signatories: [stranger_pkh] }
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: 1 }, tx)
}

test attack_w9_fee_short_by_1_rejected() fail {
  let (tx0, datum) = valid_write_call_tx()
  let fee = protocol_fee(100, datum.terms.lot, 5)
  expect [vault_out, _] = tx0.outputs
  let short_fee_out =
    Output {
      address: fee_addr(),
      value: from_lovelace(fee - 1),
      datum: InlineDatum(datum.vault_id),
      reference_script: None,
    }
  let tx = Transaction { ..tx0, outputs: [vault_out, short_fee_out] }
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: 1 }, tx)
}

test attack_w10_negative_fee_settings_rejected() fail {
  let (tx0, _) = valid_write_call_tx()
  let bad = SeloParams { ..default_params(), fee_bps: -1 }
  let tx = Transaction { ..tx0, reference_inputs: [settings_ref_input(bad)] }
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: 1 }, tx)
}

test attack_w10_negative_deposit_settings_rejected() fail {
  let (tx0, _) = valid_write_call_tx()
  let bad = SeloParams { ..default_params(), min_deposit: -1 }
  let tx = Transaction { ..tx0, reference_inputs: [settings_ref_input(bad)] }
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: 1 }, tx)
}

test attack_w10_inverted_durations_rejected() fail {
  let (tx0, _) = valid_write_call_tx()
  let bad =
    SeloParams { ..default_params(), min_duration: 1_000_000, max_duration: 500_000 }
  let tx = Transaction { ..tx0, reference_inputs: [settings_ref_input(bad)] }
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: 1 }, tx)
}

test attack_w12_quote_window_exceeded_rejected() fail {
  let (tx0, datum0) = valid_write_call_tx()
  let bad_datum =
    VaultDatum { ..datum0, offer_until: t0 + max_offer_window + 1000 }
  let sh = series_hash(bad_datum.terms)
  let beacon = beacon_token_name(sh)
  expect [_, fee_out] = tx0.outputs
  let tx =
    Transaction {
      ..tx0,
      outputs: [
        mk_vault_output(
          bad_datum,
          from_lovelace(102_000_000) |> add(own_policy, beacon, 1),
        ),
        fee_out,
      ],
    }
  run_mint(Write { seed: mk_ref(0), vault_ix: 0, fee_ix: 1 }, tx)
}

// =============================================================================
// 2. WRITE_GRANT TESTS (W11, I16)
// =============================================================================

fn valid_grant_tx() -> (Transaction, VaultDatum) {
  let seed = mk_ref(0)
  let terms = grant_terms()
  let sh = series_hash(terms)
  let beacon = beacon_token_name(sh)
  let opt = option_token_name(sh)
  let k = 100
  let datum =
    VaultDatum {
      terms,
      writer: VerificationKey(writer_pkh),
      vault_id: token_name_from_ref(seed),
      open: k,
      offered: 0,
      premium_asset: tusdm,
      premium_num: 0,
      premium_den: 1,
      offer_until: 0,
      deposit: 2_000_000,
    }
  let fee = protocol_fee(k, terms.lot, 5)
  let start_time = t1 + 10_000
  let end_time = expiry_ts - min_grant_buffer
  let recovery_time = expiry_ts + 60_000
  let v_datum =
    VestingDatum {
      beneficiary: VerificationKey(beneficiary_pkh),
      locker: VerificationKey(writer_pkh),
      vesting: [VestedAsset { policy: own_policy, name: opt, total: k }],
      start_time,
      end_time,
      recovery_time,
    }
  let vault_out =
    mk_vault_output(
      datum,
      from_lovelace(datum.deposit)
        |> add(tproj_policy, "tPROJ", k * terms.lot)
        |> add(own_policy, beacon, 1),
    )
  let fee_out =
    Output {
      address: fee_addr(),
      value: from_lovelace(1_200_000) |> add(tproj_policy, "tPROJ", fee),
      datum: InlineDatum(datum.vault_id),
      reference_script: None,
    }
  let grant_out =
    Output {
      address: vesting_addr(),
      value: from_lovelace(1_500_000) |> add(own_policy, opt, k),
      datum: InlineDatum(v_datum),
      reference_script: None,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(seed)],
      reference_inputs: [settings_ref_input(default_params())],
      outputs: [vault_out, fee_out, grant_out],
      mint: from_asset(own_policy, beacon, 1) |> add(own_policy, opt, k),
      validity_range: window(t0, t1),
      extra_signatories: [writer_pkh],
    }
  (tx, datum)
}

test write_grant_ok() {
  let (tx, _) = valid_grant_tx()
  let start_time = t1 + 10_000
  let end_time = expiry_ts - min_grant_buffer
  let recovery_time = expiry_ts + 60_000
  run_mint(
    WriteGrant {
      seed: mk_ref(0),
      vault_ix: 0,
      fee_ix: 1,
      grant_ix: 2,
      beneficiary: VerificationKey(beneficiary_pkh),
      start_time,
      end_time,
      recovery_time,
    },
    tx,
  )
}

test attack_w11_grant_disabled_when_vesting_none() fail {
  let (tx, _) = valid_grant_tx()
  selo_vault.validate_mint(
    settings_policy,
    settings_token,
    None,
    max_offer_window,
    min_grant_buffer,
    WriteGrant {
      seed: mk_ref(0),
      vault_ix: 0,
      fee_ix: 1,
      grant_ix: 2,
      beneficiary: VerificationKey(beneficiary_pkh),
      start_time: t1 + 10_000,
      end_time: expiry_ts - min_grant_buffer,
      recovery_time: expiry_ts + 60_000,
    },
    own_policy,
    tx,
  )
}

test attack_w11_grant_wrong_vesting_script_rejected() fail {
  let (tx0, _) = valid_grant_tx()
  expect [vault_out, fee_out, grant_out] = tx0.outputs
  let bad_grant =
    Output {
      ..grant_out,
      address: Address {
        payment_credential: Script(stranger_pkh),
        stake_credential: None,
      },
    }
  let tx = Transaction { ..tx0, outputs: [vault_out, fee_out, bad_grant] }
  run_mint(
    WriteGrant {
      seed: mk_ref(0),
      vault_ix: 0,
      fee_ix: 1,
      grant_ix: 2,
      beneficiary: VerificationKey(beneficiary_pkh),
      start_time: t1 + 10_000,
      end_time: expiry_ts - min_grant_buffer,
      recovery_time: expiry_ts + 60_000,
    },
    tx,
  )
}

test attack_w11_grant_buffer_too_short_rejected() fail {
  let (tx0, datum) = valid_grant_tx()
  let sh = series_hash(datum.terms)
  let opt = option_token_name(sh)
  let bad_end = expiry_ts - min_grant_buffer + 1_000
  expect [vault_out, fee_out, grant_out] = tx0.outputs
  let bad_v =
    VestingDatum {
      beneficiary: VerificationKey(beneficiary_pkh),
      locker: VerificationKey(writer_pkh),
      vesting: [VestedAsset { policy: own_policy, name: opt, total: 100 }],
      start_time: t1 + 10_000,
      end_time: bad_end,
      recovery_time: expiry_ts + 60_000,
    }
  let bad_grant = Output { ..grant_out, datum: InlineDatum(bad_v) }
  let tx = Transaction { ..tx0, outputs: [vault_out, fee_out, bad_grant] }
  run_mint(
    WriteGrant {
      seed: mk_ref(0),
      vault_ix: 0,
      fee_ix: 1,
      grant_ix: 2,
      beneficiary: VerificationKey(beneficiary_pkh),
      start_time: t1 + 10_000,
      end_time: bad_end,
      recovery_time: expiry_ts + 60_000,
    },
    tx,
  )
}

test attack_w11_grant_early_recovery_rejected() fail {
  let (tx0, datum) = valid_grant_tx()
  let sh = series_hash(datum.terms)
  let opt = option_token_name(sh)
  let bad_rec = expiry_ts - 1_000
  expect [vault_out, fee_out, grant_out] = tx0.outputs
  let bad_v =
    VestingDatum {
      beneficiary: VerificationKey(beneficiary_pkh),
      locker: VerificationKey(writer_pkh),
      vesting: [VestedAsset { policy: own_policy, name: opt, total: 100 }],
      start_time: t1 + 10_000,
      end_time: expiry_ts - min_grant_buffer,
      recovery_time: bad_rec,
    }
  let bad_grant = Output { ..grant_out, datum: InlineDatum(bad_v) }
  let tx = Transaction { ..tx0, outputs: [vault_out, fee_out, bad_grant] }
  run_mint(
    WriteGrant {
      seed: mk_ref(0),
      vault_ix: 0,
      fee_ix: 1,
      grant_ix: 2,
      beneficiary: VerificationKey(beneficiary_pkh),
      start_time: t1 + 10_000,
      end_time: expiry_ts - min_grant_buffer,
      recovery_time: bad_rec,
    },
    tx,
  )
}

// =============================================================================
// 3. BUY + ISSUE TESTS (M1, M2, S0–S4, I2, I3, I14, I15)
// =============================================================================

fn valid_buy_tx(lots: Int) -> (Transaction, VaultDatum, OutputReference) {
  let datum = base_call_datum(0, 100)
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let opt = option_token_name(sh)
  let own_ref = mk_ref(10)
  let in_val =
    from_lovelace(100 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let prem = premium_due(lots, datum.premium_num, datum.premium_den)
  let new_offered = datum.offered - lots
  let cont_datum =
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
  let cont_val = in_val |> add("", "", prem)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [Input { output_reference: own_ref, output: mk_vault_output(datum, in_val) }],
      reference_inputs: [settings_ref_input(default_params())],
      outputs: [mk_vault_output(cont_datum, cont_val)],
      mint: from_asset(own_policy, opt, lots),
      validity_range: before_only(quote_deadline),
    }
  (tx, datum, own_ref)
}

test buy_partial_ok() {
  let (tx, datum, own_ref) = valid_buy_tx(25)
  run_mint(Issue, tx) && run_spend(datum, Buy { lots: 25, cont_ix: 0 }, own_ref, tx)
}

test buy_full_clears_quote_deadline_ok() {
  let (tx, datum, own_ref) = valid_buy_tx(100)
  run_mint(Issue, tx) && run_spend(datum, Buy { lots: 100, cont_ix: 0 }, own_ref, tx)
}

test attack_i15_buy_after_quote_deadline_while_series_live_rejected() fail {
  let (tx0, datum, own_ref) = valid_buy_tx(10)
  let tx = Transaction { ..tx0, validity_range: before_only(quote_deadline + 1000) }
  run_spend(datum, Buy { lots: 10, cont_ix: 0 }, own_ref, tx)
}

test attack_i14_buy_short_premium_by_1_rejected() fail {
  let (tx0, datum, own_ref) = valid_buy_tx(10)
  expect [cont] = tx0.outputs
  let bad_cont = Output { ..cont, value: cont.value |> add("", "", -1) }
  let tx = Transaction { ..tx0, outputs: [bad_cont] }
  run_spend(datum, Buy { lots: 10, cont_ix: 0 }, own_ref, tx)
}

test attack_i2_issue_without_vault_input_rejected() fail {
  let datum = base_call_datum(0, 100)
  let opt = option_token_name(series_hash(datum.terms))
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(mk_ref(1))],
      mint: from_asset(own_policy, opt, 10),
    }
  run_mint(Issue, tx)
}

test attack_i2_buy_mints_extra_option_rejected() fail {
  let (tx0, datum, own_ref) = valid_buy_tx(10)
  let opt = option_token_name(series_hash(datum.terms))
  let tx = Transaction { ..tx0, mint: from_asset(own_policy, opt, 11) }
  run_spend(datum, Buy { lots: 10, cont_ix: 0 }, own_ref, tx)
}

test attack_i12_buy_blocked_when_paused() fail {
  let (tx0, datum, own_ref) = valid_buy_tx(10)
  let paused = SeloParams { ..default_params(), paused: True }
  let tx = Transaction { ..tx0, reference_inputs: [settings_ref_input(paused)] }
  run_spend(datum, Buy { lots: 10, cont_ix: 0 }, own_ref, tx)
}

test attack_i8_buy_cannot_change_stake_credential() fail {
  let (tx0, datum, own_ref) = valid_buy_tx(10)
  expect [cont] = tx0.outputs
  let stolen_addr =
    Address {
      payment_credential: Script(own_policy),
      stake_credential: Some(Inline(VerificationKey(stranger_pkh))),
    }
  let tx = Transaction { ..tx0, outputs: [Output { ..cont, address: stolen_addr }] }
  run_spend(datum, Buy { lots: 10, cont_ix: 0 }, own_ref, tx)
}

// =============================================================================
// 4. EXERCISE TESTS (I1, I3, I4, I5, I12, I13) — NO SETTINGS NEEDED
// =============================================================================

fn valid_exercise_call_tx(
  open: Int,
  offered: Int,
  lots: Int,
) -> (Transaction, VaultDatum, OutputReference) {
  let datum = base_call_datum(open, offered)
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let opt = option_token_name(sh)
  let own_ref = mk_ref(20)
  let in_val =
    from_lovelace(( open + offered ) * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let strike_in =
    strike_due(
      lots,
      datum.terms.lot,
      datum.terms.strike_num,
      datum.terms.strike_den,
    )
  let cont_datum = VaultDatum { ..datum, open: open - lots }
  let cont_val =
    in_val
      |> add("", "", -( lots * datum.terms.lot ))
      |> add(tusdm_policy, "tUSDM", strike_in)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [Input { output_reference: own_ref, output: mk_vault_output(datum, in_val) }],
      // Deliberately NO reference_inputs: exits must be governance-independent (I12).
      reference_inputs: [],
      outputs: [mk_vault_output(cont_datum, cont_val)],
      mint: from_asset(own_policy, opt, -lots),
      validity_range: before_only(expiry_ts),
    }
  (tx, datum, own_ref)
}

test exercise_call_partial_no_settings_ok() {
  let (tx, datum, own_ref) = valid_exercise_call_tx(30, 70, 10)
  run_mint(Burn, tx) && run_spend(datum, Exercise { lots: 10, cont_ix: 0 }, own_ref, tx)
}

test exercise_call_to_zero_open_zero_offered_ok() {
  let (tx, datum, own_ref) = valid_exercise_call_tx(30, 0, 30)
  run_mint(Burn, tx) && run_spend(datum, Exercise { lots: 30, cont_ix: 0 }, own_ref, tx)
}

test exercise_put_ada_strike_preserves_deposit_ok() {
  let terms = put_terms()
  let sh = series_hash(terms)
  let beacon = beacon_token_name(sh)
  let opt = option_token_name(sh)
  let seed = mk_ref(0)
  let datum =
    VaultDatum {
      terms,
      writer: VerificationKey(writer_pkh),
      vault_id: token_name_from_ref(seed),
      open: 20,
      offered: 30,
      premium_asset: tusdm,
      premium_num: 10_000,
      premium_den: 1,
      offer_until: quote_deadline,
      deposit: 2_000_000,
    }
  let own_ref = mk_ref(21)
  let in_val =
    from_lovelace(datum.deposit)
      |> add(tusdm_policy, "tUSDM", 50 * terms.lot)
      |> add(own_policy, beacon, 1)
  let lots = 10
  let strike_in =
    strike_due(lots, terms.lot, terms.strike_num, terms.strike_den)
  let cont_datum = VaultDatum { ..datum, open: 10 }
  let cont_val =
    in_val
      |> add(tusdm_policy, "tUSDM", -( lots * terms.lot ))
      |> add("", "", strike_in)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [Input { output_reference: own_ref, output: mk_vault_output(datum, in_val) }],
      outputs: [mk_vault_output(cont_datum, cont_val)],
      mint: from_asset(own_policy, opt, -lots),
      validity_range: before_only(expiry_ts),
    }
  run_mint(Burn, tx) && run_spend(datum, Exercise { lots, cont_ix: 0 }, own_ref, tx)
}

test attack_i13_exercise_unsold_vault_rejected() fail {
  let datum = base_call_datum(0, 100)
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let opt = option_token_name(sh)
  let own_ref = mk_ref(22)
  let in_val =
    from_lovelace(100 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let cont_val =
    in_val
      |> add("", "", -1_000_000)
      |> add(tusdm_policy, "tUSDM", 200_000)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [Input { output_reference: own_ref, output: mk_vault_output(datum, in_val) }],
      outputs: [mk_vault_output(datum, cont_val)],
      mint: from_asset(own_policy, opt, -1),
      validity_range: before_only(expiry_ts),
    }
  run_spend(datum, Exercise { lots: 1, cont_ix: 0 }, own_ref, tx)
}

test attack_i13_exercise_exceeding_open_rejected() fail {
  let (tx, datum, own_ref) = valid_exercise_call_tx(10, 90, 10)
  run_spend(datum, Exercise { lots: 11, cont_ix: 0 }, own_ref, tx)
}

test attack_i4_exercise_short_strike_by_1_rejected() fail {
  let (tx0, datum, own_ref) = valid_exercise_call_tx(30, 70, 10)
  expect [cont] = tx0.outputs
  let bad_cont =
    Output { ..cont, value: cont.value |> add(tusdm_policy, "tUSDM", -1) }
  let tx = Transaction { ..tx0, outputs: [bad_cont] }
  run_spend(datum, Exercise { lots: 10, cont_ix: 0 }, own_ref, tx)
}

test attack_i5_exercise_after_expiry_rejected() fail {
  let (tx0, datum, own_ref) = valid_exercise_call_tx(30, 70, 10)
  let tx = Transaction { ..tx0, validity_range: before_only(expiry_ts + 1000) }
  run_spend(datum, Exercise { lots: 10, cont_ix: 0 }, own_ref, tx)
}

test attack_i3_two_vault_spends_in_one_tx_rejected() fail {
  let (tx0, datum, own_ref) = valid_exercise_call_tx(30, 70, 10)
  expect [first_in] = tx0.inputs
  let second_in = Input { ..first_in, output_reference: mk_ref(29) }
  let tx = Transaction { ..tx0, inputs: [first_in, second_in] }
  run_spend(datum, Exercise { lots: 10, cont_ix: 0 }, own_ref, tx)
}

// =============================================================================
// 5. CLOSE, COLLECT, AMEND, RECLAIM, VOLUNTARY BURN (I1, I2, I6, I7, I10, I12)
// =============================================================================

test close_ok_no_settings() {
  let datum = base_call_datum(20, 30)
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let opt = option_token_name(sh)
  let own_ref = mk_ref(30)
  let in_val =
    from_lovelace(50 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let cont_datum = VaultDatum { ..datum, open: 10 }
  let cont_val =
    from_lovelace(40 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [Input { output_reference: own_ref, output: mk_vault_output(datum, in_val) }],
      outputs: [mk_vault_output(cont_datum, cont_val)],
      mint: from_asset(own_policy, opt, -10),
      extra_signatories: [writer_pkh],
    }
  run_mint(Burn, tx) && run_spend(datum, Close { lots: 10, cont_ix: 0 }, own_ref, tx)
}

test collect_surplus_ok_no_settings() {
  let datum = base_call_datum(20, 30)
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let own_ref = mk_ref(31)
  let in_val =
    from_lovelace(50 * datum.terms.lot + datum.deposit + 5_000_000)
      |> add(tusdm_policy, "tUSDM", 4_000_000)
      |> add(own_policy, beacon, 1)
  let floor_val =
    from_lovelace(50 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [Input { output_reference: own_ref, output: mk_vault_output(datum, in_val) }],
      outputs: [mk_vault_output(datum, floor_val)],
      extra_signatories: [writer_pkh],
    }
  run_spend(datum, Collect { cont_ix: 0 }, own_ref, tx)
}

test attack_i2_mint_beside_collect_rejected() fail {
  let datum = base_call_datum(20, 30)
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let opt = option_token_name(sh)
  let own_ref = mk_ref(31)
  let floor_val =
    from_lovelace(50 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [Input { output_reference: own_ref, output: mk_vault_output(datum, floor_val) }],
      outputs: [mk_vault_output(datum, floor_val)],
      mint: from_asset(own_policy, opt, 5),
      extra_signatories: [writer_pkh],
    }
  run_spend(datum, Collect { cont_ix: 0 }, own_ref, tx)
}

test attack_i7_stranger_collect_rejected() fail {
  let datum = base_call_datum(20, 30)
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let own_ref = mk_ref(31)
  let floor_val =
    from_lovelace(50 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [Input { output_reference: own_ref, output: mk_vault_output(datum, floor_val) }],
      outputs: [mk_vault_output(datum, floor_val)],
      extra_signatories: [stranger_pkh],
    }
  run_spend(datum, Collect { cont_ix: 0 }, own_ref, tx)
}

test amend_reprice_and_reduce_offer_ok() {
  let datum = base_call_datum(20, 80)
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let own_ref = mk_ref(32)
  let in_val =
    from_lovelace(100 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let new_until = quote_deadline + 3_600_000
  let cont_datum =
    VaultDatum {
      ..datum,
      offered: 40,
      premium_num: 35_000,
      premium_den: 1,
      offer_until: new_until,
    }
  let cont_val =
    from_lovelace(60 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [Input { output_reference: own_ref, output: mk_vault_output(datum, in_val) }],
      outputs: [mk_vault_output(cont_datum, cont_val)],
      validity_range: window(t0, t1),
      extra_signatories: [writer_pkh],
    }
  run_spend(
    datum,
    Amend {
      offered: 40,
      premium_num: 35_000,
      premium_den: 1,
      offer_until: new_until,
      cont_ix: 0,
    },
    own_ref,
    tx,
  )
}

test amend_withdraw_all_unsold_after_expiry_ok() {
  let datum = base_call_datum(20, 80)
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let own_ref = mk_ref(33)
  let in_val =
    from_lovelace(100 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let cont_datum =
    VaultDatum {
      ..datum,
      offered: 0,
      premium_num: 0,
      premium_den: 1,
      offer_until: 0,
    }
  let cont_val =
    from_lovelace(20 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [Input { output_reference: own_ref, output: mk_vault_output(datum, in_val) }],
      outputs: [mk_vault_output(cont_datum, cont_val)],
      validity_range: after_only(expiry_ts + 10_000),
      extra_signatories: [writer_pkh],
    }
  run_spend(
    datum,
    Amend { offered: 0, premium_num: 0, premium_den: 1, offer_until: 0, cont_ix: 0 },
    own_ref,
    tx,
  )
}

test attack_i6_amend_cannot_increase_offered() fail {
  let datum = base_call_datum(20, 80)
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let own_ref = mk_ref(34)
  let in_val =
    from_lovelace(100 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let cont_datum = VaultDatum { ..datum, offered: 90 }
  let cont_val =
    from_lovelace(110 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [Input { output_reference: own_ref, output: mk_vault_output(datum, in_val) }],
      outputs: [mk_vault_output(cont_datum, cont_val)],
      validity_range: window(t0, t1),
      extra_signatories: [writer_pkh],
    }
  run_spend(
    datum,
    Amend {
      offered: 90,
      premium_num: 20_000,
      premium_den: 1,
      offer_until: quote_deadline,
      cont_ix: 0,
    },
    own_ref,
    tx,
  )
}

test reclaim_when_open_zero_before_expiry_ok() {
  let datum = base_call_datum(0, 100)
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let own_ref = mk_ref(40)
  let in_val =
    from_lovelace(100 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [Input { output_reference: own_ref, output: mk_vault_output(datum, in_val) }],
      mint: from_asset(own_policy, beacon, -1),
      validity_range: before_only(expiry_ts - 10_000),
      extra_signatories: [writer_pkh],
    }
  run_mint(Burn, tx) && run_spend(datum, Reclaim, own_ref, tx)
}

test reclaim_after_expiry_with_open_positive_ok() {
  let datum = base_call_datum(30, 0)
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let own_ref = mk_ref(41)
  let in_val =
    from_lovelace(30 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [Input { output_reference: own_ref, output: mk_vault_output(datum, in_val) }],
      mint: from_asset(own_policy, beacon, -1),
      validity_range: after_only(expiry_ts + 1000),
      extra_signatories: [writer_pkh],
    }
  run_mint(Burn, tx) && run_spend(datum, Reclaim, own_ref, tx)
}

test attack_i6_reclaim_at_exact_expiry_boundary_with_open_positive_rejected() fail {
  let datum = base_call_datum(30, 0)
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let own_ref = mk_ref(42)
  let in_val =
    from_lovelace(30 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [Input { output_reference: own_ref, output: mk_vault_output(datum, in_val) }],
      mint: from_asset(own_policy, beacon, -1),
      // Inclusive lower bound == expiry_ts must fail because Reclaim starts STRICTLY after expiry.
      validity_range: after_only(expiry_ts),
      extra_signatories: [writer_pkh],
    }
  run_spend(datum, Reclaim, own_ref, tx)
}

test attack_i10_reclaim_without_beacon_burn_rejected() fail {
  let datum = base_call_datum(0, 100)
  let sh = series_hash(datum.terms)
  let beacon = beacon_token_name(sh)
  let own_ref = mk_ref(43)
  let in_val =
    from_lovelace(100 * datum.terms.lot + datum.deposit)
      |> add(own_policy, beacon, 1)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [Input { output_reference: own_ref, output: mk_vault_output(datum, in_val) }],
      mint: zero,
      extra_signatories: [writer_pkh],
    }
  run_spend(datum, Reclaim, own_ref, tx)
}

test voluntary_option_burn_outside_vault_ok() {
  let opt = option_token_name(series_hash(call_terms()))
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(mk_ref(50))],
      mint: from_asset(own_policy, opt, -5),
    }
  run_mint(Burn, tx)
}

test attack_i10_voluntary_beacon_burn_outside_vault_rejected() fail {
  let beacon = beacon_token_name(series_hash(call_terms()))
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(mk_ref(51))],
      mint: from_asset(own_policy, beacon, -1),
    }
  run_mint(Burn, tx)
}
