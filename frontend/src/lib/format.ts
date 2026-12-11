import { formatPoolId, parsePoolId, type SeedUtxo } from "kin-pool-off-chain";

export const DAY = 86_400_000;
const HOUR = 3_600_000;
const MIN = 60_000;

/** ₳ amount from lovelace, up to 2 decimals. */
export function ada(lovelace: bigint | number, decimals = 2): string {
  const n = Number(lovelace) / 1e6;
  return `₳${n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: decimals })}`;
}

/** ₳ amount always with 2 decimals (money totals). */
export function ada2(lovelace: bigint | number): string {
  const n = Number(lovelace) / 1e6;
  return `₳${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export const toLovelace = (value: string): bigint => BigInt(Math.round(Number(value) * 1e6));

/** a91f…c07e */
export const short = (hex: string, head = 4, tail = 4) =>
  hex.length > head + tail + 1 ? `${hex.slice(0, head)}…${hex.slice(-tail)}` : hex;

/** "3d 4h", "2h 10m", "14m", "45s". */
export function countdown(ms: number): string {
  if (ms <= 0) return "0m";
  const d = Math.floor(ms / DAY);
  const h = Math.floor((ms % DAY) / HOUR);
  const m = Math.floor((ms % HOUR) / MIN);
  const s = Math.floor((ms % MIN) / 1000);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s.toString().padStart(2, "0")}s`;
  return `${s}s`;
}

/** A period in plain words: "30 minutes", "7 days", "none". */
export function period(ms: number): string {
  if (ms <= 0) return "none";
  const unit = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (ms % DAY === 0) return unit(ms / DAY, "day");
  if (ms % HOUR === 0) return unit(ms / HOUR, "hour");
  if (ms % MIN === 0) return unit(ms / MIN, "minute");
  return unit(Math.round(ms / 1000), "second");
}

/** "4m ago", "2d ago". */
export function ago(time: number, now = Date.now()): string {
  const ms = Math.max(0, now - time);
  if (ms < MIN) return "just now";
  if (ms < HOUR) return `${Math.floor(ms / MIN)}m ago`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h ago`;
  return `${Math.floor(ms / DAY)}d ago`;
}

export const dateShort = (t: number) =>
  new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
export const timeShort = (t: number) =>
  new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
export const dateTime = (t: number) => `${dateShort(t)}, ${timeShort(t)}`;

export const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** Pool id in a URL path: "<txhash>.<index>" (a "#" can't live in a path). */
export const poolSlug = (seed: SeedUtxo) => `${seed.txHash}.${seed.outputIndex}`;
export function seedFromSlug(slug: string): SeedUtxo | null {
  const m = /^([0-9a-f]{64})[.#](\d+)$/.exec(slug.trim());
  return m ? { txHash: m[1]!, outputIndex: Number(m[2]) } : null;
}

/** Accepts a pasted app link, "<txhash>#<index>" or "<txhash>.<index>". */
export function seedFromInput(input: string): SeedUtxo | null {
  const text = decodeURIComponent(input.trim());
  const fromLink = /pool\/([0-9a-f]{64}[.#]\d+)/.exec(text);
  if (fromLink) return seedFromSlug(fromLink[1]!);
  try {
    return parsePoolId(text);
  } catch {
    return seedFromSlug(text);
  }
}

export { formatPoolId };

export function message(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    const o = err as { info?: string; message?: string };
    return o.info ?? o.message ?? JSON.stringify(err);
  } catch {
    return String(err);
  }
}

// --------------------------------------------------------------------------
// Identicons and pool tints: deterministic colours from a key hash or id.
// --------------------------------------------------------------------------

const ICON_INKS = ["#0E5A43", "#2D3570", "#B4432F", "#6B4A06", "#0F1F1A"];
const ICON_TINTS = ["#D8EBE2", "#E4E6F4", "#F6E0DA", "#FCEBC4", "#EFEEE8"];

function hashBytes(hex: string): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < hex.length && out.length < 16; i += 2) out.push(parseInt(hex.slice(i, i + 2), 16) || 0);
  while (out.length < 16) out.push(out.length * 37);
  return out;
}

/** A 3x3 symmetric pattern plus its ink and tint. */
export function identicon(hex: string): { ink: string; tint: string; cells: boolean[] } {
  const b = hashBytes(hex);
  const ink = ICON_INKS[b[0]! % ICON_INKS.length]!;
  const tint = ICON_TINTS[b[1]! % ICON_TINTS.length]!;
  const cells: boolean[] = [];
  for (let r = 0; r < 3; r++) {
    const a = (b[2 + r]! & 1) === 1;
    const c = (b[5 + r]! & 2) === 2;
    cells.push(a, c, a);
  }
  if (!cells.some(Boolean)) cells[4] = true;
  return { ink, tint, cells };
}

/** Tint and ink for a pool's card. */
export function poolColors(policyId: string): { tint: string; ink: string } {
  const pairs: [string, string][] = [
    ["#D8EBE2", "#0E5A43"],
    ["#FCEBC4", "#6B4A06"],
    ["#E4E6F4", "#2D3570"],
    ["#F6E0DA", "#7A2A1C"],
    ["#EFEEE8", "#0F1F1A"],
  ];
  const [tint, ink] = pairs[(parseInt(policyId.slice(0, 2), 16) || 0) % pairs.length]!;
  return { tint, ink };
}
