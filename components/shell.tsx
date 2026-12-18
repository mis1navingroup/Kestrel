"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api, useApi, Icon, ago, type Any } from "@/components/kit";
import type { OrgSettings } from "@/lib/tickets";
import { NewTicketForm, NewEmailForm, ContactForm, CompanyForm, NewAgentForm } from "@/components/forms";

const RELEASES = "https://github.com/mis1navingroup/Kestrel/releases/latest/download/";
const appDownload = () => RELEASES + (/Mac/i.test(navigator.userAgent) ? "Kestrel-Desk.dmg" : "Kestrel-Desk-Setup.exe");

const NOTIF_ICON: Record<string, string> = {
  new_ticket: "tickets", customer_reply: "mail", reopened: "refresh", agent_reply: "respond", note: "file",
  assigned: "user", ticket_update: "check", sla_breach: "activity",
};

export type Lookups = {
  me: { id: string; full_name: string | null; email: string | null; role: "admin" | "agent"; org_id: string; home_org_id: string };
  org: { id: string; name: string; settings: OrgSettings };
  orgs: { id: string; name: string }[];
  agents: { id: string; full_name: string | null; email: string | null; role: string; is_active: boolean }[];
  groups: { id: string; name: string }[];
  types: { id: string; name: string }[];
  fields: { id: string; label: string; kind: "text" | "dropdown" | "number" | "date" | "checkbox"; options: string[] }[];
  sla: { priority: string; first_response_minutes: number; resolution_minutes: number }[];
  statuses: string[];
  priorities: string[];
  channels: string[];
};

type UI = {
  lookups: Lookups | undefined;
  reloadLookups: () => void;
  toast: (msg: string, error?: boolean) => void;
  modal: (node: React.ReactNode | null) => void;
  drawer: (node: React.ReactNode | null) => void;
  closeAll: () => void;
  menu: (e: React.MouseEvent, node: React.ReactNode) => void;
  setTitle: (node: React.ReactNode) => void;
  /** Runs an API action: shows the error as a toast, or `ok` on success. */
  act: <T>(fn: () => Promise<T>, ok?: string) => Promise<T | undefined>;
  /** Increments whenever data changes anywhere, so open screens can refetch. */
  version: number;
  changed: () => void;
};

const Ctx = createContext<UI>(null as unknown as UI);
export const useUI = () => useContext(Ctx);
export const agentName = (l: Lookups | undefined, id: string | null | undefined) =>
  id ? l?.agents.find((a) => a.id === id)?.full_name || l?.agents.find((a) => a.id === id)?.email || (l?.me.id === id ? l.me.full_name || l.me.email : null) || "Unknown agent" : null;

/** Sets the top bar title for the current screen. */
export function useTitle(node: React.ReactNode, deps: unknown[] = []) {
  const { setTitle } = useUI();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setTitle(node); }, deps);
}

const NAV = [
  ["dashboard", "/dashboard", "Dashboard"], ["tickets", "/tickets", "Tickets"], ["contacts", "/contacts", "Contacts"],
  ["companies", "/companies", "Companies"], ["kb", "/kb", "Knowledge base"], ["ai", "/ai", "AI agents"],
  ["activity", "/activity", "Activity log"], ["settings", "/settings", "Settings"],
] as const;

/** A half-written email is only closed with its Cancel button, not by a stray click or Escape. */
const writing = () => !!document.querySelector("#modal .newmail");

export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const lk = useApi<Lookups>("/api/lookups");
  const notif = useApi<{ rows: Any[]; unread: number }>("/api/notifications");
  const [title, setTitle] = useState<React.ReactNode>(null);
  const [modalNode, setModal] = useState<React.ReactNode | null>(null);
  const [drawerNode, setDrawer] = useState<React.ReactNode | null>(null);
  const [menuState, setMenu] = useState<{ node: React.ReactNode; top: number; left: number } | null>(null);
  const [toastState, setToast] = useState<{ msg: string; error?: boolean } | null>(null);
  const [version, setVersion] = useState(0);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const toast = useCallback((msg: string, error?: boolean) => {
    setToast({ msg, error });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), error ? 5000 : 2500);
  }, []);
  const closeAll = useCallback(() => { setModal(null); setDrawer(null); setMenu(null); }, []);
  const changed = useCallback(() => setVersion((v) => v + 1), []);
  const act = useCallback(async <T,>(fn: () => Promise<T>, ok?: string) => {
    try {
      const r = await fn();
      if (ok) toast(ok);
      changed();
      return r;
    } catch (e) {
      toast((e as Error).message, true);
      return undefined;
    }
  }, [toast, changed]);
  const menu = useCallback((e: React.MouseEvent, node: React.ReactNode) => {
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setMenu({ node, top: r.bottom + 6 + window.scrollY, left: Math.max(8, Math.min(r.left, window.innerWidth - 300)) });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !writing()) closeAll(); };
    // pointerdown, not click: the click that opens a menu also reaches document and would close it again.
    const onDown = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest("#menu")) setMenu(null); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("pointerdown", onDown); };
  }, [closeAll]);
  useEffect(() => { closeAll(); }, [path, closeAll]);
  useEffect(() => { notif.reload(); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  // Check for new notifications every 30 s, and show new ones as desktop pop-ups while Kestrel is open.
  useEffect(() => { const t = setInterval(() => notif.reload(), 30_000); return () => clearInterval(t); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const seenAt = useRef<string | null>(null);
  useEffect(() => {
    const rows = (notif.data?.rows ?? []) as Any[];
    if (!rows.length) return;
    const newest = rows[0].created_at as string;
    if (seenAt.current === null) { seenAt.current = newest; return; } // first load: no pop-ups for old ones
    const fresh = rows.filter((n) => !n.is_read && n.created_at > seenAt.current!);
    seenAt.current = newest > seenAt.current ? newest : seenAt.current;
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    for (const n of fresh.slice(0, 3)) {
      const pop = new Notification(n.title, { body: n.body ?? "", tag: n.id, icon: "/icon-192.png" });
      pop.onclick = () => { window.focus(); api("POST", "/api/notifications/read", { ids: [n.id] }).then(() => notif.reload()); if (n.ticket_id) router.push(`/tickets/${n.ticket_id}`); pop.close(); };
    }
  }, [notif.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pull new Gmail messages every minute while the app is open.
  const [sync, setSync] = useState<{ at?: string; error?: string; busy?: boolean }>({});
  const runSync = useCallback(async (manual = false) => {
    setSync((s) => ({ ...s, busy: true }));
    try {
      const r = await api("POST", "/api/sync");
      if (r.noInbox) { setSync({}); if (manual) toast("No email inbox is connected to this organization"); return; }
      setSync({ at: r.syncedAt });
      if (r.created || r.appended) { changed(); toast(`Inbox: ${r.created} new ticket(s), ${r.appended} reply(ies)`); }
      else if (manual) toast("Inbox is up to date");
    } catch (e) {
      setSync({ error: (e as Error).message });
      if (manual) toast((e as Error).message, true);
    }
  }, [changed, toast]);
  useEffect(() => {
    runSync();
    const id = setInterval(() => runSync(), 60_000);
    return () => clearInterval(id);
  }, [runSync]);

  const ui: UI = { lookups: lk.data, reloadLookups: lk.reload, toast, modal: setModal, drawer: setDrawer, closeAll, menu, setTitle, act, version, changed };
  const me = lk.data?.me;
  // The Windows app adds "KestrelDesk" to its user agent; there the download icon is pointless.
  const [inApp, setInApp] = useState(true);
  useEffect(() => setInApp(navigator.userAgent.includes("KestrelDesk")), []);


  const openNew = (node: React.ReactNode) => { setMenu(null); setModal(node); };
  const newMenu = (e: React.MouseEvent) => menu(e, <>
    <button onClick={() => openNew(<NewTicketForm />)}><Icon name="tickets" />Ticket</button>
    <button onClick={() => openNew(<NewEmailForm />)}><Icon name="mail" />Email</button>
    <button onClick={() => openNew(<ContactForm />)}><Icon name="contacts" />Contact</button>
    <button onClick={() => openNew(<CompanyForm />)}><Icon name="companies" />Company</button>
    <button onClick={() => { setMenu(null); router.push("/kb/new"); }}><Icon name="kb" />Article</button>
    <button onClick={() => openNew(<NewAgentForm />)}><Icon name="ai" />AI agent</button>
  </>);

  const bellMenu = (e: React.MouseEvent) => {
    const rows = notif.data?.rows ?? [];
    const askPop = typeof Notification !== "undefined" && Notification.permission === "default";
    menu(e, <>
      {askPop ? <button onClick={() => Notification.requestPermission().then(() => setMenu(null))}><Icon name="bell" /><span className="grow">Turn on desktop pop-ups</span></button> : null}
      <div className="row between hdr"><span>Notifications</span>
        {notif.data?.unread ? <button className="btn sm ghost" style={{ width: "auto" }} onClick={() => act(() => api("POST", "/api/notifications/read", {})).then(() => setMenu(null))}>Mark all read</button> : null}</div>
      <div style={{ maxHeight: 420, overflow: "auto" }}>
        {rows.length ? rows.map((n: Any) => (
          <button key={n.id} onClick={() => { setMenu(null); api("POST", "/api/notifications/read", { ids: [n.id] }).then(() => notif.reload()); if (n.ticket_id) router.push(`/tickets/${n.ticket_id}`); }}>
            <Icon name={NOTIF_ICON[n.type] ?? "bell"} style={{ color: n.type === "sla_breach" ? "var(--danger)" : n.is_read ? undefined : "var(--accent)", flex: "none" }} />
            <span className="grow" style={{ fontWeight: n.is_read ? 400 : 600 }}>{n.title}<br /><span className="small muted">{n.body ? `${n.body} · ` : ""}{ago(n.created_at)}</span></span>
          </button>
        )) : <div className="hdr">You&apos;re all caught up.</div>}
      </div>
    </>);
  };

  const meMenu = (e: React.MouseEvent) => menu(e, <>
    <div className="hdr">{me?.full_name || me?.email}<br />{me?.email} · {me?.role}<br />{lk.data?.org.name}</div>
    <button onClick={() => runSync(true)}><Icon name="refresh" />Sync inbox now{sync.at ? ` (last ${ago(sync.at)})` : ""}</button>
    <Link href="/settings"><Icon name="settings" />Settings</Link>
    <button onClick={async () => { await api("POST", "/api/auth/logout"); window.location.href = "/login"; }}><Icon name="out" />Sign out</button>
  </>);

  return (
    <Ctx.Provider value={ui}>
      <div className="app">
        <nav className="rail" aria-label="Main">
          <div className="logo" aria-hidden="true"><svg viewBox="0 0 32 32" width="22" height="22"><path d="M5 22l11-15 11 15-11-5z" fill="#fff" /></svg></div>
          {NAV.map(([icon, href, label]) => (
            <Link key={href} href={href} className={path === href || path.startsWith(href + "/") ? "on" : ""} aria-label={label}>
              <Icon name={icon} /><span className="tip">{label}</span>
            </Link>
          ))}
        </nav>
        <div className="col">
          <header className="top">
            <div className="title grow">{title}</div>
            {lk.data && lk.data.orgs.length > 1 ? (
              <select aria-label="Company" title="Switch company" style={{ width: "auto", fontWeight: 600 }} value={lk.data.org.id}
                onChange={async (e) => {
                  try { await api("POST", "/api/organizations/switch", { org_id: e.target.value }); sessionStorage.clear(); window.location.href = "/dashboard"; }
                  catch (err) { toast((err as Error).message, true); }
                }}>
                {lk.data.orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
            ) : lk.data ? <span className="badge b-grey hide-sm" title="Your organization">{lk.data.org.name}</span> : null}
            {sync.error ? <span className="badge b-over" title={sync.error}>Gmail sync failing</span> : null}
            <button className="btn" onClick={newMenu} aria-haspopup="menu"><Icon name="plus" /><span className="hide-sm">New</span><Icon name="down" /></button>
            <span className="sep hide-sm" />
            <button className="btn" onClick={() => setModal(<SearchBox />)} aria-label="Search"><Icon name="search" /><span className="hide-sm">Search</span></button>
            {inApp ? null : <a className="icon-btn hide-sm" href={RELEASES + "Kestrel-Desk-Setup.exe"} onClick={(e) => { e.currentTarget.href = appDownload(); }} title="Download the Kestrel Desk app" aria-label="Download the Kestrel Desk app"><Icon name="download" /></a>}
            <button className="icon-btn" onClick={bellMenu} aria-label={`Notifications${notif.data?.unread ? ` (${notif.data.unread} unread)` : ""}`}>
              <Icon name="bell" />{notif.data?.unread ? <span className="count">{notif.data.unread > 99 ? "99+" : notif.data.unread}</span> : null}
            </button>
            <button className="avatar sm" style={{ background: "var(--accent-soft)", color: "var(--accent)", border: 0, cursor: "pointer" }} onClick={meMenu} aria-label="Account menu">
              {(me?.full_name || me?.email || "?")[0].toUpperCase()}
            </button>
          </header>
          <main className="main">{lk.error ? <div className="errbox">{lk.error}</div> : children}</main>
        </div>
      </div>
      {modalNode || drawerNode ? <div id="overlay" onClick={() => { if (!writing()) closeAll(); }} /> : null}
      {modalNode ? <div id="modal"><div className="dialog" role="dialog" aria-modal="true">{modalNode}</div></div> : null}
      <aside id="drawer" className={drawerNode ? "open" : ""} aria-hidden={!drawerNode}>
        {drawerNode ? <><button className="icon-btn x" onClick={closeAll} aria-label="Close"><Icon name="x" /></button>{drawerNode}</> : null}
      </aside>
      {menuState ? <div id="menu" role="menu" style={{ top: menuState.top, left: menuState.left }}>{menuState.node}</div> : null}
      {toastState ? <div className={`toast ${toastState.error ? "err" : ""}`} role="status">{toastState.msg}</div> : null}
    </Ctx.Provider>
  );
}

function SearchBox() {
  const [q, setQ] = useState("");
  const [r, setR] = useState<Any>(null);
  const { closeAll } = useUI();
  const router = useRouter();
  useEffect(() => {
    if (q.trim().length < 2) { setR(null); return; }
    const t = setTimeout(() => api("GET", `/api/search?q=${encodeURIComponent(q)}`).then(setR).catch(() => setR(null)), 200);
    return () => clearTimeout(t);
  }, [q]);
  const go = (href: string) => { closeAll(); router.push(href); };
  const sec = (h: string, items: Any[], render: (x: Any) => React.ReactNode) => items?.length ? (
    <><div className="small muted" style={{ margin: "12px 0 4px", fontWeight: 600 }}>{h}</div>{items.map(render)}</>
  ) : null;
  const total = r ? r.tickets.length + r.contacts.length + r.companies.length + r.articles.length : 0;
  return (
    <>
      <h2>Search</h2>
      <div className="searchbox"><Icon name="search" /><input autoFocus type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tickets, contacts, companies, articles…" aria-label="Search everything" /></div>
      <div style={{ marginTop: 8 }}>
        {!r ? <p className="muted small">Type at least two letters.</p> : total === 0 ? <p className="muted">Nothing matches that.</p> : <>
          {sec("Tickets", r.tickets, (t) => <button key={t.id} className="linkish row" style={{ padding: "6px 0" }} onClick={() => go(`/tickets/${t.id}`)}><Icon name="tickets" />#{t.ticket_number} {t.subject}</button>)}
          {sec("Contacts", r.contacts, (c) => <button key={c.id} className="linkish row" style={{ padding: "6px 0" }} onClick={() => go(`/contacts?open=${c.id}`)}><Icon name="contacts" />{c.full_name} <span className="muted">{c.email}</span></button>)}
          {sec("Companies", r.companies, (c) => <button key={c.id} className="linkish row" style={{ padding: "6px 0" }} onClick={() => go(`/companies?open=${c.id}`)}><Icon name="companies" />{c.name}</button>)}
          {sec("Articles", r.articles, (a) => <button key={a.id} className="linkish row" style={{ padding: "6px 0" }} onClick={() => go(`/kb/${a.id}`)}><Icon name="kb" />{a.title}</button>)}
        </>}
      </div>
    </>
  );
}
