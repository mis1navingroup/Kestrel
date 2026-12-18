import { fieldValue, type TicketField } from "@/lib/custom-fields";
import { route, readJson, uuid, oneOf, text, audit, diff, must, HttpError } from "@/lib/api";
import { TICKET_COLUMNS } from "@/lib/ticket-query";
import { notify, slaPolicy } from "@/lib/ticket-service";
import { PRIORITIES, STATUSES, dueDates, statusPatch } from "@/lib/tickets";

type P = { id: string };

// GET /api/tickets/:id — ticket, contact + company, conversation, full history
export const GET = route<P>(async (_req, { db }, { id }) => {
  uuid(id, "Ticket", { required: true });
  const ticket = must(await db.from("tickets").select(TICKET_COLUMNS + ", contact_id, created_by, reopened_at, closed_at, thread_closed_at").eq("id", id).single(), "Ticket not found") as Record<string, unknown> & { contact_id: string | null };
  const [messages, events, auditRows, contact, others] = await Promise.all([
    db.from("messages").select("id, direction, is_internal_note, author_profile_id, from_email, to_email, body_text, sent_at, created_at, gmail_message_id, recovered, cc, attachments")
      .eq("ticket_id", id).order("created_at"),
    db.from("ticket_events").select("id, event_type, actor_profile_id, detail, created_at").eq("ticket_id", id).order("created_at"),
    db.from("audit_log").select("id, action, actor_id, before, after, created_at").eq("entity", "ticket").eq("entity_id", id).order("created_at"),
    ticket.contact_id
      ? db.from("contacts").select("id, full_name, email, phone, title, is_vip, company_id, companies(id, name)").eq("id", ticket.contact_id).single()
      : Promise.resolve({ data: null, error: null }),
    ticket.contact_id
      ? db.from("tickets").select("id, ticket_number, subject, status, created_at").eq("contact_id", ticket.contact_id).neq("id", id).order("created_at", { ascending: false }).limit(10)
      : Promise.resolve({ data: [], error: null }),
  ]);
  return { ticket, contact: contact.data, messages: must(messages), events: must(events), audit: must(auditRows), others: others.data ?? [] };
});

// PATCH /api/tickets/:id {status?, priority?, assignee_id?, group_id?, type_id?, subject?, tags?, starred?, custom?: {fieldId: value}}
export const PATCH = route<P>(async (req, ctx, { id }) => {
  uuid(id, "Ticket", { required: true });
  const b = await readJson(req);
  const before = must(await ctx.db.from("tickets").select("*").eq("id", id).single(), "Ticket not found") as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  if ("subject" in b) patch.subject = text(b.subject, "Subject", { required: true, max: 250 });
  if ("assignee_id" in b) patch.assignee_id = uuid(b.assignee_id, "Agent");
  if ("group_id" in b) patch.group_id = uuid(b.group_id, "Group");
  if ("type_id" in b) patch.type_id = uuid(b.type_id, "Type");
  if ("starred" in b) patch.starred = b.starred === true;
  if (b.custom && typeof b.custom === "object") {
    const fields = must(await ctx.db.from("ticket_fields").select("id, label, kind, options")) as TicketField[];
    const next: Record<string, unknown> = { ...((before.custom as Record<string, unknown>) ?? {}) };
    for (const [fid, v] of Object.entries(b.custom as Record<string, unknown>)) {
      const f = fields.find((x) => x.id === fid);
      if (!f) throw new HttpError(400, "Unknown custom field");
      const val = fieldValue(f, v);
      if (val === null) delete next[fid]; else next[fid] = val;
    }
    patch.custom = next;
  }
  if ("tags" in b) {
    if (!Array.isArray(b.tags) || b.tags.length > 20) throw new HttpError(400, "Tags must be a list of at most 20");
    patch.tags = [...new Set(b.tags.map((t: unknown) => text(t, "Tag", { required: true, max: 40 })!.trim()).filter(Boolean))];
  }
  if ("status" in b) {
    const s = oneOf(b.status, "Status", STATUSES);
    if (s !== before.status) Object.assign(patch, statusPatch(String(before.status), s));
  }
  if ("priority" in b) {
    patch.priority = oneOf(b.priority, "Priority", PRIORITIES);
    if (patch.priority !== before.priority) {
      const policy = await slaPolicy(ctx.db, String(patch.priority));
      if (policy) Object.assign(patch, dueDates(String(before.created_at), policy));
    }
  }
  const d = diff(before, patch);
  if (!d.changed) return { ticket: before, changed: false };

  const after = must(await ctx.db.from("tickets").update(patch).eq("id", id).select("*").single());
  for (const [field, value] of Object.entries(d.after)) {
    if (["status", "assignee_id", "priority", "group_id", "type_id", "subject", "tags", "custom"].includes(field)) {
      await ctx.db.from("ticket_events").insert({
        ticket_id: id, actor_profile_id: ctx.me.id,
        event_type: field === "status" ? "status_change" : field === "assignee_id" ? "assignment" : `${field}_change`,
        detail: { field, from: d.before[field], to: value },
      });
    }
  }
  if (d.after.assignee_id) {
    await notify(ctx.db, [String(d.after.assignee_id)], {
      ticket_id: id, type: "assigned", title: `Ticket #${before.ticket_number} assigned to you`, body: String(before.subject ?? ""),
    }, ctx.me.id);
  }
  // Tell the assignee when someone else changes the ticket (assignment has its own notification above).
  const what: string[] = [];
  if ("status" in d.after) what.push(`status to ${d.after.status}`);
  if ("priority" in d.after) what.push(`priority to ${d.after.priority}`);
  if ("type_id" in d.after) {
    const ty = d.after.type_id ? (await ctx.db.from("ticket_types").select("name").eq("id", String(d.after.type_id)).maybeSingle()).data?.name : null;
    what.push(`type to ${ty ?? "none"}`);
  }
  if (what.length && after.assignee_id && after.assignee_id !== ctx.me.id && !d.after.assignee_id) {
    await notify(ctx.db, [String(after.assignee_id)], {
      ticket_id: id, type: "ticket_update", title: `${ctx.me.full_name || ctx.me.email} changed #${before.ticket_number}`, body: `Set ${what.join(", ")} · ${before.subject ?? ""}`.slice(0, 140),
    }, ctx.me.id);
  }
  await audit(ctx, "ticket", id, "update", d.before, d.after);
  return { ticket: after, changed: true };
});

// DELETE /api/tickets/:id (admins only — enforced by the database policy)
export const DELETE = route<P>(async (_req, ctx, { id }) => {
  uuid(id, "Ticket", { required: true });
  const before = must(await ctx.db.from("tickets").select("id, ticket_number, subject, contact_id").eq("id", id).single(), "Ticket not found");
  const { data } = await ctx.db.from("tickets").delete().eq("id", id).select("id");
  if (!data?.length) throw new HttpError(403, "Only admins can delete tickets");
  await audit(ctx, "ticket", id, "delete", before, null);
  return { ok: true };
});
