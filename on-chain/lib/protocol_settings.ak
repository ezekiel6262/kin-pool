use aiken/crypto.{VerificationKeyHash}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/settings/utils.{get_settings_datum}

// Kin Pool's protocol-wide settings live in a contracts-library Settings UTxO,
// read here as a reference input. The Settings validator itself is not
// compiled here and is not in blueprint/plutus.json: it ships precompiled in
// the `@contracts-library/meshjs` npm package, which the off-chain component
// uses to launch and update it (propose, wait the apply delay, apply). Changes
// to the fee or the pause flag are therefore time-locked and visible on chain
// before they take effect.
//
// Every pool is bound to one Settings instance through the `kin_pool`
// validator's parameters.

/// The value held in the Settings datum's `current` field. The library's
/// `settings_typed` validator only accepts a single-field record
/// (`Constr(0, [_])`), so the protocol parameters are wrapped in `params`.
pub type ProtocolSettings {
  params: ProtocolParams,
}

pub type ProtocolParams {
  /// Emergency stop: while True, no one can join, file a claim or be paid.
  /// Voting and expiring claims keep working.
  pause_protocol: Bool,
  /// Protocol fee charged on each join, in basis points of the premium.
  fee_bps: Int,
  /// Payment key that receives the protocol fee.
  fee_key: VerificationKeyHash,
}

/// Read the settings from the transaction's reference input that holds the
/// settings NFT. Fails if that reference input is missing or malformed.
/// `settings_policy` and `settings_token_name` must come from validator
/// parameters, never from a datum or redeemer.
pub fn read(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> ProtocolParams {
  let datum = get_settings_datum(tx, settings_policy, settings_token_name)
  expect ProtocolSettings { params }: ProtocolSettings = datum.current
  expect params.fee_bps >= 0 && params.fee_bps <= 10_000
  params
}
