use aiken/collection/list
use aiken/interval.{Finite, Interval}
use aiken/primitive/bytearray
use cardano/address.{Credential, Script}
use cardano/assets.{PolicyId}
use cardano/transaction.{
  InlineDatum, OutputReference, Transaction, find_input,
}
use contracts_library/authorization.{is_authorized}
use selo/series.{
  ada_asset, beacon_token_name, ceil_div, option_prefix, series_hash,
}
use selo/types.{Asset, VaultDatum, max_fraction_cap}
use selo/value.{allowed_assets_only, qty_of, vault_floor}

/// Secondary resale listing datum (P1, spec §18).
/// Held at the listing validator's enterprise address for one-query discovery.
pub type ListingDatum {
  owner: Credential,
  /// Authentic Selo option token (`vault_policy`, `0x01 || series_hash`).
  offer: Asset,
  /// Quote asset (`ADA` or an allowed deployment quote asset).
  ask: Asset,
  /// Ask base units per offered option token (rounded up for the seller).
  price_num: Int,
  price_den: Int,
  /// Set to `Some(own_ref)` on every Fill to prevent two identical listings
  /// sharing a single continuation output.
  prev: Option<OutputReference>,
}

pub type ListingRedeemer {
  Fill { qty: Int, cont_ix: Int, vault_ref_ix: Int }
  Cancel
}

/// Ask asset base units due for filling `qty` options, rounded up in favor of
/// the seller.
pub fn fill_pay(qty: Int, price_num: Int, price_den: Int) -> Int {
  ceil_div(qty * price_num, price_den)
}

/// Require a finite upper bound `hi <= deadline` and a non-inverted lower bound.
fn has_valid_upper_bound(range: Interval, deadline: Int) -> Bool {
  expect Finite(hi) = range.upper_bound.bound_type
  let lower_ok =
    when range.lower_bound.bound_type is {
      Finite(lo) -> lo <= hi
      _ -> True
    }
  lower_ok && hi <= deadline
}

/// Spend predicate for the P1 option-only resale listing validator (rules F1–F9
/// and Cancel). Reads no protocol Settings; authenticates live series expiry
/// against a referenced authentic Selo vault UTxO.
pub fn validate_listing(
  vault_policy: PolicyId,
  allowed_quotes: List<Asset>,
  opt_datum: Option<ListingDatum>,
  rdmr: ListingRedeemer,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  expect Some(own_input) = find_input(tx.inputs, own_ref)
  expect InlineDatum(_) = own_input.output.datum
  expect Some(datum) = opt_datum

  when rdmr is {
    Cancel -> is_authorized(datum.owner, tx.extra_signatories, tx.withdrawals)

    Fill { qty, cont_ix, vault_ref_ix } -> {
      // F8: positive bounded price fraction, distinct offer/ask, bounded qty.
      let in_offer = qty_of(own_input.output.value, datum.offer)
      expect datum.price_num > 0 && datum.price_num <= max_fraction_cap
      expect datum.price_den > 0 && datum.price_den <= max_fraction_cap
      expect datum.offer != datum.ask
      expect qty > 0 && qty <= in_offer

      // F1: positive fill quantity and positive payment.
      let pay = fill_pay(qty, datum.price_num, datum.price_den)
      expect pay > 0

      // F9: offered asset must be a canonical Selo option token (`0x01 || sh`);
      // ask must be ADA or an allowed non-Selo quote asset; reference input
      // must be an authentic live vault of that series with open > 0 and
      // unexpired validity upper bound.
      expect datum.offer.policy == vault_policy
      expect bytearray.length(datum.offer.name) == 29
      expect bytearray.take(datum.offer.name, 1) == option_prefix
      expect datum.ask.policy != vault_policy
      expect
        datum.ask == ada_asset || list.has(allowed_quotes, datum.ask)

      expect vault_ref_ix >= 0
      expect Some(v_ref) = list.at(tx.reference_inputs, vault_ref_ix)
      expect v_ref.output.address.payment_credential == Script(vault_policy)
      expect InlineDatum(raw_v) = v_ref.output.datum
      expect v_datum: VaultDatum = raw_v
      let sh = series_hash(v_datum.terms)
      expect sh == bytearray.drop(datum.offer.name, 1)
      let beacon_asset =
        Asset { policy: vault_policy, name: beacon_token_name(sh) }
      expect qty_of(v_ref.output.value, beacon_asset) == 1
      expect v_datum.open > 0
      expect
        vault_floor(
          v_ref.output.value,
          v_datum.terms.collateral,
          beacon_asset,
          v_datum.open + v_datum.offered,
          v_datum.terms.lot,
          v_datum.deposit,
        )
      expect has_valid_upper_bound(tx.validity_range, v_datum.terms.expiry)

      // F2 + F3: continuation at same address, inline datum with prev=Some(own_ref),
      // no reference script.
      expect cont_ix >= 0
      expect Some(cont_out) = list.at(tx.outputs, cont_ix)
      expect cont_out.address == own_input.output.address
      expect cont_out.reference_script == None
      expect InlineDatum(raw_cont) = cont_out.datum
      expect cont_datum: ListingDatum = raw_cont
      expect cont_datum == ListingDatum { ..datum, prev: Some(own_ref) }

      // F4 + F5 + F6 + F7: allowed assets only, offered conservation, exact ask
      // payment delta, and ADA support preservation when ask != ADA.
      and {
        allowed_assets_only(
          cont_out.value,
          [ada_asset, datum.offer, datum.ask],
        ),
        qty_of(cont_out.value, datum.offer) >= in_offer - qty,
        qty_of(cont_out.value, datum.ask) >= qty_of(
          own_input.output.value,
          datum.ask,
        ) + pay,
        datum.ask == ada_asset || qty_of(cont_out.value, ada_asset) >= qty_of(
          own_input.output.value,
          ada_asset,
        ),
      }
    }
  }
}
