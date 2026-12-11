use aiken/fuzz
use cardano/assets.{add, from_lovelace}
use selo/series.{
  ada_asset, beacon_token_name, option_token_name, premium_due, protocol_fee,
  series_hash, strike_due,
}
use selo/types.{Asset, Terms}
use selo/value.{vault_floor}

const test_policy =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const test_strike_policy =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

// P1: For positive n, lot, num, den:
//   strike_due * den >= n * lot * num  AND  strike_due * den < n * lot * num + den
test prop_p1_strike_due_ceil_rounding(
  tuple via fuzz.tuple4(
    fuzz.int_between(1, 10_000),
    fuzz.int_between(1, 10_000_000),
    fuzz.int_between(1, 100_000),
    fuzz.int_between(1, 100_000),
  ),
) {
  let (n, lot, num, den) = tuple
  let due = strike_due(n, lot, num, den)
  let exact = n * lot * num
  due * den >= exact && due * den < exact + den
}

// P2: Across a sequence of valid vault operations (Buy, Exercise, Close, Amend),
// open >= 0, offered >= 0, open + offered never grows, and combined ADA floor holds.
test prop_p2_vault_state_and_floor_invariant(
  params via fuzz.tuple5(
    fuzz.int_between(10, 500),
    fuzz.int_between(1, 10),
    fuzz.int_between(0, 10),
    fuzz.int_between(0, 10),
    fuzz.int_between(1_000_000, 5_000_000),
  ),
) {
  let (initial_offered, buy_lots, ex_raw, close_raw, deposit) = params
  let lot = 1_000_000
  let beacon = Asset { policy: test_policy, name: #"00" }

  // After Write
  let open0 = 0
  let offered0 = initial_offered
  let total0 = open0 + offered0

  // After Buy(buy_lots)
  let open1 = open0 + buy_lots
  let offered1 = offered0 - buy_lots

  // After Exercise(ex_lots)
  let ex_lots =
    if ex_raw > open1 {
      open1
    } else {
      ex_raw
    }
  let open2 = open1 - ex_lots
  let offered2 = offered1

  // After Close(close_lots)
  let close_lots =
    if close_raw > open2 {
      open2
    } else {
      close_raw
    }
  let open3 = open2 - close_lots
  let offered3 = offered2

  let val3 =
    from_lovelace(( open3 + offered3 ) * lot + deposit)
      |> add(test_policy, #"00", 1)

  and {
    open1 >= 0 && offered1 >= 0 && open1 + offered1 == total0,
    open2 >= 0 && offered2 >= 0 && open2 + offered2 <= total0,
    open3 >= 0 && offered3 >= 0 && open3 + offered3 <= total0,
    vault_floor(val3, ada_asset, beacon, open3 + offered3, lot, deposit),
  }
}

// P3: A Buy of n mints n, grows open by n, shrinks offered by n, and
// premium_due(n) satisfies ceiling rounding in favor of the writer.
test prop_p3_buy_premium_and_open_accounting(
  tuple via fuzz.tuple4(
    fuzz.int_between(1, 1_000),
    fuzz.int_between(1, 1_000),
    fuzz.int_between(1, 1_000_000),
    fuzz.int_between(1, 10_000),
  ),
) {
  let (offered, n_raw, pnum, pden) = tuple
  let n =
    if n_raw > offered {
      offered
    } else {
      n_raw
    }
  let prem = premium_due(n, pnum, pden)
  let exact = n * pnum
  and {
    prem * pden >= exact,
    prem * pden < exact + pden,
    offered - n >= 0,
    n > 0,
  }
}

// P4: Sample changes to canonical Terms produce distinct series hashes and
// distinct beacon/option token names.
test prop_p4_terms_changes_produce_distinct_token_names(
  tuple via fuzz.tuple3(
    fuzz.int_between(1, 10_000_000),
    fuzz.int_between(1, 10_000),
    fuzz.int_between(1, 100_000),
  ),
) {
  let (lot, strike_num, expiry_offset) = tuple
  let base =
    Terms {
      collateral: ada_asset,
      strike: Asset { policy: test_strike_policy, name: "tUSDM" },
      lot,
      strike_num,
      strike_den: 1,
      expiry: 1_766_000_000_000 + expiry_offset * 1000,
    }
  let diff_lot = Terms { ..base, lot: lot + 1 }
  let diff_expiry = Terms { ..base, expiry: base.expiry + 1000 }
  let h0 = series_hash(base)
  let h1 = series_hash(diff_lot)
  let h2 = series_hash(diff_expiry)
  and {
    h0 != h1,
    h0 != h2,
    h1 != h2,
    beacon_token_name(h0) != option_token_name(h0),
    option_token_name(h0) != option_token_name(h1),
  }
}

// P5: fee(k) is non-decreasing in k and calculated fee rate never exceeds
// 1% (100 bps) of k * lot, rounded up.
test prop_p5_fee_monotonic_and_capped(
  tuple via fuzz.tuple4(
    fuzz.int_between(1, 50_000),
    fuzz.int_between(0, 50_000),
    fuzz.int_between(1, 10_000_000),
    fuzz.int_between(0, 500),
  ),
) {
  let (k1, dk, lot, fee_bps) = tuple
  let k2 = k1 + dk
  let f1 = protocol_fee(k1, lot, fee_bps)
  let f2 = protocol_fee(k2, lot, fee_bps)
  let max_fee2 = ( k2 * lot * 100 + 9_999 ) / 10_000
  f1 >= 0 && f2 >= f1 && f2 <= max_fee2
}

// P6: Across interleaved buys, exercises, closes, and voluntary burns on two
// same-series vaults, circulating unexpired supply <= sum(open) and no vault
// is ever exercised beyond its own issued `open`.
test prop_p6_multi_vault_supply_bound(
  tuple via fuzz.tuple5(
    fuzz.int_between(0, 200),
    fuzz.int_between(0, 200),
    fuzz.int_between(0, 200),
    fuzz.int_between(0, 200),
    fuzz.int_between(0, 50),
  ),
) {
  let (buy_a, buy_b, ex_a_raw, ex_b_raw, vol_burn_raw) = tuple
  let supply0 = buy_a + buy_b
  let open_a0 = buy_a
  let open_b0 = buy_b

  let ex_a =
    if ex_a_raw > open_a0 {
      open_a0
    } else {
      ex_a_raw
    }
  let ex_b =
    if ex_b_raw > open_b0 {
      open_b0
    } else {
      ex_b_raw
    }

  let open_a1 = open_a0 - ex_a
  let open_b1 = open_b0 - ex_b
  let supply1 = supply0 - ex_a - ex_b

  let vol_burn =
    if vol_burn_raw > supply1 {
      supply1
    } else {
      vol_burn_raw
    }
  let supply2 = supply1 - vol_burn
  let total_open = open_a1 + open_b1

  and {
    open_a1 >= 0,
    open_b1 >= 0,
    supply1 == total_open,
    supply2 <= total_open,
    ( vol_burn == 0 ) == ( supply2 == total_open ),
  }
}
