import {
  approvalsNeeded,
  type Claim,
  claimStatus,
  isEligibleVoter,
  type LiveParams,
  type PoolState,
  protocolFee,
} from "kin-pool-off-chain";

/** Everything a screen needs to show one open claim. */
export type ClaimView = {
  claim: Claim;
  /** Members who may vote: joined before filing, not the claimant. */
  eligible: string[];
  needed: number; // Infinity when no one can vote
  approvals: number;
  rejections: number;
  pending: string[];
  status: "voting" | "approved" | "expired" | "blocked";
  /** Voting, but even if every pending voter approves it can't pass. */
  cannotPass: boolean;
  msLeft: number;
};

export function viewClaim(pool: PoolState, claim: Claim, now: number): ClaimView {
  const eligible = pool.datum.members.filter((m) => isEligibleVoter(m, claim)).map((m) => m.key);
  const needed = approvalsNeeded(pool.datum, claim);
  const voted = new Set([...claim.approvals, ...claim.rejections]);
  const pending = eligible.filter((k) => !voted.has(k));
  const status = claimStatus(pool.datum, claim, now);
  const cannotPass = status === "voting" && claim.approvals.length + pending.length < needed;
  return {
    claim,
    eligible,
    needed,
    approvals: claim.approvals.length,
    rejections: claim.rejections.length,
    pending,
    status: eligible.length === 0 && status === "voting" ? "blocked" : status,
    cannotPass,
    msLeft: claim.deadline - now,
  };
}

export type MyStatus =
  | { kind: "noWallet" }
  | { kind: "notMember"; inviteOnly: boolean }
  | { kind: "waiting"; until: number; joinedAt: number }
  | { kind: "myClaim"; view: ClaimView }
  | { kind: "vote"; view: ClaimView }
  | { kind: "canClaim" };

/**
 * The visitor's situation in a pool. A vote waiting on you outranks the rest;
 * then your own open claim; then whether you can claim yet.
 */
export function myStatus(pool: PoolState, key: string | null, now: number): MyStatus {
  if (key === null) return { kind: "noWallet" };
  const me = pool.datum.members.find((m) => m.key === key);
  if (!me) return { kind: "notMember", inviteOnly: pool.datum.config.curator !== null };
  for (const c of pool.datum.claims) {
    const v = viewClaim(pool, c, now);
    if (v.status === "voting" && v.pending.includes(key)) return { kind: "vote", view: v };
  }
  const mine = pool.datum.claims.find((c) => c.claimant === key);
  if (mine) return { kind: "myClaim", view: viewClaim(pool, mine, now) };
  const until = me.joinedAt + pool.datum.config.waitingPeriodMs;
  if (now < until) return { kind: "waiting", until, joinedAt: me.joinedAt };
  return { kind: "canClaim" };
}

/** How many maximum-size claims the pool's funds could pay. */
export const coverCount = (pool: PoolState) =>
  pool.datum.config.maxPayout > 0n ? Number(pool.balance / pool.datum.config.maxPayout) : 0;

export function joinCost(pool: PoolState, params: LiveParams | null) {
  const premium = pool.datum.config.premium;
  const fee = params ? protocolFee(premium, params.feeBps) : 0n;
  // The fee output is at least 1.5 ADA on chain (minimum UTxO value).
  const feeOutput = fee > 0n ? (fee > 1_500_000n ? fee : 1_500_000n) : 0n;
  return { premium, fee, feeOutput, networkFee: 400_000n, total: premium + feeOutput + 400_000n };
}
