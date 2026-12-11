use aiken/crypto.{ScriptHash}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use selo/types.{MintRedeemer, VaultDatum, VaultRedeemer}
use selo/vault as selo_vault

/// Applied multipurpose Plutus V3 vault validator.
///
/// One script hash serves as both the vault payment credential and the minting
/// policy for series beacons (`0x00 || series_hash`) and fungible option tokens
/// (`0x01 || series_hash`).
///
/// Parameters:
/// - `settings_policy`, `settings_token_name`: ContractsLibrary Settings NFT.
/// - `vesting_hash`: optional pinned ContractsLibrary `linear_vesting` script
///   hash; `None` disables `WriteGrant` completely.
/// - `max_offer_window_ms`: immutable upper bound on quote lifetime from tx `lo`.
/// - `min_grant_buffer_ms`: immutable minimum buffer between vesting `end_time`
///   and series `expiry`.
validator vault(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  vesting_hash: Option<ScriptHash>,
  max_offer_window_ms: Int,
  min_grant_buffer_ms: Int,
) {
  mint(rdmr: MintRedeemer, own_policy: PolicyId, tx: Transaction) {
    selo_vault.validate_mint(
      settings_policy,
      settings_token_name,
      vesting_hash,
      max_offer_window_ms,
      min_grant_buffer_ms,
      rdmr,
      own_policy,
      tx,
    )
  }

  spend(
    datum: Option<VaultDatum>,
    rdmr: VaultRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    selo_vault.validate_spend(
      settings_policy,
      settings_token_name,
      max_offer_window_ms,
      datum,
      rdmr,
      own_ref,
      tx,
    )
  }

  else(_) {
    fail
  }
}
