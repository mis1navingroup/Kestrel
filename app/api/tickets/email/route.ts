import { route, readJson, text, oneOf, uuid, audit, must, HttpError } from "@/lib/api";
import { createAdminClient } from "@/lib/supabase/admin";
import { createTicket, sendEmailReply } from "@/lib/ticket-service";
import { attachmentFrom, emailList } from "@/lib/email-input";
import { inboxFor } from "@/lib/inbox";
import { PRIORITIES, isBlocked } from "@/lib/tickets";

// POST /api/tickets/email {to, subject, body, cc?, bcc?, attachment?, type_id?, priority?, assignee_id?, status?: "closed"|"open"|"pending"}
// Freshdesk's "New email": emails a customer first, then keeps that email as a ticket (Closed until they answer, which reopens it).
export const POST = route(async (req, ctx) => {
  const b = await readJson(req);
  const to = emailList(b.to, "To", 1)[0];
  if (!to) throw new HttpError(400, "Who is this email for?");
  const subject = text(b.subject, "Subject", { required: true, max: 250 })!.trim();
  const body = text(b.body, "Message", { required: true, max: 20000 })!;
  const cc = emailList(b.cc, "Cc"), bcc = emailList(b.bcc, "Bcc");
  const status = oneOf(b.status ?? "closed", "Status", ["closed", "open", "pending"] as const);
  const priority = oneOf(b.priority || "low", "Priority", PRIORITIES);
  const type_id = uuid(b.type_id, "Type");
  const attachment = attachmentFrom(b.attachment);

  const org_id = ctx.me.org_id;
  const inbox = await inboxFor(org_id);
  if (!inbox) throw new HttpError(400, "No email inbox is connected to your organization, so emails can't be sent.");
  if (to === inbox.email.toLowerCase()) throw new HttpError(400, "That's your own support address");
  const blocked = must<{ pattern: string }[]>(await ctx.db.from("blocked_senders").select("pattern")).map((x) => x.pattern);
  if (isBlocked(to, blocked)) throw new HttpError(400, `${to} is on your block list, so you would never see their answer. Unblock them in Settings first.`);

  // Everything that can fail is checked before the email goes out.
  let assignee_id = uuid(b.assignee_id, "Agent");
  if (assignee_id) must(await ctx.db.from("profiles").select("id").eq("id", assignee_id).eq("org_id", org_id).eq("is_active", true).single(), "Agent not found");
  else if (org_id === ctx.me.home_org_id) assignee_id = ctx.me.id;
  else assignee_id = (await ctx.db.from("profiles").select("id").eq("org_id", org_id).eq("role", "agent").eq("is_active", true).order("created_at").limit(1).maybeSingle()).data?.id ?? null; // an admin visiting: whoever gets this organization's email
  if (type_id) must(await ctx.db.from("ticket_types").select("id").eq("id", type_id).single(), "Type not found");
  let contact = (await ctx.db.from("contacts").select("id").eq("email", to).maybeSingle()).data;
  if (!contact) {
    contact = must<{ id: string }>(await ctx.db.from("contacts").insert({ email: to, full_name: to.split("@")[0] }).select("id").single());
    await audit(ctx, "contact", contact!.id, "create", null, { email: to });
  }

  let sent: { threadId: string | null; messageId: string | null };
  try {
    sent = await sendEmailReply({ threadId: null, to, subject, text: body, cc, bcc, attachment, creds: inbox });
  } catch (e) {
    throw new HttpError(502, `Email was not sent: ${e instanceof Error ? e.message : "Gmail error"}`);
  }

  const now = new Date().toISOString();
  const threadId = sent.threadId ?? sent.messageId ?? undefined; // Gmail names a thread after its first message
  let t: Awaited<ReturnType<typeof createTicket>>;
  try {
    t = await createTicket(ctx.db, {
      subject, body, contact_id: contact!.id, channel: "outbound_email", direction: "outbound", priority, status, type_id, assignee_id,
      created_by: ctx.me.id, from_email: inbox.email, org_id,
      gmail: threadId ? { thread_id: threadId, message_id: sent.messageId ?? threadId, sent_at: now, to, attachments: attachment ? [{ name: attachment.name, type: attachment.type, size: attachment.data.length }] : [] } : undefined,
    });
  } catch (e) {
    throw new HttpError(500, `The email was sent to ${to}, but its ticket couldn't be saved (${e instanceof Error ? e.message : "error"}). Don't send it again.`);
  }
  // No deadline runs while nobody is waiting; the customer's answer starts it (lib/ingest).
  if (status === "closed") await ctx.db.from("tickets").update({ closed_at: now, first_response_due_at: null, resolution_due_at: null }).eq("id", t.id);
  // Messages can't be edited by agents (database policy), so the server adds who wrote it.
  await createAdminClient().from("messages").update({ author_profile_id: ctx.me.id, cc: cc.length ? cc.join(", ") : null }).eq("ticket_id", t.id);
  await audit(ctx, "ticket", t.id, "create", null, { ticket_number: t.ticket_number, subject, to, via: "outbound_email" });
  return { id: t.id, ticket_number: t.ticket_number };
});
