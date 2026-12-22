// Server-side ticket operations used by the API, Gmail ingestion and the AI
// chat handover. Works with either the signed-in client or the admin client.
import type { SupabaseClient } from "@supabase/supabase-js";
import { classifyPriority, dueDates, type OrgSettings, type Priority } from "@/lib/tickets";
import { composioExecute, composioUpload, type ComposioCreds } from "@/lib/composio";
import { guessPlace } from "@/lib/place-guess";
import { guessType } from "@/lib/ticket-type-guess";
import type { FileRef } from "@/lib/ingest-text";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

export async function slaPolicy(db: Db, priority: string, orgId?: string | null) {
  let q = db
    .from("sla_policies").select("first_response_minutes, resolution_minutes")
    .eq("priority", priority).eq("is_active", true);
  if (orgId) q = q.eq("org_id", orgId);
  const { data } = await q.maybeSingle();
  // No policy row for this priority -> no deadline rather than an invented one.
  return data as { first_response_minutes: number; resolution_minutes: number } | null;
}

export type NewTicket = {
  subject: string;
  body: string;
  contact_id: string;
  channel: string;
  priority?: Priority | null;
  status?: string | null;
  assignee_id?: string | null;
  group_id?: string | null;
  type_id?: string | null;
  created_by?: string | null;
  from_email?: string | null;
  /** Required when called with the service-role client (no signed-in user to take it from). */
  org_id?: string | null;
  gmail?: { thread_id: string; message_id: string; sent_at: string; to?: string | null; attachments?: FileRef[] };
  /** Email import: when it really started (default now), who wrote first, links, and no notifications. */
  created_at?: string;
  direction?: "inbound" | "outbound";
  external_ref?: string | null;
  order_numbers?: string[];
  quiet?: boolean;
  /** The first message was rebuilt from a quote (its own email never reached Gmail). */
  recovered?: boolean;
  /** Everyone the email was addressed to (To and Cc), for "sent to" filters. */
  recipients?: string[];
};

/** Creates the ticket, its first customer message, the "created" event and notifications. */
export async function createTicket(db: Db, t: NewTicket) {
  const priority = t.priority || classifyPriority(`${t.subject} ${t.body}`);
  const createdAt = t.created_at ? new Date(t.created_at) : new Date(); // SLA clock starts when the ticket enters the desk
  const outbound = t.direction === "outbound";
  const policy = await slaPolicy(db, priority, t.org_id);
  // No type given: guess it from the words (agents can change it), the way the team labelled past tickets.
  let typeId = t.type_id || null;
  if (!typeId) {
    let q = db.from("ticket_types").select("id, name");
    if (t.org_id) q = q.eq("org_id", t.org_id);
    const types = (await q).data ?? [];
    const guessed = guessType(t.subject, t.body, types.map((x) => x.name), t.from_email);
    typeId = types.find((x) => x.name === guessed)?.id ?? null;
  }
  // Information-only types (bank alerts, OTPs, newsletters) arrive resolved and tell nobody.
  let fyi = false;
  if (typeId && !outbound && t.org_id && !t.status?.match(/^(resolved|closed)$/)) {
    const settings = (await db.from("organizations").select("settings").eq("id", t.org_id).single()).data?.settings as OrgSettings | undefined;
    fyi = !!settings?.auto_resolve_types?.includes(typeId);
  }
  // Location and Zone, for organizations that have those fields.
  let fq = db.from("ticket_fields").select("id, label, kind, options").eq("kind", "dropdown").in("label", ["Location", "Zone"]);
  if (t.org_id) fq = fq.eq("org_id", t.org_id);
  const custom = guessPlace(t.subject, t.body, (await fq).data ?? []);
  const due = policy ? dueDates(createdAt, policy) : { first_response_due_at: null, resolution_due_at: null };

  const { data: ticket, error } = await db
    .from("tickets")
    .insert({
      ...(t.org_id ? { org_id: t.org_id } : {}),
      subject: t.subject,
      contact_id: t.contact_id,
      channel: t.channel,
      priority,
      status: fyi ? "resolved" : t.status || "open",
      ...(fyi ? { resolved_at: createdAt.toISOString() } : {}),
      recipients: [...new Set((t.recipients ?? []).map((x) => x.toLowerCase()))],
      assignee_id: t.assignee_id || null,
      group_id: t.group_id || null,
      type_id: typeId,
      custom,
      created_by: t.created_by || null,
      gmail_thread_id: t.gmail?.thread_id ?? null,
      gmail_last_message_id: t.gmail?.message_id ?? null,
      created_at: createdAt.toISOString(),
      external_ref: t.external_ref ?? null,
      order_numbers: t.order_numbers ?? [],
      ...(outbound
        ? { last_agent_msg_at: createdAt.toISOString(), first_responded_at: createdAt.toISOString() }
        : { last_customer_msg_at: t.gmail?.sent_at ?? createdAt.toISOString() }),
      ...due,
    })
    .select("id, ticket_number, subject, assignee_id")
    .single();
  if (error || !ticket) throw new Error(error?.message ?? "Could not create ticket");

  await db.from("messages").insert({
    ticket_id: ticket.id,
    direction: outbound ? "outbound" : "inbound",
    from_email: t.from_email ?? null,
    to_email: t.gmail?.to ?? null,
    body_text: t.body,
    gmail_message_id: t.recovered ? null : t.gmail?.message_id ?? null,
    gmail_thread_id: t.gmail?.thread_id ?? null,
    sent_at: t.gmail?.sent_at ?? createdAt.toISOString(),
    // Conversations are ordered by created_at: a rebuilt email sits at its own time, before the reply quoting it.
    created_at: (t.recovered && t.gmail?.sent_at) || createdAt.toISOString(),
    recovered: t.recovered ?? false,
    attachments: t.recovered ? [] : t.gmail?.attachments ?? [],
  });
  await db.from("ticket_events").insert({
    ticket_id: ticket.id,
    actor_profile_id: t.created_by ?? null,
    event_type: "created",
    detail: { via: t.channel },
    created_at: createdAt.toISOString(),
  });
  if (!t.quiet && !fyi) await notify(db, ticket.assignee_id ? [ticket.assignee_id] : "all", {
    ticket_id: ticket.id,
    type: "new_ticket",
    title: `New ticket #${ticket.ticket_number}${t.from_email && t.direction !== "outbound" ? ` from ${t.from_email}` : ""}`,
    body: t.subject,
  }, t.created_by, t.org_id);
  return ticket as { id: string; ticket_number: number; subject: string; assignee_id: string | null };
}

/** Inserts in-app notifications for some people, or every active staff member. */
export async function notify(
  db: Db,
  to: string[] | "all",
  n: { ticket_id?: string | null; type: string; title: string; body?: string | null },
  exceptId?: string | null,
  orgId?: string | null
) {
  let ids = to === "all" ? [] : to;
  if (to === "all") {
    let q = db.from("profiles").select("id").eq("is_active", true);
    if (orgId) q = q.eq("org_id", orgId);
    const { data } = await q;
    ids = (data ?? []).map((p: { id: string }) => p.id);
  }
  ids = ids.filter((id) => id && id !== exceptId);
  if (ids.length) {
    await db.from("notifications").insert(ids.map((id) => ({ recipient_profile_id: id, ticket_id: n.ticket_id ?? null, type: n.type, title: n.title, body: n.body ?? null })));
  }
}

/** Tells the ticket's assignee (everyone in the org when unassigned) what happened, never the person who did it. */
export async function notifyTicket(
  db: Db,
  t: { id: string; ticket_number: number; assignee_id?: string | null },
  type: string, title: string, body?: string | null, actorId?: string | null, orgId?: string | null
) {
  await notify(db, t.assignee_id ? [t.assignee_id] : "all", { ticket_id: t.id, type, title, body: body ? body.slice(0, 140) : null }, actorId, orgId);
}

/**
 * Emails a reply to the customer through the connected Gmail account.
 * Same thread when the ticket came from Gmail, otherwise a new email whose
 * thread id is returned so the customer's answer lands on this ticket.
 */
export type Attachment = { name: string; type: string; data: Buffer };

export async function sendEmailReply(opts: { threadId: string | null; to: string; subject: string; text: string; alsoTo?: string[]; cc?: string[]; bcc?: string[]; attachment?: Attachment | null; creds?: ComposioCreds }) {
  const html = opts.text
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/\n/g, "<br/>");
  const tool = opts.threadId ? "GMAIL_REPLY_TO_THREAD" : "GMAIL_SEND_EMAIL";
  const extra = {
    ...(opts.alsoTo?.length ? { extra_recipients: opts.alsoTo } : {}), ...(opts.cc?.length ? { cc: opts.cc } : {}), ...(opts.bcc?.length ? { bcc: opts.bcc } : {}),
    ...(opts.attachment ? { attachment: await composioUpload(tool, opts.attachment.name, opts.attachment.type, opts.attachment.data, opts.creds) } : {}),
  };
  if (opts.threadId) {
    const r = await composioExecute(tool, { thread_id: opts.threadId, recipient_email: opts.to, message_body: html, is_html: true, ...extra }, opts.creds);
    return { threadId: opts.threadId, messageId: (r?.id as string) ?? null };
  }
  const r = await composioExecute(tool, { recipient_email: opts.to, subject: opts.subject, body: html, is_html: true, ...extra }, opts.creds);
  return { threadId: (r?.threadId as string) ?? null, messageId: (r?.id as string) ?? null };
}

/**
 * The customer's Gmail thread for a ticket imported from Freshdesk, so a reply lands in the conversation they already have.
 * Freshdesk sent its replies from this mailbox with the ticket link inside; its alert emails go support→support and are skipped.
 */
export async function findGmailThread(freshdeskRef: string, customer: string, creds?: ComposioCreds): Promise<string | null> {
  if (!/^\d+$/.test(freshdeskRef) || !/^[^\s"()]+@[^\s"()]+$/.test(customer)) return null;
  const data = await composioExecute("GMAIL_FETCH_EMAILS", { query: `"helpdesk/tickets/${freshdeskRef}" (from:${customer} OR to:${customer})`, max_results: 5, verbose: false }, creds);
  return (data?.messages?.[0]?.threadId as string) ?? null;
}
