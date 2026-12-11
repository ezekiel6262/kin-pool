import { useEffect } from "react";

import { Empty, Icon, Identicon, QuorumRing, Skeleton } from "../components/ui";
import { ada, countdown, dateShort, plural, poolSlug, short } from "../lib/format";
import { myStatus, viewClaim } from "../lib/pool";
import { Link } from "../router";
import { useApp } from "../state";
import { NeedsProvider, PoolCard } from "./shared";

export function Dashboard() {
  const { wallet, pools, now, history, loadHistory, setShowWallets, provider, loading } = useApp();
  const me = wallet?.key ?? null;
  const mine = me ? pools.filter((p) => p.pool.datum.members.some((m) => m.key === me)) : [];

  useEffect(() => {
    for (const p of mine) void loadHistory(p.pool);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mine.length, loadHistory]);

  useEffect(() => {
    if (location.hash === "#votes") document.getElementById("votes")?.scrollIntoView();
  }, []);

  if (!provider) return <div className="wrap page"><NeedsProvider /></div>;
  if (!wallet || !me)
    return (
      <div className="wrap page">
        <Empty title="Your pools, votes and claims">
          Connect a wallet to see where you're covered and which claims need your vote.
          <div><button className="btn btn-green" onClick={() => setShowWallets(true)}>Connect wallet</button></div>
        </Empty>
      </div>
    );

  const toVote = mine.flatMap(({ pool, name }) =>
    pool.datum.claims
      .map((c) => viewClaim(pool, c, now))
      .filter((v) => v.status === "voting" && v.pending.includes(me))
      .map((view) => ({ pool, name, view })),
  );
  const covered = mine.filter((p) => myStatus(p.pool, me, now).kind !== "waiting").length;
  const claims = mine.flatMap(({ pool, name }) => {
    const h = history(pool);
    const records = h ? [...h.claims.values()] : pool.datum.claims.map((claim) => ({ claim, outcome: "open" as const, closedAt: undefined }));
    return records.filter((r) => r.claim.claimant === me).map((r) => ({ pool, name, r }));
  });
  const premiums = mine.reduce((s, p) => s + p.pool.datum.config.premium, 0n);
  const received = claims.filter((c) => c.r.outcome === "paid").reduce((s, c) => s + c.r.claim.amount, 0n);

  return (
    <div className="wrap page">
      <div className="dash-head">
        <Identicon hex={me} size={48} you />
        <div>
          <div className="eyebrow">{wallet.name}</div>
          <h1 className="h page-title">
            {mine.length === 0 ? "You're not in a pool yet" : `You're covered in ${plural(covered, "pool")}`}
          </h1>
          {mine.length > covered && <p className="muted">{plural(mine.length - covered, "pool")} still in the waiting period.</p>}
        </div>
      </div>

      <section className="card dark" id="votes">
        <div className="card-head">
          <h2 className="h card-title">Needs your vote</h2>
          <span className="tag tag-gold">{toVote.length}</span>
        </div>
        {toVote.length === 0 ? (
          <p className="dark-sub">Nothing to vote on. Claims from your pools show up here.</p>
        ) : (
          <div className="vote-list">
            {toVote.map(({ pool, name, view }) => (
              <Link key={`${pool.policyId}-${view.claim.id}`} to={`/pool/${poolSlug(pool.seed)}/claim/${view.claim.id}`} className="vote-row">
                <QuorumRing view={view} me={me} size={64} dark />
                <div className="grow">
                  <b>{ada(view.claim.amount)}</b> · {name}
                  <div className="small dark-sub">From {short(view.claim.claimant, 6, 4)} · {countdown(view.msLeft)} left</div>
                </div>
                <Icon name="chevron" />
              </Link>
            ))}
          </div>
        )}
      </section>

      <div className="grid-2 tiles">
        <div className="card tile"><div className="lbl">Premiums paid</div><div className="h money">{ada(premiums)}</div></div>
        <div className="card tile"><div className="lbl">Payouts received</div><div className="h money">{ada(received)}</div></div>
      </div>

      <section>
        <div className="row-between">
          <h2 className="h section-sub">My pools</h2>
          <Link to="/pools" className="link-btn small">Find more</Link>
        </div>
        {loading && pools.length === 0 ? (
          <Skeleton h={200} />
        ) : mine.length === 0 ? (
          <div className="card quiet">
            Join a pool from <Link to="/pools">Explore</Link>, open one by link, or <Link to="/create">start your own</Link>.
          </div>
        ) : (
          <div className="grid-3">{mine.map((p) => <PoolCard key={p.pool.policyId} entry={p} mine />)}</div>
        )}
      </section>

      <section>
        <h2 className="h section-sub">My claims</h2>
        {claims.length === 0 ? (
          <div className="card quiet">You haven't filed a claim.</div>
        ) : (
          <div className="card list">
            {claims.map(({ pool, name, r }) => {
              const live = r.outcome === "open" ? viewClaim(pool, r.claim, now) : null;
              return (
                <Link key={`${pool.policyId}-${r.claim.id}`} to={`/pool/${poolSlug(pool.seed)}/claim/${r.claim.id}`} className="list-row">
                  <div className="grow">
                    <b>{ada(r.claim.amount)}</b> <span className="muted">· {name}</span>
                    <div className="small muted">Filed {dateShort(r.claim.filedAt)}</div>
                  </div>
                  {r.outcome === "paid" ? (
                    <span className="tag tag-mint">Paid</span>
                  ) : r.outcome === "expired" ? (
                    <span className="tag tag-grey">Expired</span>
                  ) : live?.status === "approved" ? (
                    <span className="tag tag-mint">Ready to pay out</span>
                  ) : live?.status === "expired" ? (
                    <span className="tag tag-grey">Voting closed</span>
                  ) : (
                    <span className="tag tag-gold">{live ? `${live.approvals}/${Number.isFinite(live.needed) ? live.needed : "–"} approvals` : "Open"}</span>
                  )}
                </Link>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
