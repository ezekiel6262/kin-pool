//// Pure helpers for the `kin_pool` validator: membership, claims, quorum and
//// time. Kept free of transaction plumbing so each rule is easy to test.

use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/interval.{Finite}
use cardano/address.{VerificationKey}
use cardano/assets.{lovelace_of}
use cardano/transaction.{InlineDatum, Output, Transaction}
use kin_pool/types.{Claim, Member, PoolConfig, PoolDatum, bps_denominator}

/// Longest evidence reference (bytes) a claim may carry, to keep the datum
/// small. Enough for an IPFS CID or a 32-byte hash plus a short prefix.
pub const max_evidence_length = 128

/// The member with key `key`, if any.
pub fn find_member(
  members: List<Member>,
  key: VerificationKeyHash,
) -> Option<Member> {
  list.find(members, fn(m) { m.key == key })
}

/// The open claim with id `id`, if any.
pub fn find_claim(claims: List<Claim>, id: Int) -> Option<Claim> {
  list.find(claims, fn(c) { c.id == id })
}

/// Whether `key` already has an open claim (one open claim per member).
pub fn has_open_claim(claims: List<Claim>, key: VerificationKeyHash) -> Bool {
  list.any(claims, fn(c) { c.claimant == key })
}

/// Replace the claim with the same id as `updated`.
pub fn replace_claim(claims: List<Claim>, updated: Claim) -> List<Claim> {
  list.map(
    claims,
    fn(c) {
      if c.id == updated.id {
        updated
      } else {
        c
      }
    },
  )
}

/// Drop the claim with id `id`.
pub fn remove_claim(claims: List<Claim>, id: Int) -> List<Claim> {
  list.filter(claims, fn(c) { c.id != id })
}

/// Whether `key` already voted on `claim`, either way.
pub fn has_voted(claim: Claim, key: VerificationKeyHash) -> Bool {
  list.has(claim.approvals, key) || list.has(claim.rejections, key)
}

/// A member may vote on a claim only if they joined strictly before it was
/// filed, and are not the claimant. Members who join after a claim is filed
/// cannot be recruited to approve it.
pub fn is_eligible_voter(member: Member, claim: Claim) -> Bool {
  member.joined_at < claim.filed_at && member.key != claim.claimant
}

/// Number of members eligible to vote on `claim`.
pub fn eligible_voters(members: List<Member>, claim: Claim) -> Int {
  list.count(members, fn(m) { is_eligible_voter(m, claim) })
}

/// A claim is approved once approvals reach `quorum_bps` of the eligible
/// voters. A claim with no eligible voter can never be approved, so a member
/// alone in a pool cannot pay themselves.
pub fn is_approved(
  config: PoolConfig,
  members: List<Member>,
  claim: Claim,
) -> Bool {
  let eligible = eligible_voters(members, claim)
  eligible > 0 && list.length(claim.approvals) * bps_denominator >= config.quorum_bps * eligible
}

/// The rules a freshly created pool must satisfy.
pub fn is_valid_initial_datum(datum: PoolDatum) -> Bool {
  let PoolDatum { config, members, claims, next_claim_id } = datum
  and {
    (members == [])?,
    (claims == [])?,
    (next_claim_id == 0)?,
    (config.premium > 0)?,
    (config.max_payout > 0)?,
    (config.quorum_bps > 0)?,
    (config.quorum_bps <= bps_denominator)?,
    (config.vote_window > 0)?,
    (config.waiting_period >= 0)?,
  }
}

/// The protocol fee (lovelace) owed on a premium.
pub fn protocol_fee(premium: Int, fee_bps: Int) -> Int {
  premium * fee_bps / bps_denominator
}

/// The transaction's validity lower bound (POSIX ms). Must be finite.
pub fn lower_bound(tx: Transaction) -> Int {
  expect Finite(t) = tx.validity_range.lower_bound.bound_type
  t
}

/// The transaction's validity upper bound (POSIX ms). Must be finite.
pub fn upper_bound(tx: Transaction) -> Int {
  expect Finite(t) = tx.validity_range.upper_bound.bound_type
  t
}

/// Whether the transaction pays at least `amount` lovelace to the key `key`
/// in an output tagged with the inline datum `tag`. The tag ties the payment
/// to one specific obligation, so a single output cannot satisfy two
/// obligations at once (double satisfaction).
pub fn pays_tagged(
  outputs: List<Output>,
  key: VerificationKeyHash,
  amount: Int,
  tag: Data,
) -> Bool {
  list.any(
    outputs,
    fn(o) {
      o.address.payment_credential == VerificationKey(key) && o.datum == InlineDatum(
        tag,
      ) && lovelace_of(o.value) >= amount
    },
  )
}
