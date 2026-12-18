"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api, useApi, Icon, Avatar, Loading, ErrorBox, Empty, fmtDate, cap, type Any } from "@/components/kit";
import { useUI, useTitle, agentName } from "@/components/shell";
import { ContactDrawer, CompanyDrawer, HistoryRow } from "@/components/records";
import { slaLabel, isUnresolved } from "@/lib/tickets";

export default function TicketPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { lookups: l, version, act, drawer, toast } = useUI();
  const d = useApi<Any>(`/api/tickets/${id}?v=${version}`);
  const arts = useApi<{ rows: Any[] }>("/api/articles?status=published");
  const [mode, setMode] = useState<"reply" | "note" | "forward">("reply");
  const [after, setAfter] = useState<string>(""); // keep status by default, as in Freshdesk
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"conv" | "activity">("conv");
  // Right-hand icon strip (as in Freshdesk): which panel the sidebar shows.
  const [pane, setPane] = useState<"props" | "contact" | "orders">("props");
  const box = useRef<HTMLTextAreaElement>(null);
  const fwdTo = useRef<HTMLInputElement>(null);
  const [cc, setCc] = useState<string | null>(null), [bcc, setBcc] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const canned = useApi<{ rows: { id: string; title: string; body: string; is_default: boolean }[] }>("/api/canned");
  const inbox = useApi<{ inbox: string | null }>("/api/sync");
  const composer = useRef<HTMLDivElement>(null);
  // The list this ticket was opened from (saved by the tickets page), shown on the left with previous/next.
  const [listQs, setListQs] = useState<string | null>(null);
  const [showList, setShowList] = useState(true);
  // Freshdesk pre-fills Reply with the standard reply; Kestrel does the same with the default canned response.
  const prefilled = useRef(false);
  useEffect(() => {
    const def = canned.data?.rows.find((r) => r.is_default), tk = d.data?.ticket;
    if (prefilled.current || !def || !tk || !box.current || box.current.value) return;
    prefilled.current = true;
    box.current.value = fillCanned(def.body, tk, d.data.contact, null);
  }, [canned.data, d.data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setListQs(sessionStorage.getItem("kestrel.list") ?? "?view=unresolved"); }, []);
  const list = useApi<{ rows: Any[]; total: number }>(listQs === null ? null : `/api/tickets${listQs}${listQs ? "&" : "?"}v=${version}`);
  const t = d.data?.ticket;
  useTitle(<span className="t">{t ? `Ticket #${t.ticket_number}` : "Ticket"}</span>, [t?.ticket_number]);

  if (d.error) return d.error.includes("not found") || d.error.includes("Not found")
    ? <div className="card"><Empty icon="tickets" title="That ticket doesn't exist"><p>It may have been deleted.</p><Link className="btn" href="/tickets">Back to tickets</Link></Empty></div>
    : <ErrorBox error={d.error} retry={d.reload} />;
  if (!t || !l) return <Loading rows={5} />;

  const c = d.data.contact;
  const sla = slaLabel(t);
  const simple = !!l.org.settings.simple_desk;
  const set = (patch: Record<string, unknown>) => act(() => api("PATCH", `/api/tickets/${id}`, patch), "Ticket updated");
  const send = async () => {
    const body = box.current?.value.trim();
    if (!body) { box.current?.focus(); return; }
    setBusy(true);
    const to = fwdTo.current?.value.trim();
    if (mode === "forward" && !to) { setBusy(false); fwdTo.current?.focus(); return; }
    const attachment = file && mode !== "note" ? { name: file.name, type: file.type, data: await toBase64(file) } : undefined;
    const ok = await act(() => api("POST", `/api/tickets/${id}/messages`, { kind: mode, body, to: mode === "forward" ? to : undefined, cc: cc ?? undefined, bcc: bcc ?? undefined, attachment, status_after: mode === "forward" || after === "close_thread" ? null : after || null, close_thread: mode === "reply" && after === "close_thread" }),
      mode === "note" ? "Note added" : mode === "forward" ? `Forwarded to ${to}` : `Reply emailed to ${c?.email ?? "the customer"}`);
    setBusy(false);
    if (ok && box.current) { box.current.value = ""; setFile(null); setCc(null); setBcc(null); }
  };
  const openComposer = (m: "reply" | "note" | "forward") => {
    setMode(m); setAfter("");
    composer.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    setTimeout(() => (m === "forward" ? fwdTo.current : box.current)?.focus(), 300);
  };
  const remove = async () => {
    if (!confirm(`Delete ticket #${t.ticket_number} and its whole conversation? This can't be undone.`)) return;
    if (await act(() => api("DELETE", `/api/tickets/${id}`), "Ticket deleted")) router.push("/tickets");
  };

  // Ticket events (status, assignment, replies) and audit rows, merged into one timeline.
  const timeline = [
    ...d.data.events.map((e: Any) => ({ id: `e${e.id}`, at: e.created_at, node: <EventRow e={e} /> })),
    ...d.data.audit.filter((a: Any) => a.action !== "update").map((a: Any) => ({ id: `a${a.id}`, at: a.created_at, node: <HistoryRow r={a} lookups={l} /> })),
  ].sort((a, b) => b.at.localeCompare(a.at));

  function EventRow({ e }: { e: Any }) {
    const who = agentName(l, e.actor_profile_id) ?? (e.event_type === "created" || e.event_type === "reopen" ? "Customer" : "System");
    const show = (field: string, v: unknown) => field === "assignee_id" ? agentName(l, v as string) ?? "Unassigned"
      : field === "group_id" ? l!.groups.find((g) => g.id === v)?.name ?? "None"
      : field === "type_id" ? l!.types.find((x) => x.id === v)?.name ?? "None"
      : field === "custom" ? Object.entries((v ?? {}) as Record<string, unknown>).map(([k, x]) => `${l!.fields.find((f) => f.id === k)?.label ?? "field"}: ${x}`).join(", ") || "—"
      : String(v ?? "—");
    const what = e.event_type === "created" ? `created the ticket via ${e.detail?.via ?? "email"}`
      : e.event_type === "reply" ? `replied${e.detail?.to ? ` to ${e.detail.to}` : ""}`
      : e.event_type === "note" ? "added a private note"
      : e.event_type === "forward" ? `forwarded the ticket to ${e.detail?.to}`
      : e.event_type === "reopen" ? "replied, which reopened the ticket"
      : e.detail?.field ? `changed ${e.detail.field.replace(/_id$/, "")}: ${show(e.detail.field, e.detail.from)} → ${show(e.detail.field, e.detail.to)}`
      : e.event_type.replace(/_/g, " ");
    return <div><b>{who}</b> {what} <span className="muted">· {fmtDate(e.created_at)}</span></div>;
  }

  return (
    <div className={`tdetail${showList ? " withlist" : ""}`}>
      {showList ? <TicketList rows={list.data?.rows} current={id} onHide={() => setShowList(false)} /> : null}
      <section>
        <div className="card ttoolbar">
          {!showList ? <button className="icon-btn" title="Show ticket list" aria-label="Show ticket list" onClick={() => setShowList(true)}><Icon name="tickets" /></button> : null}
          <button className={`btn sm star-btn${t.starred ? " on" : ""}`} aria-pressed={!!t.starred} title={t.starred ? "Unstar" : "Star"} onClick={() => set({ starred: !t.starred })}>{t.starred ? "★" : "☆"}</button>
          <button className="btn sm" onClick={() => openComposer("reply")}><Icon name="respond" />Reply</button>
          <button className="btn sm" onClick={() => openComposer("note")}><Icon name="file" />Note</button>
          <button className="btn sm" onClick={() => openComposer("forward")}><Icon name="right" />Forward</button>
          {t.status !== "closed" ? <button className="btn sm" onClick={() => set({ status: "closed" })}><Icon name="check" />Close</button> : null}
          {simple && c?.email ? <button className="btn sm" onClick={async () => {
            if (!confirm(`Block ${c.email}?\n\nTheir tickets leave the list and their emails never make tickets again. An admin can unblock them in Settings.`)) return;
            if (await act(() => api("POST", "/api/tickets/bulk", { ids: [id], action: "block" }), `Blocked ${c.email}`)) router.push("/tickets");
          }}><Icon name="x" />Block</button> : null}
          <details className="more"><summary className="btn sm" aria-label="More actions">⋮</summary>
            <div className="card more-menu">
              <button className="linkish" onClick={() => window.print()}>Print</button>
              {l.me.role === "admin" ? <button className="linkish" style={{ color: "var(--p-urgent)" }} onClick={remove}>Delete ticket</button> : null}
            </div></details>
          <span className="grow" />
          <PrevNext rows={list.data?.rows} current={id} />
        </div>
        <div className="card" style={{ overflow: "hidden" }}>
          <div className="pad" style={{ borderBottom: "1px solid var(--border)" }}>
            <div className="row wrap between">
              <div className="row"><button className="icon-btn" onClick={() => router.back()} aria-label="Back"><Icon name="left" /></button>
                <h1 style={{ fontSize: 20 }}>{t.subject || "(no subject)"}</h1></div>
              <div className={`badge ${sla.overdue ? "b-over" : isUnresolved(t.status) ? "b-due" : "b-grey"}`}>{sla.text}</div>
            </div>
            <div className="small muted" style={{ margin: "6px 0 0 44px" }}>
              #{t.ticket_number} · via {cap(t.channel)} · created {fmtDate(t.created_at)}{t.gmail_thread_id ? " · linked to a Gmail thread" : ""}{t.thread_closed_at ? " · thread closed, new emails are only stored here" : ""}{t.external_ref ? ` · Freshdesk #${t.external_ref}` : ""}{t.order_numbers?.length ? ` · Order ${t.order_numbers.join(", ")}` : ""}
            </div>
            <div className="tabs" role="tablist" style={{ margin: "12px 0 -17px 30px", border: 0 }}>
              <button className={`tab ${tab === "conv" ? "on" : ""}`} role="tab" onClick={() => setTab("conv")}>Conversation ({d.data.messages.length})</button>
              <button className={`tab ${tab === "activity" ? "on" : ""}`} role="tab" onClick={() => setTab("activity")}>Activity ({timeline.length})</button>
            </div>
          </div>
          {tab === "conv" ? <div className="thread">{d.data.messages.map((m: Any) => <Bubble key={m.id} m={m} who={m.direction === "inbound" ? c?.full_name || m.from_email || "Customer" : agentName(l, m.author_profile_id) ?? "Support team"} />)}</div>
          : <div className="pad"><div className="timeline">{timeline.map((x) => <div key={x.id} style={{ padding: 0 }}>{x.node}</div>)}</div></div>}
        </div>
        <div className="card" style={{ marginTop: 12 }} ref={composer}>
          <div className="tabs" role="tablist">
            <button className={`tab ${mode === "reply" ? "on" : ""}`} onClick={() => { setMode("reply"); setAfter(""); }} role="tab">Reply</button>
            <button className={`tab ${mode === "note" ? "on" : ""}`} onClick={() => { setMode("note"); setAfter(""); }} role="tab">Private note</button>
            <button className={`tab ${mode === "forward" ? "on" : ""}`} onClick={() => { setMode("forward"); setAfter(""); }} role="tab">Forward</button>
          </div>
          <div className="pad">
            {mode !== "note" ? <div className="mailhead">
              <div><span className="muted">From</span><b>{inbox.data?.inbox ?? "your support inbox"}</b></div>
              <div><span className="muted">To</span>{mode === "forward" ? <input ref={fwdTo} type="email" placeholder="Forward to (email address)" aria-label="Forward to" />
                : <b>{c?.email ?? "no email address"}</b>}
                <span className="grow" />
                {cc === null ? <button className="linkish small" onClick={() => setCc("")}>Cc</button> : null}
                {bcc === null ? <button className="linkish small" onClick={() => setBcc("")}>Bcc</button> : null}</div>
              {cc !== null ? <div><span className="muted">Cc</span><input value={cc} onChange={(e) => setCc(e.target.value)} placeholder="Email addresses, separated by commas" aria-label="Cc" /></div> : null}
              {bcc !== null ? <div><span className="muted">Bcc</span><input value={bcc} onChange={(e) => setBcc(e.target.value)} placeholder="Email addresses, separated by commas" aria-label="Bcc" /></div> : null}
            </div> : null}
            <textarea ref={box} rows={5} aria-label="Message"
              placeholder={mode === "forward" ? "Add a message; the conversation is included below it. The customer is not copied." : mode === "note" ? "Only your team sees notes" : c?.email ? `Your reply is emailed to ${c.email}` : "This ticket has no contact email, so replies can't be sent"} />
            <div className="row between wrap" style={{ marginTop: 10 }}>
              <div className="row wrap" style={{ gap: 6 }}>
              {mode !== "note" ? <label className="btn sm" title="Attach an image or file (up to 10 MB)"><Icon name="upload" />Attach
                <input type="file" hidden onChange={(e) => { const f = e.target.files?.[0] ?? null; if (f && f.size > 10 * 1024 * 1024) { toast("Attachments can be up to 10 MB", true); return; } setFile(f); e.target.value = ""; }} /></label> : null}
              {file ? <span className="chip">{file.name}<button type="button" aria-label="Remove attachment" onClick={() => setFile(null)}>×</button></span> : null}
              {canned.data?.rows.length ? <select style={{ width: "auto", maxWidth: 220 }} value="" aria-label="Insert a canned response" onChange={(e) => {
                const r = canned.data!.rows.find((x) => x.id === e.target.value);
                if (r && box.current) { const v = fillCanned(r.body, t, c, l.me); box.current.value = box.current.value.trim() ? `${box.current.value}\n\n${v}` : v; box.current.focus(); }
              }}><option value="">Canned responses…</option>{canned.data.rows.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}</select> : null}
              {arts.data?.rows.length ? (
                <select style={{ width: "auto", maxWidth: 260 }} value="" onChange={(e) => {
                  const a = arts.data!.rows.find((x) => x.id === e.target.value);
                  if (a && box.current) box.current.value += `${box.current.value ? "\n\n" : ""}${a.title}\n${a.body}`;
                }}>
                  <option value="">Insert an article…</option>{arts.data.rows.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
                </select>
              ) : null}
              </div>
              <div className="row">
                <label className="row small muted">then
                  <select style={{ width: "auto" }} value={after} onChange={(e) => setAfter(e.target.value)}>
                    <option value="">{simple && mode === "reply" ? "resolve" : "keep status"}</option>{simple && mode === "reply" ? <option value="close_thread">resolve and close thread</option> : null}{l.statuses.map((s) => <option key={s} value={s}>set {s === "pending" ? "on hold" : s}</option>)}</select></label>
                <button className="btn primary" disabled={busy || (mode === "reply" && !c?.email)} onClick={send}>{busy ? "Sending…" : mode === "note" ? "Add note" : mode === "forward" ? "Forward" : "Send"}</button>
              </div>
            </div>
          </div>
        </div>
      </section>
      <div className="sidecol">
      <aside className="card props">
        {pane === "props" ? <>
        <div><div style={{ fontSize: 20, fontWeight: 600 }}>{cap(t.status)}</div>
          <div className="small muted">since {fmtDate(statusSince(t, d.data.events))}</div></div>
        <h3>Properties</h3>
        <Tags tags={t.tags ?? []} onChange={(tags) => set({ tags })} />
        <label className="field">Status<select value={t.status} onChange={(e) => set({ status: e.target.value })}>{l.statuses.map((s) => <option key={s} value={s}>{cap(s)}</option>)}</select></label>
        <label className="field"><span><span className="pdot" style={{ background: `var(--p-${t.priority})` }} />Priority</span><select value={t.priority} onChange={(e) => set({ priority: e.target.value })}>{l.priorities.map((p) => <option key={p} value={p}>{cap(p)}</option>)}</select></label>
        <label className="field">Agent<select value={t.assignee_id ?? ""} onChange={(e) => set({ assignee_id: e.target.value || null })}>
          <option value="">— Unassigned</option>{l.agents.map((a) => <option key={a.id} value={a.id} disabled={!a.is_active}>{a.full_name || a.email}</option>)}</select></label>
        <label className="field">Group<select value={t.group_id ?? ""} onChange={(e) => set({ group_id: e.target.value || null })}>
          <option value="">None</option>{l.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
        <label className="field"><span>Type <span style={{ color: "var(--p-urgent)" }}>*</span></span><select value={t.type_id ?? ""} onChange={(e) => set({ type_id: e.target.value || null })}>
          <option value="" disabled>--</option>{l.types.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        {l.fields.map((f) => <CustomField key={f.id + String(t.custom?.[f.id] ?? "")} f={f} value={t.custom?.[f.id]} onSave={(v) => set({ custom: { [f.id]: v } })} />)}
        <div className="small muted">
          First response due {fmtDate(t.first_response_due_at)}<br />Resolution due {fmtDate(t.resolution_due_at)}
          {t.first_responded_at ? <><br />First responded {fmtDate(t.first_responded_at)}</> : null}
        </div>
        </> : null}
        {pane === "contact" ? (c ? <>
          <h3>Contact info</h3>
          <div className="row"><Avatar name={c.full_name} />
            <div className="grow">
              <button className="linkish" onClick={() => drawer(<ContactDrawer id={c.id} />)}>{c.full_name}</button>{c.is_vip ? <span className="badge b-due" style={{ marginLeft: 6 }}>VIP</span> : null}
              <div className="small muted">{c.title}{c.title && c.companies ? " at " : ""}
                {c.companies ? <button className="linkish small" onClick={() => drawer(<CompanyDrawer id={c.companies.id} />)}>{c.companies.name}</button> : null}</div>
            </div></div>
          {c.email ? <div className="small row" style={{ gap: 6 }}><Icon name="mail" size={14} /> <span className="grow" style={{ overflowWrap: "anywhere" }}>{c.email}</span>
            <button className="icon-btn" title="Copy email" aria-label="Copy email" onClick={() => navigator.clipboard.writeText(c.email).then(() => toast("Email copied"))}><Icon name="copy" size={14} /></button></div> : null}
          <button className="linkish small" style={{ textAlign: "left" }} onClick={() => drawer(<ContactDrawer id={c.id} />)}>View more info</button>
          {c.phone ? <div className="small"><Icon name="phone" size={14} style={{ verticalAlign: -2 }} /> {c.phone}</div> : null}
          <h3 style={{ marginTop: 6 }}>Recent timeline</h3>
          {d.data.others.length ? <div className="rtl">
            {d.data.others.slice(0, 5).map((o: Any) => <Link key={o.id} href={`/tickets/${o.id}`} className="rtl-item">
              <b>{o.subject}</b><span className="small muted">#{o.ticket_number} · {fmtDate(o.created_at)}</span><span className="small">Status: {cap(o.status)}</span>
            </Link>)}
            <Link className="small" href={`/tickets?view=all&contact=${c.id}`}>View all activity</Link>
          </div> : <div className="small muted">No other tickets from this contact.</div>}
        </> : <div className="muted small">This ticket has no contact (it may have been deleted).</div>) : null}
        {pane === "orders" ? <Orders id={id} /> : null}
        {l.me.role === "admin" ? <button className="btn danger" style={{ marginTop: 8, justifyContent: "center" }} onClick={remove}><Icon name="trash" />Delete ticket</button> : null}
      </aside>
      <nav className="rail" aria-label="Sidebar panels">
        {([["props", "filter", "Properties"], ["contact", "user", "Contact info & timeline"], ["orders", "layers", "Shopify orders"]] as const).map(([k, icon, label]) =>
          <button key={k} className={`icon-btn${pane === k ? " on" : ""}`} title={label} aria-label={label} aria-pressed={pane === k} onClick={() => setPane(k)}><Icon name={icon} /></button>)}
      </nav>
      </div>
    </div>
  );
}

/** The customer's Shopify orders, live from the store (the ones quoted in the emails first). */
function Orders({ id }: { id: string }) {
  const o = useApi<{ connected: boolean; orders: Any[] }>(`/api/tickets/${id}/orders`);
  const money = (m: Any) => m ? `${m.shopMoney.currencyCode === "INR" ? "₹" : m.shopMoney.currencyCode + " "}${Number(m.shopMoney.amount).toLocaleString()}` : "";
  if (o.loading) return <div className="small muted">Loading Shopify orders…</div>;
  if (o.error) return <div className="small muted">Shopify: {o.error}</div>;
  if (!o.data?.connected) return <div className="small muted">Connect Shopify in <Link href="/settings">Settings</Link> to see this customer&apos;s orders here.</div>;
  if (!o.data.orders.length) return <div className="small muted">No Shopify orders found for this customer.</div>;
  return <div className="stack" style={{ gap: 8 }}>
    <h3>Shopify orders</h3>
    {o.data.orders.map((x) => <div key={x.id} className="small" style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 8, background: x.mentioned ? "var(--accent-soft, #e8f3ee)" : undefined }}>
      <div className="row between"><a href={x.adminUrl} target="_blank" rel="noreferrer"><b>{x.name}</b></a><span>{money(x.totalPriceSet)}</span></div>
      <div className="muted">{fmtDate(x.createdAt)}{x.cancelledAt ? " · Cancelled" : ""} · {cap(String(x.displayFinancialStatus ?? "").toLowerCase().replace(/_/g, " "))} · {cap(String(x.displayFulfillmentStatus ?? "").toLowerCase().replace(/_/g, " "))}</div>
      {x.lineItems.nodes.map((li: Any, i: number) => <div key={i}>{li.quantity} × {li.title}{li.variantTitle ? ` (${li.variantTitle})` : ""}</div>)}
      {x.fulfillments.map((f: Any, i: number) => <div key={i} className="muted">{cap(String(f.displayStatus ?? "").toLowerCase().replace(/_/g, " "))}{f.trackingInfo.map((t: Any, j: number) => <span key={j}> · {t.url ? <a href={t.url} target="_blank" rel="noreferrer">{t.company ?? "Track"} {t.number}</a> : `${t.company ?? ""} ${t.number ?? ""}`}</span>)}</div>)}
      {x.returns.nodes.map((r: Any, i: number) => <div key={i}>Return {r.name}: {cap(String(r.status).toLowerCase().replace(/_/g, " "))}</div>)}
      {x.refunds.map((r: Any, i: number) => <div key={i}>Refunded {money(r.totalRefundedSet)} on {fmtDate(r.createdAt)}</div>)}
      {x.shippingAddress ? <div className="muted">Ship to {[x.shippingAddress.city, x.shippingAddress.province, x.shippingAddress.zip].filter(Boolean).join(", ")}</div> : null}
    </div>)}
  </div>;
}

/** One message in the thread: customer on the left, support replies on the right, private notes in yellow. */
function Bubble({ m, who }: { m: Any; who: string }) {
  const [open, setOpen] = useState(false);
  const kind = m.is_internal_note ? "note" : m.direction === "inbound" ? "in" : "out";
  const text: string = m.body_text ?? "";
  const long = text.length > 900;
  return (
    <div className={`bubble ${kind}`}>
      <div className="meta">
        <span className={`tag ${kind === "note" ? "warn" : kind}`}>{kind === "note" ? "Private note" : kind === "in" ? "Customer" : "Support"}</span>
        <b>{who}</b>
        <span>{fmtDate(m.sent_at || m.created_at)}</span>
        {m.recovered ? <span className="tag warn" title="This email went to Freshdesk directly, so it was rebuilt from the quote in the team's reply">recovered from reply</span> : null}
      </div>
      {m.cc ? <div className="small muted">Cc: {m.cc}</div> : null}
      <div className="body">{long && !open ? text.slice(0, 700).trimEnd() + "…" : text}</div>
      {m.attachments?.length ? <div className="files">{m.attachments.map((a: Any, i: number) => {
        const href = `/api/messages/${m.id}/files/${i}`;
        return /^image\//.test(a.type ?? "")
          ? <a key={i} href={href} target="_blank" rel="noreferrer" className="file img" title={a.name}><img src={href} alt={a.name} loading="lazy" /><span>{a.name}</span></a>
          : <a key={i} href={href} target="_blank" rel="noreferrer" className="file" title={a.name}>📎 {a.name}{a.size ? <span className="muted"> · {Math.max(1, Math.round(a.size / 1024))} KB</span> : null}</a>;
      })}</div> : null}
      {long ? <button className="more" onClick={() => setOpen(!open)}>{open ? "Show less" : "Show full message"}</button> : null}
    </div>
  );
}

/** When the ticket entered its current status: the last status change, else when it was created. */
function statusSince(t: Any, events: Any[]) {
  const last = [...events].reverse().find((e) => e.event_type === "status_change" || e.event_type === "reopen");
  return last?.created_at ?? t.resolved_at ?? t.created_at;
}

/** Tag chips with suggestions from tags already used in the organization. */
function Tags({ tags, onChange }: { tags: string[]; onChange: (t: string[]) => void }) {
  const all = useApi<{ tags: string[] }>("/api/tickets/tags");
  const [v, setV] = useState("");
  const add = () => { const x = v.trim(); setV(""); if (x && !tags.includes(x)) onChange([...tags, x]); };
  return (
    <label className="field">Tags
      <div className="tagbox">
        {tags.map((x) => <span key={x} className="chip">{x}<button type="button" aria-label={`Remove ${x}`} onClick={(e) => { e.preventDefault(); onChange(tags.filter((y) => y !== x)); }}>×</button></span>)}
        <input list="tag-suggestions" value={v} placeholder={tags.length ? "" : "Search tags to add"} onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(); } }} onBlur={add} />
        <datalist id="tag-suggestions">{(all.data?.tags ?? []).filter((x) => !tags.includes(x)).slice(0, 50).map((x) => <option key={x} value={x} />)}</datalist>
      </div>
    </label>
  );
}

/** The list the ticket was opened from, as in Freshdesk's ticket view. */
function TicketList({ rows, current, onHide }: { rows?: Any[]; current: string; onHide: () => void }) {
  const back = typeof window === "undefined" ? "/tickets" : sessionStorage.getItem("kestrel.listUrl") ?? "/tickets";
  return (
    <aside className="card tlist" aria-label="Tickets">
      <div className="row between pad" style={{ padding: "10px 12px", borderBottom: "1px solid var(--border)" }}>
        <Link href={back} className="small">All tickets in this view</Link>
        <button className="icon-btn" title="Hide ticket list" aria-label="Hide ticket list" onClick={onHide}><Icon name="left" /></button>
      </div>
      {!rows ? <div className="pad small muted">Loading…</div> : rows.map((r) => {
        const due = slaLabel(r);
        return <Link key={r.id} href={`/tickets/${r.id}`} className={`tlist-item${r.id === current ? " on" : ""}`}>
          <span className="small muted row between"><span>{r.contacts?.full_name || "No contact"}</span><span className={due.overdue ? "overdue" : ""}>{r.starred ? "★ " : ""}#{r.ticket_number}</span></span>
          <b>{r.subject || "(no subject)"}</b>
          <span className="small muted">{r.status === "pending" ? "On hold" : cap(r.status)} · {due.text}</span>
        </Link>;
      })}
    </aside>
  );
}

function PrevNext({ rows, current }: { rows?: Any[]; current: string }) {
  const i = rows?.findIndex((r) => r.id === current) ?? -1;
  const prev = i > 0 ? rows![i - 1] : null, next = i >= 0 && i < rows!.length - 1 ? rows![i + 1] : null;
  return <span className="row" style={{ gap: 4 }}>
    {prev ? <Link className="icon-btn bordered" href={`/tickets/${prev.id}`} aria-label="Previous ticket" title={`#${prev.ticket_number}`}><Icon name="left" /></Link> : <button className="icon-btn bordered" disabled aria-label="Previous ticket"><Icon name="left" /></button>}
    {next ? <Link className="icon-btn bordered" href={`/tickets/${next.id}`} aria-label="Next ticket" title={`#${next.ticket_number}`}><Icon name="right" /></Link> : <button className="icon-btn bordered" disabled aria-label="Next ticket"><Icon name="right" /></button>}
  </span>;
}

/** Fills a canned response's placeholders: {{contact.name}}, {{contact.first_name}}, {{contact.email}}, {{ticket.id}}, {{ticket.subject}}, {{agent.name}}. */
function fillCanned(body: string, t: Any, c: Any, me: Any) {
  const name: string = c?.full_name ?? "";
  const v: Record<string, string> = {
    "contact.name": name, "contact.first_name": name.split(/\s+/)[0] || "there", "contact.email": c?.email ?? "",
    "ticket.id": String(t?.ticket_number ?? ""), "ticket.subject": t?.subject ?? "", "agent.name": me?.full_name ?? "",
  };
  return body.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, k) => v[k] ?? m);
}

const toBase64 = (f: File) => new Promise<string>((ok, fail) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(",")[1] ?? "");
  r.onerror = () => fail(r.error);
  r.readAsDataURL(f);
});

/** One organization-defined field on the ticket; saves when it changes. */
function CustomField({ f, value, onSave }: { f: { id: string; label: string; kind: string; options: string[] }; value: unknown; onSave: (v: unknown) => void }) {
  if (f.kind === "checkbox") return <label className="row small" style={{ gap: 8 }}><input type="checkbox" defaultChecked={value === true} onChange={(e) => onSave(e.target.checked)} />{f.label}</label>;
  if (f.kind === "dropdown") return <label className="field">{f.label}<select defaultValue={String(value ?? "")} onChange={(e) => onSave(e.target.value || null)}><option value="">--</option>{f.options.map((o) => <option key={o} value={o}>{o}</option>)}</select></label>;
  const save = (v: string) => { if (v !== String(value ?? "")) onSave(v || null); };
  return <label className="field">{f.label}<input type={f.kind === "number" ? "number" : f.kind === "date" ? "date" : "text"} defaultValue={String(value ?? "")} maxLength={500}
    onBlur={(e) => save(e.target.value.trim())} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} /></label>;
}
