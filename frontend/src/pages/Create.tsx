import { type PoolConfig, validatePoolConfig } from "kin-pool-off-chain";
import { useRef, useState } from "react";

import { rememberPool } from "../chain";
import { Icon } from "../components/ui";
import { ada, DAY, period, poolSlug, toLovelace } from "../lib/format";
import { navigate } from "../router";
import { useApp } from "../state";
import { NeedsProvider } from "./shared";

const MIN = 60_000;
const HOUR = 60 * MIN;

const PRESETS = [
  { id: "small", name: "Small circle", note: "Friends and family", premium: "2", max: "10", quorum: 50, vote: 15 * MIN, wait: DAY },
  { id: "coop", name: "Cooperative", note: "A co-op or savings group", premium: "5", max: "20", quorum: 60, vote: 30 * MIN, wait: 7 * DAY },
  { id: "strict", name: "Strict", note: "Larger groups, careful payouts", premium: "10", max: "30", quorum: 80, vote: 24 * HOUR, wait: 30 * DAY },
] as const;

const VOTE_OPTIONS = [10 * MIN, 15 * MIN, 30 * MIN, HOUR, 6 * HOUR, 24 * HOUR, 2 * DAY, 7 * DAY];
const WAIT_OPTIONS = [0, HOUR, DAY, 2 * DAY, 7 * DAY, 30 * DAY];

export function Create() {
  const { provider, wallet, run, setShowWallets, params, tx } = useApp();
  const [step, setStep] = useState(1);
  const [name, setName] = useState("");
  const [preset, setPreset] = useState<string>("coop");
  const [premium, setPremium] = useState("5");
  const [max, setMax] = useState("20");
  const [quorum, setQuorum] = useState(60);
  const [vote, setVote] = useState(30 * MIN);
  const [wait, setWait] = useState(7 * DAY);
  const [invite, setInvite] = useState(false);
  const [initial, setInitial] = useState("5");
  const created = useRef<string | null>(null);

  if (!provider) return <div className="wrap page"><NeedsProvider /></div>;

  const applyPreset = (id: string) => {
    const p = PRESETS.find((x) => x.id === id)!;
    setPreset(id);
    setPremium(p.premium);
    setMax(p.max);
    setQuorum(p.quorum);
    setVote(p.vote);
    setWait(p.wait);
  };
  const custom = () => setPreset("custom");

  const config: PoolConfig = {
    premium: Number(premium) > 0 ? toLovelace(premium) : 0n,
    maxPayout: Number(max) > 0 ? toLovelace(max) : 0n,
    quorumBps: quorum * 100,
    voteWindowMs: vote,
    waitingPeriodMs: wait,
    curator: invite && wallet ? wallet.key : null,
  };
  const errors = validatePoolConfig(config);
  const initialL = Number(initial) >= 2 ? toLovelace(initial) : 0n;
  const warnings: string[] = [];
  if (quorum === 100) warnings.push("At 100%, a single rejection blocks any claim.");
  if (quorum < 50) warnings.push("Under 50%, a small group could approve each other's claims.");
  if (wait < DAY) warnings.push("A short waiting period lets someone join just to claim a loss they already had.");
  if (config.maxPayout > 0n && config.premium > 0n && config.maxPayout > config.premium * 20n)
    warnings.push("Max payout is over 20 premiums: the pool needs many members before it can pay a full claim.");

  const basicsOk = name.trim().length > 0 && name.length <= 64;
  const rulesOk = errors.length === 0;
  const busy = tx !== null && tx.step !== "confirmed" && tx.step !== "failed";

  const create = () => {
    if (!wallet) return setShowWallets(true);
    const n = name.trim();
    void run(
      "Create pool",
      async (k) => {
        const { built, pool } = await k.createPool(config, { name: n, initialLovelace: initialL });
        rememberPool(n, pool.seed);
        created.current = poolSlug(pool.seed);
        return built;
      },
      { done: `${n} is live`, after: () => created.current && navigate(`/pool/${created.current}`) },
    );
  };

  const ex = (voters: number) => Math.ceil((quorum * voters) / 100);

  return (
    <div className="wrap page">
      <div className="eyebrow">Start a pool</div>
      <h1 className="h page-title">Set it up once. The rules can't change later.</h1>
      <ol className="stepper" aria-label="Steps">
        {["Basics", "Rules", "Review"].map((s, i) => (
          <li key={s} className={step === i + 1 ? "now" : step > i + 1 ? "done" : ""} aria-current={step === i + 1 ? "step" : undefined}>
            <span className="stepper-n">{step > i + 1 ? <Icon name="check" size={12} width={3} /> : i + 1}</span> {s}
          </li>
        ))}
      </ol>

      <div className="create-grid">
        <div className="card stack">
          {step === 1 && (
            <>
              <label className="field">
                Pool name
                <input className="in" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} placeholder="e.g. Okafor Family Fund" autoFocus />
                <span className="hint">Public, stored on chain with the pool.</span>
              </label>
              <fieldset className="choice-grid">
                <legend className="field-label">Who can join</legend>
                <label className={`choice ${!invite ? "on" : ""}`}>
                  <input type="radio" name="join" checked={!invite} onChange={() => setInvite(false)} />
                  <span><b>Open</b><span className="hint">Anyone with the link can join.</span></span>
                </label>
                <label className={`choice ${invite ? "on" : ""}`}>
                  <input type="radio" name="join" checked={invite} onChange={() => setInvite(true)} />
                  <span><b>Invite-only</b><span className="hint">You co-sign each new member's join.</span></span>
                </label>
              </fieldset>
              {invite && (
                <div className="alert alert-gold small">
                  Invite-only joins need both your signature and the new member's in the same transaction. This app doesn't do that yet: use the off-chain CLI to add members.
                  {!wallet && " Connect your wallet: it becomes the curator."}
                </div>
              )}
              <label className="field">
                Starting funds
                <div className="input-affix"><span>₳</span><input className="in mono" inputMode="decimal" value={initial} onChange={(e) => setInitial(e.target.value.replace(/[^0-9.]/g, ""))} /></div>
                <span className="hint">Seed money you put in the pot (at least ₳2). It isn't refundable.</span>
              </label>
              <div className="row-end">
                <button className="btn btn-green" disabled={!basicsOk || initialL === 0n || (invite && !wallet)} onClick={() => setStep(2)}>
                  Next: rules <Icon name="arrow" />
                </button>
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <div className="presets" role="group" aria-label="Presets">
                {PRESETS.map((p) => (
                  <button key={p.id} className={`preset ${preset === p.id ? "on" : ""}`} aria-pressed={preset === p.id} onClick={() => applyPreset(p.id)}>
                    <b>{p.name}</b>
                    <span className="hint">{p.note}</span>
                    <span className="small mono">₳{p.premium} · ₳{p.max} · {p.quorum}%</span>
                  </button>
                ))}
              </div>
              <div className="grid-2">
                <label className="field">
                  Premium
                  <div className="input-affix"><span>₳</span><input className="in mono" inputMode="decimal" value={premium} onChange={(e) => { setPremium(e.target.value.replace(/[^0-9.]/g, "")); custom(); }} /></div>
                  <span className="hint">What each member pays to join.</span>
                </label>
                <label className="field">
                  Max payout per claim
                  <div className="input-affix"><span>₳</span><input className="in mono" inputMode="decimal" value={max} onChange={(e) => { setMax(e.target.value.replace(/[^0-9.]/g, "")); custom(); }} /></div>
                  <span className="hint">The most one claim can ask for.</span>
                </label>
              </div>
              <label className="field">
                <span className="row-between">Quorum <b className="mono">{quorum}%</b></span>
                <input type="range" min={10} max={100} step={5} value={quorum} onChange={(e) => { setQuorum(Number(e.target.value)); custom(); }} />
                <span className="hint">Share of eligible members who must approve.</span>
              </label>
              <div className="grid-2">
                <label className="field">
                  Voting window
                  <select className="in" value={vote} onChange={(e) => { setVote(Number(e.target.value)); custom(); }}>
                    {VOTE_OPTIONS.map((v) => <option key={v} value={v}>{period(v)}</option>)}
                  </select>
                </label>
                <label className="field">
                  Waiting period
                  <select className="in" value={wait} onChange={(e) => { setWait(Number(e.target.value)); custom(); }}>
                    {WAIT_OPTIONS.map((v) => <option key={v} value={v}>{v === 0 ? "None" : period(v)}</option>)}
                  </select>
                </label>
              </div>
              {warnings.map((w) => <div key={w} className="alert alert-gold small"><Icon name="alert" size={16} /> {w}</div>)}
              {errors.map((e) => <div key={e} className="field-error">{e}</div>)}
              <div className="row-between">
                <button className="btn btn-ghost" onClick={() => setStep(1)}><Icon name="back" /> Back</button>
                <button className="btn btn-green" disabled={!rulesOk} onClick={() => setStep(3)}>Review pool <Icon name="arrow" /></button>
              </div>
            </>
          )}

          {step === 3 && (
            <>
              <h2 className="h card-title">{name}</h2>
              <dl className="rules">
                <dt>Joining</dt><dd>{invite ? "Invite-only, you co-sign" : "Open"}</dd>
                <dt>Premium</dt><dd className="mono">{ada(config.premium)}</dd>
                <dt>Max payout</dt><dd className="mono">{ada(config.maxPayout)}</dd>
                <dt>Quorum</dt><dd className="mono">{quorum}%</dd>
                <dt>Voting window</dt><dd>{period(vote)}</dd>
                <dt>Waiting period</dt><dd>{period(wait)}</dd>
                <dt>Starting funds</dt><dd className="mono">{ada(initialL)}</dd>
              </dl>
              <div className="alert alert-gold small"><Icon name="lock" size={16} /> These rules are written into the pool's contract and can't be changed. To change them, start a new pool.</div>
              {params?.paused && <div className="alert alert-clay small">The protocol is paused right now.</div>}
              <div className="row-between">
                <button className="btn btn-ghost" onClick={() => setStep(2)}><Icon name="back" /> Back</button>
                <button className="btn btn-green btn-lg" disabled={busy} onClick={create}>{wallet ? "Create pool" : "Connect wallet to create"}</button>
              </div>
              <p className="small muted">You pay {ada(initialL)} plus a network fee of about ₳0.5. Nothing is sent until you sign.</p>
            </>
          )}
        </div>

        <aside className="card dark plain">
          <div className="lbl">In plain words</div>
          <ul className="plain-list">
            <li>Each member pays <b>{ada(config.premium)}</b> to join.</li>
            <li>A claim can ask for up to <b>{ada(config.maxPayout)}</b>.</li>
            <li>With 5 voters, a claim needs <b>{ex(5)}</b> approvals; with 10, it needs <b>{ex(10)}</b>.</li>
            <li>Members have <b>{period(vote)}</b> to vote.</li>
            <li>{wait > 0 ? <>New members wait <b>{period(wait)}</b> before they can claim.</> : <>New members can claim a few minutes after joining.</>}</li>
            <li>Only members who joined before a claim can vote on it; claimants can't vote on their own.</li>
            <li>The rules are permanent once the pool exists.</li>
          </ul>
        </aside>
      </div>
    </div>
  );
}
