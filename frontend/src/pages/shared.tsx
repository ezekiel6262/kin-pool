import { evidenceText, type PoolState } from "kin-pool-off-chain";
import { useEffect, useState } from "react";

import { EXPLORER } from "../components/chrome";
import { ClaimBadge, Icon, Mark } from "../components/ui";
import { ada, formatPoolId, message, plural, poolColors, poolSlug, seedFromSlug } from "../lib/format";
import { coverCount, viewClaim } from "../lib/pool";
import { Link } from "../router";
import { type ListedPool, useApp } from "../state";

export function PoolMark({ pool, size = 44 }: { pool: PoolState; size?: number }) {
  const { tint, ink } = poolColors(pool.policyId);
  return (
    <span className="pool-mark" style={{ background: tint, width: size, height: size }}>
      <Mark size={size * 0.7} pot={ink} ring={ink} />
    </span>
  );
}

export const isInviteOnly = (pool: PoolState) => pool.datum.config.curator !== null;

export function MembershipTag({ pool }: { pool: PoolState }) {
  return isInviteOnly(pool) ? (
    <span className="tag tag-gold">
      <Icon name="lock" size={12} /> Invite-only
    </span>
  ) : (
    <span className="tag tag-mint">Open to join</span>
  );
}

/** Pool card for Explore and the dashboard. */
export function PoolCard({ entry, mine }: { entry: ListedPool; mine?: boolean }) {
  const { now } = useApp();
  const { pool, name } = entry;
  const c = pool.datum.config;
  const open = pool.datum.claims.filter((cl) => viewClaim(pool, cl, now).status !== "expired").length;
  const cover = coverCount(pool);
  return (
    <Link to={`/pool/${poolSlug(pool.seed)}`} className="card pool-card">
      <div className="pool-card-head">
        <PoolMark pool={pool} />
        <div className="grow">
          <div className="h pool-card-name">{name}</div>
          <div className="muted small">{plural(pool.datum.members.length, "member")}</div>
        </div>
        {mine ? <span className="tag tag-gold">Member</span> : <MembershipTag pool={pool} />}
      </div>
      <div className="pool-card-pot">
        <div>
          <div className="lbl">In the pot</div>
          <div className="h money">{ada(pool.balance, 0)}</div>
        </div>
        {open > 0 && <span className="tag tag-gold">{plural(open, "open claim")}</span>}
      </div>
      <div className="cover-bar" aria-hidden>
        <span style={{ width: `${Math.min(100, cover * 20)}%` }} />
      </div>
      <div className="small muted">Funds cover {plural(cover, "max claim")}</div>
      <div className="pool-card-foot">
        <span>
          <span className="lbl">Premium</span> <b className="mono">{ada(c.premium)}</b>
        </span>
        <span>
          <span className="lbl">Max payout</span> <b className="mono">{ada(c.maxPayout)}</b>
        </span>
      </div>
    </Link>
  );
}

/** Resolve a pool from a URL slug, fetching it if it isn't listed yet. */
export function usePoolBySlug(slug: string): { entry: ListedPool | null; error: string | null; loading: boolean } {
  const { pools, getPool, reader } = useApp();
  const seed = seedFromSlug(slug);
  const id = seed ? formatPoolId(seed) : null;
  const listed = id ? pools.find((p) => formatPoolId(p.pool.seed) === id) ?? null : null;
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!listed);
  useEffect(() => {
    if (!seed) {
      setError("That isn't a pool link.");
      setLoading(false);
      return;
    }
    if (listed || !reader) {
      setLoading(!listed && !reader);
      return;
    }
    let live = true;
    setLoading(true);
    getPool(seed)
      .then((p) => {
        if (!live) return;
        setError(p ? null : "No pool found at this id. It may be on another network, or the link is incomplete.");
      })
      .catch((err) => live && setError(message(err)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, !!listed, reader]);
  return { entry: listed, error, loading: loading && !listed };
}

export function TxLink({ tx, label }: { tx: string; label?: string }) {
  return (
    <a className="mono tx-link" href={`${EXPLORER}/transaction/${tx}`} target="_blank" rel="noreferrer">
      {label ?? `${tx.slice(0, 6)}…${tx.slice(-4)}`} <Icon name="external" size={12} />
    </a>
  );
}

/** Evidence as a link when it is one (http(s) or ipfs), else plain text. */
export function Evidence({ hex }: { hex: string }) {
  const text = evidenceText(hex);
  if (!text) return <span className="muted">None given</span>;
  const url = /^https?:\/\//.test(text) ? text : /^ipfs:\/\//.test(text) ? `https://ipfs.io/ipfs/${text.slice(7)}` : null;
  return url ? (
    <a href={url} target="_blank" rel="noreferrer noopener" className="evidence">
      {text} <Icon name="external" size={12} />
    </a>
  ) : (
    <span className="evidence">{text}</span>
  );
}

export { ClaimBadge };

/** Shared notice when no provider or no deployment is configured. */
export function NeedsProvider() {
  const { setShowProvider, deployed } = useApp();
  if (!deployed)
    return (
      <div className="alert alert-gold">
        No deployment record for this network. Run <code>just deploy</code> in <code>off-chain/</code>, or switch network.
      </div>
    );
  return (
    <div className="alert alert-gold">
      Add a Blockfrost project id or use Koios to read the chain.{" "}
      <button className="link-btn" onClick={() => setShowProvider(true)}>
        Choose a data provider
      </button>
    </div>
  );
}
