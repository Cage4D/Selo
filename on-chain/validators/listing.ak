use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use selo/listing.{ListingDatum, ListingRedeemer} as selo_listing
use selo/types.{Asset}

/// P1 Secondary Resale Listing validator (rules F1–F9 + Cancel).
///
/// Parameterized by the applied Selo `vault_policy` and the list of permitted
/// non-ADA quote assets (ADA is always permitted). Reads no protocol Settings;
/// verifies series expiry and live open backing against a vault reference input.
validator listing(vault_policy: PolicyId, allowed_quotes: List<Asset>) {
  spend(
    datum: Option<ListingDatum>,
    rdmr: ListingRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    selo_listing.validate_listing(
      vault_policy,
      allowed_quotes,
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
