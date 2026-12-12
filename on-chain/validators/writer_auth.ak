use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Credential}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use selo/writer_auth as selo_writer_auth

/// P1 Script-Credential Writer Authorizer (withdraw-0 convention).
///
/// Demonstrates ContractsLibrary pluggable `Authorization` with a real
/// M-of-N multisig withdraw-0 script as `VaultDatum.writer` (or
/// `ListingDatum.owner`), using `contracts_library/withdraw_zero.accept_registration`
/// for Conway stake-credential registration.
validator writer_auth(signers: List<VerificationKeyHash>, threshold: Int) {
  withdraw(_rdmr: Data, _account: Credential, tx: Transaction) {
    selo_writer_auth.validate_multisig_withdraw(signers, threshold, tx)
  }

  publish(_rdmr: Data, certificate: Certificate, _tx: Transaction) {
    selo_writer_auth.validate_multisig_publish(certificate)
  }

  else(_) {
    fail
  }
}
