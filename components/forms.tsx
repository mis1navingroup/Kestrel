"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { api, useApi, cap, fillCanned, toBase64, Icon, type Any } from "@/components/kit";
import { useUI } from "@/components/shell";
import { MAX_ATTACHMENT_MB } from "@/lib/tickets";

const formData = (e: React.FormEvent<HTMLFormElement>) => Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;

function Actions({ busy, label, onCancel, left }: { busy: boolean; label: string; onCancel: () => void; left?: React.ReactNode }) {
  return (
    <div className="actions" style={{ justifyContent: left ? "space-between" : "flex-end" }}>
      {left ?? null}
      <div className="row">
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
        <button className="btn primary" disabled={busy}>{busy ? "Saving…" : label}</button>
      </div>
    </div>
  );
}

export function NewTicketForm({ contactId }: { contactId?: string }) {
  const { lookups: l, act, closeAll } = useUI();
  const router = useRouter();
  const contacts = useApi<{ rows: Any[] }>("/api/contacts?page=0");
  const [q, setQ] = useState("");
  const search = useApi<{ rows: Any[] }>(q.trim().length >= 2 ? `/api/contacts?q=${encodeURIComponent(q)}` : null);
  const list = (q.trim().length >= 2 ? search.data?.rows : contacts.data?.rows) ?? [];
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = formData(e);
    setBusy(true);
    const t = await act(() => api("POST", "/api/tickets", { ...f, assignee_id: f.assignee_id || null, group_id: f.group_id || null, type_id: f.type_id || null, priority: f.priority || null }), "Ticket created");
    setBusy(false);
    if (t) { closeAll(); router.push(`/tickets/${t.id}`); }
  };
  return (
    <>
      <h2>New ticket</h2>
      <form className="stack" onSubmit={submit}>
        {contactId ? <input type="hidden" name="contact_id" value={contactId} /> : <>
          <label className="field">Find contact<input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type a name or email" /></label>
          <label className="field">Contact
            <select name="contact_id" required defaultValue="">
              <option value="" disabled>{list.length ? "Choose a contact…" : "No contacts match — create one first"}</option>
              {list.map((c) => <option key={c.id} value={c.id}>{c.full_name} — {c.email}</option>)}
            </select>
          </label>
        </>}
        <label className="field">Subject<input name="subject" required maxLength={250} /></label>
        <label className="field">What the customer needs<textarea name="body" rows={5} required /></label>
        <div className="grid3">
          <label className="field">Priority<select name="priority" defaultValue=""><option value="">Detect from text</option>{l?.priorities.map((p) => <option key={p} value={p}>{cap(p)}</option>)}</select></label>
          <label className="field">Status<select name="status" defaultValue="open">{l?.statuses.map((s) => <option key={s} value={s}>{cap(s)}</option>)}</select></label>
          <label className="field">Agent<select name="assignee_id" defaultValue=""><option value="">Unassigned</option>{l?.agents.filter((a) => a.is_active).map((a) => <option key={a.id} value={a.id}>{a.full_name || a.email}</option>)}</select></label>
        </div>
        <div className="grid3">
          <label className="field">Group<select name="group_id" defaultValue=""><option value="">None</option>{l?.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
          <label className="field">Type<select name="type_id" defaultValue=""><option value="">None</option>{l?.types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label className="field">Source<select name="channel" defaultValue="phone">{l?.channels.filter((c) => c !== "outbound_email").map((c) => <option key={c} value={c}>{cap(c)}</option>)}</select></label>
        </div>
        <Actions busy={busy} label="Create ticket" onCancel={closeAll} />
      </form>
    </>
  );
}

/** New > Email: writes to a customer first. The sent email becomes a ticket, closed until they answer. */
export function NewEmailForm({ to }: { to?: string }) {
  const { lookups: l, act, closeAll, toast } = useUI();
  const router = useRouter();
  const inbox = useApi<{ inbox: string | null }>("/api/sync");
  const canned = useApi<{ rows: Any[] }>("/api/canned");
  const arts = useApi<{ rows: Any[] }>("/api/articles?status=published");
  const [tos, setTos] = useState<string[]>(to ? [to] : []), [q, setQ] = useState("");
  const addTo = (v: string) => { setTos((a) => [...new Set([...a, ...v.toLowerCase().split(/[,;\s]+/).filter(Boolean)])]); setQ(""); };
  const people = useApi<{ rows: Any[] }>(q.trim().length >= 2 ? `/api/contacts?q=${encodeURIComponent(q.trim())}` : null);
  const first = useApi<{ rows: Any[] }>(tos[0] ? `/api/contacts?q=${encodeURIComponent(tos[0])}` : null); // whose name canned responses use
  const [cc, setCc] = useState(false), [bcc, setBcc] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const insert = (v: string) => { if (box.current) { box.current.value = box.current.value.trim() ? `${box.current.value}\n\n${v}` : v; box.current.focus(); } };
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = formData(e), all = [...tos, q.trim()].filter(Boolean).join(", ");
    setBusy(true);
    const t = await act(async () => api("POST", "/api/tickets/email", { ...f, to: all, attachment: file ? { name: file.name, type: file.type, data: await toBase64(file) } : undefined }), `Email sent to ${all}`);
    setBusy(false);
    if (t) { closeAll(); router.push(`/tickets/${t.id}`); }
  };
  return (
    <>
      <h2>New email</h2>
      {inbox.data && !inbox.data.inbox ? <p className="muted">No email inbox is connected yet. Connect one in Settings first.</p> : null}
      <form className="stack newmail" onSubmit={submit}>
        <div className="mailhead">
          <div><span className="muted">From</span><b>{inbox.data?.inbox ?? "your support inbox"}</b></div>
          <div><span className="muted">To</span><div className="row wrap grow" style={{ gap: 6 }}>
            {tos.map((x) => <span key={x} className="chip">{x}<button type="button" aria-label={`Remove ${x}`} onClick={() => setTos(tos.filter((y) => y !== x))}>×</button></span>)}
            <input type="text" inputMode="email" required={!tos.length} maxLength={2000} value={q} list="mail-people" autoComplete="off" aria-label="To" autoFocus={!to} style={{ minWidth: 180 }}
              placeholder={tos.length ? "Add another…" : "Name or email address"}
              onChange={(e) => {
                const v = e.target.value, how = (e.nativeEvent as InputEvent).inputType; // a pick from the suggestions isn't typing
                if (v.includes("@") && (/@\S*[,;\s]/.test(v) || !how || how === "insertReplacementText")) addTo(v); else setQ(v);
              }}
              onBlur={() => { if (/^\S+@\S+\.\S+$/.test(q.trim())) addTo(q); }}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (q.includes("@")) addTo(q); } else if (e.key === "Backspace" && !q) setTos(tos.slice(0, -1)); }} /></div>
            <datalist id="mail-people">{(people.data?.rows ?? []).filter((c) => c.email).map((c) => <option key={c.id} value={c.email}>{c.full_name}</option>)}</datalist>
            {cc ? null : <button type="button" className="linkish small" onClick={() => setCc(true)}>Cc</button>}
            {bcc ? null : <button type="button" className="linkish small" onClick={() => setBcc(true)}>Bcc</button>}</div>
          {cc ? <div><span className="muted">Cc</span><input name="cc" placeholder="Email addresses, separated by commas" aria-label="Cc" /></div> : null}
          {bcc ? <div><span className="muted">Bcc</span><input name="bcc" placeholder="Email addresses, separated by commas" aria-label="Bcc" /></div> : null}
          {tos.length > 1 ? <p className="small muted" style={{ margin: 0 }}>One email goes to all {tos.length} people, and they can see each other&apos;s addresses. Use Bcc to hide them.</p> : null}
        </div>
        <label className="field">Subject<input name="subject" required maxLength={250} /></label>
        <label className="field">Message<textarea ref={box} name="body" rows={7} required maxLength={20000} /></label>
        <div className="row wrap" style={{ gap: 6 }}>
          <label className="btn sm" title="Attach an image or file"><Icon name="upload" />Attach
            <input type="file" hidden onChange={(e) => { const f = e.target.files?.[0] ?? null; e.target.value = ""; if (f && f.size > MAX_ATTACHMENT_MB * 1024 * 1024) { toast(`Attachments can be up to ${MAX_ATTACHMENT_MB} MB`, true); return; } setFile(f); }} /></label>
          {file ? <span className="chip">{file.name}<button type="button" aria-label="Remove attachment" onClick={() => setFile(null)}>×</button></span> : null}
          {canned.data?.rows.length ? <select style={{ width: "auto", maxWidth: 200 }} value="" aria-label="Insert a canned response" onChange={(e) => {
            const r = canned.data!.rows.find((x) => x.id === e.target.value);
            if (r) insert(fillCanned(r.body, null, first.data?.rows.find((c) => c.email === (tos[0] ?? q.trim().toLowerCase())), l?.me));
          }}><option value="">Canned responses…</option>{canned.data.rows.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}</select> : null}
          {arts.data?.rows.length ? <select style={{ width: "auto", maxWidth: 200 }} value="" aria-label="Insert an article" onChange={(e) => {
            const a = arts.data!.rows.find((x) => x.id === e.target.value);
            if (a) insert(`${a.title}\n${a.body}`);
          }}><option value="">Insert an article…</option>{arts.data.rows.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}</select> : null}
        </div>
        <div className="grid2">
          <label className="field">Status<select name="status" defaultValue="closed"><option value="closed">Closed (opens when they reply)</option><option value="open">Open</option><option value="pending">On hold</option></select></label>
          <label className="field">Agent<select name="assignee_id" defaultValue=""><option value="">Automatic</option>{l?.agents.filter((a) => a.is_active).map((a) => <option key={a.id} value={a.id}>{a.full_name || a.email}</option>)}</select></label>
          <label className="field">Type<select name="type_id" defaultValue=""><option value="">Detect from text</option>{l?.types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label className="field">Priority<select name="priority" defaultValue="low">{l?.priorities.map((p) => <option key={p} value={p}>{cap(p)}</option>)}</select></label>
        </div>
        <div className="actions" style={{ justifyContent: "flex-end" }}><div className="row">
          <button type="button" className="btn" onClick={closeAll}>Cancel</button>
          <button className="btn primary" disabled={busy || !inbox.data?.inbox}>{busy ? "Sending…" : "Send"}</button>
        </div></div>
      </form>
    </>
  );
}

/** Create (no contact) or edit (with contact) form. */
export function ContactForm({ contact, onSaved }: { contact?: Any; onSaved?: () => void }) {
  const { act, closeAll } = useUI();
  const companies = useApi<{ rows: Any[] }>("/api/companies");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = formData(e);
    const body = { full_name: f.full_name, email: f.email, phone: f.phone, title: f.title, company_id: f.company_id || null, is_vip: f.is_vip === "on" };
    setBusy(true);
    const ok = await act(() => contact ? api("PATCH", `/api/contacts/${contact.id}`, body) : api("POST", "/api/contacts", body), contact ? "Contact saved" : "Contact created");
    setBusy(false);
    if (ok) { if (onSaved) onSaved(); else closeAll(); }
  };
  const remove = async () => {
    if (!confirm(`Delete ${contact.full_name}? Their tickets are kept without a contact. This can't be undone.`)) return;
    if (await act(() => api("DELETE", `/api/contacts/${contact.id}`), "Contact deleted")) closeAll();
  };
  return (
    <>
      {contact ? null : <h2>New contact</h2>}
      <form className="stack" onSubmit={submit} key={contact?.updated_at ?? "new"}>
        <label className="field">Full name<input name="full_name" required maxLength={200} defaultValue={contact?.full_name ?? ""} /></label>
        <div className="grid2">
          <label className="field">Email<input name="email" type="email" required defaultValue={contact?.email ?? ""} /></label>
          <label className="field">Phone<input name="phone" type="tel" defaultValue={contact?.phone ?? ""} /></label>
        </div>
        <div className="grid2">
          <label className="field">Job title<input name="title" defaultValue={contact?.title ?? ""} /></label>
          <label className="field">Company
            <select name="company_id" defaultValue={contact?.company_id ?? ""}>
              <option value="">None</option>
              {companies.data?.rows.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        </div>
        <label className="check"><input type="checkbox" name="is_vip" defaultChecked={!!contact?.is_vip} /> VIP contact</label>
        <Actions busy={busy} label={contact ? "Save" : "Create contact"} onCancel={closeAll}
          left={contact ? <button type="button" className="btn danger" onClick={remove}>Delete</button> : <span />} />
      </form>
    </>
  );
}

export function CompanyForm({ company, onSaved }: { company?: Any; onSaved?: () => void }) {
  const { act, closeAll } = useUI();
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = formData(e);
    setBusy(true);
    const ok = await act(() => company ? api("PATCH", `/api/companies/${company.id}`, f) : api("POST", "/api/companies", f), company ? "Company saved" : "Company created");
    setBusy(false);
    if (ok) { if (onSaved) onSaved(); else closeAll(); }
  };
  const remove = async () => {
    if (!confirm(`Delete ${company.name}? Its contacts are kept. This can't be undone.`)) return;
    if (await act(() => api("DELETE", `/api/companies/${company.id}`), "Company deleted")) closeAll();
  };
  return (
    <>
      {company ? null : <h2>New company</h2>}
      <form className="stack" onSubmit={submit} key={company?.updated_at ?? "new"}>
        <label className="field">Name<input name="name" required maxLength={200} defaultValue={company?.name ?? ""} /></label>
        <label className="field">Domain<input name="domain" placeholder="example.com" defaultValue={company?.domain ?? ""} /></label>
        <Actions busy={busy} label={company ? "Save" : "Create company"} onCancel={closeAll}
          left={company ? <button type="button" className="btn danger" onClick={remove}>Delete</button> : <span />} />
      </form>
    </>
  );
}

export function NewAgentForm() {
  const { act, closeAll } = useUI();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    const a = await act(() => api("POST", "/api/ai/agents", formData(e)), "AI agent created");
    setBusy(false);
    if (a) { closeAll(); router.push(`/ai/${a.id}/overview`); }
  };
  return (
    <>
      <h2>New AI agent</h2>
      <form className="stack" onSubmit={submit}>
        <label className="field">Name<input name="name" required maxLength={80} placeholder="e.g. Returns assistant" /></label>
        <Actions busy={busy} label="Create" onCancel={closeAll} />
      </form>
    </>
  );
}
