import { deserializeAddress } from "@meshsdk/core";
import {
  type Claim,
  decodePoolDatum,
  type PoolDatum,
  type PoolState,
} from "kin-pool-off-chain";

import type { AppProvider, ProviderKind } from "../chain";

// A pool's history, rebuilt from its transactions: every transaction that
// spends the pool leaves a new pool output, so comparing each state with the
// one before tells what happened (a join, a claim, a vote, a payout…).

export type PoolEvent =
  | { kind: "created"; tx: string; time: number }
  | { kind: "joined"; tx: string; time: number; member: string }
  | { kind: "filed"; tx: string; time: number; claim: Claim }
  | { kind: "voted"; tx: string; time: number; claimId: number; voter: string; approve: boolean }
  | { kind: "paid"; tx: string; time: number; claim: Claim; amount: bigint }
  | { kind: "expired"; tx: string; time: number; claim: Claim };

/** A claim as history knows it, including closed ones. */
export type ClaimRecord = {
  claim: Claim;
  outcome: "open" | "paid" | "expired";
  filedTx?: string;
  closedTx?: string;
  closedAt?: number;
  votes: { voter: string; approve: boolean; tx: string; time: number }[];
};

/**
 * `addresses`: a member's full wallet address (with its stake part), learned
 * from the change outputs of their own transactions; payouts go there so the
 * claimant's wallet shows them.
 */
export type PoolHistory = {
  events: PoolEvent[];
  claims: Map<number, ClaimRecord>;
  addresses: Map<string, string>;
};

type Snapshot = {
  tx: string;
  time: number;
  datum: PoolDatum;
  balance: bigint;
  keyAddresses: [string, string][];
};

const snapshotCache = new Map<string, Snapshot | null>();

async function listTxs(
  provider: AppProvider,
  kind: ProviderKind,
  address: string,
): Promise<{ tx: string; time: number }[]> {
  if (kind === "koios") {
    const rows = (await provider.post("address_txs", { _addresses: [address] })) as {
      tx_hash: string;
      block_time: number;
    }[];
    return rows.map((r) => ({ tx: r.tx_hash, time: r.block_time * 1000 }));
  }
  const rows: { tx_hash: string; block_time: number }[] = [];
  for (let page = 1; page <= 5; page++) {
    const batch = (await provider.get(
      `addresses/${address}/transactions?order=asc&count=100&page=${page}`,
    )) as { tx_hash: string; block_time: number }[];
    rows.push(...(batch ?? []));
    if (!batch || batch.length < 100) break;
  }
  return rows.map((r) => ({ tx: r.tx_hash, time: r.block_time * 1000 }));
}

async function snapshot(
  provider: AppProvider,
  pool: PoolState,
  tx: string,
  time: number,
): Promise<Snapshot | null> {
  const key = `${pool.unit}:${tx}`;
  if (snapshotCache.has(key)) return snapshotCache.get(key)!;
  try {
    const outputs = await provider.fetchUTxOs(tx);
    const out = outputs.find((u) => u.output.amount.some((a) => a.unit === pool.unit));
    if (!out || !out.output.plutusData) {
      snapshotCache.set(key, null);
      return null;
    }
    const lovelace = BigInt(out.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
    const keyAddresses: [string, string][] = [];
    for (const u of outputs) {
      try {
        const { pubKeyHash, stakeCredentialHash } = deserializeAddress(u.output.address);
        if (pubKeyHash && stakeCredentialHash) keyAddresses.push([pubKeyHash, u.output.address]);
      } catch {
        /* not a key address */
      }
    }
    const snap = { tx, time, datum: decodePoolDatum(out.output.plutusData), balance: lovelace, keyAddresses };
    snapshotCache.set(key, snap);
    return snap;
  } catch {
    return null; // not cached: try again next time
  }
}

/** Rebuild a pool's history (oldest first). */
export async function fetchPoolHistory(
  provider: AppProvider,
  kind: ProviderKind,
  pool: PoolState,
): Promise<PoolHistory> {
  const txs = await listTxs(provider, kind, pool.address);
  // The creation transaction pays the script address too, so it is listed.
  txs.sort((a, b) => a.time - b.time);
  const snaps: Snapshot[] = [];
  for (let i = 0; i < txs.length; i += 6) {
    const batch = await Promise.all(txs.slice(i, i + 6).map((t) => snapshot(provider, pool, t.tx, t.time)));
    for (const s of batch) if (s) snaps.push(s);
  }
  return diffSnapshots(snaps);
}

export function diffSnapshots(snaps: Snapshot[]): PoolHistory {
  const events: PoolEvent[] = [];
  const claims = new Map<number, ClaimRecord>();
  const addresses = new Map<string, string>();
  let prev: Snapshot | null = null;
  for (const s of snaps) {
    for (const [key, address] of s.keyAddresses) addresses.set(key, address);
    if (prev === null) {
      events.push({ kind: "created", tx: s.tx, time: s.time });
      for (const c of s.datum.claims) claims.set(c.id, { claim: c, outcome: "open", votes: [] });
      prev = s;
      continue;
    }
    const before = new Set(prev.datum.members.map((m) => m.key));
    for (const m of s.datum.members) {
      if (!before.has(m.key)) events.push({ kind: "joined", tx: s.tx, time: s.time, member: m.key });
    }
    const prevClaims = new Map(prev.datum.claims.map((c) => [c.id, c]));
    const nextClaims = new Map(s.datum.claims.map((c) => [c.id, c]));
    for (const c of s.datum.claims) {
      const old = prevClaims.get(c.id);
      if (!old) {
        events.push({ kind: "filed", tx: s.tx, time: s.time, claim: c });
        claims.set(c.id, { claim: c, outcome: "open", filedTx: s.tx, votes: [] });
        continue;
      }
      const record = claims.get(c.id) ?? { claim: c, outcome: "open" as const, votes: [] };
      for (const v of c.approvals.filter((k) => !old.approvals.includes(k))) {
        events.push({ kind: "voted", tx: s.tx, time: s.time, claimId: c.id, voter: v, approve: true });
        record.votes.push({ voter: v, approve: true, tx: s.tx, time: s.time });
      }
      for (const v of c.rejections.filter((k) => !old.rejections.includes(k))) {
        events.push({ kind: "voted", tx: s.tx, time: s.time, claimId: c.id, voter: v, approve: false });
        record.votes.push({ voter: v, approve: false, tx: s.tx, time: s.time });
      }
      record.claim = c;
      claims.set(c.id, record);
    }
    for (const [id, c] of prevClaims) {
      if (nextClaims.has(id)) continue;
      const record = claims.get(id) ?? { claim: c, outcome: "open" as const, votes: [] };
      const paid = s.balance < prev.balance;
      record.outcome = paid ? "paid" : "expired";
      record.closedTx = s.tx;
      record.closedAt = s.time;
      claims.set(id, record);
      events.push(
        paid
          ? { kind: "paid", tx: s.tx, time: s.time, claim: c, amount: prev.balance - s.balance }
          : { kind: "expired", tx: s.tx, time: s.time, claim: c },
      );
    }
    prev = s;
  }
  return { events, claims, addresses };
}
