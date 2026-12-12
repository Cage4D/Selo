use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction, placeholder}
use contracts_library/withdraw_zero.{accept_registration}

/// Approve a withdraw-0 authorization when at least `threshold` distinct keys
/// from `signers` signed the transaction (`threshold > 0`).
pub fn validate_multisig_withdraw(
  signers: List<VerificationKeyHash>,
  threshold: Int,
  tx: Transaction,
) -> Bool {
  expect threshold > 0
  let count =
    list.foldl(
      list.unique(signers),
      0,
      fn(pkh, acc) {
        if list.has(tx.extra_signatories, pkh) {
          acc + 1
        } else {
          acc
        }
      },
    )
  count >= threshold
}

/// Publish handler delegating directly to ContractsLibrary's `accept_registration`
/// so the withdraw-0 stake credential can be registered once and never
/// deregistered.
pub fn validate_multisig_publish(certificate: Certificate) -> Bool {
  accept_registration(certificate)
}

const k1: VerificationKeyHash =
  #"11111111111111111111111111111111111111111111111111111111"

const k2: VerificationKeyHash =
  #"22222222222222222222222222222222222222222222222222222222"

const k3: VerificationKeyHash =
  #"33333333333333333333333333333333333333333333333333333333"

test writer_auth_2_of_3_ok() {
  let tx = Transaction { ..placeholder, extra_signatories: [k1, k3] }
  validate_multisig_withdraw([k1, k2, k3], 2, tx)
}

test writer_auth_1_of_2_insufficient_rejected() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [k1] }
  validate_multisig_withdraw([k1, k2], 2, tx)
}

test writer_auth_duplicate_signer_config_cannot_double_count() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [k1] }
  validate_multisig_withdraw([k1, k1], 2, tx)
}
