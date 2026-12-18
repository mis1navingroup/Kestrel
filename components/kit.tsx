"use client";
// Browser-side helpers: API calls, data loading hook, icons, avatar, formatting.
import { useCallback, useEffect, useRef, useState } from "react";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Any = any;

/** Calls a Kestrel API route. Throws the server's error message on failure. */
export async function api<T = Any>(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, headers: {} };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  if (res.status === 401 && !url.startsWith("/api/auth") && !url.startsWith("/api/public")) {
    window.location.href = "/login";
    throw new Error("Please sign in again");
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json as T;
}

/** Loads a GET endpoint; reload() refetches, keeping the old data visible meanwhile. */
export function useApi<T = Any>(url: string | null) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!url);
  const latest = useRef(url);
  latest.current = url;
  const reload = useCallback(async () => {
    if (!url) return;
    setLoading(true);
    try {
      const d = await api<T>("GET", url);
      if (latest.current === url) { setData(d); setError(null); }
    } catch (e) {
      if (latest.current === url) setError((e as Error).message);
    } finally {
      if (latest.current === url) setLoading(false);
    }
  }, [url]);
  useEffect(() => { reload(); }, [reload]);
  return { data, error, loading, reload, setData };
}

export function qs(params: Record<string, string | number | null | undefined>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

export const fmtDate = (t: string | null | undefined) =>
  t ? new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
export const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1).replace(/_/g, " ") : s);

/** Fills a canned response's placeholders: {{contact.name}}, {{contact.first_name}}, {{contact.email}}, {{ticket.id}}, {{ticket.subject}}, {{agent.name}}. */
export function fillCanned(body: string, t: Any, c: Any, me: Any) {
  const name: string = c?.full_name ?? "";
  const v: Record<string, string> = {
    "contact.name": name, "contact.first_name": name.split(/\s+/)[0] || "there", "contact.email": c?.email ?? "",
    "ticket.id": String(t?.ticket_number ?? ""), "ticket.subject": t?.subject ?? "", "agent.name": me?.full_name ?? "",
  };
  return body.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, k) => v[k] ?? m);
}

export const toBase64 = (f: File) => new Promise<string>((ok, fail) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(",")[1] ?? "");
  r.onerror = () => fail(r.error);
  r.readAsDataURL(f);
});

export const localMidnight = (d = new Date()) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };

const ICONS: Record<string, string> = {
  dashboard: '<circle cx="12" cy="13" r="8"/><path d="M12 13l4-4M7 17h10"/>',
  tickets: '<path d="M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2.5a2.5 2.5 0 0 0 0 5V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2.5a2.5 2.5 0 0 0 0-5z"/><path d="M14 5v14" stroke-dasharray="2 2"/>',
  contacts: '<circle cx="12" cy="8" r="4"/><path d="M4 21c.5-4 4-6 8-6s7.5 2 8 6"/>',
  companies: '<rect x="4" y="3" width="11" height="18" rx="1"/><path d="M15 9h4a1 1 0 0 1 1 1v11H4M8 7h3M8 11h3M8 15h3"/>',
  kb: '<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H10a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H4zM20 5.5A1.5 1.5 0 0 0 18.5 4H14a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h6z"/>',
  ai: '<rect x="4" y="8" width="16" height="12" rx="4"/><path d="M12 4v4M9 14h.01M15 14h.01M2 13v3M22 13v3"/>',
  activity: '<path d="M3 12h4l3-7 4 14 3-7h4"/>', settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', down: '<path d="M7 10l5 5 5-5"/>', left: '<path d="M15 6l-6 6 6 6"/>', right: '<path d="M9 6l6 6-6 6"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>', search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  bell: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>', clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c.5-4 4-6 8-6s7.5 2 8 6"/>', status: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>', download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>', upload: '<path d="M12 20V9M7 14l5-5 5 5M5 4h14"/>', filter: '<path d="M3 5h18l-7 8v6l-4-2v-4z"/>',
  spark: '<path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z"/>', trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>', chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  qa: '<path d="M4 5h16v11H9l-5 4z"/><path d="M10 9a2 2 0 1 1 2.5 2c-.5.2-.5.6-.5 1M12 14h.01"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>', layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>',
  flask: '<path d="M9 3h6M10 3v6l-5 10a1.5 1.5 0 0 0 1.3 2h11.4A1.5 1.5 0 0 0 19 19l-5-10V3"/><path d="M7 15h10"/>',
  rocket: '<path d="M5 19c1-3 2-4 4-5l1 1c-1 2-2 3-5 4zM9 14c2-6 6-10 11-11-1 5-5 9-11 11z"/><circle cx="15" cy="9" r="1.5"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>', tone: '<path d="M4 12h2M8 8v8M12 5v14M16 8v8M20 11v2"/>',
  handoff: '<path d="M4 12h9M10 8l4 4-4 4M17 5v14"/>', id: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="11" r="2"/><path d="M6 16c.5-1.5 1.5-2 3-2s2.5.5 3 2M14 10h4M14 13h3"/>',
  collect: '<path d="M4 20h4L19 9l-4-4L4 16z"/>', api: '<path d="M13 3L5 13h6l-1 8 8-10h-6z"/>', cond: '<path d="M12 3l9 9-9 9-9-9z"/>',
  respond: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/>', phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A16 16 0 0 1 4 5a1 1 0 0 1 1-1z"/>',
  camera: '<rect x="3" y="6" width="18" height="14" rx="4"/><circle cx="12" cy="13" r="3.5"/><path d="M17 9.5h.01"/>', people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.5-3.5 3-5 6.5-5s6 1.5 6.5 5M16 4.5a3.5 3.5 0 0 1 0 7M18 15c2 .5 3.2 2 3.5 5"/>',
  check: '<path d="M5 12l5 5 9-10"/>', zin: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4M8 11h6M11 8v6"/>', zout: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4M8 11h6"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>', out: '<path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10"/>',
};

export function Icon({ name, size, style }: { name: string; size?: number; style?: React.CSSProperties }) {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true" style={size ? { width: size, height: size, ...style } : style} dangerouslySetInnerHTML={{ __html: ICONS[name] ?? "" }} />;
}

const AV = [["#fde7ec", "#a3324f"], ["#e4eefc", "#2f5aa8"], ["#fff4cf", "#8a6100"], ["#e5f5ec", "#1b7f50"], ["#efe8fb", "#6941b1"], ["#ffeadb", "#a9551b"]];
export function Avatar({ name, small }: { name?: string | null; small?: boolean }) {
  const n = (name || "?").trim() || "?";
  const [bg, fg] = AV[[...n].reduce((a, c) => a + c.charCodeAt(0), 0) % AV.length];
  return <span className={`avatar ${small ? "sm" : ""}`} style={{ background: bg, color: fg }} aria-hidden="true">{n[0].toUpperCase()}</span>;
}

export function Loading({ rows = 4 }: { rows?: number }) {
  return <div className="pad stack" aria-busy="true">{Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton" style={{ height: 52 }} />)}</div>;
}
export function ErrorBox({ error, retry }: { error: string; retry?: () => void }) {
  return <div className="errbox row between" role="alert"><span>{error}</span>{retry ? <button className="btn sm" onClick={retry}>Try again</button> : null}</div>;
}
export function Empty({ icon, title, children }: { icon: string; title: string; children?: React.ReactNode }) {
  return <div className="empty"><div className="big"><Icon name={icon} /></div><h2>{title}</h2>{children}</div>;
}

/** Saves a file returned by an API route (CSV exports). */
export async function download(url: string) {
  const res = await fetch(url);
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Export failed");
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "export.csv";
  const a = document.createElement("a");
  a.href = URL.createObjectURL(await res.blob());
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

export { ago, duration } from "@/lib/tickets";
