import { type ReactNode, useEffect, useRef } from "react";

import { identicon } from "../lib/format";
import type { ClaimView } from "../lib/pool";

/** The mark: six members around a shared pot; the gold one is you. */
export function Mark({
  size = 34,
  pot = "#0E5A43",
  ring = "#0E5A43",
  you = "#F2B137",
  label,
}: {
  size?: number;
  pot?: string;
  ring?: string;
  you?: string;
  label?: string;
}) {
  const dots: [number, number][] = [
    [33.4, 12.2],
    [33.4, 27.8],
    [20, 35.5],
    [6.6, 27.8],
    [6.6, 12.2],
  ];
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <circle cx="20" cy="20" r="9" fill={pot} />
      <circle cx="20" cy="4.5" r="3.2" fill={you} />
      {dots.map(([x, y]) => (
        <circle key={`${x}-${y}`} cx={x} cy={y} r="3.2" fill={ring} />
      ))}
    </svg>
  );
}

export function Identicon({ hex, size = 32, you = false }: { hex: string; size?: number; you?: boolean }) {
  const { ink, tint, cells } = identicon(hex);
  const fg = you ? "#0F1F1A" : ink;
  const bg = you ? "#F2B137" : tint;
  return (
    <span className="identicon" style={{ width: size, height: size, background: bg, borderRadius: size * 0.28, padding: Math.round(size * 0.18) }} aria-hidden>
      {cells.map((on, i) => (
        <span key={i} style={{ background: on ? fg : "transparent" }} />
      ))}
    </span>
  );
}

export function Icon({ name, size = 18, stroke = "currentColor", width = 2 }: { name: keyof typeof PATHS; size?: number; stroke?: string; width?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={stroke} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {PATHS[name]}
    </svg>
  );
}

const PATHS = {
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  back: <path d="M15 6l-6 6 6 6" />,
  chevron: <path d="M9 6l6 6-6 6" />,
  external: <path d="M7 17L17 7M9 7h8v8" />,
  link: <path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1" />,
  share: (
    <>
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V8a4 4 0 018 0v3" />
    </>
  ),
  check: <path d="M5 12l5 5 9-10" />,
  alert: <path d="M12 3l10 18H2zM12 10v5M12 18h.01" />,
  bang: <path d="M12 7v6M12 17h.01" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v4l2 2" />
    </>
  ),
  wallet: (
    <>
      <rect x="3" y="6" width="18" height="13" rx="3" />
      <path d="M16 12h2" />
    </>
  ),
  home: <path d="M3 11l9-7 9 7v9a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1z" />,
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-4-4" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  votes: <path d="M9 11l3 3 8-8M20 12v7a2 2 0 01-2 2H6a2 2 0 01-2-2V5a2 2 0 012-2h9" />,
  gear: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6L6 18" />,
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V5a2 2 0 012-2h10" />
    </>
  ),
};

/**
 * The quorum ring: progress toward the approvals needed, with a dot per
 * eligible voter (approved, rejected, pending; gold when it's you).
 */
export function QuorumRing({ view, me, size = 180, dark = false }: { view: ClaimView; me?: string | null; size?: number; dark?: boolean }) {
  const C = 2 * Math.PI * 56;
  const needed = Number.isFinite(view.needed) ? view.needed : 0;
  const frac = needed > 0 ? Math.min(1, view.approvals / needed) : 0;
  const voters = view.eligible;
  const n = Math.max(voters.length, 1);
  const approved = new Set(view.claim.approvals);
  const rejected = new Set(view.claim.rejections);
  const label = needed > 0 ? `${view.approvals} of ${needed} approvals` : "No eligible voters";
  return (
    <svg width={size} height={size} viewBox="0 0 160 160" role="img" aria-label={label} className="ring">
      <circle cx="80" cy="80" r="56" fill="none" stroke={dark ? "#2A3C35" : "#ECEBE4"} strokeWidth="12" />
      {frac > 0 && (
        <circle
          cx="80"
          cy="80"
          r="56"
          fill="none"
          stroke={dark ? "#5FD49B" : "#0E5A43"}
          strokeWidth="12"
          strokeLinecap="round"
          strokeDasharray={`${(frac * C).toFixed(1)} ${C.toFixed(1)}`}
          transform="rotate(-90 80 80)"
        />
      )}
      {voters.map((k, i) => {
        const a = (-90 + (360 * i) / n) * (Math.PI / 180);
        const x = 80 + 70 * Math.cos(a);
        const y = 80 + 70 * Math.sin(a);
        const isMe = me === k;
        let fill = "#fff";
        let stroke = "#9AA59F";
        let dash: string | undefined = "3 3";
        if (approved.has(k)) [fill, stroke, dash] = ["#0E5A43", "#0E5A43", undefined];
        else if (rejected.has(k)) [fill, stroke, dash] = ["#fff", "#B4432F", undefined];
        else if (isMe) [fill, stroke, dash] = ["#F2B137", "#F2B137", undefined];
        return <circle key={k} cx={x} cy={y} r="7" fill={fill} stroke={stroke} strokeWidth="3" strokeDasharray={dash} />;
      })}
      <text x="80" y="84" textAnchor="middle" className="ring-num" fill={dark ? "#F4F3EE" : "#0F1F1A"}>
        {needed > 0 ? `${view.approvals}/${needed}` : "–"}
      </text>
      <text x="80" y="104" textAnchor="middle" className="ring-cap" fill={dark ? "#A9B7B0" : "#5B6B64"}>
        approvals
      </text>
    </svg>
  );
}

export function ClaimBadge({ view }: { view: ClaimView }) {
  if (view.status === "approved") return <span className="tag tag-mint">Ready to pay out</span>;
  if (view.status === "expired") return <span className="tag tag-grey">Voting closed</span>;
  if (view.status === "blocked") return <span className="tag tag-clay">No one can vote</span>;
  if (view.cannotPass) return <span className="tag tag-clay">Can no longer pass</span>;
  return <span className="tag tag-gold">Voting</span>;
}

/** A dialog: a centred card on desktop, a bottom sheet on phones. */
export function Modal({ title, label, onClose, children }: { title: ReactNode; label: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    document.addEventListener("keydown", onKey);
    document.body.classList.add("modal-open");
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.classList.remove("modal-open");
      prev?.focus();
    };
  }, []);
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} ref={ref}>
        <div className="sheet-grip" aria-hidden />
        <div className="sheet-head">
          <div>{title}</div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Mark size={44} pot="#C9C8BF" ring="#C9C8BF" you="#F2B137" />
      <div className="h empty-title">{title}</div>
      {children && <div className="empty-body">{children}</div>}
    </div>
  );
}

export function Skeleton({ h = 120 }: { h?: number }) {
  return <div className="skeleton" style={{ height: h }} aria-hidden />;
}
