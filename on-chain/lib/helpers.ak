//// Test fixtures for the `kin_pool` validator: keys, a mock Settings
//// reference input, pool inputs/outputs and transaction builders.

use aiken/collection/list
use aiken/interval
use cardano/address.{from_script, from_verification_key}
use cardano/assets.{add, from_asset, from_lovelace}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/settings/types as settings_types
use kin_pool/types.{Member, PoolConfig, PoolDatum, pool_token_name}
use protocol_settings.{ProtocolParams, ProtocolSettings}

pub const pool_policy =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

pub const test_settings_policy =
  #"11111111111111111111111111111111111111111111111111111111"

pub const test_settings_token_name = "settings"

pub const alice = #"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"

pub const bob = #"b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0"

pub const carol = #"c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0"

pub const dave = #"d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0"

pub const mallory = #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

pub const curator_key =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

pub const fee_key = #"fefefefefefefefefefefefefefefefefefefefefefefefefefefefe"

/// 1% protocol fee.
pub const default_fee_bps = 100

pub const day = 86_400_000

/// Premium 10 ADA, max payout 50 ADA, 60% quorum, 3-day vote, 7-day wait.
pub fn default_config() -> PoolConfig {
  PoolConfig {
    premium: 10_000_000,
    max_payout: 50_000_000,
    quorum_bps: 6_000,
    vote_window: 3 * day,
    waiting_period: 7 * day,
    curator: None,
  }
}

/// A pool with alice, bob, carol and dave, who all joined on day 0.
pub fn four_member_pool() -> PoolDatum {
  PoolDatum {
    config: default_config(),
    members: [
      Member { key: alice, joined_at: 0 },
      Member { key: bob, joined_at: 0 },
      Member { key: carol, joined_at: 0 },
      Member { key: dave, joined_at: 0 },
    ],
    claims: [],
    next_claim_id: 0,
  }
}

pub fn empty_pool(config: PoolConfig) -> PoolDatum {
  PoolDatum { config, members: [], claims: [], next_claim_id: 0 }
}

pub fn mock_output_reference(index: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"0000000000000000000000000000000000000000000000000000000000000000",
    output_index: index,
  }
}

/// The pool UTxO's output reference in every test transaction.
pub fn pool_ref() -> OutputReference {
  mock_output_reference(0)
}

/// The seed UTxO that parameterises the pool's one-shot policy.
pub fn seed_ref() -> OutputReference {
  mock_output_reference(7)
}

pub fn wallet_input(ref: OutputReference, key: ByteArray) -> Input {
  Input {
    output_reference: ref,
    output: Output {
      address: from_verification_key(key),
      value: from_lovelace(100_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

pub fn pool_output(datum: PoolDatum, lovelace: Int) -> Output {
  let data: Data = datum
  Output {
    address: from_script(pool_policy),
    value: from_lovelace(lovelace) |> add(pool_policy, pool_token_name, 1),
    datum: InlineDatum(data),
    reference_script: None,
  }
}

pub fn pool_input(datum: PoolDatum, lovelace: Int) -> Input {
  Input { output_reference: pool_ref(), output: pool_output(datum, lovelace) }
}

/// An output paying `lovelace` to `key`, tagged with the inline datum `tag`.
pub fn tagged_payment(key: ByteArray, lovelace: Int, tag: Data) -> Output {
  Output {
    address: from_verification_key(key),
    value: from_lovelace(lovelace),
    datum: InlineDatum(tag),
    reference_script: None,
  }
}

/// The Settings UTxO as a reference input.
pub fn mock_settings_input(pause_protocol: Bool, fee_bps: Int) -> Input {
  let current: Data = ProtocolSettings {
    params: ProtocolParams { pause_protocol, fee_bps, fee_key },
  }
  Input {
    output_reference: mock_output_reference(9),
    output: Output {
      address: from_script(test_settings_policy),
      value: from_lovelace(2_000_000)
        |> add(test_settings_policy, test_settings_token_name, 1),
      datum: InlineDatum(
        settings_types.SettingsDatum { current, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

/// A transaction that spends the pool (`before`, holding `lovelace_in`) and
/// recreates it (`after`, holding `lovelace_out`), signed by `signers`,
/// valid between `from` and `to`, with live settings and a 1% fee.
pub fn pool_tx(
  before: PoolDatum,
  lovelace_in: Int,
  after: PoolDatum,
  lovelace_out: Int,
  signers: List<ByteArray>,
  from: Int,
  to: Int,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [pool_input(before, lovelace_in)],
    outputs: [pool_output(after, lovelace_out)],
    reference_inputs: [mock_settings_input(False, default_fee_bps)],
    extra_signatories: signers,
    validity_range: interval.between(from, to),
  }
}

pub fn with_paused_settings(tx: Transaction) -> Transaction {
  Transaction {
    ..tx,
    reference_inputs: [mock_settings_input(True, default_fee_bps)],
  }
}

pub fn with_fee_bps(tx: Transaction, fee_bps: Int) -> Transaction {
  Transaction { ..tx, reference_inputs: [mock_settings_input(False, fee_bps)] }
}

pub fn without_settings(tx: Transaction) -> Transaction {
  Transaction { ..tx, reference_inputs: [] }
}

pub fn add_output(tx: Transaction, output: Output) -> Transaction {
  Transaction { ..tx, outputs: list.concat(tx.outputs, [output]) }
}

pub fn add_input(tx: Transaction, input: Input) -> Transaction {
  Transaction { ..tx, inputs: list.concat(tx.inputs, [input]) }
}

pub fn with_mint(
  tx: Transaction,
  asset_name: ByteArray,
  qty: Int,
) -> Transaction {
  Transaction { ..tx, mint: from_asset(pool_policy, asset_name, qty) }
}
