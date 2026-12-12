import {
  type Claim,
  evidenceHex,
  MAX_EVIDENCE_BYTES,
  type PoolState,
} from "kin-pool-off-chain";
import { useEffect, useState } from "react";

import { rememberPool } from "../chain";
import { EXPLORER } from "../components/chrome";
import { ClaimBadge, Empty, Icon, Identicon, Modal, QuorumRing, Skeleton } from "../components/ui";
import {
  ada,
  ago,
  countdown,
  dateShort,
  dateTime,
  formatPoolId,
  period,
  plural,
  poolSlug,
  short,
  toLovelace,
} from "../lib/format";
import type { PoolEvent } from "../lib/history";
import { type ClaimView, coverCount, joinCost, myStatus, viewClaim } from "../lib/pool";
import { Link, navigate } from "../router";
import { type ListedPool, useApp } from "../state";
import { Evidence, MembershipTag, NeedsProvider, PoolMark, TxLink, usePoolBySlug } from "./shared";

export function who(key: string, me: string | null | undefined) {
  return key === me ? "You" : short(key, 6, 4);
}

export function PoolPage({ slug }: { slug: string }) {
  const { provider } = useApp();
  const { entry, error, loading } = usePoolBySlug(slug);
  if (!provider) return <div className="wrap page"><NeedsProvider /></div>;
  if (loading)
    return (
      <div className="wrap page">
        <Skeleton h={140} />
        <div className="pool-grid"><Skeleton h={320} /><Skeleton h={320} /></div>
      </div>
    );
  if (!entry)
    return (
      <div className="wrap page">
        <Empty title="Pool not found">{error ?? "This pool isn't on chain."}<div><Link to="/pools" className="btn btn-ghost">Back to Explore</Link></div></Empty>
      </div>
    );
  return <PoolView entry={entry} />;
}

function PoolView({ entry }: { entry: ListedPool }) {
  const { pool, name } = entry;
  const app = useApp();
  const { wallet, now, history, loadHistory, params } = app;
  const [joining, setJoining] = useState(false);
  const [filing, setFiling] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    void loadHistory(pool);
  }, [pool, loadHistory]);

  const h = history(pool);
  const me = wallet?.key ?? null;
  const status = myStatus(pool, me, now);
  const views = pool.datum.claims.map((c) => viewClaim(pool, c, now));
  const focus = views.find((v) => v.status !== "expired") ?? views[0];
  const closed = h ? [...h.claims.values()].filter((r) => r.outcome !== "open").reverse() : [];

  const share = async () => {
    const url = `${location.origin}/pool/${poolSlug(pool.seed)}`;
    try {
      if (navigator.share) await navigator.share({ title: name, url });
      else {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      /* cancelled */
    }
  };

  return (
    <div className="wrap page">
      <nav className="crumbs small" aria-label="Breadcrumb">
        <Link to="/pools">Explore</Link> <Icon name="chevron" size={12} /> <span>{name}</span>
      </nav>
      <div className="pool-head">
        <PoolMark pool={pool} size={64} />
        <div className="grow">
          <h1 className="h page-title">{name}</h1>
          <div className="row-wrap small">
            <MembershipTag pool={pool} />
            <span className="tag tag-grey">{plural(pool.datum.members.length, "member")}</span>
            <span className="mono muted">{short(formatPoolId(pool.seed), 8, 4)}</span>
          </div>
        </div>
        <div className="pot">
          <div className="lbl">In the pot</div>
          <div className="h pot-num">{ada(pool.balance)}</div>
          <div className="small muted">Covers {plural(coverCount(pool), "max claim")}</div>
        </div>
        <div className="pool-head-actions">
          <button className="btn btn-ghost" onClick={share}>
            <Icon name="share" size={16} /> {copied ? "Link copied" : "Share"}
          </button>
          <a className="btn btn-ghost" href={`${EXPLORER}/address/${pool.address}`} target="_blank" rel="noreferrer">
            Verify on chain <Icon name="external" size={14} />
          </a>
        </div>
      </div>

      <div className="pool-grid">
        <div className="stack-lg">
          <section>
            <h2 className="h section-sub">Open claims</h2>
            {views.length === 0 ? (
              <div className="card quiet">No open claims. When a member has a loss, their claim shows up here for everyone to vote on.</div>
            ) : (
              views.map((v) => <ClaimCard key={v.claim.id} pool={pool} view={v} />)
            )}
          </section>

          <section>
            <h2 className="h section-sub">Claim history</h2>
            {!h ? (
              <Skeleton h={60} />
            ) : closed.length === 0 ? (
              <div className="card quiet">No closed claims yet.</div>
            ) : (
              <div className="card list">
                {closed.map((r) => (
                  <Link key={r.claim.id} to={`/pool/${poolSlug(pool.seed)}/claim/${r.claim.id}`} className="list-row">
                    <Identicon hex={r.claim.claimant} size={32} you={r.claim.claimant === me} />
                    <div className="grow">
                      <b>{ada(r.claim.amount)}</b> <span className="muted">· {who(r.claim.claimant, me)} · claim #{r.claim.id}</span>
                      <div className="small muted">{r.closedAt ? dateShort(r.closedAt) : ""}</div>
                    </div>
                    {r.outcome === "paid" ? <span className="tag tag-mint">Paid</span> : <span className="tag tag-grey">Expired</span>}
                  </Link>
                ))}
              </div>
            )}
          </section>

          <section>
            <h2 className="h section-sub">Activity</h2>
            {!h ? <Skeleton h={120} /> : <Activity events={h.events} me={me} now={now} pool={pool} />}
          </section>
        </div>

        <aside className="stack-lg">
          <StatusCard pool={pool} status={status} onJoin={() => setJoining(true)} onFile={() => setFiling(true)} />
          <div className="card">
            <div className="card-head">
              <h2 className="h card-title">The rules</h2>
              <span className="tag tag-grey"><Icon name="lock" size={12} /> Permanent</span>
            </div>
            <dl className="rules">
              <dt>Premium</dt><dd className="mono">{ada(pool.datum.config.premium)}</dd>
              <dt>Max payout per claim</dt><dd className="mono">{ada(pool.datum.config.maxPayout)}</dd>
              <dt>Quorum</dt><dd>{pool.datum.config.quorumBps / 100}% of eligible members</dd>
              <dt>Voting window</dt><dd>{period(pool.datum.config.voteWindowMs)}</dd>
              <dt>Waiting period</dt><dd>{period(pool.datum.config.waitingPeriodMs)}</dd>
              <dt>Joining</dt><dd>{pool.datum.config.curator ? "Invite-only (a curator co-signs)" : "Open to anyone"}</dd>
              {params && <><dt>Protocol fee</dt><dd>{params.feeBps / 100}% of the premium</dd></>}
            </dl>
          </div>
          <Members pool={pool} focus={focus?.claim} me={me} />
        </aside>
      </div>

      {joining && <JoinSheet entry={entry} onClose={() => setJoining(false)} />}
      {filing && <FileClaimSheet pool={pool} onClose={() => setFiling(false)} />}
    </div>
  );
}

/** The dark "Your status" card: what you can do in this pool right now. */
function StatusCard({ pool, status, onJoin, onFile }: { pool: PoolState; status: ReturnType<typeof myStatus>; onJoin: () => void; onFile: () => void }) {
  const { setShowWallets, now, params } = useApp();
  const paused = params?.paused ?? false;
  const cost = joinCost(pool, params);
  let body;
  switch (status.kind) {
    case "noWallet":
      body = (
        <>
          <div className="h status-title">See where you stand</div>
          <p>Connect a wallet to join, vote or claim.</p>
          <button className="btn btn-gold wide" onClick={() => setShowWallets(true)}>Connect wallet</button>
        </>
      );
      break;
    case "notMember":
      body = status.inviteOnly ? (
        <>
          <div className="h status-title">Invite-only pool</div>
          <p>New members join together with the pool's curator, who co-signs the transaction. Ask them to add you.</p>
          <div className="small mono status-sub">Curator {short(pool.datum.config.curator ?? "", 8, 6)}</div>
        </>
      ) : (
        <>
          <div className="h status-title">Join for {ada(cost.premium)}</div>
          <p>Pay the premium once. After {period(pool.datum.config.waitingPeriodMs) === "none" ? "a few minutes" : period(pool.datum.config.waitingPeriodMs)} you're covered up to {ada(pool.datum.config.maxPayout)} per claim, and you vote on others' claims.</p>
          <button className="btn btn-gold wide" onClick={onJoin} disabled={paused}>Join this pool</button>
        </>
      );
      break;
    case "waiting": {
      const total = status.until - status.joinedAt;
      const done = total > 0 ? Math.min(1, (now - status.joinedAt) / total) : 1;
      body = (
        <>
          <div className="h status-title">You're in. Cover starts in {countdown(status.until - now)}</div>
          <div className="progress" aria-hidden><span style={{ width: `${done * 100}%` }} /></div>
          <p>New members wait before they can claim. You can already vote on claims filed after you joined.</p>
        </>
      );
      break;
    }
    case "canClaim":
      body = (
        <>
          <div className="h status-title"><Icon name="check" size={20} /> You're covered</div>
          <p>Up to {ada(pool.datum.config.maxPayout)} per claim, decided by your pool's vote.</p>
          <button className="btn btn-gold wide" onClick={onFile} disabled={paused}>File a claim</button>
        </>
      );
      break;
    case "myClaim":
      body = (
        <>
          <div className="h status-title">Your claim for {ada(status.view.claim.amount)}</div>
          <p>
            {status.view.approvals} of {Number.isFinite(status.view.needed) ? status.view.needed : "–"} approvals.{" "}
            {status.view.status === "voting" ? `Voting closes in ${countdown(status.view.msLeft)}.` : status.view.status === "approved" ? "Approved: ready to pay out." : "Voting has closed."}
          </p>
          <Link className="btn btn-gold wide" to={`/pool/${poolSlug(pool.seed)}/claim/${status.view.claim.id}`}>Open your claim</Link>
        </>
      );
      break;
    case "vote":
      body = (
        <>
          <div className="h status-title">Your vote is needed</div>
          <p>{ada(status.view.claim.amount)} claim from {short(status.view.claim.claimant, 6, 4)}. {countdown(status.view.msLeft)} left.</p>
          <Link className="btn btn-gold wide" to={`/pool/${poolSlug(pool.seed)}/claim/${status.view.claim.id}`}>Review and vote</Link>
        </>
      );
      break;
  }
  return (
    <div className="card dark status">
      <div className="lbl">Your status</div>
      {body}
      {paused && status.kind !== "noWallet" && <div className="small status-sub">The protocol is paused: joins, claims and payouts are on hold.</div>}
    </div>
  );
}

/** One open claim: ring, amount, claimant, and the action that fits. */
export function ClaimCard({ pool, view, big = false }: { pool: PoolState; view: ClaimView; big?: boolean }) {
  const { wallet } = useApp();
  const me = wallet?.key ?? null;
  const c = view.claim;
  return (
    <div className={`card claim-card ${big ? "big" : ""}`}>
      <div className="claim-card-body">
        <QuorumRing view={view} me={me} size={big ? 200 : 150} />
        <div className="grow stack-sm">
          <div className="row-wrap">
            <ClaimBadge view={view} />
            {view.status === "voting" && <span className="small muted"><Icon name="clock" size={14} /> closes in {countdown(view.msLeft)}</span>}
          </div>
          <div className="h money">{ada(c.amount)}</div>
          <div className="row small">
            <Identicon hex={c.claimant} size={24} you={c.claimant === me} /> Filed by <b>{who(c.claimant, me)}</b> · {dateTime(c.filedAt)}
          </div>
          <div className="small"><span className="lbl">Evidence</span> <Evidence hex={c.evidence} /></div>
          <div className="small muted">
            {plural(view.eligible.length, "eligible voter")} · {pool.datum.config.quorumBps / 100}% quorum ={" "}
            {Number.isFinite(view.needed) ? plural(view.needed, "approval") : "no one can vote"}
            {view.rejections > 0 && ` · ${plural(view.rejections, "rejection")}`}
          </div>
          {!big && <Link className="link-btn small" to={`/pool/${poolSlug(pool.seed)}/claim/${c.id}`}>Claim details <Icon name="arrow" size={14} /></Link>}
        </div>
      </div>
      <ClaimActions pool={pool} view={view} />
    </div>
  );
}

export function ClaimActions({ pool, view }: { pool: PoolState; view: ClaimView }) {
  const { wallet, run, params, setShowWallets, tx, history } = useApp();
  const me = wallet?.key ?? null;
  const c = view.claim;
  // Pay to the claimant's wallet address (with its stake part) when known.
  const payTo = c.claimant === me ? wallet?.address : history(pool)?.addresses.get(c.claimant);
  const busy = tx !== null && tx.step !== "confirmed" && tx.step !== "failed";
  const paused = params?.paused ?? false;
  const myVote = me ? (c.approvals.includes(me) ? "approve" : c.rejections.includes(me) ? "reject" : null) : null;

  if (view.status === "approved")
    return (
      <div className="claim-actions">
        <span className="small">Approved. Anyone can send the payout to the claimant.</span>
        <button
          className="btn btn-green"
          disabled={busy || paused}
          onClick={() => (me ? void run("Pay out claim", (k) => k.payout(pool.seed, c.id, { to: payTo }), { done: `${ada(c.amount)} sent to the claimant` }) : setShowWallets(true))}
        >
          Pay out {ada(c.amount)}
        </button>
      </div>
    );
  if (view.status === "expired")
    return (
      <div className="claim-actions">
        <span className="small">Voting closed without enough approvals. Close the claim to free the claimant to file again.</span>
        <button className="btn btn-ghost" disabled={busy} onClick={() => (me ? void run("Close expired claim", (k) => k.expire(pool.seed, c.id), { done: "Claim closed. The funds stay in the pool." }) : setShowWallets(true))}>
          Close claim
        </button>
      </div>
    );
  if (!me)
    return (
      <div className="claim-actions">
        <span className="small muted">Members who joined before this claim can vote.</span>
        <button className="btn btn-ghost" onClick={() => setShowWallets(true)}>Connect to vote</button>
      </div>
    );
  if (myVote)
    return (
      <div className="claim-actions">
        <span className={`small result ${myVote}`}>
          <Icon name={myVote === "approve" ? "check" : "close"} size={14} /> You {myVote === "approve" ? "approved" : "rejected"} this claim. Votes are final.
        </span>
      </div>
    );
  if (view.pending.includes(me))
    return (
      <div className="claim-actions">
        <span className="small">{view.cannotPass ? "This claim can no longer reach quorum, but you can still vote." : "Your vote is needed."}</span>
        <div className="row">
          <button className="btn btn-clay-ghost" disabled={busy} onClick={() => void run("Reject claim", (k) => k.vote(pool.seed, c.id, false), { done: "Your rejection is recorded" })}>
            Reject
          </button>
          <button className="btn btn-green" disabled={busy} onClick={() => void run("Approve claim", (k) => k.vote(pool.seed, c.id, true), { done: "Your approval is recorded" })}>
            Approve {ada(c.amount)}
          </button>
        </div>
      </div>
    );
  return (
    <div className="claim-actions">
      <span className="small muted">
        {c.claimant === me ? "You can't vote on your own claim." : pool.datum.members.some((m) => m.key === me) ? "You joined after this claim was filed, so you can't vote on it." : "Only members who joined before this claim can vote."}
      </span>
    </div>
  );
}

function Members({ pool, focus, me }: { pool: PoolState; focus?: Claim; me: string | null }) {
  const [all, setAll] = useState(false);
  const members = [...pool.datum.members].sort((a, b) => (a.key === me ? -1 : b.key === me ? 1 : a.joinedAt - b.joinedAt));
  const list = all ? members : members.slice(0, 8);
  return (
    <div className="card">
      <div className="card-head">
        <h2 className="h card-title">Members</h2>
        <span className="muted small">{pool.datum.members.length}</span>
      </div>
      {members.length === 0 ? (
        <p className="muted small">No members yet. Be the first to join.</p>
      ) : (
        <ul className="members">
          {list.map((m) => {
            let tag = null;
            if (focus) {
              if (m.key === focus.claimant) tag = <span className="tag tag-gold">Claimant</span>;
              else if (focus.approvals.includes(m.key)) tag = <span className="tag tag-mint">Approved</span>;
              else if (focus.rejections.includes(m.key)) tag = <span className="tag tag-clay">Rejected</span>;
              else if (m.joinedAt < focus.filedAt) tag = <span className="tag tag-grey">Can vote</span>;
              else tag = <span className="tag tag-grey">Joined after</span>;
            }
            return (
              <li key={m.key}>
                <Identicon hex={m.key} size={28} you={m.key === me} />
                <div className="grow">
                  <div className="mono small">{who(m.key, me)}</div>
                  <div className="small muted">Joined {dateShort(m.joinedAt)}</div>
                </div>
                {tag}
              </li>
            );
          })}
        </ul>
      )}
      {members.length > 8 && (
        <button className="link-btn small" onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${members.length}`}</button>
      )}
      {focus && <div className="small muted members-note">Tags refer to claim #{focus.id}.</div>}
    </div>
  );
}

function Activity({ events, me, now, pool }: { events: PoolEvent[]; me: string | null; now: number; pool: PoolState }) {
  const [more, setMore] = useState(false);
  const list = [...events].reverse();
  const shown = more ? list : list.slice(0, 10);
  if (list.length === 0) return <div className="card quiet">No activity found.</div>;
  const claimLink = (id: number) => `/pool/${poolSlug(pool.seed)}/claim/${id}`;
  return (
    <div className="card list">
      {shown.map((e, i) => {
        let icon: "plus" | "check" | "close" | "votes" | "wallet" | "clock" = "plus";
        let text;
        switch (e.kind) {
          case "created": text = <>Pool created</>; icon = "plus"; break;
          case "joined": text = <><b>{who(e.member, me)}</b> joined</>; icon = "plus"; break;
          case "filed": text = <><b>{who(e.claim.claimant, me)}</b> filed a <Link to={claimLink(e.claim.id)}>{ada(e.claim.amount)} claim</Link></>; icon = "votes"; break;
          case "voted": text = <><b>{who(e.voter, me)}</b> {e.approve ? "approved" : "rejected"} <Link to={claimLink(e.claimId)}>claim #{e.claimId}</Link></>; icon = e.approve ? "check" : "close"; break;
          case "paid": text = <><Link to={claimLink(e.claim.id)}>Claim #{e.claim.id}</Link> paid {ada(e.claim.amount)} to <b>{who(e.claim.claimant, me)}</b></>; icon = "wallet"; break;
          case "expired": text = <><Link to={claimLink(e.claim.id)}>Claim #{e.claim.id}</Link> expired</>; icon = "clock"; break;
        }
        return (
          <div key={`${e.tx}-${i}`} className="list-row">
            <span className={`dot-icon ${e.kind}`}><Icon name={icon} size={14} /></span>
            <div className="grow small">{text}</div>
            <span className="small muted">{ago(e.time, now)}</span>
            <TxLink tx={e.tx} label="tx" />
          </div>
        );
      })}
      {list.length > 10 && <button className="link-btn small" onClick={() => setMore((v) => !v)}>{more ? "Show less" : `Show all ${list.length}`}</button>}
    </div>
  );
}

function JoinSheet({ entry, onClose }: { entry: ListedPool; onClose: () => void }) {
  const { pool, name } = entry;
  const { params, run } = useApp();
  const [ack, setAck] = useState(false);
  const cost = joinCost(pool, params);
  const c = pool.datum.config;
  return (
    <Modal label={`Join ${name}`} onClose={onClose} title={<><div className="lbl">Join</div><h2 className="h sheet-title">{name}</h2></>}>
      <dl className="bill">
        <dt>Premium (to the pool)</dt><dd className="mono">{ada(cost.premium)}</dd>
        {cost.fee > 0n && (
          <>
            <dt>Protocol fee ({(params?.feeBps ?? 0) / 100}%{cost.feeOutput > cost.fee ? `, min. ${ada(cost.feeOutput)} output` : ""})</dt>
            <dd className="mono">{ada(cost.feeOutput)}</dd>
          </>
        )}
        <dt>Network fee</dt><dd className="mono">~{ada(cost.networkFee)}</dd>
        <dt className="bill-total">You pay about</dt><dd className="mono bill-total">{ada(cost.total)}</dd>
      </dl>
      {cost.feeOutput > cost.fee && (
        <p className="small muted">Cardano needs every output to hold at least ₳1.5, so the fee is sent as ₳1.5 even though 1% of the premium is less.</p>
      )}
      <ul className="checks">
        <li><Icon name="check" size={16} /> Covered up to {ada(c.maxPayout)} per claim{c.waitingPeriodMs > 0 ? ` after ${period(c.waitingPeriodMs)}` : " after a few minutes"}</li>
        <li><Icon name="check" size={16} /> You vote on claims filed after you join</li>
        <li><Icon name="check" size={16} /> The rules can't change after you join</li>
      </ul>
      <label className="ack">
        <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
        <span>Premiums aren't refundable. Payouts depend on members' votes.</span>
      </label>
      <button
        className="btn btn-green wide btn-lg"
        disabled={!ack}
        onClick={() => {
          onClose();
          void run("Join pool", (k) => k.join(pool.seed), { done: `Welcome to ${name}`, after: () => rememberPool(name, pool.seed) });
        }}
      >
        Confirm and sign
      </button>
      <p className="small muted center">Your wallet opens next. Nothing is sent until you sign.</p>
    </Modal>
  );
}

function FileClaimSheet({ pool, onClose }: { pool: PoolState; onClose: () => void }) {
  const { run } = useApp();
  const max = pool.datum.config.maxPayout < pool.balance ? pool.datum.config.maxPayout : pool.balance;
  const [amount, setAmount] = useState("");
  const [evidence, setEvidence] = useState("");
  const lovelace = Number(amount) > 0 ? toLovelace(amount) : 0n;
  const evBytes = evidence ? evidenceHex(evidence).length / 2 : 0;
  const errors: string[] = [];
  if (amount && lovelace <= 0n) errors.push("Enter an amount above zero.");
  if (lovelace > pool.datum.config.maxPayout) errors.push(`The most this pool pays per claim is ${ada(pool.datum.config.maxPayout)}.`);
  else if (lovelace > pool.balance) errors.push(`The pool only holds ${ada(pool.balance)}.`);
  if (evBytes > MAX_EVIDENCE_BYTES) errors.push(`Evidence is limited to ${MAX_EVIDENCE_BYTES} bytes: use a short link.`);
  const ok = lovelace > 0n && errors.length === 0;
  return (
    <Modal label="File a claim" onClose={onClose} title={<><div className="lbl">File a claim</div><h2 className="h sheet-title">What happened?</h2></>}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ok) return;
          onClose();
          void run("File claim", (k) => k.fileClaim(pool.seed, lovelace, evidence.trim()), {
            done: "Claim filed. Members can vote now.",
            after: () => navigate(`/pool/${poolSlug(pool.seed)}`),
          });
        }}
      >
        <label className="field">
          Amount
          <div className="input-affix">
            <span>₳</span>
            <input className="in mono" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} placeholder={String(Number(max) / 1e6)} autoFocus />
          </div>
          <span className="hint">Up to {ada(max)}</span>
        </label>
        <label className="field">
          Evidence
          <input className="in" value={evidence} onChange={(e) => setEvidence(e.target.value)} placeholder="Link to a photo, receipt or note (https:// or ipfs://)" />
          <span className="hint">{evBytes}/{MAX_EVIDENCE_BYTES} bytes · stored on chain, public to everyone</span>
        </label>
        <div className="small muted">
          Members who joined before now have {period(pool.datum.config.voteWindowMs)} to vote. It passes at {pool.datum.config.quorumBps / 100}% approval.
        </div>
        {errors.map((e) => <div key={e} className="field-error">{e}</div>)}
        <button className="btn btn-green wide btn-lg" disabled={!ok}>File claim{lovelace > 0n ? ` for ${ada(lovelace)}` : ""}</button>
      </form>
    </Modal>
  );
}
