import { useEffect, useMemo } from "react";

import { EXPLORER, REPO } from "../components/chrome";
import { Icon, Identicon } from "../components/ui";
import { SETTINGS_POLICY } from "../chain";
import { ada, plural } from "../lib/format";
import { Link } from "../router";
import { useApp } from "../state";

const STEPS = [
  ["Gather your people", "Start a pool and set its rules: premium, max payout, how many must agree, how long votes stay open."],
  ["Everyone pays in", "Each member pays the premium into the pool. The contract holds the funds; no one can take them alone."],
  ["Someone has a loss", "A member files a claim with the amount and evidence: a photo, a receipt, a note."],
  ["Members decide", "Members who joined before the claim vote. Reach the quorum and anyone can pay it out to the claimant."],
];

const SAFE = [
  ["No one holds the money", "Funds sit in a smart contract. No admin key, no withdraw button."],
  ["Rules can't change", "Premium, quorum and windows are fixed when the pool starts. Nobody can edit them later."],
  ["No voting on your own claim", "Claimants can't vote, and only members who joined before the claim count."],
  ["Every step is public", "Joins, claims, votes and payouts are transactions anyone can check."],
];

const USES = [
  ["Farming cooperatives", "Cover a failed harvest or a sick animal across the co-op."],
  ["Riders and gig workers", "A stolen bike or a broken phone shouldn't end a week's earnings."],
  ["Diaspora family funds", "Relatives abroad pool for emergencies back home, with every payment on record."],
  ["DAOs and online groups", "Members who never meet can still cover each other, by rules not trust."],
];

export function Landing() {
  const { pools, history, loadHistory, loading } = useApp();

  useEffect(() => {
    for (const p of pools) void loadHistory(p.pool);
  }, [pools, loadHistory]);

  const stats = useMemo(() => {
    let held = 0n;
    let paidCount = 0;
    let paidSum = 0n;
    for (const p of pools) {
      held += p.pool.balance;
      const h = history(p.pool);
      for (const e of h?.events ?? []) {
        if (e.kind === "paid") {
          paidCount++;
          paidSum += e.claim.amount;
        }
      }
    }
    return { held, paidCount, paidSum };
  }, [pools, history]);

  return (
    <>
      <section className="hero wrap">
        <div className="hero-copy">
          <span className="live-pill">
            <span className="live-dot" /> Live on Cardano preprod
          </span>
          <h1 className="h hero-title">
            Insure each other.
            <br />
            <span className="green">No insurer in the middle.</span>
          </h1>
          <p className="lead">
            Kin Pool lets a group of people pay into a shared pot and cover each other's losses. Members vote on every
            claim, and a smart contract pays out when enough of them agree.
          </p>
          <div className="row-wrap">
            <Link to="/create" className="btn btn-green btn-lg">
              Start a pool <Icon name="arrow" />
            </Link>
            <Link to="/pools" className="btn btn-ghost btn-lg">
              Find a pool
            </Link>
          </div>
        </div>
        <ExampleClaim />
      </section>

      <section className="proof">
        <div className="wrap proof-inner">
          <div>
            <div className="h proof-num">{pools.length || (loading ? "…" : "0")}</div>
            <div className="proof-cap">{pools.length === 1 ? "pool on chain" : "pools on chain"}</div>
          </div>
          <div>
            <div className="h proof-num">{ada(stats.held, 0)}</div>
            <div className="proof-cap">held by contracts</div>
          </div>
          <div>
            <div className="h proof-num">{stats.paidCount}</div>
            <div className="proof-cap">
              {stats.paidCount === 1 ? "claim paid" : "claims paid"}
              {stats.paidSum > 0n ? `, ${ada(stats.paidSum, 0)}` : ""}
            </div>
          </div>
          <div>
            <div className="h proof-num live-word">
              <span className="live-dot" /> Live
            </div>
            <div className="proof-cap">read from the chain just now</div>
          </div>
        </div>
      </section>

      <section className="wrap section">
        <div className="eyebrow">How it works</div>
        <h2 className="h section-title">Four steps. Same as the ajo your aunties ran, with a contract keeping the book.</h2>
        <ol className="steps">
          {STEPS.map(([t, b], i) => (
            <li key={t} className="card step">
              <span className="step-n mono">{String(i + 1).padStart(2, "0")}</span>
              <div className="h step-title">{t}</div>
              <p className="muted">{b}</p>
            </li>
          ))}
        </ol>
        <div className="referee">
          <div className="h referee-title">The math is the referee</div>
          <p>
            A claim passes when approvals reach the quorum of members who could vote. With 5 eligible voters and a
            60% quorum, that's <b>3 approvals</b>. If the window closes first, the claim expires and the money stays in
            the pool.
          </p>
        </div>
      </section>

      <section className="wrap section" id="about">
        <div className="eyebrow">Why it's safe</div>
        <h2 className="h section-title">Built so nobody has to be trusted with the pot.</h2>
        <div className="grid-4">
          {SAFE.map(([t, b]) => (
            <div key={t} className="card safe">
              <span className="dot-icon green">
                <Icon name="check" size={16} stroke="#fff" width={3} />
              </span>
              <div className="h safe-title">{t}</div>
              <p className="muted">{b}</p>
            </div>
          ))}
        </div>
        {SETTINGS_POLICY && (
          <a className="btn btn-ghost verify" href={`${EXPLORER}/tokenPolicy/${SETTINGS_POLICY}`} target="_blank" rel="noreferrer">
            Verify on chain <Icon name="external" size={14} />
          </a>
        )}
      </section>

      <section className="wrap section">
        <div className="eyebrow">Who it's for</div>
        <h2 className="h section-title">For groups that already look out for each other.</h2>
        <div className="grid-4">
          {USES.map(([t, b], i) => (
            <div key={t} className={`card use use-${i}`}>
              <div className="h safe-title">{t}</div>
              <p>{b}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="cta">
        <div className="wrap cta-inner">
          <div>
            <h2 className="h cta-title">Start a pool for your people.</h2>
            <p>Set the rules once. Share the link. Cover each other.</p>
          </div>
          <div className="row-wrap">
            <Link to="/create" className="btn btn-gold btn-lg">
              Start a pool
            </Link>
            <a href={REPO} className="btn btn-on-green btn-lg" target="_blank" rel="noreferrer">
              Read the code
            </a>
          </div>
        </div>
      </section>
    </>
  );
}

/** An illustration of a claim (labelled as an example; not chain data). */
function ExampleClaim() {
  const voters = ["a1", "b2", "c3", "d4", "e5"];
  return (
    <div className="card example" aria-label="Example claim">
      <div className="example-head">
        <span className="tag tag-grey">Example</span>
        <span className="tag tag-gold">Voting · 1d 4h left</span>
      </div>
      <div className="example-body">
        <svg width="150" height="150" viewBox="0 0 160 160" className="ring" aria-hidden>
          <circle cx="80" cy="80" r="56" fill="none" stroke="#ECEBE4" strokeWidth="12" />
          <circle cx="80" cy="80" r="56" fill="none" stroke="#0E5A43" strokeWidth="12" strokeLinecap="round" strokeDasharray={`${(2 / 3) * 2 * Math.PI * 56} 999`} transform="rotate(-90 80 80)" />
          {voters.map((_, i) => {
            const a = (-90 + 72 * i) * (Math.PI / 180);
            const [fill, stroke] = i < 2 ? ["#0E5A43", "#0E5A43"] : i === 2 ? ["#F2B137", "#F2B137"] : ["#fff", "#9AA59F"];
            return <circle key={i} cx={80 + 70 * Math.cos(a)} cy={80 + 70 * Math.sin(a)} r="7" fill={fill} stroke={stroke} strokeWidth="3" />;
          })}
          <text x="80" y="84" textAnchor="middle" className="ring-num" fill="#0F1F1A">2/3</text>
          <text x="80" y="104" textAnchor="middle" className="ring-cap" fill="#5B6B64">approvals</text>
        </svg>
        <div>
          <div className="lbl">Claim</div>
          <div className="h money">₳40</div>
          <div className="row small">
            <Identicon hex="7a3c91d2" size={22} /> Amara · storm damaged the coop roof
          </div>
          <div className="muted small">{plural(5, "member")} can vote · 60% quorum</div>
        </div>
      </div>
      <div className="example-foot">
        <button className="btn btn-clay-ghost" tabIndex={-1}>Reject</button>
        <button className="btn btn-green" tabIndex={-1}>Approve ₳40</button>
      </div>
    </div>
  );
}
