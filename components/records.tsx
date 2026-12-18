"use client";
// Side panels for a contact or a company, plus the change-history list used everywhere.
import Link from "next/link";
import { useApi, Icon, Avatar, Loading, ErrorBox, ago, fmtDate, cap, type Any } from "@/components/kit";
import { useUI, agentName, type Lookups } from "@/components/shell";
import { ContactForm, CompanyForm, NewTicketForm, NewEmailForm } from "@/components/forms";

export function ContactDrawer({ id }: { id: string }) {
  const { version, modal, drawer, changed } = useUI();
  const d = useApi<Any>(`/api/contacts/${id}?v=${version}`);
  if (d.error) return <ErrorBox error={d.error} retry={d.reload} />;
  if (!d.data) return <Loading />;
  const { contact: c, tickets, history } = d.data;
  return (
    <>
      <div className="row" style={{ marginBottom: 20 }}>
        <Avatar name={c.full_name} />
        <div><h2>{c.full_name}</h2><div className="muted small">Added {ago(c.created_at)}{c.companies ? <> · <button className="linkish" onClick={() => drawer(<CompanyDrawer id={c.companies.id} />)}>{c.companies.name}</button></> : null}</div></div>
      </div>
      <ContactForm contact={c} onSaved={() => { d.reload(); changed(); }} />
      <div className="row between" style={{ margin: "24px 0 8px" }}>
        <h3>Tickets ({tickets.length})</h3>
        <div className="row" style={{ gap: 6 }}>
          {c.email ? <button className="btn sm" onClick={() => modal(<NewEmailForm to={c.email} />)}><Icon name="mail" />Email</button> : null}
          <button className="btn sm" onClick={() => modal(<NewTicketForm contactId={c.id} />)}>New ticket</button>
        </div>
      </div>
      {tickets.length ? tickets.map((t: Any) => (
        <div key={t.id} className="row between" style={{ padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
          <Link href={`/tickets/${t.id}`}>#{t.ticket_number} {t.subject}</Link><span className="badge b-grey">{cap(t.status)}</span>
        </div>
      )) : <p className="muted">No tickets yet.</p>}
      <History rows={history} />
    </>
  );
}

export function CompanyDrawer({ id }: { id: string }) {
  const { version, drawer, changed } = useUI();
  const d = useApi<Any>(`/api/companies/${id}?v=${version}`);
  if (d.error) return <ErrorBox error={d.error} retry={d.reload} />;
  if (!d.data) return <Loading />;
  const { company, contacts, tickets, history } = d.data;
  return (
    <>
      <h2 style={{ marginBottom: 20 }}>{company.name}</h2>
      <CompanyForm company={company} onSaved={() => { d.reload(); changed(); }} />
      <h3 style={{ margin: "24px 0 8px" }}>Contacts ({contacts.length})</h3>
      {contacts.length ? contacts.map((c: Any) => (
        <div key={c.id} className="row" style={{ padding: "6px 0" }}>
          <Avatar name={c.full_name} small />
          <button className="linkish" onClick={() => drawer(<ContactDrawer id={c.id} />)}>{c.full_name}</button>
          <span className="muted small">{c.email}</span>
        </div>
      )) : <p className="muted">No contacts linked yet. Set the company on a contact to link it.</p>}
      <h3 style={{ margin: "24px 0 8px" }}>Open tickets ({tickets.length})</h3>
      {tickets.map((t: Any) => <div key={t.id} style={{ padding: "4px 0" }}><Link href={`/tickets/${t.id}`}>#{t.ticket_number} {t.subject}</Link></div>)}
      <History rows={history} />
    </>
  );
}

const ACTION: Record<string, string> = {
  create: "created", update: "changed", delete: "deleted", reply: "replied", note: "added a note", import: "imported",
  export: "exported", knowledge_add: "added knowledge", knowledge_remove: "removed knowledge",
};

/** Field-level change history from the audit log. */
export function History({ rows, title = "History" }: { rows: Any[]; title?: string }) {
  const { lookups } = useUI();
  if (!rows?.length) return null;
  return (
    <>
      <h3 style={{ margin: "24px 0 8px" }}>{title}</h3>
      <div className="timeline">{rows.map((r) => <HistoryRow key={r.id} r={r} lookups={lookups} />)}</div>
    </>
  );
}

export function HistoryRow({ r, lookups }: { r: Any; lookups: Lookups | undefined }) {
  const who = agentName(lookups, r.actor_id) ?? "System";
  const fields = r.after && typeof r.after === "object" ? Object.keys(r.after) : r.before && typeof r.before === "object" ? Object.keys(r.before) : [];
  const show = (v: unknown, k: string) => {
    if (v === null || v === undefined || v === "") return "—";
    if (k === "assignee_id" || k === "actor_id") return agentName(lookups, String(v)) ?? String(v);
    if (k === "group_id") return lookups?.groups.find((g) => g.id === v)?.name ?? String(v);
    if (k === "type_id") return lookups?.types.find((t) => t.id === v)?.name ?? String(v);
    return typeof v === "object" ? JSON.stringify(v) : String(v);
  };
  return (
    <div>
      <b>{who}</b> {ACTION[r.action] ?? r.action} <span className="muted">· {fmtDate(r.created_at)}</span>
      {r.action === "update" && fields.length ? (
        <div className="diff">{fields.map((k) => <div key={k}>{k}: {show(r.before?.[k], k)} → {show(r.after?.[k], k)}</div>)}</div>
      ) : null}
    </div>
  );
}
