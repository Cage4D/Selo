use aiken/collection/dict
use aiken/collection/list
use aiken/primitive/bytearray
use cardano/assets.{AssetName, Assets, PolicyId}
use selo/series.{ada_asset, gcd, is_valid_asset, option_prefix}
use selo/types.{
  Asset, Terms, VaultDatum, max_fraction_cap, max_lot_size_cap, max_lots_cap,
}

/// Quantity of `asset` (including ADA when policy and name are empty) in `val`.
pub fn qty_of(val: Assets, asset: Asset) -> Int {
  assets.quantity_of(val, asset.policy, asset.name)
}

/// True iff every non-zero asset entry in `val` belongs to `allowed`.
pub fn allowed_assets_only(val: Assets, allowed: List<Asset>) -> Bool {
  list.all(
    assets.flatten(val),
    fn(entry) {
      let (policy, name, qty) = entry
      qty == 0 || list.any(
        allowed,
        fn(a) { a.policy == policy && a.name == name },
      )
    },
  )
}

/// Combined collateral, ADA support deposit, and beacon floor check (W8, S1, S3, I1).
/// Sums overlapping components when collateral is ADA without double-counting.
pub fn vault_floor(
  val: Assets,
  collateral: Asset,
  beacon: Asset,
  total_lots: Int,
  lot: Int,
  deposit: Int,
) -> Bool {
  let has_beacon = qty_of(val, beacon) == 1
  if collateral == ada_asset {
    has_beacon && qty_of(val, ada_asset) >= total_lots * lot + deposit
  } else {
    and {
      has_beacon,
      qty_of(val, collateral) >= total_lots * lot,
      qty_of(val, ada_asset) >= deposit,
    }
  }
}

/// All minted/burned tokens under `own_policy` in ascending asset-name order.
pub fn own_policy_mint(mint: Assets, own_policy: PolicyId) -> Pairs<AssetName, Int> {
  mint
    |> assets.tokens(own_policy)
    |> dict.to_pairs()
}

/// Exact own-policy mint map check (S2, W7, M2).
pub fn expect_exact_mint(
  mint: Assets,
  own_policy: PolicyId,
  expected: Pairs<AssetName, Int>,
) -> Bool {
  own_policy_mint(mint, own_policy) == expected
}

/// True iff `own_policy` mints a non-empty set of strictly negative quantities.
pub fn is_only_negative_mint(mint: Assets, own_policy: PolicyId) -> Bool {
  let pairs = own_policy_mint(mint, own_policy)
  pairs != [] && list.all(pairs, fn(Pair(_, qty)) { qty < 0 })
}

/// True iff `own_policy` burns a non-empty set of `0x01`-prefixed 29-byte
/// option tokens only (used for voluntary burns outside vault spends).
pub fn is_only_negative_option_burn(mint: Assets, own_policy: PolicyId) -> Bool {
  let pairs = own_policy_mint(mint, own_policy)
  pairs != [] && list.all(
    pairs,
    fn(Pair(name, qty)) {
      qty < 0 && bytearray.length(name) == 29 && bytearray.take(name, 1) == option_prefix
    },
  )
}

/// True iff `val` holds ONLY ADA (> 0) and exact `qty` of `(policy, name)`.
pub fn is_exact_grant_value(
  val: Assets,
  policy: PolicyId,
  name: AssetName,
  qty: Int,
) -> Bool {
  let option_asset = Asset { policy, name }
  and {
    qty_of(val, ada_asset) > 0,
    qty_of(val, option_asset) == qty,
    allowed_assets_only(val, [ada_asset, option_asset]),
  }
}

/// Static validity of canonical series `Terms` (W5, S1, I9).
pub fn is_valid_terms(terms: Terms, own_policy: PolicyId) -> Bool {
  and {
    is_valid_asset(terms.collateral),
    is_valid_asset(terms.strike),
    terms.collateral != terms.strike,
    terms.collateral.policy != own_policy,
    terms.strike.policy != own_policy,
    terms.lot > 0,
    terms.lot <= max_lot_size_cap,
    terms.strike_num > 0,
    terms.strike_num <= max_fraction_cap,
    terms.strike_den > 0,
    terms.strike_den <= max_fraction_cap,
    gcd(terms.strike_num, terms.strike_den) == 1,
    terms.expiry > 0,
    terms.expiry % 1000 == 0,
  }
}

/// Static validity of `VaultDatum` fields (independent of live chain time).
/// Creation additionally enforces `open + offered > 0` and `deposit >= min_deposit`.
pub fn is_valid_static_datum(datum: VaultDatum, own_policy: PolicyId) -> Bool {
  let premium_ok =
    if datum.offered > 0 {
      and {
        datum.premium_num > 0,
        datum.premium_num <= max_fraction_cap,
        datum.offer_until > 0,
        datum.offer_until <= datum.terms.expiry,
        datum.offer_until % 1000 == 0,
      }
    } else {
      and {
        datum.premium_num >= 0,
        datum.premium_num <= max_fraction_cap,
        datum.offer_until == 0,
      }
    }

  and {
    is_valid_terms(datum.terms, own_policy),
    bytearray.length(datum.vault_id) == 32,
    datum.open >= 0,
    datum.offered >= 0,
    datum.open + datum.offered <= max_lots_cap,
    datum.premium_asset == datum.terms.collateral || datum.premium_asset == datum.terms.strike,
    datum.premium_den > 0,
    datum.premium_den <= max_fraction_cap,
    datum.deposit >= 0,
    premium_ok,
  }
}
