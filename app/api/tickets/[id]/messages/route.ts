import { route, readJson, text, oneOf, uuid, audit, must, HttpError } from "@/lib/api";
import { sendEmailReply, findGmailThread, notifyTicket, type Attachment } from "@/lib/ticket-service";
import { inboxFor } from "@/lib/inbox";
import { STATUSES, statusPatch, type OrgSettings } from "@/lib/tickets";

// POST /api/tickets/:id/messages {kind: "reply"|"note"|"forward", body, to? (forward only), cc?, bcc?, attachment?: {name, type, data (base64)}, status_after?, close_thread? (reply)}
// A forward emails the conversation to someone else (a courier, a colleague) as a new email; the customer is not copied.
// A reply is emailed to the customer through the connected Gmail account first;
// it is only saved if the email actually went out.
export const POST = route<{ id: string }>(async (req, ctx, { id }) => {
  uuid(id, "Ticket", { required: true });
  const b = await readJson(req);
  const kind = oneOf(b.kind, "Kind", ["reply", "note", "forward"] as const);
  const body = text(b.body, "Message", { required: true, max: 20000 })!;
  const statusAfter = b.status_after ? oneOf(b.status_after, "Status", STATUSES) : null;
  const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
  const emails = (v: unknown, label: string) => {
    const list = (Array.isArray(v) ? v : String(v ?? "").split(/[,;\s]+/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
    if (list.length > 20 || list.some((x) => !EMAIL.test(x))) throw new HttpError(400, `${label} must be email addresses`);
    return list;
  };
  const cc = emails(b.cc, "Cc"), bcc = emails(b.bcc, "Bcc");
  let attachment: Attachment | null = null;
  if (b.attachment && kind !== "note") {
    const a = b.attachment as Record<string, unknown>;
    const data = Buffer.from(String(a.data ?? ""), "base64");
    if (!data.length) throw new HttpError(400, "The attachment is empty");
    if (data.length > 10 * 1024 * 1024) throw new HttpError(400, "Attachments can be up to 10 MB");
    attachment = { name: text(a.name, "File name", { required: true, max: 200 })!.replace(/[\\/]/g, "_"), type: text(a.type, "File type", { max: 120 }) || "application/octet-stream", data };
  }
  const files = attachment ? [{ name: attachment.name, type: attachment.type, size: attachment.data.length }] : [];

  const t = must(
    await ctx.db.from("tickets").select("id, ticket_number, subject, status, gmail_thread_id, external_ref, first_responded_at, assignee_id, contacts(email)").eq("id", id).single(),
    "Ticket not found"
  ) as { id: string; ticket_number: number; subject: string | null; status: string; gmail_thread_id: string | null; external_ref: string | null; first_responded_at: string | null; assignee_id: string | null; contacts: { email: string | null } | null };
  const now = new Date().toISOString();
  const who = ctx.me.full_name || ctx.me.email || "Someone";

  if (kind === "forward") {
    const to = text(b.to, "Forward to", { required: true, max: 200 })!.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw new HttpError(400, "Forward to must be an email address");
    const inbox = await inboxFor(ctx.me.org_id);
    if (!inbox) throw new HttpError(400, "No email inbox is connected to your organization, so tickets can't be forwarded.");
    const history = must(await ctx.db.from("messages").select("direction, from_email, body_text, created_at").eq("ticket_id", id).eq("is_internal_note", false).order("created_at")) as { direction: string; from_email: string | null; body_text: string; created_at: string }[];
    const quoted = history.map((m) => `--- ${m.direction === "inbound" ? m.from_email ?? t.contacts?.email ?? "Customer" : "Support"}, ${new Date(m.created_at).toUTCString()} ---\n${m.body_text}`).join("\n\n");
    let sent: { threadId: string | null; messageId: string | null };
    try {
      sent = await sendEmailReply({ threadId: null, to, subject: `Fwd: ${t.subject ?? "Ticket"} [#${t.ticket_number}]`, text: `${body}\n\n${quoted}`, cc, bcc, attachment, creds: inbox });
    } catch (e) {
      throw new HttpError(502, `Email was not sent: ${e instanceof Error ? e.message : "Gmail error"}`);
    }
    const msg = must(await ctx.db.from("messages").insert({
      ticket_id: id, direction: "outbound", author_profile_id: ctx.me.id, to_email: to, body_text: `Forwarded to ${to}:\n${body}`, is_internal_note: true, cc: cc.length ? cc.join(", ") : null, attachments: files,
      gmail_message_id: sent.messageId, sent_at: now,
    }).select("id").single());
    await ctx.db.from("ticket_events").insert({ ticket_id: id, actor_profile_id: ctx.me.id, event_type: "forward", detail: { message_id: msg.id, to } });
    await audit(ctx, "ticket", id, "forward", null, { message_id: msg.id, to });
    return { ok: true, message_id: msg.id };
  }

  if (kind === "note") {
    const msg = must(await ctx.db.from("messages").insert({
      ticket_id: id, direction: "outbound", author_profile_id: ctx.me.id, body_text: body, is_internal_note: true,
    }).select("id").single());
    await ctx.db.from("ticket_events").insert({ ticket_id: id, actor_profile_id: ctx.me.id, event_type: "note", detail: { message_id: msg.id } });
    await audit(ctx, "ticket", id, "note", null, { message_id: msg.id });
    await notifyTicket(ctx.db, t, "note", `${who} added a note on #${t.ticket_number}`, body, ctx.me.id);
  } else {
    const to = t.contacts?.email;
    if (!to) throw new HttpError(400, "This ticket's contact has no email address to reply to");
    // The connected Gmail inbox belongs to one organization; nobody else may send from it.
    const inbox = await inboxFor(ctx.me.org_id);
    if (!inbox) throw new HttpError(400, "No email inbox is connected to your organization, so replies can't be emailed. Add a private note instead.");
    // Imported Freshdesk tickets: reply inside the Gmail thread the customer already has.
    let threadId = t.gmail_thread_id;
    if (!threadId && t.external_ref) threadId = await findGmailThread(t.external_ref, to, inbox).catch(() => null);
    let sent: { threadId: string | null; messageId: string | null };
    try {
      sent = await sendEmailReply({ threadId, cc, bcc, attachment, creds: inbox, to, subject: `Re: ${t.subject ?? "Your request"} [#${t.ticket_number}]`, text: body });
    } catch (e) {
      throw new HttpError(502, `Email was not sent: ${e instanceof Error ? e.message : "Gmail error"}`);
    }
    const msg = must(await ctx.db.from("messages").insert({
      ticket_id: id, direction: "outbound", author_profile_id: ctx.me.id, to_email: to, body_text: body, cc: cc.length ? cc.join(", ") : null, attachments: files,
      body_html: body.replace(/\n/g, "<br/>"), gmail_thread_id: sent.threadId, gmail_message_id: sent.messageId, sent_at: now,
    }).select("id").single());
    const patch: Record<string, unknown> = { last_agent_msg_at: now };
    if (!t.first_responded_at) patch.first_responded_at = now;
    if (!t.gmail_thread_id && sent.threadId) patch.gmail_thread_id = sent.threadId; // customer's answer will thread here
    if (!t.assignee_id && ctx.me.org_id === ctx.me.home_org_id) patch.assignee_id = ctx.me.id; // not an admin visiting from another organization
    // Simple desk: a reply resolves the ticket unless the agent picks a status; it can also close the thread for good.
    const simple = !!((await ctx.db.from("organizations").select("settings").eq("id", ctx.me.org_id).single()).data?.settings as OrgSettings | undefined)?.simple_desk;
    const closeThread = simple && b.close_thread === true;
    const next = closeThread ? "resolved" : statusAfter ?? (simple ? "resolved" : null);
    // A reply keeps the ticket's status unless the agent picks one (as in Freshdesk: replies leave tickets Open).
    if (next && next !== t.status) Object.assign(patch, statusPatch(t.status, next, now));
    else if (t.status === "new") patch.status = "open";
    if (closeThread) patch.thread_closed_at = now;
    must(await ctx.db.from("tickets").update(patch).eq("id", id).select("id").single());
    await ctx.db.from("ticket_events").insert({ ticket_id: id, actor_profile_id: ctx.me.id, event_type: "reply", detail: { message_id: msg.id, to } });
    await audit(ctx, "ticket", id, "reply", { status: t.status }, { message_id: msg.id, to, status: patch.status, ...(closeThread ? { thread_closed: true } : {}) });
    await notifyTicket(ctx.db, t, "agent_reply", `${who} replied on #${t.ticket_number}`, body, ctx.me.id);
    return { ok: true, message_id: msg.id };
  }

  if (statusAfter && statusAfter !== t.status) {
    await ctx.db.from("tickets").update(statusPatch(t.status, statusAfter, now)).eq("id", id);
    await ctx.db.from("ticket_events").insert({ ticket_id: id, actor_profile_id: ctx.me.id, event_type: "status_change", detail: { field: "status", from: t.status, to: statusAfter } });
  }
  return { ok: true };
});
