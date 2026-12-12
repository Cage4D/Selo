use aiken/fuzz
use aiken/interval
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{from_asset, from_lovelace, merge}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use selo/listing.{
  Cancel, Fill, ListingDatum, fill_pay, validate_listing,
}
use selo/series.{
  ada_asset, beacon_token_name, option_token_name, series_hash,
}
use selo/types.{Asset, Terms, VaultDatum}

const vault_policy =
  #"11111111111111111111111111111111111111111111111111111111"

const listing_script_hash =
  #"22222222222222222222222222222222222222222222222222222222"

const tusdm_policy =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const tusdm_asset = Asset { policy: tusdm_policy, name: "tUSDM" }

const owner_pkh = #"33333333333333333333333333333333333333333333333333333333"

const stranger_pkh =
  #"44444444444444444444444444444444444444444444444444444444"

const vault_addr =
  Address { payment_credential: Script(vault_policy), stake_credential: None }

const listing_addr =
  Address {
    payment_credential: Script(listing_script_hash),
    stake_credential: None,
  }

const expiry_ms = 1_800_000_000_000

const own_ref =
  OutputReference {
    transaction_id: #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    output_index: 0,
  }

const vault_ref =
  OutputReference {
    transaction_id: #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    output_index: 0,
  }

fn sample_terms() -> Terms {
  Terms {
    collateral: ada_asset,
    strike: tusdm_asset,
    lot: 1_000_000,
    strike_num: 1,
    strike_den: 5,
    expiry: expiry_ms,
  }
}

fn sample_option_asset() -> Asset {
  Asset {
    policy: vault_policy,
    name: option_token_name(series_hash(sample_terms())),
  }
}

fn sample_vault_ref_input(open: Int) -> Input {
  let terms = sample_terms()
  let sh = series_hash(terms)
  let beacon = beacon_token_name(sh)
  let datum =
    VaultDatum {
      terms,
      writer: VerificationKey(owner_pkh),
      vault_id: #"9999999999999999999999999999999999999999999999999999999999999999",
      open,
      offered: 0,
      premium_asset: ada_asset,
      premium_num: 0,
      premium_den: 1,
      offer_until: 0,
      deposit: 2_500_000,
    }
  let val =
    from_lovelace(open * 1_000_000 + 2_500_000)
      |> merge(from_asset(vault_policy, beacon, 1))
  Input {
    output_reference: vault_ref,
    output: Output {
      address: vault_addr,
      value: val,
      datum: InlineDatum(datum),
      reference_script: None,
    },
  }
}

fn sample_listing_datum(ask: Asset, price_num: Int, price_den: Int) -> ListingDatum {
  ListingDatum {
    owner: VerificationKey(owner_pkh),
    offer: sample_option_asset(),
    ask,
    price_num,
    price_den,
    prev: None,
  }
}

fn valid_fill_tx(
  datum: ListingDatum,
  in_qty: Int,
  fill_qty: Int,
  ask_paid: Int,
  ada_out: Int,
  vault_in: Input,
  upper_bound: Int,
) -> Transaction {
  let opt = datum.offer
  let in_val =
    from_lovelace(2_000_000)
      |> merge(from_asset(opt.policy, opt.name, in_qty))
  let cont_base =
    if datum.ask == ada_asset {
      from_lovelace(ada_out)
    } else {
      from_lovelace(ada_out)
        |> merge(from_asset(datum.ask.policy, datum.ask.name, ask_paid))
    }
  let cont_val =
    if in_qty > fill_qty {
      merge(cont_base, from_asset(opt.policy, opt.name, in_qty - fill_qty))
    } else {
      cont_base
    }
  let cont_datum = ListingDatum { ..datum, prev: Some(own_ref) }
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: own_ref,
        output: Output {
          address: listing_addr,
          value: in_val,
          datum: InlineDatum(datum),
          reference_script: None,
        },
      },
    ],
    reference_inputs: [vault_in],
    outputs: [
      Output {
        address: listing_addr,
        value: cont_val,
        datum: InlineDatum(cont_datum),
        reference_script: None,
      },
    ],
    validity_range: interval.entirely_before(upper_bound),
  }
}

// --- Positive tests ---

test fill_listing_for_ada_ok() {
  let datum = sample_listing_datum(ada_asset, 25_000, 1)
  let pay = fill_pay(4, 25_000, 1)
  let tx =
    valid_fill_tx(
      datum,
      10,
      4,
      pay,
      2_000_000 + pay,
      sample_vault_ref_input(20),
      expiry_ms,
    )
  validate_listing(
    vault_policy,
    [tusdm_asset],
    Some(datum),
    Fill { qty: 4, cont_ix: 0, vault_ref_ix: 0 },
    own_ref,
    tx,
  )
}

test fill_listing_for_tusdm_fractional_ceil_ok() {
  let datum = sample_listing_datum(tusdm_asset, 10, 3)
  // ceil(5 * 10 / 3) = 17
  let pay = fill_pay(5, 10, 3)
  expect pay == 17
  let tx =
    valid_fill_tx(
      datum,
      10,
      5,
      pay,
      2_000_000,
      sample_vault_ref_input(20),
      expiry_ms - 1_000,
    )
  validate_listing(
    vault_policy,
    [tusdm_asset],
    Some(datum),
    Fill { qty: 5, cont_ix: 0, vault_ref_ix: 0 },
    own_ref,
    tx,
  )
}

test cancel_listing_by_owner_ok() {
  let datum = sample_listing_datum(ada_asset, 25_000, 1)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: own_ref,
          output: Output {
            address: listing_addr,
            value: from_lovelace(2_000_000),
            datum: InlineDatum(datum),
            reference_script: None,
          },
        },
      ],
      extra_signatories: [owner_pkh],
    }
  validate_listing(
    vault_policy,
    [tusdm_asset],
    Some(datum),
    Cancel,
    own_ref,
    tx,
  )
}

// --- Attack-first negative tests (F1–F9 & Cancel) ---

test attack_f1_zero_qty_rejected() fail {
  let datum = sample_listing_datum(ada_asset, 25_000, 1)
  let tx =
    valid_fill_tx(
      datum,
      10,
      0,
      0,
      2_000_000,
      sample_vault_ref_input(20),
      expiry_ms,
    )
  validate_listing(
    vault_policy,
    [tusdm_asset],
    Some(datum),
    Fill { qty: 0, cont_ix: 0, vault_ref_ix: 0 },
    own_ref,
    tx,
  )
}

test attack_f2_redirect_proceeds_rejected() fail {
  let datum = sample_listing_datum(ada_asset, 25_000, 1)
  let pay = fill_pay(4, 25_000, 1)
  let base =
    valid_fill_tx(
      datum,
      10,
      4,
      pay,
      2_000_000 + pay,
      sample_vault_ref_input(20),
      expiry_ms,
    )
  expect [cont] = base.outputs
  let hijacked =
    Output {
      ..cont,
      address: Address {
        payment_credential: VerificationKey(stranger_pkh),
        stake_credential: None,
      },
    }
  let tx = Transaction { ..base, outputs: [hijacked] }
  validate_listing(
    vault_policy,
    [tusdm_asset],
    Some(datum),
    Fill { qty: 4, cont_ix: 0, vault_ref_ix: 0 },
    own_ref,
    tx,
  )
}

test attack_f3_missing_prev_outref_rejected() fail {
  let datum = sample_listing_datum(ada_asset, 25_000, 1)
  let pay = fill_pay(4, 25_000, 1)
  let base =
    valid_fill_tx(
      datum,
      10,
      4,
      pay,
      2_000_000 + pay,
      sample_vault_ref_input(20),
      expiry_ms,
    )
  expect [cont] = base.outputs
  let bad_cont = Output { ..cont, datum: InlineDatum(datum) }
  let tx = Transaction { ..base, outputs: [bad_cont] }
  validate_listing(
    vault_policy,
    [tusdm_asset],
    Some(datum),
    Fill { qty: 4, cont_ix: 0, vault_ref_ix: 0 },
    own_ref,
    tx,
  )
}

test attack_f4_junk_token_dust_rejected() fail {
  let datum = sample_listing_datum(ada_asset, 25_000, 1)
  let pay = fill_pay(4, 25_000, 1)
  let base =
    valid_fill_tx(
      datum,
      10,
      4,
      pay,
      2_000_000 + pay,
      sample_vault_ref_input(20),
      expiry_ms,
    )
  expect [cont] = base.outputs
  let dust =
    Output {
      ..cont,
      value: merge(cont.value, from_asset(#"ffffffffffffffffffffffffffffffffffffffffffffffffffffffff", "JUNK", 1)),
    }
  let tx = Transaction { ..base, outputs: [dust] }
  validate_listing(
    vault_policy,
    [tusdm_asset],
    Some(datum),
    Fill { qty: 4, cont_ix: 0, vault_ref_ix: 0 },
    own_ref,
    tx,
  )
}

test attack_f5_take_extra_option_rejected() fail {
  let datum = sample_listing_datum(ada_asset, 25_000, 1)
  let pay = fill_pay(4, 25_000, 1)
  // Fill claims qty=4, but leaves only 5 options (took 5 instead of 4!)
  let tx =
    valid_fill_tx(
      datum,
      10,
      5,
      pay,
      2_000_000 + pay,
      sample_vault_ref_input(20),
      expiry_ms,
    )
  validate_listing(
    vault_policy,
    [tusdm_asset],
    Some(datum),
    Fill { qty: 4, cont_ix: 0, vault_ref_ix: 0 },
    own_ref,
    tx,
  )
}

test attack_f6_underpay_ask_by_1_rejected() fail {
  let datum = sample_listing_datum(tusdm_asset, 10, 3)
  let pay = fill_pay(5, 10, 3)
  let tx =
    valid_fill_tx(
      datum,
      10,
      5,
      pay - 1,
      2_000_000,
      sample_vault_ref_input(20),
      expiry_ms,
    )
  validate_listing(
    vault_policy,
    [tusdm_asset],
    Some(datum),
    Fill { qty: 5, cont_ix: 0, vault_ref_ix: 0 },
    own_ref,
    tx,
  )
}

test attack_f7_drain_ada_deposit_on_tusdm_fill_rejected() fail {
  let datum = sample_listing_datum(tusdm_asset, 10, 1)
  let pay = fill_pay(5, 10, 1)
  let tx =
    valid_fill_tx(
      datum,
      10,
      5,
      pay,
      1_999_999,
      sample_vault_ref_input(20),
      expiry_ms,
    )
  validate_listing(
    vault_policy,
    [tusdm_asset],
    Some(datum),
    Fill { qty: 5, cont_ix: 0, vault_ref_ix: 0 },
    own_ref,
    tx,
  )
}

test attack_f8_oversized_fill_rejected() fail {
  let datum = sample_listing_datum(ada_asset, 25_000, 1)
  let pay = fill_pay(11, 25_000, 1)
  let tx =
    valid_fill_tx(
      datum,
      10,
      10,
      pay,
      2_000_000 + pay,
      sample_vault_ref_input(20),
      expiry_ms,
    )
  validate_listing(
    vault_policy,
    [tusdm_asset],
    Some(datum),
    Fill { qty: 11, cont_ix: 0, vault_ref_ix: 0 },
    own_ref,
    tx,
  )
}

test attack_f9_expired_series_rejected() fail {
  let datum = sample_listing_datum(ada_asset, 25_000, 1)
  let pay = fill_pay(4, 25_000, 1)
  let tx =
    valid_fill_tx(
      datum,
      10,
      4,
      pay,
      2_000_000 + pay,
      sample_vault_ref_input(20),
      expiry_ms + 1_000,
    )
  validate_listing(
    vault_policy,
    [tusdm_asset],
    Some(datum),
    Fill { qty: 4, cont_ix: 0, vault_ref_ix: 0 },
    own_ref,
    tx,
  )
}

test attack_f9_unsold_vault_open_zero_rejected() fail {
  let datum = sample_listing_datum(ada_asset, 25_000, 1)
  let pay = fill_pay(4, 25_000, 1)
  let tx =
    valid_fill_tx(
      datum,
      10,
      4,
      pay,
      2_000_000 + pay,
      sample_vault_ref_input(0),
      expiry_ms,
    )
  validate_listing(
    vault_policy,
    [tusdm_asset],
    Some(datum),
    Fill { qty: 4, cont_ix: 0, vault_ref_ix: 0 },
    own_ref,
    tx,
  )
}

test attack_f9_forged_option_policy_rejected() fail {
  let fake_opt =
    Asset {
      policy: tusdm_policy,
      name: option_token_name(series_hash(sample_terms())),
    }
  let datum =
    ListingDatum {
      ..sample_listing_datum(ada_asset, 25_000, 1),
      offer: fake_opt,
    }
  let pay = fill_pay(4, 25_000, 1)
  let tx =
    valid_fill_tx(
      datum,
      10,
      4,
      pay,
      2_000_000 + pay,
      sample_vault_ref_input(20),
      expiry_ms,
    )
  validate_listing(
    vault_policy,
    [tusdm_asset],
    Some(datum),
    Fill { qty: 4, cont_ix: 0, vault_ref_ix: 0 },
    own_ref,
    tx,
  )
}

test attack_f9_unlisted_quote_asset_rejected() fail {
  let random_quote =
    Asset {
      policy: #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      name: "FAKE",
    }
  let datum = sample_listing_datum(random_quote, 10, 1)
  let pay = fill_pay(4, 10, 1)
  let tx =
    valid_fill_tx(
      datum,
      10,
      4,
      pay,
      2_000_000,
      sample_vault_ref_input(20),
      expiry_ms,
    )
  validate_listing(
    vault_policy,
    [tusdm_asset],
    Some(datum),
    Fill { qty: 4, cont_ix: 0, vault_ref_ix: 0 },
    own_ref,
    tx,
  )
}

test attack_cancel_stranger_rejected() fail {
  let datum = sample_listing_datum(ada_asset, 25_000, 1)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: own_ref,
          output: Output {
            address: listing_addr,
            value: from_lovelace(2_000_000),
            datum: InlineDatum(datum),
            reference_script: None,
          },
        },
      ],
      extra_signatories: [stranger_pkh],
    }
  validate_listing(
    vault_policy,
    [tusdm_asset],
    Some(datum),
    Cancel,
    own_ref,
    tx,
  )
}

test attack_datum_hash_rejected() fail {
  let datum = sample_listing_datum(ada_asset, 25_000, 1)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: own_ref,
          output: Output {
            address: listing_addr,
            value: from_lovelace(2_000_000),
            datum: NoDatum,
            reference_script: None,
          },
        },
      ],
      extra_signatories: [owner_pkh],
    }
  validate_listing(
    vault_policy,
    [tusdm_asset],
    Some(datum),
    Cancel,
    own_ref,
    tx,
  )
}

// --- Property P7: listing fill conservation across arbitrary fills ---

test prop_p7_listing_fill_conservation(
  params via fuzz.tuple4(
    fuzz.int_between(1, 500),
    fuzz.int_between(1, 100),
    fuzz.int_between(1, 100_000),
    fuzz.int_between(1, 1_000),
  ),
) {
  let (extra, qty, p_num, p_den) = params
  let in_qty = qty + extra
  let pay = fill_pay(qty, p_num, p_den)
  let datum = sample_listing_datum(tusdm_asset, p_num, p_den)
  let tx =
    valid_fill_tx(
      datum,
      in_qty,
      qty,
      pay,
      2_000_000,
      sample_vault_ref_input(500),
      expiry_ms,
    )
  let ok =
    validate_listing(
      vault_policy,
      [tusdm_asset],
      Some(datum),
      Fill { qty, cont_ix: 0, vault_ref_ix: 0 },
      own_ref,
      tx,
    )
  let offered_out = in_qty - qty
  and {
    ok,
    offered_out + qty >= in_qty,
    pay * p_den >= qty * p_num,
    pay * p_den < qty * p_num + p_den,
  }
}
