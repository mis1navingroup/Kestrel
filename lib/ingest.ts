// Gmail -> tickets. Customer emails (inbox) and the team's replies (sent) are threaded onto
// one ticket per conversation: same Gmail thread, or same Freshdesk ticket number when
// Freshdesk started a new thread. A customer reply to a resolved ticket reopens it.
// Runs with the service-role client.
import { createAdminClient } from "@/lib/supabase/admin";
import { composioExecute } from "@/lib/composio";
import { allInboxes, type Inbox } from "@/lib/inbox";
import { isBlocked, closesThread, dueDates, type OrgSettings } from "@/lib/tickets";
import { createTicket, notifyTicket, slaPolicy } from "@/lib/ticket-service";
import { headerValue, replyRefs, freshdeskRef, orderNumbers, messageBody, splitQuote, quoteDate, quoteSender, cleanBody, gmailAttachments } from "@/lib/ingest-text";

type GmailMessage = {
  messageId: string;
  threadId: string;
  subject?: string;
  sender?: string;
  to?: string;
  messageTimestamp?: string;
  internalDate?: string;
  messageText?: string;
  labelIds?: string[];
  payload?: Parameters<typeof messageBody>[0]["payload"];
  preview?: { body?: string };
};

/** "Full Name <email@x.com>" -> { name, email } */
export function parseSender(raw: string): { name: string; email: string } {
  const angle = raw.match(/<([^>]+)>/);
  let email = (angle ? angle[1] : raw).trim().toLowerCase();
  let name = angle ? raw.slice(0, angle.index).replace(/["']/g, "").trim() : "";
  if (!email.includes("@")) email = "";
  if (!name && email) name = email.split("@")[0];
  return { name, email };
}

export type IngestResult = { scanned: number; considered: number; created: number; appended: number };

// Only one sync at a time per server process (auto-sync, button and import can overlap).
let running: Promise<IngestResult> | null = null;
export function runIngestion(opts: IngestOpts = {}): Promise<IngestResult> {
  // A history import waits for a sync in progress instead of sharing its result.
  if (opts.importSinceMs != null && running) return running.catch(() => null).then(() => runIngestion(opts));
  running ??= ingestAll(opts).finally(() => { running = null; });
  return running;
}

/** Every connected inbox in turn (or one organization's). One failing inbox doesn't stop the others. */
async function ingestAll(opts: IngestOpts): Promise<IngestResult> {
  const total: IngestResult = { scanned: 0, considered: 0, created: 0, appended: 0 };
  const inboxes = (await allInboxes()).filter((i) => !opts.orgId || i.orgId === opts.orgId);
  for (const inbox of inboxes) {
    try {
      const r = await ingest(opts, inbox);
      for (const k of Object.keys(total) as (keyof IngestResult)[]) total[k] += r[k];
    } catch (e) {
      if (opts.orgId) throw e;
      console.error(`[inbox] ${inbox.email} failed:`, e instanceof Error ? e.message : e);
    }
  }
  return total;
}

/** The ticket holding the email this one answers, found through its In-Reply-To / References headers. */
async function linkedTicket(db: ReturnType<typeof createAdminClient>, inbox: Inbox, org: string, m: GmailMessage) {
  const refs = replyRefs(m.payload);
  if (!refs.length) return null;
  const found = await composioExecute("GMAIL_FETCH_EMAILS", { query: refs.map((r) => `rfc822msgid:${r}`).join(" OR "), max_results: 5, verbose: false }, inbox);
  const threads = [...new Set(((found?.messages ?? []) as GmailMessage[]).map((x) => x.threadId).filter((t) => t && t !== m.threadId))];
  if (!threads.length) return null;
  const { data } = await db.from("messages").select("tickets!inner(id, org_id, thread_closed_at)").in("gmail_thread_id", threads).eq("tickets.org_id", org).limit(1).maybeSingle();
  return (data?.tickets ?? null) as unknown as { id: string; thread_closed_at: string | null } | null;
}

type IngestOpts = {
  /** Only this organization's inbox (the Sync button and history import). */
  orgId?: string;
  /** History import: start from this time instead of the checkpoint, keep tickets unassigned and send no notifications. */
  importSinceMs?: number;
  /** History import in slices: stop before this time. */
  importUntilMs?: number;
};

async function ingest(opts: IngestOpts, inbox: Inbox): Promise<IngestResult> {
  const db = createAdminClient();
  const support = inbox.email.toLowerCase();
  const importing = opts.importSinceMs != null;

  // Where this inbox stopped last time: the server's own inbox in gmail_sync_state, the others in org_inboxes.
  const { data: state } = inbox.fromEnv
    ? await db.from("gmail_sync_state").select("last_internal_date").eq("id", 1).single()
    : await db.from("org_inboxes").select("last_internal_date").eq("org_id", inbox.orgId).single();
  const org = inbox.orgId;
  const checkpoint = importing ? opts.importSinceMs! : Number(state?.last_internal_date ?? 0);

  // Senders this organization blocked: an address, or @domain for every address there.
  const blocked = ((await db.from("blocked_senders").select("pattern").eq("org_id", org)).data ?? []).map((b) => b.pattern as string);

  const settings = (await db.from("organizations").select("settings").eq("id", org).single()).data?.settings as OrgSettings | undefined;
  const simple = !!settings?.simple_desk;
  // The team: the inbox itself, plus every address at the organization's own domains (a catchall inbox sees colleagues' replies).
  const teamDomains = (settings?.team_domains ?? []).map((d) => d.toLowerCase());
  const isTeam = (e: string) => e === support || teamDomains.some((d) => e.endsWith(`@${d}`));

  // New email tickets go to the longest-serving active agent, if there is one (not for imported history).
  const { data: defaultAgent } = importing ? { data: null } : await db
    .from("profiles").select("id").eq("org_id", org).eq("role", "agent").eq("is_active", true)
    .order("created_at", { ascending: true }).limit(1).maybeSingle();

  // Inbox (customers) and Sent (the team's replies) since the checkpoint, a minute of overlap
  // (duplicates are skipped by message id). Promotions and Social tabs are newsletters.
  // Gmail lists newest first, so every page is read before anything is processed oldest-first.
  const since = Math.max(0, Math.floor(checkpoint / 1000) - 60);
  const until = importing && opts.importUntilMs ? Math.floor(opts.importUntilMs / 1000) : 0;
  const query = `{in:inbox in:sent} -category:promotions -category:social${since ? ` after:${since}` : ""}${until ? ` before:${until}` : ""}`;
  const messages: GmailMessage[] = [];
  let pageToken: string | undefined;
  do {
    const data = await composioExecute("GMAIL_FETCH_EMAILS", { query, max_results: importing ? 10 : 50, verbose: true, ...(pageToken ? { page_token: pageToken } : {}) }, inbox);
    messages.push(...(data?.messages ?? []));
    pageToken = data?.nextPageToken || undefined;
  } while (pageToken && messages.length < 5000); // ponytail: 5000 per run; a longer import needs batching by date

  // History import: a conversation that started before the window comes in whole, from its first email.
  const earlier = new Set<string>();
  if (importing) {
    const have = new Set(messages.map((m) => m.messageId));
    for (const threadId of new Set(messages.map((m) => m.threadId))) {
      const t = await composioExecute("GMAIL_FETCH_MESSAGE_BY_THREAD_ID", { thread_id: threadId }, inbox)
        .catch((e) => { console.error(`[inbox] import: thread ${threadId} not fetched whole:`, e instanceof Error ? e.message.slice(0, 150) : e); return null; });
      for (const m of (t?.messages ?? []) as GmailMessage[]) {
        if (have.has(m.messageId) || m.labelIds?.includes("DRAFT")) continue;
        have.add(m.messageId);
        earlier.add(m.messageId);
        messages.push(m);
      }
    }
  }
  const queue = messages
    .map((m) => ({ m, ts: Date.parse(m.messageTimestamp ?? m.internalDate ?? "") || 0 }))
    .filter((x) => (x.ts > checkpoint && (!until || x.ts < until * 1000)) || earlier.has(x.m.messageId))
    .sort((a, b) => a.ts - b.ts);

  let created = 0, appended = 0, maxTs = checkpoint;
  for (const { m, ts } of queue) {
    maxTs = Math.max(maxTs, ts);
    const from = parseSender(m.sender ?? "");
    const outbound = isTeam(from.email);
    // The team's reply goes to the customer (the first address outside the team); mail only between colleagues is not a ticket.
    const counterpart = outbound
      ? parseSender([...`${m.to ?? ""},${headerValue(m.payload, "to")},${headerValue(m.payload, "cc")}`.split(",")].find((x) => { const e = parseSender(x).email; return e && !isTeam(e); }) ?? "")
      : from;
    const email = counterpart.email;
    if (!email || isTeam(email)) continue;
    if (/(no-?reply|do-?not-?reply|mailer-daemon|notifications?@)/i.test(email)) continue;
    if (isBlocked(email, blocked)) continue; // the organization's block list (Settings)

    const { data: dupe } = await db.from("messages").select("id").eq("gmail_message_id", m.messageId).limit(1).maybeSingle();
    if (dupe) continue;

    const fullText = messageBody(m);
    const files = gmailAttachments(m);
    const quote = splitQuote(fullText);
    const bodyText = cleanBody(quote.body);
    const ref = freshdeskRef(fullText);
    const orders = orderNumbers(`${m.subject ?? ""}\n${fullText}`);
    const sentAt = new Date(ts).toISOString();
    // Everyone on the email (sender, To, Cc), for "whose mail" filters (a catchall inbox gets the whole company's mail).
    const recipients = [...new Set(`${from.email} ${m.to ?? ""} ${headerValue(m.payload, "to")} ${headerValue(m.payload, "cc")}`.toLowerCase().match(/[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}/g) ?? [])].filter((x) => x !== support);

    // Same conversation: any message already in this Gmail thread, else the same Freshdesk ticket.
    const { data: inThread } = await db
      .from("messages").select("ticket_id, tickets!inner(org_id)").eq("gmail_thread_id", m.threadId).eq("tickets.org_id", org).limit(1).maybeSingle();
    let ticketId: string | null = (inThread?.ticket_id as string) ?? null;
    if (!ticketId && ref) {
      const { data } = await db.from("tickets").select("id").eq("org_id", org).eq("external_ref", ref).limit(1).maybeSingle();
      ticketId = data?.id ?? null;
    }
    if (!ticketId) {
      const { data } = await db.from("tickets").select("id").eq("org_id", org).eq("gmail_thread_id", m.threadId).maybeSingle();
      ticketId = data?.id ?? null;
    }

    // Gmail starts a new thread when a reply's subject is changed: follow the
    // reply's own link to the email it answers. Customers' split-off emails only join a thread that was closed.
    if (!ticketId && simple) {
      const linked = await linkedTicket(db, inbox, org, m);
      if (linked && (outbound || linked.thread_closed_at)) ticketId = linked.id;
    }

    const repliesToCustomer = !!(outbound && quote.quoted && quote.header && quoteSender(quote.header) === email);
    // A new email the team sends from Gmail (not a reply) is not a ticket, as in Freshdesk.
    // If the person answers, their reply creates the ticket below, starting with this email from the quote.
    if (!ticketId && outbound && !repliesToCustomer) continue;

    let { data: contact } = await db.from("contacts").select("id").eq("org_id", org).eq("email", email).maybeSingle();
    if (!contact) contact = (await db.from("contacts").insert({ org_id: org, email, full_name: counterpart.name }).select("id").single()).data;
    if (!contact) continue;

    // Someone answered a standalone email from the team: the ticket starts with that email (from the quote), then their answer.
    if (!ticketId && !outbound && quote.quoted && quote.header && isTeam(quoteSender(quote.header) ?? "")) {
      const at = quoteDate(quote.header, new Date(ts)) ?? new Date(ts - 60_000);
      const t = await createTicket(db, {
        subject: (m.subject || "(no subject)").replace(/^((re|fw|fwd)\s*:\s*)+/i, ""), body: cleanBody(quote.quoted), contact_id: contact.id, channel: "email",
        assignee_id: defaultAgent?.id ?? null, from_email: support, org_id: org, status: "open", direction: "outbound", recovered: true,
        external_ref: ref, order_numbers: orders, quiet: true, created_at: at.toISOString(), recipients,
        gmail: { thread_id: m.threadId, message_id: m.messageId, sent_at: at.toISOString(), to: email },
      });
      ticketId = t.id;
      created++;
    }

    // The team replied to an email Gmail never saw (sent to Freshdesk directly): rebuild that customer
    // email from the quote, so the ticket starts with the customer and the reply follows it.
    if (!ticketId && repliesToCustomer && quote.quoted && quote.header) {
      const at = quoteDate(quote.header, new Date(ts)) ?? new Date(ts - 60_000);
      const t = await createTicket(db, {
        subject: (m.subject || "(no subject)").replace(/^((re|fw|fwd)\s*:\s*)+/i, ""), body: cleanBody(quote.quoted), contact_id: contact.id, channel: "email",
        assignee_id: defaultAgent?.id ?? null, from_email: email, org_id: org, status: "open", recovered: true,
        external_ref: ref, order_numbers: orders, quiet: importing, ...(importing ? { created_at: at.toISOString() } : {}), recipients,
        gmail: { thread_id: m.threadId, message_id: m.messageId, sent_at: at.toISOString(), to: support },
      });
      ticketId = t.id;
      created++;
    }

    if (ticketId) {
      const { data: ticket } = await db
        .from("tickets").select("id, ticket_number, subject, status, assignee_id, first_responded_at, external_ref, order_numbers, last_customer_msg_at, thread_closed_at, channel, priority, resolution_due_at, recipients, type_id").eq("id", ticketId).single();
      if (!ticket) continue;
      // Information-only conversations (a bank's daily alerts share one thread): new alerts are kept, nothing reopens.
      const quietThread = !!ticket.thread_closed_at || !!(ticket.type_id && settings?.auto_resolve_types?.includes(ticket.type_id));
      let reopened = false;
      const patch: Record<string, unknown> = {
        gmail_last_message_id: m.messageId,
        order_numbers: [...new Set([...(ticket.order_numbers ?? []), ...orders])],
        recipients: [...new Set([...(ticket.recipients ?? []), ...recipients])],
        ...(ticket.external_ref || !ref ? {} : { external_ref: ref }),
      };
      if (outbound) {
        Object.assign(patch, { last_agent_msg_at: sentAt, ...(ticket.first_responded_at ? {} : { first_responded_at: sentAt }) });
        const ownWords = quote.header && quote.body === fullText.trim() ? "" : quote.body; // nothing typed above the quote
        const close = simple && closesThread(ownWords);
        let answered = simple && !["resolved", "closed"].includes(ticket.status) && (!ticket.last_customer_msg_at || Date.parse(ticket.last_customer_msg_at) <= ts);
        if (answered) { // forwarding it to a colleague is not an answer: it must reach someone who wrote in this conversation
          const { data: wrote } = await db.from("messages").select("from_email").eq("ticket_id", ticket.id).eq("direction", "inbound");
          const reached = `${m.to ?? ""} ${headerValue(m.payload, "to")} ${headerValue(m.payload, "cc")}`.toLowerCase();
          answered = !wrote?.length || wrote.some((w) => w.from_email && reached.includes(w.from_email.toLowerCase()));
        }
        if (close || answered) {
          if (!["resolved", "closed"].includes(ticket.status)) {
            Object.assign(patch, { status: "resolved", resolved_at: sentAt });
            await db.from("ticket_events").insert({ ticket_id: ticket.id, event_type: "status_change", detail: { field: "status", from: ticket.status, to: "resolved", reason: close ? "thread_closed" : "team_reply" }, created_at: sentAt });
          }
          if (close) patch.thread_closed_at = sentAt;
        } else if (ticket.status === "new") patch.status = "open"; // a reply keeps the status, as in Freshdesk
      } else if (!quietThread) { // closed or information-only thread: the email is kept on the ticket, nothing else happens
        patch.last_customer_msg_at = sentAt;
        if (ticket.status === "resolved" || ticket.status === "closed") {
          reopened = true;
          Object.assign(patch, { status: "open", reopened_at: sentAt, resolved_at: null, closed_at: null });
          if (ticket.channel === "outbound_email" && !ticket.resolution_due_at) { // an email we started: the clock starts with their answer
            const policy = await slaPolicy(db, ticket.priority, org);
            if (policy) patch.resolution_due_at = dueDates(sentAt, policy).resolution_due_at;
          }
          await db.from("ticket_events").insert({ ticket_id: ticket.id, event_type: "reopen", detail: { reason: "customer_reply" }, created_at: sentAt });
        } else if (ticket.status === "pending") patch.status = "open";
      }
      await db.from("tickets").update(patch).eq("id", ticket.id);
      await db.from("messages").insert({
        ticket_id: ticket.id, direction: outbound ? "outbound" : "inbound", from_email: from.email, to_email: outbound ? email : (m.to ?? support),
        body_text: bodyText, gmail_message_id: m.messageId, gmail_thread_id: m.threadId, sent_at: sentAt, created_at: sentAt, attachments: files,
      });
      // Simple desk: a team reply just takes the ticket off the list, so nobody is told about their own answer.
      if (!importing && !(simple && outbound) && !(!outbound && quietThread)) {
        const who = counterpart.name || email;
        if (!outbound) {
          await notifyTicket(db, ticket, reopened ? "reopened" : "customer_reply",
            reopened ? `#${ticket.ticket_number} reopened: ${who} replied` : `${who} replied on #${ticket.ticket_number}`, bodyText || m.subject, null, org);
        } else {
          // Sent straight from Gmail (Kestrel's own replies are skipped above as duplicates).
          const { data: sender } = await db.from("profiles").select("id, full_name").eq("org_id", org).eq("email", from.email).maybeSingle();
          await notifyTicket(db, ticket, "agent_reply", `${sender?.full_name || from.email} replied on #${ticket.ticket_number} (from Gmail)`, bodyText, sender?.id ?? null, org);
        }
      }
      appended++;
    } else {
      await createTicket(db, {
        subject: (m.subject || "(no subject)").replace(/^((re|fw|fwd)\s*:\s*)+/i, ""), body: bodyText, contact_id: contact.id, channel: "email",
        assignee_id: defaultAgent?.id ?? null, from_email: from.email, org_id: org,
        status: "open", direction: outbound ? "outbound" : "inbound",
        external_ref: ref, order_numbers: orders, quiet: importing, recipients,
        ...(importing ? { created_at: sentAt } : {}),
        gmail: { thread_id: m.threadId, message_id: m.messageId, sent_at: sentAt, to: outbound ? email : (m.to ?? support), attachments: files },
      });
      created++;
    }
  }

  // Never move the checkpoint backwards (an import starts earlier than it).
  const mark = { last_internal_date: Math.max(maxTs, Number(state?.last_internal_date ?? 0)), last_synced_at: new Date().toISOString() };
  if (inbox.fromEnv) await db.from("gmail_sync_state").update(mark).eq("id", 1);
  else await db.from("org_inboxes").update(mark).eq("org_id", inbox.orgId);

  // Flag SLA breaches on tickets still waiting.
  const now = new Date().toISOString();
  const cols = "id, ticket_number, subject, assignee_id";
  const late1 = (await db.from("tickets").update({ is_first_response_breached: true }).eq("org_id", org)
    .in("status", ["new", "open", "pending"]).is("first_responded_at", null).lt("first_response_due_at", now).eq("is_first_response_breached", false).select(cols)).data ?? [];
  const late2 = (await db.from("tickets").update({ is_resolution_breached: true }).eq("org_id", org)
    .in("status", ["new", "open", "pending"]).is("resolved_at", null).lt("resolution_due_at", now).eq("is_resolution_breached", false).select(cols)).data ?? [];
  // Each breach is flagged once, so each is notified once.
  for (const t of late1) await notifyTicket(db, t, "sla_breach", `#${t.ticket_number} missed its first-response time`, t.subject, null, org);
  for (const t of late2) await notifyTicket(db, t, "sla_breach", `#${t.ticket_number} is past its resolution time`, t.subject, null, org);

  return { scanned: messages.length, considered: queue.length, created, appended };
}
