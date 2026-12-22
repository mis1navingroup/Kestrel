"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { api, useApi, Icon, Avatar, Loading, ErrorBox, Empty, download, plural, cap, ago, qs, type Any } from "@/components/kit";
import { useUI, useTitle } from "@/components/shell";
import { VIEWS, SORTS, PER_PAGE, slaLabel, isUnresolved, dateWindow } from "@/lib/tickets";

const FILTER_KEYS = ["view", "agent", "group", "status", "priority", "type", "channel", "tag", "company", "created", "closed", "resolved", "rdue", "frdue", "q", "contact", "hod"] as const;

// Freshdesk's date filters. The URL keeps the choice ("today", "7"…); the API gets absolute times.
const DATE_FILTERS = [
  ["created", "created_at", "Created", "past"], ["closed", "closed_at", "Closed at", "past"], ["resolved", "resolved_at", "Resolved at", "past"],
  ["rdue", "resolution_due_at", "Resolution due by", "due"], ["frdue", "first_response_due_at", "First response due by", "due"],
] as const;
const PAST: Record<string, string> = { today: "Today", yesterday: "Yesterday", "7": "Last 7 days", "30": "Last 30 days", month: "This month" };
const DUE: Record<string, string> = { overdue: "Overdue", today: "Today", tomorrow: "Tomorrow", "8h": "Next 8 hours", week: "Next 7 days" };

export default function Tickets() {
  const sp = useSearchParams();
  const router = useRouter();
  const { lookups: l, version, act, menu } = useUI();
  const [showFilters, setShowFilters] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const params = Object.fromEntries(sp.entries());
  // Simple desk: the list is the unresolved tickets, or the emails the team sent (one person's full history is still reachable from their page).
  const simple = !!l?.org.settings.simple_desk;
  const view = simple && !params.contact ? (params.view === "sent" ? "sent" : "unresolved") : VIEWS[params.view] ? params.view : "unresolved";
  const page = Number(params.page) || 0;
  const dates: Record<string, string | null> = {};
  for (const [k, col] of DATE_FILTERS) {
    const [from, to] = params[k] ? dateWindow(params[k]) : [null, null];
    Object.assign(dates, { [k]: null, [`${col}_gte`]: from?.toISOString() ?? null, [`${col}_lt`]: to?.toISOString() ?? null });
  }
  const apiQs = qs({ ...params, view, ...dates });
  // The ticket page shows this same list on its left, with previous/next.
  useEffect(() => { sessionStorage.setItem("kestrel.list", apiQs); sessionStorage.setItem("kestrel.listUrl", `/tickets${qs(params)}`); }, [apiQs]); // eslint-disable-line react-hooks/exhaustive-deps
  const companies = useApi<{ rows: { id: string; name: string }[] }>("/api/companies");
  const tagList = useApi<{ tags: string[] }>("/api/tickets/tags");
  const d = useApi<{ rows: Any[]; total: number }>(!l ? null : `/api/tickets${apiQs}${apiQs ? "&" : "?"}v=${version}`);
  const rows = d.data?.rows ?? [];
  const total = d.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));
  useEffect(() => { setSelected(new Set()); }, [apiQs]);

  const go = (patch: Record<string, string | number | null>) => router.push(`/tickets${qs({ ...params, page: null, ...patch })}`);
  useTitle(<><span className="t">{VIEWS[view]}</span>{d.data ? <span className="count">{total}</span> : null}</>, [view, total, !!d.data]);

  const nFilters = FILTER_KEYS.filter((k) => k !== "view" && params[k]).length + Object.keys(params).filter((k) => k.startsWith("cf_") && params[k]).length + (view !== "unresolved" ? 1 : 0);
  const setT = (id: string, patch: Record<string, unknown>) => act(() => api("PATCH", `/api/tickets/${id}`, patch), "Ticket updated");
  const bulk = async (action: string, value?: string | null) => {
    if (action === "delete" && !confirm(`Delete ${plural(selected.size, "ticket")}? This can't be undone.`)) return;
    const r = await act(() => api("POST", "/api/tickets/bulk", { ids: [...selected], action, value }));
    if (r) { setSelected(new Set()); }
  };
  const block = async (ids: string[]) => {
    const who = [...new Set(rows.filter((t) => ids.includes(t.id)).map((t) => t.contacts?.email).filter(Boolean))];
    if (!confirm(`Block ${who.join(", ") || "this sender"}?\n\nTheir tickets leave this list and their emails never make tickets again. An admin can unblock them in Settings.`)) return;
    if (await act(() => api("POST", "/api/tickets/bulk", { ids, action: "block" }), `Blocked ${who.join(", ")}`)) setSelected(new Set());
  };
  const toggle = (id: string, on: boolean) => setSelected((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });

  const cards = rows.map((t) => {
    const sla = slaLabel(t);
    const unres = isUnresolved(t.status);
    const badge = sla.overdue ? <span className="badge b-over">Overdue</span>
      : t.channel === "outbound_email" && (view === "sent" || !t.last_customer_msg_at) ? (t.last_customer_msg_at ? <span className="badge b-info">Customer replied</span> : <span className="badge b-grey">No reply yet</span>)
      : !t.first_responded_at && unres ? <span className="badge b-new">New</span>
      : unres && t.last_customer_msg_at && (!t.last_agent_msg_at || t.last_customer_msg_at > t.last_agent_msg_at) ? <span className="badge b-info">Customer responded</span> : null;
    return (
      <div className="tcard" key={t.id}>
        <input type="checkbox" aria-label={`Select ticket ${t.ticket_number}`} checked={selected.has(t.id)} onChange={(e) => toggle(t.id, e.target.checked)} />
        <Avatar name={t.contacts?.full_name} />
        <div style={{ minWidth: 0 }}>
          {badge}
          {t.starred ? <span className="star on" aria-label="Starred">★</span> : null}<Link className="subj" href={`/tickets/${t.id}`}>{t.subject || "(no subject)"} <span className="muted" style={{ fontWeight: 400 }}>#{t.ticket_number}</span></Link>
          <div className="tmeta">
            <Icon name={t.channel === "phone" ? "phone" : t.channel === "chat" ? "chat" : "mail"} />
            <span>{t.contacts?.full_name || "No contact"}</span>·<span>{lastActivity(t)}</span>·<Icon name="clock" /><span>{t.status === "pending" ? `Pending for ${ago(t.last_agent_msg_at ?? t.created_at).replace(/ ago$/, "")}` : sla.text}</span>
            {t.groups?.name ? <>·<span>{t.groups.name}</span></> : null}
          </div>
        </div>
        <div className="tside">
          <label className="mini"><span className="pdot" style={{ background: `var(--p-${t.priority})` }} />
            <select aria-label="Priority" value={t.priority} onChange={(e) => setT(t.id, { priority: e.target.value })}>{l?.priorities.map((p) => <option key={p} value={p}>{cap(p)}</option>)}</select></label>
          <label className="mini"><Icon name="user" />
            <select aria-label="Agent" value={t.assignee_id ?? ""} onChange={(e) => setT(t.id, { assignee_id: e.target.value || null })}>
              <option value="">— Unassigned</option>{l?.agents.map((a) => <option key={a.id} value={a.id} disabled={!a.is_active}>{a.full_name || a.email}</option>)}</select></label>
          <label className="mini"><Icon name="status" />
            <select aria-label="Status" value={t.status} onChange={(e) => setT(t.id, { status: e.target.value })}>{l?.statuses.map((s) => <option key={s} value={s}>{cap(s)}</option>)}</select></label>
          <button className="btn sm ghost" style={{ justifyContent: "flex-start" }} title={`Block ${t.contacts?.email ?? "sender"}`} onClick={() => block([t.id])}><Icon name="x" />Block</button>
        </div>
      </div>
    );
  });

  return (
    <div className={`listpage ${showFilters ? "showf" : ""}`}>
      <div className="list">
        <div className="toolbar">
          <input type="checkbox" aria-label="Select all on this page" checked={!!rows.length && rows.every((t) => selected.has(t.id))}
            onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((t) => t.id)) : new Set())} />
          <label className="row small muted">Sort by
            <select style={{ width: "auto" }} value={params.sort ?? "created"} onChange={(e) => go({ sort: e.target.value })}>
              {Object.entries(SORTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <div className="pager">
            <button className="btn sm" onClick={() => download(`/api/tickets/export${apiQs}`).catch((e) => act(() => Promise.reject(e)))}><Icon name="download" />Export</button>
            <span className="small muted">{total ? page * PER_PAGE + 1 : 0}–{page * PER_PAGE + rows.length} of {total}</span>
            <button className="icon-btn bordered" aria-label="Previous page" disabled={!page} onClick={() => go({ page: page - 1 })}><Icon name="left" /></button>
            <button className="icon-btn bordered" aria-label="Next page" disabled={page >= pages - 1} onClick={() => go({ page: page + 1 })}><Icon name="right" /></button>
            <button className="btn sm" onClick={() => setShowFilters((s) => !s)}><Icon name="filter" />Filters{nFilters ? ` (${nFilters})` : ""}</button>
          </div>
        </div>
        {selected.size ? (
          <div className="bulkbar">
            <b>{selected.size} selected</b>
            <select style={{ width: "auto" }} value="" onChange={(e) => e.target.value && bulk("assign", e.target.value === "none" ? null : e.target.value)}>
              <option value="">Assign to…</option><option value="none">Unassigned</option>
              {l?.agents.filter((a) => a.is_active).map((a) => <option key={a.id} value={a.id}>{a.full_name || a.email}</option>)}</select>
            <select style={{ width: "auto" }} value="" onChange={(e) => e.target.value && bulk("status", e.target.value)}>
              <option value="">Set status…</option>{l?.statuses.map((s) => <option key={s} value={s}>{cap(s)}</option>)}</select>
            <button className="btn sm" onClick={() => block([...selected])}><Icon name="x" />Block senders</button>
            {l?.me.role === "admin" ? <button className="btn sm danger" onClick={() => bulk("delete")}><Icon name="trash" />Delete</button> : null}
            <button className="btn sm ghost" onClick={() => setSelected(new Set())}>Clear</button>
          </div>
        ) : null}
        {d.error ? <ErrorBox error={d.error} retry={d.reload} /> : !d.data ? <Loading rows={6} /> : cards.length ? <div className="tcards">{cards}</div> : (
          <Empty icon="tickets" title="No tickets here">
            <p>Nothing matches these filters.</p>
            {simple ? null : <button className="btn" onClick={() => router.push("/tickets?view=all")}>Show all tickets</button>}
          </Empty>
        )}
      </div>
      <form className="filters" key={apiQs} onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget), f: Record<string, string> = {};
        for (const k of new Set(fd.keys())) f[k] = fd.getAll(k).map(String).filter(Boolean).join(",");
        router.push(`/tickets${qs({ ...f, sort: params.sort, contact: params.contact })}`);
        setShowFilters(false);
      }}>
        <div className="row between"><h3>Filters</h3><button type="button" className="btn sm ghost" onClick={() => router.push("/tickets")}>Reset</button></div>
        <div className="searchbox"><Icon name="search" /><input name="q" type="search" defaultValue={params.q ?? ""} placeholder="Subject, #number or contact" aria-label="Search tickets" /></div>
        <label className="field">View<select name="view" defaultValue={view}>{Object.entries(VIEWS).filter(([k]) => !simple || k === "unresolved" || k === "sent" || k === view).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        {l?.org.settings.hods?.length ? <label className="field">Whose mail<select name="hod" defaultValue={params.hod ?? ""}><option value="">Everyone</option>{l.org.settings.hods.map((h) => <option key={h.name} value={h.name}>{h.name}</option>)}</select></label> : null}
        <Multi name="agent" label="Agents" any="Any agent" value={params.agent} options={[["none", "Unassigned"], ...(l?.agents ?? []).map((a) => [a.id, a.full_name || a.email] as [string, string])]} />
        <Multi name="group" label="Groups" any="Any group" value={params.group} options={[["none", "No group"], ...(l?.groups ?? []).map((g) => [g.id, g.name] as [string, string])]} />
        {DATE_FILTERS.filter(([k]) => !simple || k === "created").map(([k, , label, kind]) => <label key={k} className="field">{label}<select name={k} defaultValue={params[k] ?? ""}><option value="">Any time</option>
          {Object.entries(kind === "due" ? DUE : PAST).map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>)}
        {simple ? null : <Multi name="status" label="Status" any="Any (follows the view)" value={params.status} options={(l?.statuses ?? []).map((x) => [x, x === "pending" ? "On hold" : cap(x)] as [string, string])} />}
        <Multi name="priority" label="Priorities" any="Any" value={params.priority} options={(l?.priorities ?? []).map((x) => [x, cap(x)] as [string, string])} />
        <Multi name="type" label="Types" any="Any" value={params.type} options={[["none", "No type"], ...(l?.types ?? []).map((x) => [x.id, x.name] as [string, string])]} />
        <Multi name="channel" label="Sources" any="Any" value={params.channel} options={(l?.channels ?? []).map((x) => [x, cap(x)] as [string, string])} />
        <Multi name="tag" label="Tags" any="Any" value={params.tag} options={(tagList.data?.tags ?? []).map((x) => [x, x] as [string, string])} />
        {(l?.fields ?? []).map((f) => f.kind === "dropdown"
          ? <Multi key={f.id} name={`cf_${f.id}`} label={f.label} any="Any" value={params[`cf_${f.id}`]} options={f.options.map((o) => [o, o] as [string, string])} />
          : f.kind === "checkbox" ? <label key={f.id} className="field">{f.label}<select name={`cf_${f.id}`} defaultValue={params[`cf_${f.id}`] ?? ""}><option value="">Any</option><option value="true">Yes</option><option value="false">No</option></select></label>
          : <label key={f.id} className="field">{f.label}<input name={`cf_${f.id}`} type={f.kind === "number" ? "number" : f.kind === "date" ? "date" : "text"} defaultValue={params[`cf_${f.id}`] ?? ""} placeholder={f.kind === "text" ? "Contains…" : ""} /></label>)}
        <Multi name="company" label="Companies" any="Any" value={params.company} options={(companies.data?.rows ?? []).map((x) => [x.id, x.name] as [string, string])} />
        {params.contact ? <p className="small muted">Showing one contact&apos;s tickets. Reset to clear.</p> : null}
        <button className="btn primary" style={{ justifyContent: "center", position: "sticky", bottom: 0 }}>Apply</button>
      </form>
    </div>
  );
}

/** Freshdesk's "Customer responded 1 hour ago" / "Agent responded…" / "Created…" line. */
function lastActivity(t: Any) {
  const c = t.last_customer_msg_at, a = t.last_agent_msg_at;
  if (c && (!a || c > a) && c > t.created_at) return `Customer responded ${ago(c)}`;
  if (a) return `Agent responded ${ago(a)}`;
  return `Created ${ago(t.created_at)}`;
}

/** A dropdown of checkboxes: pick several values ("Include" in Freshdesk's filters). */
function Multi({ name, label, any, options, value }: { name: string; label: string; any: string; options: [string, string][]; value?: string }) {
  const chosen = new Set((value ?? "").split(",").filter(Boolean));
  const [n, setN] = useState(chosen.size);
  return (
    <div className="field"><span>{label}</span>
      <details className="multi">
        <summary>{n ? options.filter(([v]) => chosen.has(v)).map(([, t]) => t).join(", ") || `${n} selected` : any}</summary>
        <div className="multi-list" onChange={(e) => {
          const box = (e.currentTarget as HTMLElement).querySelectorAll<HTMLInputElement>("input:checked");
          chosen.clear(); box.forEach((b) => chosen.add(b.value)); setN(box.length);
        }}>
          {options.length ? options.map(([v, t]) => <label key={v} className="row" style={{ gap: 8 }}><input type="checkbox" name={name} value={v} defaultChecked={chosen.has(v)} />{t}</label>)
            : <span className="small muted">Nothing to choose yet</span>}
        </div>
      </details>
    </div>
  );
}
