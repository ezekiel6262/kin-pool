# Kin Pool — community insurance on Cardano

**Kin Pool lets a community insure itself, with no insurer in the middle.**
Members pay a premium into a shared pool held by a smart contract. A member who
suffers a loss files a claim with evidence, the other members vote, and a
claim that reaches quorum is paid straight from the pool. No one holds the
money and no one can approve their own claim.

Built for the Cardano DevX Hackathon (IOG × AlwaysTrue) with
[cardano-init](https://github.com/input-output-hk/cardano-init) and IOG's
[contracts-library](https://github.com/input-output-hk/contracts-library).

## Team

| Name | Role |
|---|---|
| _TODO: team member name_ | _TODO_ |

## Why

Hundreds of millions of people — farmers, gig workers, cooperatives, diaspora
communities — are not served by commercial insurance, so they pool money
informally: a collection after a flood, a cooperative's emergency fund, a
WhatsApp group passing a hat. These work on trust and break on it: an
organizer controls the money, payouts are arbitrary, and records are on paper.

Kin Pool keeps what works (mutual aid, peer judgement) and replaces the trust
with code: the rules are fixed when the pool is created, the funds sit in a
script, every vote is on chain, and payouts happen only by the rules.

## How it works

1. **Create** — anyone opens a pool and fixes its rules forever: premium,
   maximum payout per claim, approval quorum, voting window, waiting period
   before a new member can claim, and optionally a curator who must co-sign
   joins (invite-only pools for cooperatives).
2. **Join** — a member pays the premium into the pool (plus a small protocol
   fee) and is recorded on chain with their join time.
3. **Claim** — after the waiting period a member files a claim for an amount up
   to the maximum, with a link or hash pointing to the evidence.
4. **Vote** — members who joined before the claim was filed approve or reject
   it, once each. The claimant can't vote.
5. **Pay out** — as soon as approvals reach the quorum, anyone can submit the
   payout and the pool pays the claimant. A claim that misses quorum by its
   deadline can be closed by anyone.

The protocol is bound to a contracts-library **Settings** instance that holds
an emergency **pause** flag and the **protocol fee**. Changing either is
time-locked (propose → wait → apply), and neither can move pool funds.

The full specification — datum, redeemers, every rule, invariants and threat
model — is in [`spec/kin-pool.md`](spec/kin-pool.md).

## Deployed on preprod

_Filled in from [`deployments/preprod.json`](deployments/preprod.json) after
deployment — see below._

## Repository layout

```
kin-pool/
├── on-chain/      Aiken — the kin_pool validator (mint + spend) and its tests
│   ├── validators/kin_pool.ak      validator + 64 unit tests
│   └── lib/kin_pool/               types and pure rules (quorum, eligibility, time)
├── off-chain/     MeshJS (TypeScript) — KinPoolContract, Settings bindings, CLI,
│                  unit tests and the devnet end-to-end test
├── frontend/      Vite + React dApp (CIP-30 wallets, Blockfrost or Koios)
├── devnet/        Yaci DevKit local chain for the end-to-end tests
├── deployments/   preprod deployment record (scripts, Settings, pools)
├── spec/          protocol specification
└── blueprint/     CIP-57 blueprint (build output)
```

## Build and test

Requirements: [Aiken](https://aiken-lang.org) v1.1.24, [just](https://just.systems),
Node.js ≥ 22, and [Yaci DevKit](https://devkit.yaci.xyz)
(`npm install -g @bloxbean/yaci-devkit@0.12`) for the devnet tests.
`cardano-init doctor` checks them.

```bash
just build    # on-chain → blueprint → off-chain library → frontend
just test     # Aiken tests, off-chain unit tests, frontend tests, then the
              # devnet end-to-end test (starts and stops a local devnet)
```

What the tests cover:

- **On-chain (64 Aiken tests)** — every action's success path and each rule's
  failure case: one-shot creation, double joins, short premiums, missing or
  untagged protocol fees, backdated join times, the curator signature,
  claims during the waiting period, above the limit or larger than the pool,
  second open claims, oversized evidence, tampered deadlines or pre-filled
  approvals, self-votes, double votes, votes after the deadline or by members
  who joined after filing, payouts without quorum, overdrawn, to the wrong
  address or untagged, double payouts, the lone-member case, expiry rules,
  pause behavior, state-token theft, minting under the pool policy and two
  pool inputs in one transaction (double satisfaction).
- **Off-chain unit tests** — datum encoding round-trips, Settings encoding,
  quorum math, script derivation.
- **Devnet end-to-end test** — real wallets against a local chain: launch
  Settings, create a pool, four members join (fees checked), a claim is filed,
  one approval is refused at payout, a second reaches quorum and is paid, a
  second claim expires, the protocol is paused and joins are refused.

## Run the frontend against preprod

```bash
just -f frontend/Justfile dev
```

Then open http://localhost:5173. The first run creates `frontend/.env.local`
from [`frontend/.env.example`](frontend/.env.example): put your **Blockfrost**
preprod project id there (`VITE_BLOCKFROST_PROJECT_ID`), or choose **Koios**
(`VITE_PROVIDER=koios`, key optional). You can also enter the key in the app
(⚙ Provider); it stays in your browser. Connect a CIP-30 wallet (Eternl, Lace,
…) set to **preprod** with test ADA from the
[faucet](https://docs.cardano.org/cardano-testnets/tools/faucet).

The frontend needs no Aiken toolchain: it uses the validator and Settings
instance recorded in `deployments/preprod.json`, so it always talks to exactly
the deployed scripts.

## Command line

The off-chain component has a CLI for every action. Configure
`off-chain/.env.local` from [`off-chain/.env.example`](off-chain/.env.example)
(a preprod Blockfrost project id or `PROVIDER=koios`, and the mnemonic of a
**test** wallet), then:

```bash
cd off-chain
just settings-init 900000 100        # protocol Settings: 15 min apply delay, 1% fee
just create-pool "Harvest Mutual" 20 100 60 2880 10080   # premium, max payout (ADA),
                                     # quorum %, vote window and waiting (minutes)
just join "Harvest Mutual"
just claim "Harvest Mutual" 50 ipfs://<cid-of-evidence>
just vote "Harvest Mutual" 0 approve
just payout "Harvest Mutual" 0
just show "Harvest Mutual"
just pause                           # governor only
```

## Business model

Kin Pool earns a **protocol fee on every premium** (1% at launch, set through
the time-locked Settings). On top of that:

- **Pool-as-a-service for organizations** — cooperatives, unions, DAOs and
  microfinance institutions pay for curated pools, branded onboarding and
  reporting dashboards.
- **Evidence and assessment marketplace** — independent assessors (agronomists,
  mechanics, clinics) are paid per verified report attached to claims.
- **Reinsurance and yield partnerships** — idle pool reserves can be covered by
  reinsurers or placed in vetted yield, with Kin Pool taking a share.

The pitch outline is in [`pitch/PITCH.md`](pitch/PITCH.md).

## Security

- The validator computes the entire next datum for every action and requires
  the continuing output to match it exactly, so no transaction can slip in
  another state change.
- Funds leave only through `Payout`, only for an approved claim, only by its
  exact amount and only to its claimant, in an output tagged with the pool and
  claim id (no double satisfaction).
- Join and filing times come from the transaction's validity bounds, chosen
  so that neither can be faked in the member's favor (see the spec's *Time*
  section).
- Known limits — Sybil groups in open pools, datum size, single-UTxO
  contention, trust in the Settings key — are documented in the spec's
  threat model.

The code is a hackathon project and has not been audited. Testnet only.

## Prior work and open-source components

Only the Kin Pool code is new work for this hackathon. It builds on:

- **cardano-init** — generated the project skeleton (first commit), including
  the Justfiles, the devnet scripts and the off-chain wiring
  (`node.ts`, `bundle-blueprint.mjs`), which Kin Pool adapts.
- **contracts-library** (`contracts-library-aiken` v0.1.0,
  `@contracts-library/meshjs` 0.2.0) — the **Settings** protocol used for the
  pause flag and protocol fee (precompiled Settings validator, launch /
  propose / apply transactions, and `get_settings_datum` on chain).
- **Aiken stdlib**, **MeshJS**, **Yaci DevKit**, **Vite**, **React**.

New in this repository: the `kin_pool` validator and its library
(`on-chain/validators/kin_pool.ak`, `on-chain/lib/kin_pool/`,
`on-chain/lib/protocol_settings.ak`), all of its tests, the off-chain
`KinPoolContract`, the Settings fee extension, the CLI, the devnet
end-to-end test, the frontend, and the spec.

## License

Apache-2.0
