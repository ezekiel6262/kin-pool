//// Kin Pool on-chain types: the pool datum, its configuration, members,
//// claims and the redeemers of the `kin_pool` validator.
//// See ../../../spec/kin-pool.md for the full specification.

use aiken/crypto.{VerificationKeyHash}

/// The asset name of the pool's state token (one per pool, minted once).
pub const pool_token_name = "KINPOOL"

/// Basis points denominator: 10_000 bps = 100%.
pub const bps_denominator = 10_000

/// Rules a pool is created with. They never change after creation.
pub type PoolConfig {
  /// Lovelace a member pays into the pool to join.
  premium: Int,
  /// Largest amount (lovelace) a single claim may request.
  max_payout: Int,
  /// Share of eligible members (in basis points) whose approval releases a
  /// claim, e.g. 6_000 = 60%.
  quorum_bps: Int,
  /// How long (POSIX ms) members can vote on a claim after it is filed.
  vote_window: Int,
  /// How long (POSIX ms) a new member must wait before filing a claim.
  waiting_period: Int,
  /// When set, every join must also be signed by this key (an invite-only
  /// pool, e.g. a cooperative). When None, anyone may join by paying.
  curator: Option<VerificationKeyHash>,
}

/// A pool member: their payment key and when they joined (POSIX ms).
pub type Member {
  key: VerificationKeyHash,
  joined_at: Int,
}

/// An open claim against the pool.
pub type Claim {
  id: Int,
  claimant: VerificationKeyHash,
  /// Lovelace requested.
  amount: Int,
  /// Hash or URI of off-chain evidence (photos, receipts, reports).
  evidence: ByteArray,
  /// Earliest possible filing time (the filing transaction's lower bound).
  filed_at: Int,
  /// Last moment (POSIX ms) a vote may be cast.
  deadline: Int,
  approvals: List<VerificationKeyHash>,
  rejections: List<VerificationKeyHash>,
}

/// The state held in the pool UTxO's inline datum.
pub type PoolDatum {
  config: PoolConfig,
  members: List<Member>,
  claims: List<Claim>,
  next_claim_id: Int,
}

/// Redeemer for spending the pool UTxO.
pub type PoolAction {
  /// Add `member` to the pool; they pay `premium` into it.
  Join { member: VerificationKeyHash }
  /// Open a claim for `amount` lovelace, backed by `evidence`.
  FileClaim { claimant: VerificationKeyHash, amount: Int, evidence: ByteArray }
  /// Approve (True) or reject (False) an open claim.
  Vote { claim_id: Int, voter: VerificationKeyHash, approve: Bool }
  /// Pay an approved claim to its claimant and close it.
  Payout { claim_id: Int }
  /// Close a claim whose vote window ended without reaching quorum.
  Expire { claim_id: Int }
}

/// Redeemer for the pool's minting policy.
pub type MintAction {
  /// Create a new pool: mint its state token and lock the initial datum.
  CreatePool
}

/// Inline datum on the output that pays a claim, tying that output to one
/// pool and one claim (see `logic.pays_tagged`). The protocol-fee output of a
/// join is tagged with the pool's policy id alone.
pub type PayoutTag {
  pool: ByteArray,
  claim_id: Int,
}
