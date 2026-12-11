import { useCallback, useEffect, useMemo, useState } from "react";
import {
  approvalsNeeded,
  claimStatus,
  evidenceText,
  formatPoolId,
  isEligibleVoter,
  type KinPoolContract,
  type LiveParams,
  parsePoolId,
  paymentKeyHash,
  type PoolConfig,
  type PoolState,
  protocolFee,
} from "kin-pool-off-chain";
import type { BuiltTx } from "@meshsdk/core";
import { Address as CstAddress } from "@meshsdk/core-cst";

import {
  type Cip30Api,
  createContract,
  createProvider,
  discoverPools,
  enableWallet,
  installedWallets,
  isProviderReady,
  loadProviderSettings,
  NETWORK,
  type ProviderSettings,
  rememberPool,
  saveProviderSettings,
  SETTINGS_DEPLOYMENT,
  waitForTx,
} from "./chain";

const EXPLORER = NETWORK === "mainnet" ? "https://cardanoscan.io" : `https://${NETWORK}.cardanoscan.io`;
const DAY = 86_400_000;

const ada = (lovelace: bigint) =>
  `₳ ${(Number(lovelace) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
const short = (hex: string, n = 8) => (hex.length > 2 * n ? `${hex.slice(0, n)}…${hex.slice(-4)}` : hex);
const toLovelace = (ada: string) => BigInt(Math.round(Number(ada) * 1e6));

function duration(ms: number): string {
  if (ms <= 0) return "now";
  const d = Math.floor(ms / DAY);
  const h = Math.floor((ms % DAY) / 3_600_000);
  const m = Math.ceil((ms % 3_600_000) / 60_000);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m} min`;
}

type Wallet = { api: Cip30Api; key: string; address: string; name: string };
type Notice = { kind: "info" | "ok" | "error"; text: string; tx?: string };

export function App() {
  const [providerSettings, setProviderSettings] = useState<ProviderSettings>(loadProviderSettings);
  const [showProvider, setShowProvider] = useState(!isProviderReady(loadProviderSettings()));
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [params, setParams] = useState<LiveParams | null>(null);
  const [pools, setPools] = useState<{ name: string; pool: PoolState }[]>([]);
  const [selected, setSelected] = useState<string | null>(() => new URLSearchParams(location.search).get("pool"));
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);

  const ready = isProviderReady(providerSettings) && SETTINGS_DEPLOYMENT !== null;
  const provider = useMemo(
    () => (isProviderReady(providerSettings) ? createProvider(providerSettings) : null),
    [providerSettings],
  );
  const reader = useMemo<KinPoolContract | null>(
    () => (provider && SETTINGS_DEPLOYMENT ? createContract(provider, null) : null),
    [provider],
  );

  const refresh = useCallback(async () => {
    if (!reader || !provider) return;
    setLoading(true);
    try {
      const [settings, found] = await Promise.all([
        reader.fetchSettings(),
        discoverPools(reader, provider, providerSettings.kind),
      ]);
      setParams(settings.params);
      // A pool opened by link but not listed yet.
      if (selected && !found.some((p) => formatPoolId(p.pool.seed) === selected)) {
        try {
          const pool = await reader.fetchPool(parsePoolId(selected));
          if (pool) found.unshift({ name: "Shared pool", pool });
        } catch {
          /* not a pool id */
        }
      }
      setPools(found);
    } catch (err) {
      setNotice({ kind: "error", text: `Could not read the chain: ${message(err)}` });
    } finally {
      setLoading(false);
    }
  }, [reader, provider, providerSettings.kind, selected]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Build with the wallet, sign, submit, wait, refresh. */
  async function run(label: string, build: (c: KinPoolContract) => Promise<BuiltTx>, after?: () => void) {
    if (!wallet || !provider) {
      setNotice({ kind: "error", text: "Connect a wallet first." });
      return;
    }
    setBusy(label);
    setNotice({ kind: "info", text: `${label}: building the transaction…` });
    try {
      const built = await build(createContract(provider, wallet.api));
      setNotice({ kind: "info", text: `${label}: approve it in your wallet…` });
      await built.sign();
      await built.submit();
      setNotice({ kind: "info", text: `${label}: submitted, waiting for a block…`, tx: built.txHash });
      await waitForTx(provider, built.txHash);
      setNotice({ kind: "ok", text: `${label}: confirmed.`, tx: built.txHash });
      after?.();
      await refresh();
    } catch (err) {
      setNotice({ kind: "error", text: `${label} failed: ${message(err)}` });
    } finally {
      setBusy(null);
    }
  }

  async function connect(id: string) {
    try {
      const api = await enableWallet(id);
      const raw = await api.getChangeAddress();
      // CIP-30 wallets return the address as hex bytes.
      const address = raw.startsWith("addr") ? raw : CstAddress.fromBytes(raw as never).toBech32();
      const name = installedWallets().find((w) => w.id === id)?.name ?? id;
      setWallet({ api, address, key: paymentKeyHash(address), name });
    } catch (err) {
      setNotice({ kind: "error", text: message(err) });
    }
  }

  const current = pools.find((p) => formatPoolId(p.pool.seed) === selected) ?? null;

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <span className="logo" aria-hidden />
          <div>
            <h1>Kin Pool</h1>
            <p>Community insurance on Cardano · {NETWORK}</p>
          </div>
        </div>
        <div className="top-actions">
          <button className="ghost" onClick={() => setShowProvider((v) => !v)}>
            ⚙ Provider{isProviderReady(providerSettings) ? `: ${providerSettings.kind}` : ""}
          </button>
          <WalletButton wallet={wallet} onConnect={connect} onDisconnect={() => setWallet(null)} />
        </div>
      </header>

      {showProvider && (
        <ProviderPanel
          value={providerSettings}
          onSave={(s) => {
            saveProviderSettings(s);
            setProviderSettings(s);
            setShowProvider(false);
          }}
        />
      )}

      {notice && (
        <div className={`notice ${notice.kind}`} role="status">
          <span>{notice.text}</span>
          {notice.tx && (
            <a href={`${EXPLORER}/transaction/${notice.tx}`} target="_blank" rel="noreferrer">
              view tx ↗
            </a>
          )}
          <button className="link" onClick={() => setNotice(null)} aria-label="Dismiss">
            ✕
          </button>
        </div>
      )}

      <section className="hero">
        <div>
          <h2>Insure each other. No insurer in the middle.</h2>
          <p>
            Members pay a premium into a shared pool held by a smart contract. When someone suffers a loss they file a
            claim with evidence, the other members vote, and an approved claim is paid straight from the pool. No one
            holds the money and no one can approve their own claim.
          </p>
        </div>
        <ol className="steps">
          <li>
            <b>Join</b> a pool and pay its premium.
          </li>
          <li>
            <b>Claim</b> after the waiting period, with evidence.
          </li>
          <li>
            <b>Vote</b>: at quorum the pool pays the claimant.
          </li>
        </ol>
      </section>

      {SETTINGS_DEPLOYMENT === null && (
        <div className="notice error">Kin Pool is not deployed on {NETWORK} yet (deployments/{NETWORK}.json).</div>
      )}

      {ready && params && (
        <div className={`protocol ${params.paused ? "paused" : ""}`}>
          <span className="dot" /> Protocol {params.paused ? "paused: no joins, claims or payouts" : "live"} · fee{" "}
          {params.feeBps / 100}% of each premium
        </div>
      )}

      {ready && (
        <main className="grid">
          <aside className="pools">
            <div className="row between">
              <h3>Pools</h3>
              <button className="ghost small" onClick={() => void refresh()} disabled={loading}>
                {loading ? "Loading…" : "Refresh"}
              </button>
            </div>
            {pools.length === 0 && !loading && <p className="muted">No pools yet. Create the first one.</p>}
            <ul>
              {pools.map(({ name, pool }) => {
                const id = formatPoolId(pool.seed);
                return (
                  <li key={id}>
                    <button
                      className={`pool-item ${id === selected && !creating ? "active" : ""}`}
                      onClick={() => {
                        setSelected(id);
                        setCreating(false);
                        history.replaceState(null, "", `?pool=${encodeURIComponent(id)}`);
                      }}
                    >
                      <b>{name}</b>
                      <span>
                        {ada(pool.balance)} · {plural(pool.datum.members.length, "member")} ·{" "}
                        {plural(pool.datum.claims.length, "open claim")}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <button className="primary wide" onClick={() => setCreating(true)}>
              + Create a pool
            </button>
            <OpenById
              onOpen={(id) => {
                setSelected(id);
                setCreating(false);
              }}
            />
          </aside>

          <section className="detail">
            {creating ? (
              <CreatePool
                busy={busy !== null}
                walletKey={wallet?.key ?? null}
                onCreate={(name, config, initial) =>
                  run(
                    "Create pool",
                    async (c) => {
                      const { built, pool } = await c.createPool(config, { name, initialLovelace: initial });
                      rememberPool(name, pool.seed);
                      setSelected(formatPoolId(pool.seed));
                      return built;
                    },
                    () => setCreating(false),
                  )
                }
              />
            ) : current ? (
              <PoolView
                name={current.name}
                pool={current.pool}
                params={params}
                wallet={wallet}
                now={now}
                busy={busy}
                run={run}
              />
            ) : (
              <div className="empty">
                <p>Select a pool, or create one.</p>
              </div>
            )}
          </section>
        </main>
      )}

      <footer>
        Validators deployed on {NETWORK} · built with cardano-init and IOG contracts-library · testnet only: never use
        real funds.
      </footer>
    </div>
  );
}

function message(err: unknown): string {
  const text = err instanceof Error ? err.message : typeof err === "string" ? err : JSON.stringify(err);
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

// ---------------------------------------------------------------------------

function WalletButton(props: {
  wallet: Wallet | null;
  onConnect: (id: string) => void;
  onDisconnect: () => void;
}) {
  const [open, setOpen] = useState(false);
  if (props.wallet) {
    return (
      <button className="ghost" onClick={props.onDisconnect} title="Disconnect">
        {props.wallet.name} · {short(props.wallet.address, 10)}
      </button>
    );
  }
  const wallets = installedWallets();
  return (
    <div className="menu">
      <button className="primary" onClick={() => setOpen((v) => !v)}>
        Connect wallet
      </button>
      {open && (
        <div className="menu-list">
          {wallets.length === 0 && <p className="muted">No CIP-30 wallet found. Install Eternl, Lace or Nami.</p>}
          {wallets.map((w) => (
            <button
              key={w.id}
              onClick={() => {
                setOpen(false);
                props.onConnect(w.id);
              }}
            >
              {w.icon && <img src={w.icon} alt="" />} {w.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ProviderPanel(props: { value: ProviderSettings; onSave: (s: ProviderSettings) => void }) {
  const [s, setS] = useState(props.value);
  return (
    <section className="card provider">
      <h3>Chain provider</h3>
      <p className="muted">
        Kin Pool reads {NETWORK} through Blockfrost or Koios with your own key. It is kept in this browser only.
      </p>
      <div className="row">
        <label>
          <input type="radio" checked={s.kind === "blockfrost"} onChange={() => setS({ ...s, kind: "blockfrost" })} />{" "}
          Blockfrost
        </label>
        <label>
          <input type="radio" checked={s.kind === "koios"} onChange={() => setS({ ...s, kind: "koios" })} /> Koios
        </label>
      </div>
      {s.kind === "blockfrost" ? (
        <label className="field">
          Blockfrost project id ({NETWORK})
          <input
            value={s.blockfrostProjectId}
            placeholder={`${NETWORK}…`}
            onChange={(e) => setS({ ...s, blockfrostProjectId: e.target.value })}
          />
        </label>
      ) : (
        <label className="field">
          Koios API key (optional)
          <input value={s.koiosApiKey} onChange={(e) => setS({ ...s, koiosApiKey: e.target.value })} />
        </label>
      )}
      <button className="primary" disabled={!isProviderReady(s)} onClick={() => props.onSave(s)}>
        Save
      </button>
    </section>
  );
}

function OpenById(props: { onOpen: (id: string) => void }) {
  const [id, setId] = useState("");
  const valid = /^[0-9a-f]{64}#\d+$/.test(id.trim());
  return (
    <form
      className="open-by-id"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) props.onOpen(id.trim());
      }}
    >
      <input value={id} onChange={(e) => setId(e.target.value)} placeholder="Open by pool id (txhash#index)" />
      <button className="ghost small" disabled={!valid}>
        Open
      </button>
    </form>
  );
}

function CreatePool(props: {
  busy: boolean;
  walletKey: string | null;
  onCreate: (name: string, config: PoolConfig, initial: bigint) => void;
}) {
  const [f, setF] = useState({
    name: "Harvest Mutual",
    premium: "20",
    maxPayout: "100",
    quorum: "60",
    voteHours: "48",
    waitingDays: "7",
    initial: "5",
    invite: false,
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  return (
    <div className="card">
      <h2>Create a pool</h2>
      <p className="muted">The rules are fixed forever once the pool exists. Every member can read them on chain.</p>
      <div className="form-grid">
        <label className="field">
          Name
          <input value={f.name} maxLength={64} onChange={set("name")} />
        </label>
        <label className="field">
          Premium to join (ADA)
          <input type="number" min="1" value={f.premium} onChange={set("premium")} />
        </label>
        <label className="field">
          Max payout per claim (ADA)
          <input type="number" min="1" value={f.maxPayout} onChange={set("maxPayout")} />
        </label>
        <label className="field">
          Quorum (% of eligible members)
          <input type="number" min="1" max="100" value={f.quorum} onChange={set("quorum")} />
        </label>
        <label className="field">
          Voting window (hours)
          <input type="number" min="0.1" step="0.1" value={f.voteHours} onChange={set("voteHours")} />
        </label>
        <label className="field">
          Waiting period before claiming (days)
          <input type="number" min="0" step="0.01" value={f.waitingDays} onChange={set("waitingDays")} />
        </label>
        <label className="field">
          Starting funds (ADA)
          <input type="number" min="2" value={f.initial} onChange={set("initial")} />
        </label>
        <label className="check">
          <input type="checkbox" checked={f.invite} onChange={set("invite")} disabled={!props.walletKey} /> Invite-only:
          I co-sign every join
        </label>
      </div>
      <button
        className="primary"
        disabled={props.busy || !props.walletKey}
        onClick={() =>
          props.onCreate(
            f.name,
            {
              premium: toLovelace(f.premium),
              maxPayout: toLovelace(f.maxPayout),
              quorumBps: Math.round(Number(f.quorum) * 100),
              voteWindowMs: Math.round(Number(f.voteHours) * 3_600_000),
              waitingPeriodMs: Math.round(Number(f.waitingDays) * DAY),
              curator: f.invite ? props.walletKey : null,
            },
            toLovelace(f.initial),
          )
        }
      >
        {props.walletKey ? "Create pool" : "Connect a wallet to create a pool"}
      </button>
    </div>
  );
}

function PoolView(props: {
  name: string;
  pool: PoolState;
  params: LiveParams | null;
  wallet: Wallet | null;
  now: number;
  busy: string | null;
  run: (label: string, build: (c: KinPoolContract) => Promise<BuiltTx>) => Promise<void>;
}) {
  const { pool, wallet, now, run, busy } = props;
  const { config, members, claims } = pool.datum;
  const me = wallet ? members.find((m) => m.key === wallet.key) : undefined;
  const myClaim = me ? claims.find((c) => c.claimant === me.key) : undefined;
  const claimableAt = me ? me.joinedAt + config.waitingPeriodMs : 0;
  const fee = props.params ? protocolFee(config.premium, props.params.feeBps) : 0n;
  const [amount, setAmount] = useState("");
  const [evidence, setEvidence] = useState("");
  const id = formatPoolId(pool.seed);
  const paused = props.params?.paused ?? false;

  return (
    <div className="pool">
      <div className="card">
        <div className="row between">
          <div>
            <h2>{props.name}</h2>
            <p className="muted mono">
              pool {short(id, 10)}{" "}
              <button
                className="link"
                onClick={() => void navigator.clipboard?.writeText(`${location.origin}${location.pathname}?pool=${id}`)}
              >
                copy link
              </button>
            </p>
          </div>
          <div className="balance">
            <span>Pool funds</span>
            <b>{ada(pool.balance)}</b>
          </div>
        </div>
        <dl className="rules">
          <div>
            <dt>Premium</dt>
            <dd>{ada(config.premium)}</dd>
          </div>
          <div>
            <dt>Max payout</dt>
            <dd>{ada(config.maxPayout)}</dd>
          </div>
          <div>
            <dt>Quorum</dt>
            <dd>{config.quorumBps / 100}%</dd>
          </div>
          <div>
            <dt>Voting window</dt>
            <dd>{duration(config.voteWindowMs)}</dd>
          </div>
          <div>
            <dt>Waiting period</dt>
            <dd>{config.waitingPeriodMs === 0 ? "none" : duration(config.waitingPeriodMs)}</dd>
          </div>
          <div>
            <dt>Membership</dt>
            <dd>{config.curator ? "invite-only" : "open"}</dd>
          </div>
        </dl>
        <p className="muted small">
          Script{" "}
          <a href={`${EXPLORER}/address/${pool.address}`} target="_blank" rel="noreferrer" className="mono">
            {short(pool.address, 14)}
          </a>{" "}
          · policy <span className="mono">{short(pool.policyId, 10)}</span>
        </p>
      </div>

      <div className="card you">
        <h3>You</h3>
        {!wallet ? (
          <p className="muted">Connect a wallet to join, claim and vote.</p>
        ) : !me ? (
          <>
            <p>
              Join for {ada(config.premium)} into the pool{fee > 0n ? ` + ${ada(fee)} protocol fee` : ""}.
              {config.curator && " This pool is invite-only: the curator must co-sign your join."}
            </p>
            <button
              className="primary"
              disabled={busy !== null || paused || config.curator !== null}
              onClick={() => run("Join pool", (c) => c.join(pool.seed))}
            >
              Join pool
            </button>
          </>
        ) : myClaim ? (
          <p>You are a member. Your claim #{myClaim.id} is open below.</p>
        ) : now < claimableAt ? (
          <p>You are a member. You can file a claim in {duration(claimableAt - now)}.</p>
        ) : (
          <form
            className="claim-form"
            onSubmit={(e) => {
              e.preventDefault();
              void run("File claim", (c) => c.fileClaim(pool.seed, toLovelace(amount), evidence));
            }}
          >
            <p>You are a member. Suffered a loss? File a claim:</p>
            <label className="field">
              Amount (ADA, up to {ada(config.maxPayout)})
              <input type="number" min="1" value={amount} onChange={(e) => setAmount(e.target.value)} required />
            </label>
            <label className="field">
              Evidence (link or IPFS CID, max 128 bytes)
              <input
                value={evidence}
                maxLength={128}
                onChange={(e) => setEvidence(e.target.value)}
                placeholder="ipfs://… or https://…"
                required
              />
            </label>
            <button className="primary" disabled={busy !== null || paused}>
              File claim
            </button>
          </form>
        )}
      </div>

      <div className="card">
        <h3>Open claims</h3>
        {claims.length === 0 && <p className="muted">No open claims.</p>}
        {claims.map((c) => {
          const status = claimStatus(pool.datum, c, now);
          const needed = approvalsNeeded(pool.datum, c);
          const canVote =
            me !== undefined &&
            isEligibleVoter(me, c) &&
            !c.approvals.includes(me.key) &&
            !c.rejections.includes(me.key) &&
            status === "voting";
          const ev = evidenceText(c.evidence);
          const pct = Number.isFinite(needed) ? Math.min(100, (c.approvals.length / needed) * 100) : 0;
          return (
            <article key={c.id} className={`claim ${status}`}>
              <div className="row between">
                <b>
                  #{c.id} · {ada(c.amount)}
                </b>
                <span className={`chip ${status}`}>{status}</span>
              </div>
              <p className="muted small">
                by <span className="mono">{c.claimant === wallet?.key ? "you" : short(c.claimant)}</span> ·{" "}
                {status === "voting" ? `voting closes in ${duration(c.deadline - now)}` : `deadline passed`}
              </p>
              <p className="small">
                Evidence:{" "}
                {/^(https?|ipfs):\/\//.test(ev) ? (
                  <a
                    href={ev.startsWith("ipfs://") ? `https://ipfs.io/ipfs/${ev.slice(7)}` : ev}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    {ev}
                  </a>
                ) : (
                  <span className="mono">{ev}</span>
                )}
              </p>
              <div className="bar" aria-label="approvals">
                <span style={{ width: `${pct}%` }} />
              </div>
              <p className="small">
                {c.approvals.length} of {Number.isFinite(needed) ? needed : "—"} approvals needed · {c.rejections.length}{" "}
                rejections
              </p>
              <div className="row">
                {canVote && (
                  <>
                    <button
                      className="primary small"
                      disabled={busy !== null}
                      onClick={() => run(`Approve claim #${c.id}`, (k) => k.vote(pool.seed, c.id, true))}
                    >
                      Approve
                    </button>
                    <button
                      className="ghost small"
                      disabled={busy !== null}
                      onClick={() => run(`Reject claim #${c.id}`, (k) => k.vote(pool.seed, c.id, false))}
                    >
                      Reject
                    </button>
                  </>
                )}
                {status === "approved" && wallet && (
                  <button
                    className="primary small"
                    disabled={busy !== null || paused}
                    onClick={() => run(`Pay out claim #${c.id}`, (k) => k.payout(pool.seed, c.id))}
                  >
                    Pay out {ada(c.amount)}
                  </button>
                )}
                {status === "expired" && wallet && (
                  <button
                    className="ghost small"
                    disabled={busy !== null}
                    onClick={() => run(`Close claim #${c.id}`, (k) => k.expire(pool.seed, c.id))}
                  >
                    Close expired claim
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>

      <div className="card">
        <h3>Members ({members.length})</h3>
        <ul className="members">
          {members.map((m) => (
            <li key={m.key}>
              <span className="mono">{m.key === wallet?.key ? "you" : short(m.key, 10)}</span>
              <span className="muted small">joined {new Date(m.joinedAt).toLocaleDateString()}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}
