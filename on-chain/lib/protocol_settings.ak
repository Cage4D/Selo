use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/settings/utils.{get_settings_datum}
use selo/types.{ProtocolSettings, SeloParams, max_duration_cap_ms}

/// Read the protocol-wide `SeloParams` from the reference input carrying the
/// ContractsLibrary typed Settings NFT. Fails if the reference input is
/// missing, carries unexpected tokens, lacks an inline datum, or does not
/// decode to `ProtocolSettings`.
pub fn read(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> SeloParams {
  let datum = get_settings_datum(tx, settings_policy, settings_token_name)
  expect settings: ProtocolSettings = datum.current
  settings.params
}

/// Rule W10: validate that Settings parameters are well-formed and within the
/// immutable deployment cap.
pub fn is_valid_params(params: SeloParams) -> Bool {
  and {
    params.fee_bps >= 0,
    params.min_deposit >= 0,
    params.min_duration > 0,
    params.max_duration >= params.min_duration,
    params.max_duration <= max_duration_cap_ms,
  }
}

/// Rules W3 + W10: read Settings, require valid parameters, and require the
/// protocol not to be paused. Used ONLY by Write, WriteGrant, and Buy.
pub fn require_live_params(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> SeloParams {
  let params = read(tx, settings_policy, settings_token_name)
  expect is_valid_params(params)
  expect !params.paused
  params
}
