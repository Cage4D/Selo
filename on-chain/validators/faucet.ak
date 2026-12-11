use aiken/collection/dict
use aiken/collection/list
use cardano/assets.{AssetName, PolicyId, from_asset}
use cardano/transaction.{Transaction, placeholder}

/// Demo test-asset token names (6 decimals; valueless test tokens only).
pub const tusdm_name: AssetName = "tUSDM"

pub const tproj_name: AssetName = "tPROJ"

/// Maximum mint per token per transaction: 1,000 tokens at 6 decimals.
pub const max_faucet_mint: Int = 1_000_000_000

/// Open demo faucet minting policy for valueless Preprod/devnet test assets
/// (`tUSDM` and `tPROJ`). Allows minting up to 1,000 units per token per tx
/// to anyone, and arbitrary burns. Not part of the Selo settlement protocol.
validator faucet {
  mint(_rdmr: Data, own_policy: PolicyId, tx: Transaction) {
    let pairs =
      tx.mint
        |> assets.tokens(own_policy)
        |> dict.to_pairs()

    pairs != [] && list.all(
      pairs,
      fn(Pair(name, qty)) {
        let valid_name = name == tusdm_name || name == tproj_name
        valid_name && qty != 0 && qty <= max_faucet_mint
      },
    )
  }

  else(_) {
    fail
  }
}

const test_policy: PolicyId =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

test faucet_mint_tusdm_ok() {
  let tx =
    Transaction {
      ..placeholder,
      mint: from_asset(test_policy, tusdm_name, max_faucet_mint),
    }
  faucet.mint(Void, test_policy, tx)
}

test faucet_mint_tproj_ok() {
  let tx =
    Transaction {
      ..placeholder,
      mint: from_asset(test_policy, tproj_name, 500_000_000),
    }
  faucet.mint(Void, test_policy, tx)
}

test faucet_burn_any_amount_ok() {
  let tx =
    Transaction {
      ..placeholder,
      mint: from_asset(test_policy, tusdm_name, -5_000_000_000),
    }
  faucet.mint(Void, test_policy, tx)
}

test faucet_reject_over_cap() fail {
  let tx =
    Transaction {
      ..placeholder,
      mint: from_asset(test_policy, tusdm_name, max_faucet_mint + 1),
    }
  faucet.mint(Void, test_policy, tx)
}

test faucet_reject_unknown_token() fail {
  let tx =
    Transaction {
      ..placeholder,
      mint: from_asset(test_policy, "FAKE", 1_000_000),
    }
  faucet.mint(Void, test_policy, tx)
}
