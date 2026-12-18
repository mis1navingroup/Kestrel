import { route, readJson, uuid, oneOf, audit, HttpError } from "@/lib/api";
import { createAdminClient } from "@/lib/supabase/admin";
import { inboxFor } from "@/lib/inbox";
import { STATUSES, UNRESOLVED, statusPatch } from "@/lib/tickets";

// POST /api/tickets/bulk {ids: [], action: "assign"|"status"|"delete"|"block", value?}
// block: puts the senders on the organization's block list and closes all their unresolved tickets (nothing is deleted).
export const POST = route(async (req, ctx) => {
  const b = await readJson<{ ids?: unknown; action?: unknown; value?: unknown }>(req);
  if (!Array.isArray(b.ids) || b.ids.length === 0 || b.ids.length > 500) throw new HttpError(400, "Pick between 1 and 500 tickets");
  const ids = b.ids.map((v) => uuid(v, "Ticket", { required: true })!);
  const action = oneOf(b.action, "Action", ["assign", "status", "delete", "block"] as const);
  const { data: rows } = await ctx.db.from("tickets").select("id, status, assignee_id").in("id", ids);
  if (!rows?.length) throw new HttpError(404, "Tickets not found");

  if (action === "delete") {
    const { data } = await ctx.db.from("tickets").delete().in("id", ids).select("id");
    if (!data?.length) throw new HttpError(403, "Only admins can delete tickets");
    for (const r of rows) await audit(ctx, "ticket", r.id, "delete", r, null);
    return { updated: data.length };
  }

  const now = new Date().toISOString();
  if (action === "block") {
    const { data: ts } = await ctx.db.from("tickets").select("contact_id, contacts(email)").in("id", ids);
    const own = (await inboxFor(ctx.me.org_id))?.email.toLowerCase();
    const senders = new Map((ts ?? []).map((t) => [(t.contacts as unknown as { email: string | null } | null)?.email?.toLowerCase() ?? "", t.contact_id as string]));
    senders.delete(""); if (own) senders.delete(own);
    const emails = [...senders.keys()];
    if (!emails.length) throw new HttpError(400, "There's no sender address to block");
    // Anyone on the team may block a sender from a ticket; editing the list itself stays with admins (database policy).
    const { error } = await createAdminClient().from("blocked_senders")
      .upsert(emails.map((pattern) => ({ pattern, org_id: ctx.me.org_id, created_by: ctx.me.id })), { onConflict: "org_id,pattern", ignoreDuplicates: true });
    if (error) throw new HttpError(400, error.message);
    const { data: open } = await ctx.db.from("tickets").select("id, status").in("contact_id", [...senders.values()]).in("status", UNRESOLVED).limit(1000);
    for (const t of open ?? []) {
      const { error: e } = await ctx.db.from("tickets").update(statusPatch(t.status, "closed", now)).eq("id", t.id);
      if (e) throw new HttpError(400, e.message);
      await ctx.db.from("ticket_events").insert({ ticket_id: t.id, actor_profile_id: ctx.me.id, event_type: "status_change", detail: { field: "status", from: t.status, to: "closed", reason: "sender_blocked" } });
      await audit(ctx, "ticket", t.id, "update", { status: t.status }, { status: "closed", reason: "sender_blocked" });
    }
    await audit(ctx, "blocklist", ctx.me.org_id, "add", null, { patterns: emails, from_tickets: ids });
    return { blocked: emails, closed: open?.length ?? 0 };
  }

  let updated = 0;
  for (const r of rows) {
    const patch = action === "assign"
      ? { assignee_id: uuid(b.value, "Agent") }
      : statusPatch(r.status, oneOf(b.value, "Status", STATUSES), now);
    const field = action === "assign" ? "assignee_id" : "status";
    const from = (r as Record<string, unknown>)[field];
    const to = (patch as Record<string, unknown>)[field];
    if (from === to) continue;
    const { error } = await ctx.db.from("tickets").update(patch).eq("id", r.id);
    if (error) throw new HttpError(400, error.message);
    await ctx.db.from("ticket_events").insert({
      ticket_id: r.id, actor_profile_id: ctx.me.id, event_type: action === "assign" ? "assignment" : "status_change", detail: { field, from, to, bulk: true },
    });
    await audit(ctx, "ticket", r.id, "update", { [field]: from }, { [field]: to, bulk: true });
    updated++;
  }
  return { updated };
});
