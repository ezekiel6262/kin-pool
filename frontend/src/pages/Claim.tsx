import { useEffect } from "react";

import { ClaimBadge, Empty, Icon, Identicon, QuorumRing, Skeleton } from "../components/ui";
import { ada, countdown, dateTime, plural, poolSlug } from "../lib/format";
import { viewClaim } from "../lib/pool";
import { Link } from "../router";
import { useApp } from "../state";
import { ClaimActions, who } from "./Pool";
import { Evidence, NeedsProvider, TxLink, usePoolBySlug } from "./shared";

export function ClaimPage({ slug, claimId }: { slug: string; claimId: number }) {
  const { provider, wallet, now, history, loadHistory } = useApp();
  const { entry, error, loading } = usePoolBySlug(slug);
  useEffect(() => {
    if (entry) void loadHistory(entry.pool);
  }, [entry, loadHistory]);

  if (!provider) return <div className="wrap page"><NeedsProvider /></div>;
  if (loading) return <div className="wrap page"><Skeleton h={400} /></div>;
  if (!entry) return <div className="wrap page"><Empty title="Pool not found">{error}</Empty></div>;

  const { pool, name } = entry;
  const me = wallet?.key ?? null;
  const h = history(pool);
  const record = h?.claims.get(claimId);
  const live = pool.datum.claims.find((c) => c.id === claimId);
  const claim = live ?? record?.claim;
  const back = (
    <nav className="crumbs small" aria-label="Breadcrumb">
      <Link to="/pools">Explore</Link> <Icon name="chevron" size={12} />
      <Link to={`/pool/${poolSlug(pool.seed)}`}>{name}</Link> <Icon name="chevron" size={12} /> <span>Claim #{claimId}</span>
    </nav>
  );
  if (!claim)
    return (
      <div className="wrap page">
        {back}
        {h ? <Empty title="Claim not found">This pool has no claim #{claimId}.</Empty> : <Skeleton h={300} />}
      </div>
    );

  const view = viewClaim(pool, claim, now);
  const outcome = live ? null : record?.outcome;
  const needed = Number.isFinite(view.needed) ? view.needed : null;

  let banner = null;
  if (outcome === "paid")
    banner = <div className="banner banner-mint"><Icon name="check" /> Paid out {ada(claim.amount)} to {who(claim.claimant, me)}{record?.closedAt ? ` on ${dateTime(record.closedAt)}` : ""}.</div>;
  else if (outcome === "expired")
    banner = <div className="banner banner-grey"><Icon name="clock" /> Expired without enough approvals. The funds stayed in the pool.</div>;
  else if (view.status === "approved")
    banner = <div className="banner banner-green"><Icon name="check" /> Approved: ready to pay out.</div>;
  else if (view.status === "expired")
    banner = <div className="banner banner-grey"><Icon name="clock" /> Voting closed without enough approvals.</div>;

  // Voters: live claims know everyone eligible; closed ones only who voted.
  const voters = live
    ? view.eligible
    : [...new Set([...claim.approvals, ...claim.rejections, ...(record?.votes.map((v) => v.voter) ?? [])])];
  const voteTx = new Map(record?.votes.map((v) => [v.voter, v]) ?? []);

  return (
    <div className="wrap page">
      {back}
      {banner}
      <div className="pool-grid">
        <div className="stack-lg">
          {live ? (
            bigCard()
          ) : (
            <div className="card claim-card big">
              <div className="claim-card-body">
                <QuorumRing view={view} me={me} size={200} />
                <div className="grow stack-sm">
                  <div className="h money">{ada(claim.amount)}</div>
                  <div className="row small"><Identicon hex={claim.claimant} size={24} you={claim.claimant === me} /> Filed by <b>{who(claim.claimant, me)}</b></div>
                  <div className="small"><span className="lbl">Evidence</span> <Evidence hex={claim.evidence} /></div>
                </div>
              </div>
            </div>
          )}

          <section>
            <h2 className="h section-sub">Votes</h2>
            <div className="card list">
              {voters.length === 0 && <div className="muted small">No one could vote on this claim.</div>}
              {voters.map((k) => {
                const v = claim.approvals.includes(k) ? "approve" : claim.rejections.includes(k) ? "reject" : null;
                const t = voteTx.get(k);
                return (
                  <div key={k} className="list-row">
                    <Identicon hex={k} size={28} you={k === me} />
                    <div className="grow mono small">{who(k, me)}</div>
                    {v === "approve" ? <span className="tag tag-mint">Approved</span> : v === "reject" ? <span className="tag tag-clay">Rejected</span> : <span className="tag tag-grey">{live && view.status === "voting" ? "Not voted yet" : "Didn't vote"}</span>}
                    {t && <TxLink tx={t.tx} label="tx" />}
                  </div>
                );
              })}
            </div>
          </section>
        </div>

        <aside className="stack-lg">
          <div className="card">
            <h2 className="h card-title">Details</h2>
            <dl className="rules">
              <dt>Status</dt><dd>{outcome ? (outcome === "paid" ? "Paid" : "Expired") : <ClaimBadge view={view} />}</dd>
              <dt>Eligible voters</dt><dd>{live ? view.eligible.length : "–"}</dd>
              <dt>Quorum</dt><dd className="mono">{pool.datum.config.quorumBps / 100}%{needed !== null && live ? ` = ${needed}` : ""}</dd>
              <dt>Filed</dt><dd>{dateTime(claim.filedAt)}</dd>
              {outcome ? (
                <><dt>{outcome === "paid" ? "Paid out" : "Closed"}</dt><dd>{record?.closedAt ? dateTime(record.closedAt) : "–"}</dd></>
              ) : (
                <><dt>{now > claim.deadline ? "Voting closed" : "Voting closes"}</dt><dd>{dateTime(claim.deadline)}{now < claim.deadline ? ` (in ${countdown(claim.deadline - now)})` : ""}</dd></>
              )}
              {live && view.status === "approved" && <><dt>Pool after payout</dt><dd className="mono">{ada(pool.balance - claim.amount)}</dd></>}
            </dl>
          </div>
          <div className="card">
            <h2 className="h card-title">Timeline</h2>
            <ol className="timeline small">
              <li>
                <b>Filed</b> · {dateTime(claim.filedAt)} {record?.filedTx && <TxLink tx={record.filedTx} label="tx" />}
              </li>
              {record?.votes.map((v) => (
                <li key={v.tx + v.voter}>
                  <b>{who(v.voter, me)}</b> {v.approve ? "approved" : "rejected"} · {dateTime(v.time)}
                </li>
              ))}
              {outcome && (
                <li>
                  <b>{outcome === "paid" ? "Paid out" : "Closed as expired"}</b> {record?.closedAt ? `· ${dateTime(record.closedAt)}` : ""} {record?.closedTx && <TxLink tx={record.closedTx} label="tx" />}
                </li>
              )}
              {!h && <li className="muted">Loading history…</li>}
            </ol>
            {live && <p className="small muted">{plural(view.pending.length, "voter")} still to vote.</p>}
          </div>
        </aside>
      </div>
    </div>
  );

  function bigCard() {
    return (
      <div className="card claim-card big">
        <div className="claim-card-body">
          <QuorumRing view={view} me={me} size={200} />
          <div className="grow stack-sm">
            <div className="h money">{ada(claim!.amount)}</div>
            <div className="row small"><Identicon hex={claim!.claimant} size={24} you={claim!.claimant === me} /> Filed by <b>{who(claim!.claimant, me)}</b></div>
            <div className="small"><span className="lbl">Evidence</span> <Evidence hex={claim!.evidence} /></div>
            <div className="small muted">
              {view.eligible.length} eligible × {pool.datum.config.quorumBps / 100}% = {needed ?? "–"} approvals
              {view.status === "voting" && ` · ${countdown(view.msLeft)} left`}
            </div>
          </div>
        </div>
        <ClaimActions pool={pool} view={view} />
      </div>
    );
  }
}
