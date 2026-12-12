# Kin Pool — community insurance pool

Kin Pool lets a community insure itself. Members pay a premium into a shared
pool held by a smart contract. A member who suffers a loss files a claim with
evidence; the other members vote; a claim that reaches quorum before its
deadline is paid straight from the pool. No organizer holds the money and no
one can approve their own claim.

Implemented by [`on-chain/validators/kin_pool.ak`](../on-chain/validators/kin_pool.ak)
with its rules in [`on-chain/lib/kin_pool/`](../on-chain/lib/kin_pool/).

## Actors

| Actor | Role |
|---|---|
| **Creator** | Opens a pool and chooses its rules. Has no special power afterwards. |
| **Curator** (optional) | For invite-only pools: must co-sign every join. Cannot touch funds or votes. |
| **Member** | Pays the premium to join; may file claims and vote on others' claims. |
| **Anyone** | May submit a payout for an approved claim or expire a failed one. Funds still only go to the claimant. |
| **Protocol governor** | Holds the key of the contracts-library Settings instance: can pause the protocol and set the protocol fee, through a time-locked propose → apply cycle. |

## Assets

- **Pool state token** `KINPOOL` under the pool's policy id. Exactly one ever
  exists per pool; it marks the genuine pool UTxO. The policy id is the hash of
  the `kin_pool` validator applied to its parameters, so it also names the pool.
- **Lovelace** in the pool UTxO: the pool's funds.
- **Settings NFT** (contracts-library): marks the Settings UTxO the pool reads.

## Validator `kin_pool`

One Plutus V3 script with two purposes, `mint` and `spend`.

### Parameters

| Parameter | Meaning |
|---|---|
| `seed: OutputReference` | A UTxO spent when the pool is created: makes the policy one-shot. |
| `settings_policy: PolicyId` | Policy of the contracts-library Settings NFT. |
| `settings_token_name: AssetName` | Name of the Settings NFT. |

### Settings (read as a reference input)

The `current` value of the contracts-library `SettingsDatum` is
`ProtocolSettings { params: ProtocolParams { pause_protocol, fee_bps, fee_key } }`
(the `settings_typed` validator requires a single-field record, hence the
wrapper). `fee_bps` must be in `0..=10000`, or reading fails.

### Datum `PoolDatum`

```
PoolDatum {
  config: PoolConfig { premium, max_payout, quorum_bps, vote_window,
                       waiting_period, curator: Option<key> },
  members: List<Member { key, joined_at }>,
  claims:  List<Claim { id, claimant, amount, evidence, filed_at, deadline,
                        approvals: List<key>, rejections: List<key> }>,
  next_claim_id: Int,
}
```

`config` never changes after creation. Times are POSIX milliseconds.

### Mint — `CreatePool`

- The `seed` UTxO is spent.
- Exactly one token is minted under the policy: `KINPOOL` × 1.
- Exactly one output sits at the pool's script credential. Its value is
  lovelace plus that one token, it has no reference script, and its inline
  datum is a valid empty pool: no members, no claims, `next_claim_id = 0`,
  `premium > 0`, `max_payout > 0`, `0 < quorum_bps ≤ 10000`,
  `vote_window > 0`, `waiting_period ≥ 0`.

Burning is not supported: a pool lives forever.

### Spend — rules common to every action

- The spent input holds exactly the state token (plus lovelace).
- It is the **only** input from the pool's script credential (no double
  satisfaction across two pool UTxOs).
- Nothing is minted or burned under the pool's policy.
- Exactly one output goes to the pool's script credential. It has the **same
  address** (stake part included), exactly the state token plus lovelace, no
  reference script, and an inline datum **equal** to the one the action
  computes. The validator computes the whole next datum, so a transaction
  cannot slip in any other state change.

### Spend — actions

| Action | Who signs | Validity range | Rules |
|---|---|---|---|
| `Join { member }` | `member` (+ curator if set) | finite upper bound | Not paused. Not already a member. Pool grows by exactly `premium`. If the protocol fee `premium × fee_bps / 10000` is positive, an output pays at least that to `fee_key`, with inline datum = the pool's policy id. The member is appended with `joined_at = upper bound`. |
| `FileClaim { claimant, amount, evidence }` | `claimant` | finite lower bound | Not paused. Claimant is a member and `lower bound ≥ joined_at + waiting_period`. `0 < amount ≤ max_payout` and `amount < pool balance`. No other open claim by the claimant. `evidence` ≤ 128 bytes. Pool balance unchanged. A claim is appended with `id = next_claim_id`, `filed_at = lower bound`, `deadline = filed_at + vote_window`, no votes; `next_claim_id` + 1. |
| `Vote { claim_id, voter, approve }` | `voter` | finite upper bound | The claim exists. The voter is a member who joined **strictly before** `filed_at` and is not the claimant. They have not voted on this claim either way. `upper bound ≤ deadline`. Pool balance unchanged. The voter is added to `approvals` or `rejections`. Allowed while paused. |
| `Payout { claim_id }` | anyone | — | Not paused. The claim is approved (below). The pool shrinks by exactly `amount`. An output pays at least `amount` to an address whose payment credential is the claimant's key (any stake part), with inline datum `PayoutTag { pool: policy id, claim_id }`. The claim is removed. Off-chain sends it to the claimant's full wallet address when known, so wallets show it, else to the key's enterprise address. |
| `Expire { claim_id }` | anyone | finite lower bound | `lower bound > deadline` and the claim is not approved. Pool balance unchanged. The claim is removed. Allowed while paused. |

**Approval.** Let *eligible* be the members who joined strictly before
`filed_at`, excluding the claimant. A claim is approved when
`eligible > 0` and `approvals × 10000 ≥ quorum_bps × eligible`. Approval may
be reached, and paid out, before the deadline.

### Time

- `joined_at` is the join transaction's **upper** bound, which is never
  earlier than the real time of the join. A member cannot backdate their join
  to skip the waiting period or to vote on an older claim.
- `filed_at` is the filing transaction's **lower** bound, which is never later
  than the real time of filing. A claimant cannot post-date a claim to let
  friends who joined later vote on it. Choosing an early lower bound only
  shortens their own voting window, and the waiting-period check still
  applies to it.

## Invariants

1. Exactly one `KINPOOL` token exists per pool, and it never leaves the pool
   address.
2. Funds leave the pool only through `Payout`, only for an approved claim,
   only by its exact `amount`, and only to its claimant.
3. A member never votes on their own claim, never votes twice on a claim, and
   cannot vote on a claim filed before they joined.
4. A claim can be paid at most once: payout removes it in the same
   transaction.
5. A member has at most one open claim.
6. The pool's rules (`config`) never change after creation.
7. While the protocol is paused, no money moves in or out: no joins, claims or
   payouts. Voting and expiring keep working, so pending claims resolve
   normally.

## Threat model and known limits

- **Sybil / collusion.** Anyone can join an open pool, so a group of friends
  could join together and approve each other's claims. Limits: the waiting
  period, the per-claim `max_payout`, late joiners can't vote on earlier
  claims, and the curator option for invite-only pools. Reputation and
  stake-weighted voting are future work.
- **Evidence** is a reference (hash or URI); members judge it off-chain.
- **Contention.** All actions update the single pool UTxO, so two
  transactions on the same pool in the same block conflict and one must be
  rebuilt. Fine for community-sized pools.
- **Datum size.** The member and claim lists live in the datum, which bounds a
  pool to tens of members (transaction size and execution budget). Larger
  pools would move members to per-member tokens.
- **Settings trust.** The Settings key can pause the protocol and set the fee
  (up to 100% of the premium), but changes are time-locked by the
  contracts-library propose → apply delay. The governor can never move pool
  funds.
- **Pre-release library.** contracts-library is v0.x and not audited.
