import { useState } from "react";

import { Empty, Icon, Skeleton } from "../components/ui";
import { poolSlug, seedFromInput } from "../lib/format";
import { viewClaim } from "../lib/pool";
import { navigate } from "../router";
import { useApp } from "../state";
import { isInviteOnly, NeedsProvider, PoolCard } from "./shared";

const FILTERS = [
  ["all", "All"],
  ["open", "Open"],
  ["invite", "Invite-only"],
  ["claims", "Has open claims"],
  ["cheap", "Premium under ₳10"],
] as const;
type Filter = (typeof FILTERS)[number][0];

export function Explore() {
  const { pools, loading, loadError, now, provider, providerSettings, refresh } = useApp();
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<"funds" | "members" | "newest">("funds");

  const shown = pools
    .filter(({ pool }) => {
      if (filter === "open") return !isInviteOnly(pool);
      if (filter === "invite") return isInviteOnly(pool);
      if (filter === "claims") return pool.datum.claims.some((c) => viewClaim(pool, c, now).status !== "expired");
      if (filter === "cheap") return pool.datum.config.premium < 10_000_000n;
      return true;
    })
    .sort((a, b) => {
      if (sort === "members") return b.pool.datum.members.length - a.pool.datum.members.length;
      if (sort === "newest") return b.pool.datum.nextClaimId - a.pool.datum.nextClaimId || Number(b.pool.balance - a.pool.balance);
      return Number(b.pool.balance - a.pool.balance);
    });

  return (
    <div className="wrap page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Explore</div>
          <h1 className="h page-title">Find a pool</h1>
          <p className="muted">
            Pools on preprod that this app knows about.{" "}
            {providerSettings.kind === "koios" && "With Koios, that's the featured pools and ones you've opened; Blockfrost also lists new pools."}
          </p>
        </div>
        <OpenByLink />
      </div>

      {!provider ? (
        <NeedsProvider />
      ) : (
        <>
          <div className="toolbar">
            <div className="chips" role="group" aria-label="Filter">
              {FILTERS.map(([id, label]) => (
                <button key={id} className={`chip ${filter === id ? "on" : ""}`} aria-pressed={filter === id} onClick={() => setFilter(id)}>
                  {label}
                </button>
              ))}
            </div>
            <label className="sort">
              Sort
              <select className="in" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
                <option value="funds">Most funds</option>
                <option value="members">Most members</option>
                <option value="newest">Most claims</option>
              </select>
            </label>
          </div>
          {loadError && (
            <div className="alert alert-clay">
              Couldn't read the chain: {loadError}{" "}
              <button className="link-btn" onClick={() => void refresh()}>
                Retry
              </button>
            </div>
          )}
          {loading && pools.length === 0 ? (
            <div className="grid-3">
              <Skeleton h={230} />
              <Skeleton h={230} />
              <Skeleton h={230} />
            </div>
          ) : shown.length === 0 ? (
            <Empty title={pools.length === 0 ? "No pools yet" : "No pools match"}>
              {pools.length === 0 ? "Start the first one." : "Try another filter."}
            </Empty>
          ) : (
            <div className="grid-3">
              {shown.map((p) => (
                <PoolCard key={p.pool.policyId} entry={p} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function OpenByLink() {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="open-link"
      onSubmit={(e) => {
        e.preventDefault();
        const seed = seedFromInput(value);
        if (!seed) return setError("Paste a pool link or an id like 4f2a…#0");
        navigate(`/pool/${poolSlug(seed)}`);
      }}
    >
      <label className="field-label" htmlFor="open-link">
        Open by link or ID
      </label>
      <div className="input-row">
        <input id="open-link" className="in mono" placeholder="Pool link or txhash#index" value={value} onChange={(e) => { setValue(e.target.value); setError(null); }} />
        <button className="btn btn-ink" aria-label="Open pool">
          <Icon name="arrow" />
        </button>
      </div>
      {error && <div className="field-error">{error}</div>}
    </form>
  );
}
