use aiken/builtin
use aiken/collection/dict
use aiken/collection/list
use aiken/interval
use cardano/address.{Script}
use cardano/assets.{
  AssetName, PolicyId, add, from_asset, from_lovelace, lovelace_of, tokens,
  without_lovelace,
}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, find_input,
  placeholder,
}
use helpers.{
  add_input, add_output, alice, bob, carol, curator_key, dave, day,
  default_config, default_fee_bps, empty_pool, fee_key, four_member_pool,
  mallory, mock_settings_input, pool_input, pool_output, pool_policy, pool_ref,
  pool_tx, seed_ref, tagged_payment, test_settings_policy,
  test_settings_token_name, wallet_input, with_fee_bps, with_mint,
  with_paused_settings, without_settings,
}
use kin_pool/logic.{
  find_claim, find_member, has_open_claim, has_voted, is_approved,
  is_eligible_voter, is_valid_initial_datum, lower_bound, max_evidence_length,
  pays_tagged, protocol_fee, remove_claim, replace_claim, upper_bound,
}
use kin_pool/types.{
  Claim, CreatePool, Expire, FileClaim, Join, Member, MintAction, Payout,
  PayoutTag, PoolAction, PoolConfig, PoolDatum, Vote, pool_token_name,
}
use protocol_settings

// Kin Pool: a community insurance pool. Members pay a premium into a shared
// pool, file claims backed by evidence, and the other members vote. A claim
// that reaches quorum before its deadline is paid from the pool.
//
// One validator, two purposes:
//   • mint  — the one-shot policy of the pool's state token (KINPOOL). Its
//             policy id is the script hash, so it also names the pool.
//   • spend — the state machine guarding the pool UTxO.
// The pool is bound to a contracts-library Settings instance, read as a
// reference input, which holds the pause flag and the protocol fee.
//
// See ../../spec/kin-pool.md.

validator kin_pool(
  seed: OutputReference,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) {
  mint(_redeemer: MintAction, policy_id: PolicyId, tx: Transaction) {
    // CreatePool, the only mint action.
    let Transaction { inputs, outputs, mint, .. } = tx
    // One-shot: the seed UTxO can only be spent voted_once.
    expect list.any(inputs, fn(i) { i.output_reference == seed })
    // Exactly one state token, and nothing else under this policy.
    expect dict.to_pairs(tokens(mint, policy_id)) == [Pair(pool_token_name, 1)]
    // It goes to the pool's own script address with a valid empty pool.
    expect [pool_out] = list.filter(
      outputs,
      fn(o) { o.address.payment_credential == Script(policy_id) },
    )
    expect
      without_lovelace(pool_out.value) == from_asset(
        policy_id,
        pool_token_name,
        1,
      )
    expect pool_out.reference_script == None
    expect InlineDatum(raw) = pool_out.datum
    expect datum: PoolDatum = raw
    is_valid_initial_datum(datum)
  }

  spend(
    datum: Option<PoolDatum>,
    action: PoolAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(state) = datum
    let Transaction { inputs, outputs, mint, extra_signatories, .. } = tx
    expect Some(own_input) = find_input(inputs, own_ref)
    let own_address = own_input.output.address
    expect Script(policy_id) = own_address.payment_credential
    let state_token = from_asset(policy_id, pool_token_name, 1)

    // Only the genuine pool UTxO (holding the state token) can be spent, one
    // at a time, and nothing is minted or burned under the pool's policy.
    expect without_lovelace(own_input.output.value) == state_token
    expect [_] = list.filter(
      inputs,
      fn(i) { i.output.address.payment_credential == Script(policy_id) },
    )
    expect dict.is_empty(tokens(mint, policy_id))

    // The pool continues at the same address, with the state token and
    // nothing else, and no reference script.
    expect [pool_out] = list.filter(
      outputs,
      fn(o) { o.address.payment_credential == Script(policy_id) },
    )
    expect pool_out.address == own_address
    expect without_lovelace(pool_out.value) == state_token
    expect pool_out.reference_script == None
    expect InlineDatum(new_datum) = pool_out.datum

    let balance_in = lovelace_of(own_input.output.value)
    let balance_out = lovelace_of(pool_out.value)
    let signed_by = fn(key) { list.has(extra_signatories, key) }
    let PoolDatum { config, members, claims, next_claim_id } = state

    // The next datum must be exactly the one this action produces.
    let becomes = fn(expected: PoolDatum) {
      let expected_data: Data = expected
      new_datum == expected_data
    }

    let settings = fn() {
      protocol_settings.read(tx, settings_policy, settings_token_name)
    }

    when action is {
      Join { member } -> {
        let params = settings()
        let joined_at = upper_bound(tx)
        let fee = protocol_fee(config.premium, params.fee_bps)
        let fee_tag: Data = policy_id
        and {
          (!params.pause_protocol)?,
          (find_member(members, member) == None)?,
          signed_by(member)?,
          when config.curator is {
            Some(curator) -> signed_by(curator)
            None -> True
          },
          (balance_out == balance_in + config.premium)?,
          (fee == 0 || pays_tagged(outputs, params.fee_key, fee, fee_tag))?,
          becomes(
            PoolDatum {
              ..state,
              members: list.concat(members, [Member { key: member, joined_at }]),
            },
          ),
        }
      }

      FileClaim { claimant, amount, evidence } -> {
        let params = settings()
        expect Some(member) = find_member(members, claimant)
        let filed_at = lower_bound(tx)
        let claim = Claim {
          id: next_claim_id,
          claimant,
          amount,
          evidence,
          filed_at,
          deadline: filed_at + config.vote_window,
          approvals: [],
          rejections: [],
        }
        and {
          (!params.pause_protocol)?,
          signed_by(claimant)?,
          (filed_at >= member.joined_at + config.waiting_period)?,
          (amount > 0)?,
          (amount <= config.max_payout)?,
          (amount < balance_in)?,
          (!has_open_claim(claims, claimant))?,
          (builtin.length_of_bytearray(evidence) <= max_evidence_length)?,
          (balance_out == balance_in)?,
          becomes(
            PoolDatum {
              ..state,
              claims: list.concat(claims, [claim]),
              next_claim_id: next_claim_id + 1,
            },
          ),
        }
      }

      Vote { claim_id, voter, approve } -> {
        expect Some(claim) = find_claim(claims, claim_id)
        expect Some(member) = find_member(members, voter)
        let updated = if approve {
          Claim { ..claim, approvals: [voter, ..claim.approvals] }
        } else {
          Claim { ..claim, rejections: [voter, ..claim.rejections] }
        }
        and {
          signed_by(voter)?,
          is_eligible_voter(member, claim)?,
          (!has_voted(claim, voter))?,
          (upper_bound(tx) <= claim.deadline)?,
          (balance_out == balance_in)?,
          becomes(PoolDatum { ..state, claims: replace_claim(claims, updated) })?,
        }
      }

      Payout { claim_id } -> {
        let params = settings()
        expect Some(claim) = find_claim(claims, claim_id)
        let tag: Data = PayoutTag { pool: policy_id, claim_id }
        and {
          (!params.pause_protocol)?,
          is_approved(config, members, claim)?,
          (balance_out == balance_in - claim.amount)?,
          pays_tagged(outputs, claim.claimant, claim.amount, tag)?,
          becomes(PoolDatum { ..state, claims: remove_claim(claims, claim_id) })?,
        }
      }

      Expire { claim_id } -> {
        expect Some(claim) = find_claim(claims, claim_id)
        and {
          (lower_bound(tx) > claim.deadline)?,
          (!is_approved(config, members, claim))?,
          (balance_out == balance_in)?,
          becomes(PoolDatum { ..state, claims: remove_claim(claims, claim_id) })?,
        }
      }
    }
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------
// ------------------------------------------------------------------------------

fn run_spend(tx: Transaction, action: PoolAction) -> Bool {
  let datum = {
    expect Some(input) = find_input(tx.inputs, pool_ref())
    expect InlineDatum(raw) = input.output.datum
    expect d: PoolDatum = raw
    d
  }
  kin_pool.spend(
    seed_ref(),
    test_settings_policy,
    test_settings_token_name,
    Some(datum),
    action,
    pool_ref(),
    tx,
  )
}

fn run_mint(tx: Transaction) -> Bool {
  kin_pool.mint(
    seed_ref(),
    test_settings_policy,
    test_settings_token_name,
    CreatePool,
    pool_policy,
    tx,
  )
}

// ---- CreatePool ---------------------------------------------------------------

fn create_tx(datum: PoolDatum) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [wallet_input(seed_ref(), alice)],
    outputs: [pool_output(datum, 5_000_000)],
    mint: from_asset(pool_policy, pool_token_name, 1),
  }
}

test create_pool_succeeds() {
  run_mint(create_tx(empty_pool(default_config())))
}

test create_pool_fails_without_seed() fail {
  let tx = create_tx(empty_pool(default_config()))
  run_mint(Transaction { ..tx, inputs: [wallet_input(pool_ref(), alice)] })
}

test create_pool_fails_minting_two_tokens() fail {
  run_mint(
    create_tx(empty_pool(default_config())) |> with_mint(pool_token_name, 2),
  )
}

test create_pool_fails_minting_extra_asset() fail {
  let tx = create_tx(empty_pool(default_config()))
  run_mint(Transaction { ..tx, mint: tx.mint |> add(pool_policy, "EXTRA", 1) })
}

test create_pool_fails_with_prefilled_members() fail {
  run_mint(create_tx(four_member_pool()))
}

test create_pool_fails_with_zero_quorum() fail {
  run_mint(
    create_tx(empty_pool(PoolConfig { ..default_config(), quorum_bps: 0 })),
  )
}

test create_pool_fails_with_quorum_over_100_percent() fail {
  run_mint(
    create_tx(empty_pool(PoolConfig { ..default_config(), quorum_bps: 10_001 })),
  )
}

test create_pool_fails_with_zero_premium() fail {
  run_mint(create_tx(empty_pool(PoolConfig { ..default_config(), premium: 0 })))
}

// ---- Join ---------------------------------------------------------------------

const join_from = 1_000

const join_to = 2_000

fn joined(pool: PoolDatum, key: ByteArray, at: Int) -> PoolDatum {
  PoolDatum {
    ..pool,
    members: list.concat(pool.members, [Member { key, joined_at: at }]),
  }
}

/// Mallory joins the four-member pool holding 40 ADA, paying the 1% fee.
fn join_tx() -> Transaction {
  let before = four_member_pool()
  let fee_tag: Data = pool_policy
  pool_tx(
    before,
    40_000_000,
    joined(before, mallory, join_to),
    50_000_000,
    [mallory],
    join_from,
    join_to,
  )
    |> add_output(tagged_payment(fee_key, 1_000_000, fee_tag))
}

test join_succeeds() {
  run_spend(join_tx(), Join { member: mallory })
}

test join_fails_without_member_signature() fail {
  run_spend(
    Transaction { ..join_tx(), extra_signatories: [] },
    Join { member: mallory },
  )
}

test join_fails_when_already_member() fail {
  let before = four_member_pool()
  let fee_tag: Data = pool_policy
  let tx = pool_tx(
    before,
    40_000_000,
    joined(before, alice, join_to),
    50_000_000,
    [alice],
    join_from,
    join_to,
  )
    |> add_output(tagged_payment(fee_key, 1_000_000, fee_tag))
  run_spend(tx, Join { member: alice })
}

test join_fails_when_premium_short() fail {
  let tx = join_tx()
  expect [pool_out, fee_out] = tx.outputs
  let short = Output {
    ..pool_out,
    value: from_lovelace(49_000_000) |> add(pool_policy, pool_token_name, 1),
  }
  run_spend(
    Transaction { ..tx, outputs: [short, fee_out] },
    Join { member: mallory },
  )
}

test join_fails_without_protocol_fee() fail {
  let tx = join_tx()
  expect [pool_out, _fee_out] = tx.outputs
  run_spend(Transaction { ..tx, outputs: [pool_out] }, Join { member: mallory })
}

test join_fails_with_untagged_fee() fail {
  let tx = join_tx()
  expect [pool_out, _fee_out] = tx.outputs
  let wrong_tag: Data = #"00"
  run_spend(
    Transaction {
      ..tx,
      outputs: [pool_out, tagged_payment(fee_key, 1_000_000, wrong_tag)],
    },
    Join { member: mallory },
  )
}

test join_with_zero_fee_needs_no_fee_output() {
  let tx = join_tx() |> with_fee_bps(0)
  expect [pool_out, _fee_out] = tx.outputs
  run_spend(Transaction { ..tx, outputs: [pool_out] }, Join { member: mallory })
}

test join_fails_when_paused() fail {
  run_spend(join_tx() |> with_paused_settings, Join { member: mallory })
}

test join_fails_without_settings_reference() fail {
  run_spend(join_tx() |> without_settings, Join { member: mallory })
}

test join_fails_when_backdating_join_time() fail {
  let before = four_member_pool()
  let fee_tag: Data = pool_policy
  let tx = pool_tx(
    before,
    40_000_000,
    joined(before, mallory, 0),
    50_000_000,
    [mallory],
    join_from,
    join_to,
  )
    |> add_output(tagged_payment(fee_key, 1_000_000, fee_tag))
  run_spend(tx, Join { member: mallory })
}

test join_fails_when_state_token_leaves() fail {
  let tx = join_tx()
  expect [pool_out, fee_out] = tx.outputs
  let stolen = Output { ..pool_out, value: from_lovelace(50_000_000) }
  run_spend(
    Transaction { ..tx, outputs: [stolen, fee_out] },
    Join { member: mallory },
  )
}

test join_fails_when_minting_under_pool_policy() fail {
  run_spend(join_tx() |> with_mint("FAKE", 1), Join { member: mallory })
}

test join_fails_with_two_pool_inputs() fail {
  let second = Input {
    output_reference: seed_ref(),
    output: pool_output(four_member_pool(), 40_000_000),
  }
  run_spend(join_tx() |> add_input(second), Join { member: mallory })
}

fn curated_pool() -> PoolDatum {
  PoolDatum {
    ..four_member_pool(),
    config: PoolConfig { ..default_config(), curator: Some(curator_key) },
  }
}

fn curated_join_tx(signers: List<ByteArray>) -> Transaction {
  let before = curated_pool()
  let fee_tag: Data = pool_policy
  pool_tx(
    before,
    40_000_000,
    joined(before, mallory, join_to),
    50_000_000,
    signers,
    join_from,
    join_to,
  )
    |> add_output(tagged_payment(fee_key, 1_000_000, fee_tag))
}

test curated_join_succeeds_with_curator_signature() {
  run_spend(curated_join_tx([mallory, curator_key]), Join { member: mallory })
}

test curated_join_fails_without_curator_signature() fail {
  run_spend(curated_join_tx([mallory]), Join { member: mallory })
}

// ---- FileClaim ----------------------------------------------------------------

const claim_from = 8 * day

const claim_to = 8 * day + 600_000

const claim_amount = 20_000_000

const evidence =
  "ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi"

fn claim_by(claimant: ByteArray, id: Int, filed_at: Int) -> Claim {
  Claim {
    id,
    claimant,
    amount: claim_amount,
    evidence,
    filed_at,
    deadline: filed_at + 3 * day,
    approvals: [],
    rejections: [],
  }
}

fn with_claim(pool: PoolDatum, claim: Claim) -> PoolDatum {
  PoolDatum {
    ..pool,
    claims: list.concat(pool.claims, [claim]),
    next_claim_id: claim.id + 1,
  }
}

fn file_tx(claimant: ByteArray, from: Int) -> Transaction {
  let before = four_member_pool()
  pool_tx(
    before,
    40_000_000,
    with_claim(before, claim_by(claimant, 0, from)),
    40_000_000,
    [claimant],
    from,
    from + 600_000,
  )
}

fn file_action(claimant: ByteArray) -> PoolAction {
  FileClaim { claimant, amount: claim_amount, evidence }
}

test file_claim_succeeds() {
  run_spend(file_tx(alice, claim_from), file_action(alice))
}

test file_claim_fails_during_waiting_period() fail {
  run_spend(file_tx(alice, 6 * day), file_action(alice))
}

test file_claim_fails_for_non_member() fail {
  run_spend(file_tx(mallory, claim_from), file_action(mallory))
}

test file_claim_fails_without_signature() fail {
  run_spend(
    Transaction { ..file_tx(alice, claim_from), extra_signatories: [bob] },
    file_action(alice),
  )
}

test file_claim_fails_above_max_payout() fail {
  let before = four_member_pool()
  let big = Claim { ..claim_by(alice, 0, claim_from), amount: 60_000_000 }
  let tx = pool_tx(
    before,
    100_000_000,
    with_claim(before, big),
    100_000_000,
    [alice],
    claim_from,
    claim_to,
  )
  run_spend(tx, FileClaim { claimant: alice, amount: 60_000_000, evidence })
}

test file_claim_fails_with_zero_amount() fail {
  let before = four_member_pool()
  let zero = Claim { ..claim_by(alice, 0, claim_from), amount: 0 }
  let tx = pool_tx(
    before,
    40_000_000,
    with_claim(before, zero),
    40_000_000,
    [alice],
    claim_from,
    claim_to,
  )
  run_spend(tx, FileClaim { claimant: alice, amount: 0, evidence })
}

test file_claim_fails_when_pool_cannot_cover_it() fail {
  let before = four_member_pool()
  let tx = pool_tx(
    before,
    15_000_000,
    with_claim(before, claim_by(alice, 0, claim_from)),
    15_000_000,
    [alice],
    claim_from,
    claim_to,
  )
  run_spend(tx, file_action(alice))
}

test file_claim_fails_with_second_open_claim() fail {
  let before = with_claim(four_member_pool(), claim_by(alice, 0, claim_from))
  let tx = pool_tx(
    before,
    40_000_000,
    with_claim(before, claim_by(alice, 1, claim_from)),
    40_000_000,
    [alice],
    claim_from,
    claim_to,
  )
  run_spend(tx, file_action(alice))
}

test file_claim_fails_when_paused() fail {
  run_spend(
    file_tx(alice, claim_from) |> with_paused_settings,
    file_action(alice),
  )
}

test file_claim_fails_with_oversized_evidence() fail {
  let before = four_member_pool()
  let long = "photo of the flooded field, the receipt for the repairs and the report from the local cooperative office, all signed and dated today ok"
  let c = Claim { ..claim_by(alice, 0, claim_from), evidence: long }
  let tx = pool_tx(
    before,
    40_000_000,
    with_claim(before, c),
    40_000_000,
    [alice],
    claim_from,
    claim_to,
  )
  run_spend(
    tx,
    FileClaim { claimant: alice, amount: claim_amount, evidence: long },
  )
}

test file_claim_fails_with_extended_deadline() fail {
  let before = four_member_pool()
  let c = Claim {
    ..claim_by(alice, 0, claim_from),
    deadline: claim_from + 30 * day,
  }
  let tx = pool_tx(
    before,
    40_000_000,
    with_claim(before, c),
    40_000_000,
    [alice],
    claim_from,
    claim_to,
  )
  run_spend(tx, file_action(alice))
}

test file_claim_fails_with_preloaded_approvals() fail {
  let before = four_member_pool()
  let c = Claim {
    ..claim_by(alice, 0, claim_from),
    approvals: [bob, carol, dave],
  }
  let tx = pool_tx(
    before,
    40_000_000,
    with_claim(before, c),
    40_000_000,
    [alice],
    claim_from,
    claim_to,
  )
  run_spend(tx, file_action(alice))
}

// ---- Vote ---------------------------------------------------------------------

const vote_from = 9 * day

fn open_pool() -> PoolDatum {
  with_claim(four_member_pool(), claim_by(alice, 0, claim_from))
}

fn voted(pool: PoolDatum, voter: ByteArray, approve: Bool) -> PoolDatum {
  expect [c] = pool.claims
  let updated = if approve {
    Claim { ..c, approvals: [voter, ..c.approvals] }
  } else {
    Claim { ..c, rejections: [voter, ..c.rejections] }
  }
  PoolDatum { ..pool, claims: [updated] }
}

fn vote_tx(
  pool: PoolDatum,
  voter: ByteArray,
  approve: Bool,
  at: Int,
) -> Transaction {
  pool_tx(
    pool,
    40_000_000,
    voted(pool, voter, approve),
    40_000_000,
    [voter],
    at,
    at + 600_000,
  )
}

test vote_approve_succeeds() {
  run_spend(
    vote_tx(open_pool(), bob, True, vote_from),
    Vote { claim_id: 0, voter: bob, approve: True },
  )
}

test vote_reject_succeeds() {
  run_spend(
    vote_tx(open_pool(), bob, False, vote_from),
    Vote { claim_id: 0, voter: bob, approve: False },
  )
}

test vote_works_while_paused() {
  run_spend(
    vote_tx(open_pool(), bob, True, vote_from) |> with_paused_settings,
    Vote { claim_id: 0, voter: bob, approve: True },
  )
}

test vote_fails_for_claimant() fail {
  run_spend(
    vote_tx(open_pool(), alice, True, vote_from),
    Vote { claim_id: 0, voter: alice, approve: True },
  )
}

test vote_fails_twice() fail {
  let voted_once = voted(open_pool(), bob, True)
  run_spend(
    vote_tx(voted_once, bob, True, vote_from),
    Vote { claim_id: 0, voter: bob, approve: True },
  )
}

test vote_fails_switching_sides() fail {
  let voted_once = voted(open_pool(), bob, False)
  run_spend(
    vote_tx(voted_once, bob, True, vote_from),
    Vote { claim_id: 0, voter: bob, approve: True },
  )
}

test vote_fails_after_deadline() fail {
  run_spend(
    vote_tx(open_pool(), bob, True, 11 * day),
    Vote { claim_id: 0, voter: bob, approve: True },
  )
}

test vote_fails_for_member_who_joined_after_filing() fail {
  let pool = joined(open_pool(), mallory, claim_from + 1)
  run_spend(
    vote_tx(pool, mallory, True, vote_from),
    Vote { claim_id: 0, voter: mallory, approve: True },
  )
}

test vote_fails_for_non_member() fail {
  run_spend(
    vote_tx(open_pool(), mallory, True, vote_from),
    Vote { claim_id: 0, voter: mallory, approve: True },
  )
}

test vote_fails_without_signature() fail {
  run_spend(
    Transaction {
      ..vote_tx(open_pool(), bob, True, vote_from),
      extra_signatories: [carol],
    },
    Vote { claim_id: 0, voter: bob, approve: True },
  )
}

test vote_fails_when_taking_funds() fail {
  let pool = open_pool()
  let tx = pool_tx(
    pool,
    40_000_000,
    voted(pool, bob, True),
    30_000_000,
    [bob],
    vote_from,
    vote_from + 600_000,
  )
  run_spend(tx, Vote { claim_id: 0, voter: bob, approve: True })
}

// ---- Payout -------------------------------------------------------------------

const payout_at = 10 * day

fn approved_by(voters: List<ByteArray>) -> PoolDatum {
  list.foldl(voters, open_pool(), fn(v, pool) { voted(pool, v, True) })
}

fn payout_tag(claim_id: Int) -> Data {
  let tag: Data = PayoutTag { pool: pool_policy, claim_id }
  tag
}

fn payout_tx(pool: PoolDatum) -> Transaction {
  pool_tx(
    pool,
    40_000_000,
    PoolDatum { ..pool, claims: [] },
    20_000_000,
    [],
    payout_at,
    payout_at + 600_000,
  )
    |> add_output(tagged_payment(alice, claim_amount, payout_tag(0)))
}

test payout_succeeds_with_quorum() {
  // 2 of the 3 eligible voters (alice is the claimant) = 66% >= 60%.
  run_spend(payout_tx(approved_by([bob, carol])), Payout { claim_id: 0 })
}

test payout_fails_without_quorum() fail {
  // 1 of 3 = 33% < 60%.
  run_spend(payout_tx(approved_by([bob])), Payout { claim_id: 0 })
}

test payout_fails_when_overdrawing_pool() fail {
  let pool = approved_by([bob, carol])
  let tx = pool_tx(
    pool,
    40_000_000,
    PoolDatum { ..pool, claims: [] },
    10_000_000,
    [],
    payout_at,
    payout_at + 600_000,
  )
    |> add_output(tagged_payment(alice, claim_amount, payout_tag(0)))
  run_spend(tx, Payout { claim_id: 0 })
}

test payout_fails_paying_someone_else() fail {
  let pool = approved_by([bob, carol])
  let tx = pool_tx(
    pool,
    40_000_000,
    PoolDatum { ..pool, claims: [] },
    20_000_000,
    [],
    payout_at,
    payout_at + 600_000,
  )
    |> add_output(tagged_payment(mallory, claim_amount, payout_tag(0)))
  run_spend(tx, Payout { claim_id: 0 })
}

test payout_fails_with_untagged_payment() fail {
  let pool = approved_by([bob, carol])
  let tx = pool_tx(
    pool,
    40_000_000,
    PoolDatum { ..pool, claims: [] },
    20_000_000,
    [],
    payout_at,
    payout_at + 600_000,
  )
    |> add_output(tagged_payment(alice, claim_amount, payout_tag(1)))
  run_spend(tx, Payout { claim_id: 0 })
}

test payout_fails_when_claim_not_closed() fail {
  let pool = approved_by([bob, carol])
  let tx = pool_tx(
    pool,
    40_000_000,
    pool,
    20_000_000,
    [],
    payout_at,
    payout_at + 600_000,
  )
    |> add_output(tagged_payment(alice, claim_amount, payout_tag(0)))
  run_spend(tx, Payout { claim_id: 0 })
}

test payout_fails_when_paused() fail {
  run_spend(
    payout_tx(approved_by([bob, carol])) |> with_paused_settings,
    Payout { claim_id: 0 },
  )
}

test payout_fails_for_lone_member() fail {
  // A member alone in a pool has no one to approve their claim.
  let solo = with_claim(
    PoolDatum {
      ..empty_pool(default_config()),
      members: [Member { key: alice, joined_at: 0 }],
    },
    claim_by(alice, 0, claim_from),
  )
  run_spend(payout_tx(solo), Payout { claim_id: 0 })
}

test payout_ignores_members_who_joined_later() {
  // Mallory joins after filing: she can't vote, and doesn't dilute the quorum.
  let pool = joined(approved_by([bob, carol]), mallory, claim_from + 1)
  run_spend(payout_tx(pool), Payout { claim_id: 0 })
}

// ---- Expire -------------------------------------------------------------------

fn expire_tx(pool: PoolDatum, at: Int) -> Transaction {
  pool_tx(
    pool,
    40_000_000,
    PoolDatum { ..pool, claims: [] },
    40_000_000,
    [],
    at,
    at + 600_000,
  )
}

test expire_succeeds_after_deadline() {
  run_spend(expire_tx(approved_by([bob]), 12 * day), Expire { claim_id: 0 })
}

test expire_fails_before_deadline() fail {
  run_spend(expire_tx(approved_by([bob]), 10 * day), Expire { claim_id: 0 })
}

test expire_fails_for_approved_claim() fail {
  run_spend(
    expire_tx(approved_by([bob, carol]), 12 * day),
    Expire { claim_id: 0 },
  )
}

test expire_fails_when_taking_funds() fail {
  let pool = approved_by([bob])
  let tx = pool_tx(
    pool,
    40_000_000,
    PoolDatum { ..pool, claims: [] },
    30_000_000,
    [],
    12 * day,
    12 * day + 600_000,
  )
  run_spend(tx, Expire { claim_id: 0 })
}

// ---- Properties ---------------------------------------------------------------

test quorum_is_exact_at_threshold() {
  // 60% quorum over 5 eligible voters needs exactly 3 approvals.
  let config = default_config()
  let c = Claim {
    ..claim_by(alice, 0, claim_from),
    approvals: [bob, carol, dave],
  }
  let members = list.map(
    [alice, bob, carol, dave, mallory, curator_key],
    fn(k) { Member { key: k, joined_at: 0 } },
  )
  is_approved(config, members, c) && !is_approved(
    config,
    members,
    Claim { ..c, approvals: [bob, carol] },
  )
}

test protocol_fee_rounds_down() {
  protocol_fee(10_000_000, default_fee_bps) == 100_000 && protocol_fee(99, 100) == 0
}

test settings_reference_is_required_to_read() fail {
  let tx = Transaction { ..placeholder, reference_inputs: [] }
  protocol_settings.read(tx, test_settings_policy, test_settings_token_name).pause_protocol
}

test settings_with_out_of_range_fee_rejected() fail {
  let tx = Transaction {
    ..placeholder,
    reference_inputs: [mock_settings_input(False, 10_001)],
  }
  protocol_settings.read(tx, test_settings_policy, test_settings_token_name).pause_protocol
}

test pool_input_fixture_holds_state_token() {
  let i = pool_input(four_member_pool(), 1)
  assets.quantity_of(i.output.value, pool_policy, pool_token_name) == 1 && interval.contains(
    interval.between(0, 1),
    0,
  )
}
