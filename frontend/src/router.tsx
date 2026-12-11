import { type AnchorHTMLAttributes, type MouseEvent, useEffect, useState } from "react";

// A tiny path router: the app has a handful of pages and no nested layouts.

const listeners = new Set<() => void>();

export function navigate(to: string, replace = false): void {
  if (replace) history.replaceState(null, "", to);
  else history.pushState(null, "", to);
  listeners.forEach((l) => l());
  if (!to.includes("#")) window.scrollTo({ top: 0 });
}

export function usePath(): string {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const update = () => setPath(location.pathname);
    listeners.add(update);
    window.addEventListener("popstate", update);
    return () => {
      listeners.delete(update);
      window.removeEventListener("popstate", update);
    };
  }, []);
  return path;
}

export type Route =
  | { page: "home" }
  | { page: "explore" }
  | { page: "pool"; slug: string }
  | { page: "claim"; slug: string; claimId: number }
  | { page: "create" }
  | { page: "me" }
  | { page: "notFound" };

export function matchRoute(path: string): Route {
  const p = path.replace(/\/+$/, "") || "/";
  if (p === "/") return { page: "home" };
  if (p === "/pools") return { page: "explore" };
  if (p === "/create") return { page: "create" };
  if (p === "/me") return { page: "me" };
  let m = /^\/pool\/([^/]+)\/claim\/(\d+)$/.exec(p);
  if (m) return { page: "claim", slug: decodeURIComponent(m[1]!), claimId: Number(m[2]) };
  m = /^\/pool\/([^/]+)$/.exec(p);
  if (m) return { page: "pool", slug: decodeURIComponent(m[1]!) };
  return { page: "notFound" };
}

/** An <a> that navigates in-app (and still opens in a new tab on ctrl-click). */
export function Link(props: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  const { to, onClick, ...rest } = props;
  return (
    <a
      {...rest}
      href={to}
      onClick={(e: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(e);
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        navigate(to);
      }}
    />
  );
}
