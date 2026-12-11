use aiken/builtin
use aiken/crypto.{blake2b_256}
use aiken/math
use aiken/primitive/bytearray
use cardano/assets.{AssetName}
use cardano/transaction.{OutputReference}
use contracts_library/dao/utils.{token_name_from_ref}
use selo/types.{Asset, Terms}

pub const ada_asset: Asset = Asset { policy: #"", name: #"" }

pub const beacon_prefix: ByteArray = #"00"

pub const option_prefix: ByteArray = #"01"

/// First 28 bytes of `blake2b_256(serialise_data(terms))`.
pub fn series_hash(terms: Terms) -> ByteArray {
  bytearray.take(blake2b_256(builtin.serialise_data(terms)), 28)
}

/// 29-byte beacon token name: `0x00 || series_hash`.
pub fn beacon_token_name(hash: ByteArray) -> AssetName {
  bytearray.concat(beacon_prefix, hash)
}

/// 29-byte fungible option token name: `0x01 || series_hash`.
pub fn option_token_name(hash: ByteArray) -> AssetName {
  bytearray.concat(option_prefix, hash)
}

/// Ceiling division for nonnegative `num` and positive `den`.
pub fn ceil_div(num: Int, den: Int) -> Int {
  if num == 0 {
    0
  } else {
    ( num + den - 1 ) / den
  }
}

/// Strike asset base units due for exercising `lots` of a series, rounded up
/// in favor of the writer.
pub fn strike_due(lots: Int, lot: Int, strike_num: Int, strike_den: Int) -> Int {
  ceil_div(lots * lot * strike_num, strike_den)
}

/// Premium asset base units due for buying `lots`, rounded up in favor of the
/// writer.
pub fn premium_due(lots: Int, premium_num: Int, premium_den: Int) -> Int {
  ceil_div(lots * premium_num, premium_den)
}

/// Protocol creation fee in collateral base units. `fee_bps` is clamped at 100
/// bps (1%) and rounded up; zero rate yields zero fee.
pub fn protocol_fee(total_lots: Int, lot: Int, fee_bps: Int) -> Int {
  let clamped = math.min(fee_bps, 100)
  if clamped <= 0 {
    0
  } else {
    ceil_div(total_lots * lot * clamped, 10_000)
  }
}

/// Greatest common divisor for positive integers (used to enforce lowest terms).
pub fn gcd(a: Int, b: Int) -> Int {
  if b == 0 {
    a
  } else {
    gcd(b, a % b)
  }
}

pub fn is_valid_asset(asset: Asset) -> Bool {
  if asset.policy == #"" {
    asset.name == #""
  } else {
    bytearray.length(asset.policy) == 28 && bytearray.length(asset.name) <= 32
  }
}

// --- Cross-language parity fixtures (verified against @meshsdk/core + @contracts-library/meshjs) ---

test parity_token_name_from_ref() {
  let seed =
    OutputReference {
      transaction_id: #"0000000000000000000000000000000000000000000000000000000000000000",
      output_index: 0,
    }
  token_name_from_ref(seed) == #"a2e5e227858e84f1a8f9b0c1246e6cbc9336d707d43ba43d0e1cb7c51c45f4c9"
}

test parity_series_hash() {
  let terms =
    Terms {
      collateral: ada_asset,
      strike: Asset {
        policy: #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        name: #"745553444d",
      },
      lot: 1_000_000,
      strike_num: 1,
      strike_den: 5,
      expiry: 1_800_000_000_000,
    }
  series_hash(terms) == #"1b9e4ab8c2193a0c22cbc95e25e58071c1b5f63af0a33503a59c3b5d"
}
