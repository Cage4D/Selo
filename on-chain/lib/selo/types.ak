use cardano/address.{Address, Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference}

/// Immutable deployment cap for `SeloParams.max_duration` (365 days in ms).
pub const max_duration_cap_ms: Int = 31_536_000_000

/// Conservative numeric caps preventing absurd/malformed datum states.
pub const max_lots_cap: Int = 1_000_000_000_000

pub const max_lot_size_cap: Int = 1_000_000_000_000_000

pub const max_fraction_cap: Int = 1_000_000_000_000_000

/// Sentinel value for `fee_ix` when the calculated protocol fee is zero.
pub const no_fee_ix: Int = -1

pub type Asset {
  policy: PolicyId,
  name: AssetName,
}

/// The five canonical terms of an option series. Its blake2b-256 hash
/// (truncated to 28 bytes) names both the series beacon (`0x00 || hash`)
/// and the fungible option token (`0x01 || hash`).
pub type Terms {
  collateral: Asset,
  strike: Asset,
  /// Collateral base units per option token (> 0).
  lot: Int,
  /// Strike base units per collateral base unit (lowest terms, > 0).
  strike_num: Int,
  strike_den: Int,
  /// POSIX milliseconds, aligned to a whole second (slot boundary).
  expiry: Int,
}

pub type VaultDatum {
  terms: Terms,
  /// Key or script credential authorizing Close, Collect, Amend, Reclaim.
  writer: Credential,
  /// `token_name_from_ref(seed)` of the seed OutputReference spent at Write.
  vault_id: ByteArray,
  /// Issued and outstanding lots (sold or granted); only these are assignable.
  open: Int,
  /// Reserved unissued lots on offer; backed, never assignable.
  offered: Int,
  /// Must equal `terms.collateral` or `terms.strike`.
  premium_asset: Asset,
  /// Premium base units per lot, as a positive fraction (or 0/1 when offered == 0).
  premium_num: Int,
  premium_den: Int,
  /// POSIX ms sale quote deadline; 0 when `offered == 0`.
  offer_until: Int,
  /// Lovelace support deposit that remains locked until Reclaim.
  deposit: Int,
}

pub type VaultRedeemer {
  Buy { lots: Int, cont_ix: Int }
  Exercise { lots: Int, cont_ix: Int }
  Close { lots: Int, cont_ix: Int }
  Collect { cont_ix: Int }
  Amend {
    offered: Int,
    premium_num: Int,
    premium_den: Int,
    offer_until: Int,
    cont_ix: Int,
  }
  Reclaim
}

pub type MintRedeemer {
  Write { seed: OutputReference, vault_ix: Int, fee_ix: Int }
  WriteGrant {
    seed: OutputReference,
    vault_ix: Int,
    fee_ix: Int,
    grant_ix: Int,
    beneficiary: Credential,
    start_time: Int,
    end_time: Int,
    recovery_time: Int,
  }
  /// Positive mint of series options, valid only beside a single vault Buy spend.
  Issue
  /// Strictly negative mint (burn) of own-policy tokens.
  Burn
}

/// Stored as `current` in the ContractsLibrary typed Settings UTxO.
/// `settings_typed` admits only `Constr(0, [_])`, so all parameters live in
/// a single inner record.
pub type ProtocolSettings {
  params: SeloParams,
}

pub type SeloParams {
  paused: Bool,
  /// Basis points charged on initial collateral (>= 0; clamped to 100).
  fee_bps: Int,
  fee_address: Address,
  /// Minimum ms between creation upper bound and series expiry (> 0).
  min_duration: Int,
  /// Maximum ms between creation lower bound and series expiry (>= min_duration).
  max_duration: Int,
  /// Minimum lovelace deposit required per vault (>= 0).
  min_deposit: Int,
}
