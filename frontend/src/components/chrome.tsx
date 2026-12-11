import { useState } from "react";

import { installedWallets, NETWORK, type ProviderSettings } from "../chain";
import { message, short } from "../lib/format";
import { Link, navigate } from "../router";
import { useApp } from "../state";
import { Icon, Identicon, Mark, Modal } from "./ui";

export const EXPLORER = NETWORK === "mainnet" ? "https://cardanoscan.io" : `https://${NETWORK}.cardanoscan.io`;
export const REPO = "https://github.com/ezekiel6262/kin-pool";

export function Header({ active }: { active: string }) {
  const { wallet, setShowWallets, setShowProvider, providerSettings } = useApp();
  const [menu, setMenu] = useState(false);
  const nav = [
    ["explore", "/pools", "Explore"],
    ["create", "/create", "Start a pool"],
    ["me", "/me", "My dashboard"],
  ] as const;
  return (
    <header className="top">
      <div className="wrap top-inner">
        <Link to="/" className="brand" aria-label="Kin Pool home">
          <Mark size={34} />
          <span className="h brand-word">kin pool</span>
        </Link>
        <nav className="top-nav" aria-label="Main">
          {nav.map(([id, to, label]) => (
            <Link key={id} to={to} className={active === id ? "active" : undefined} aria-current={active === id ? "page" : undefined}>
              {label}
            </Link>
          ))}
          <a href="/#about" onClick={(e) => { e.preventDefault(); navigate("/"); setTimeout(() => document.getElementById("about")?.scrollIntoView(), 50); }}>
            How it's safe
          </a>
        </nav>
        <span className="net-chip mono">{NETWORK.toUpperCase()}</span>
        <button className="icon-btn hide-sm" onClick={() => setShowProvider(true)} aria-label={`Data provider: ${providerSettings.kind}`} title={`Data provider: ${providerSettings.kind}`}>
          <Icon name="gear" />
        </button>
        {wallet ? (
          <div className="menu-wrap">
            <button className="wallet-pill" onClick={() => setMenu((v) => !v)} aria-expanded={menu}>
              <Identicon hex={wallet.key} size={28} you />
              <span className="mono">{short(wallet.address, 10, 5)}</span>
            </button>
            {menu && <WalletMenu onClose={() => setMenu(false)} />}
          </div>
        ) : (
          <button className="btn btn-ink" onClick={() => setShowWallets(true)}>
            Connect wallet
          </button>
        )}
      </div>
    </header>
  );
}

function WalletMenu({ onClose }: { onClose: () => void }) {
  const { wallet, disconnect, setShowProvider } = useApp();
  const [copied, setCopied] = useState(false);
  if (!wallet) return null;
  return (
    <div className="menu" role="menu" onMouseLeave={onClose}>
      <div className="menu-head">
        <div className="lbl">{wallet.name}</div>
        <div className="mono menu-addr">{short(wallet.address, 14, 8)}</div>
      </div>
      <button role="menuitem" onClick={() => { void navigator.clipboard.writeText(wallet.address); setCopied(true); }}>
        <Icon name="copy" size={16} /> {copied ? "Copied" : "Copy address"}
      </button>
      <Link role="menuitem" to="/me" onClick={onClose}>
        <Icon name="home" size={16} /> My dashboard
      </Link>
      <button role="menuitem" onClick={() => { onClose(); setShowProvider(true); }}>
        <Icon name="gear" size={16} /> Data provider
      </button>
      <button role="menuitem" onClick={() => { disconnect(); onClose(); }}>
        <Icon name="close" size={16} /> Disconnect
      </button>
    </div>
  );
}

/** Phones: a bottom tab bar in place of the header links. */
export function MobileNav({ active }: { active: string }) {
  const { setShowProvider } = useApp();
  return (
    <nav className="tabbar" aria-label="Main">
      <Link to="/me" className={active === "me" ? "active" : undefined}>
        <Icon name="home" size={22} />
        Home
      </Link>
      <Link to="/pools" className={active === "explore" ? "active" : undefined}>
        <Icon name="search" size={22} />
        Explore
      </Link>
      <Link to="/create" className="tab-plus" aria-label="Start a pool">
        <span>
          <Icon name="plus" size={22} stroke="#fff" width={2.6} />
        </span>
      </Link>
      <Link to="/me#votes" className={active === "votes" ? "active" : undefined}>
        <Icon name="votes" size={22} />
        Votes
      </Link>
      <button onClick={() => setShowProvider(true)}>
        <Icon name="gear" size={22} />
        Settings
      </button>
    </nav>
  );
}

export function Footer() {
  return (
    <footer className="foot">
      <div className="wrap foot-inner">
        <div className="foot-note">
          <b>Testnet only.</b> Kin Pool runs on Cardano {NETWORK} with test ADA. The contracts are unaudited. Don't send real funds.
        </div>
        <div className="mono foot-links">
          <a href={REPO} target="_blank" rel="noreferrer">GitHub</a> · <a href={`${REPO}#deployed-on-preprod`} target="_blank" rel="noreferrer">Contracts</a> ·{" "}
          <a href={`${REPO}/blob/main/spec/kin-pool.md`} target="_blank" rel="noreferrer">Spec and risks</a>
        </div>
      </div>
    </footer>
  );
}

export function WalletPicker() {
  const { showWallets, setShowWallets, connect } = useApp();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  if (!showWallets) return null;
  const wallets = installedWallets();
  const close = () => { setShowWallets(false); setError(null); };
  return (
    <Modal label="Connect a wallet" onClose={close} title={<><div className="lbl">Connect</div><h2 className="h sheet-title">Choose a wallet</h2></>}>
      {wallets.length === 0 ? (
        <div className="stack">
          <p className="muted">No Cardano wallet found in this browser. Install one, set it to <b>{NETWORK}</b>, and get test ADA from the faucet.</p>
          <div className="row-wrap">
            <a className="btn btn-green" href="https://eternl.io" target="_blank" rel="noreferrer">Get Eternl</a>
            <a className="btn btn-ghost" href="https://www.lace.io" target="_blank" rel="noreferrer">Get Lace</a>
            <a className="btn btn-ghost" href="https://docs.cardano.org/cardano-testnets/tools/faucet" target="_blank" rel="noreferrer">Test ADA faucet</a>
          </div>
        </div>
      ) : (
        <div className="stack">
          {wallets.map((w) => (
            <button
              key={w.id}
              className="wallet-option"
              disabled={busy !== null}
              onClick={async () => {
                setBusy(w.id);
                setError(null);
                try {
                  await connect(w.id);
                  close();
                } catch (err) {
                  setError(message(err));
                } finally {
                  setBusy(null);
                }
              }}
            >
              {w.icon ? <img src={w.icon} alt="" width={32} height={32} /> : <Mark size={32} />}
              <span>{w.name}</span>
              <span className="muted">{busy === w.id ? "Waiting for wallet…" : ""}</span>
            </button>
          ))}
          <p className="muted small">Set your wallet to the {NETWORK} test network. Nothing is sent until you sign.</p>
        </div>
      )}
      {error && <div className="alert alert-clay">{error}</div>}
    </Modal>
  );
}

export function ProviderPanel() {
  const { showProvider, setShowProvider, providerSettings, setProviderSettings } = useApp();
  const [s, setS] = useState<ProviderSettings>(providerSettings);
  if (!showProvider) return null;
  const close = () => setShowProvider(false);
  return (
    <Modal label="Data provider" onClose={close} title={<><div className="lbl">Settings</div><h2 className="h sheet-title">Data provider</h2></>}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          setProviderSettings(s);
          close();
        }}
      >
        <p className="muted">Kin Pool has no server: it reads the chain through Blockfrost or Koios. Your key stays in this browser.</p>
        <fieldset className="choice-grid">
          <legend className="field-label">Provider</legend>
          {(["koios", "blockfrost"] as const).map((k) => (
            <label key={k} className={`choice ${s.kind === k ? "on" : ""}`}>
              <input type="radio" name="kind" checked={s.kind === k} onChange={() => setS({ ...s, kind: k })} />
              <span>
                <b>{k === "koios" ? "Koios" : "Blockfrost"}</b>
                <span className="hint">{k === "koios" ? "Works without a key" : "Needs a project id; lists every pool"}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {s.kind === "blockfrost" ? (
          <label className="field">
            Blockfrost project id ({NETWORK})
            <input className="in mono" value={s.blockfrostProjectId} placeholder={`${NETWORK}…`} onChange={(e) => setS({ ...s, blockfrostProjectId: e.target.value })} />
          </label>
        ) : (
          <label className="field">
            Koios API key (optional)
            <input className="in mono" value={s.koiosApiKey} onChange={(e) => setS({ ...s, koiosApiKey: e.target.value })} />
          </label>
        )}
        <button className="btn btn-green" disabled={s.kind === "blockfrost" && !s.blockfrostProjectId.trim()}>
          Save
        </button>
      </form>
    </Modal>
  );
}

const STEPS = [
  ["preparing", "Preparing", "Building the transaction"],
  ["wallet", "Confirm in wallet", "Waiting for your signature"],
  ["submitted", "Submitted", "Waiting for a block"],
  ["confirmed", "Confirmed", "On chain"],
] as const;

/** Progress of the current transaction, bottom right (bottom on phones). */
export function TxPanel() {
  const { tx, dismissTx } = useApp();
  if (!tx) return null;
  const idx = STEPS.findIndex(([s]) => s === tx.step);
  const failed = tx.step === "failed";
  return (
    <div className={`txpanel ${failed ? "failed" : ""}`} role="status" aria-live="polite">
      <div className="txpanel-head">
        <b>{tx.label}</b>
        {(failed || tx.step === "confirmed") && (
          <button className="icon-btn" onClick={dismissTx} aria-label="Dismiss">
            <Icon name="close" size={16} />
          </button>
        )}
      </div>
      {failed ? (
        <div className="txpanel-fail">
          <span className="dot-icon clay"><Icon name="bang" size={16} stroke="#fff" width={3} /></span>
          <div>
            <b>{tx.stale ? "Pool changed" : "Didn't go through"}</b>
            <div className="small">{tx.error}</div>
            {tx.retry && (
              <button className="link-btn" onClick={tx.retry}>
                Try again
              </button>
            )}
          </div>
        </div>
      ) : (
        <ol className="txsteps">
          {STEPS.map(([id, title, sub], i) => (
            <li key={id} className={i < idx || tx.step === "confirmed" ? "done" : i === idx ? "now" : ""}>
              <span className="txdot" aria-hidden>
                {i < idx || tx.step === "confirmed" ? <Icon name="check" size={12} stroke="#fff" width={3} /> : null}
              </span>
              <span>
                <b>{title}</b>
                <span className="small muted">
                  {id === "submitted" && tx.txHash ? (
                    <a className="mono" href={`${EXPLORER}/transaction/${tx.txHash}`} target="_blank" rel="noreferrer">
                      {short(tx.txHash, 6, 4)}
                    </a>
                  ) : id === "confirmed" && tx.done ? (
                    tx.done
                  ) : (
                    sub
                  )}
                </span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export function PausedBanner() {
  const { params } = useApp();
  if (!params?.paused) return null;
  return (
    <div className="paused-banner" role="alert">
      <div className="wrap">
        <b>Protocol paused.</b> Joining, claims and payouts are on hold for now. Voting still works.
      </div>
    </div>
  );
}
