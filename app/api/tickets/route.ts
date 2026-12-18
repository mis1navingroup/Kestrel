import { route, readJson, text, uuid, oneOf, audit, must, HttpError } from "@/lib/api";
import { ticketQuery } from "@/lib/ticket-query";
import { createTicket } from "@/lib/ticket-service";
import { CHANNELS, PRIORITIES, STATUSES } from "@/lib/tickets";

// GET /api/tickets?view// GET /api/tickets?view&agent&group&priority&channel&contact&q&sort&page&created_after&day_endstatus// GET /api/tickets?view&agent&group&priority&channel&contact&q&sort&page&created_after&day_endagent// GET /api/tickets?view&agent&group&priority&channel&contact&q&sort&page&created_after&day_endgroup// GET /api/tickets?view&agent&group&priority&channel&contact&q&sort&page&created_after&day_endtype// GET /api/tickets?view&agent&group&priority&channel&contact&q&sort&page&created_after&day_endpriority// GET /api/tickets?view&agent&group&priority&channel&contact&q&sort&page&created_after&day_endchannel// GET /api/tickets?view&agent&group&priority&channel&contact&q&sort&page&created_after&day_endtag// GET /api/tickets?view&agent&group&priority&channel&contact&q&sort&page&created_after&day_endcompany// GET /api/tickets?view&agent&group&priority&channel&contact&q&sort&page&created_after&day_endcontact// GET /api/tickets?view&agent&group&priority&channel&contact&q&sort&page&created_after&day_endq// GET /api/tickets?view&agent&group&priority&channel&contact&q&sort&page&created_after&day_endsort// GET /api/tickets?view&agent&group&priority&channel&contact&q&sort&page&created_after&day_endpage&<date column>_gte/_lt&day_end (lists are comma-separated)
export const GET = route(async (req, ctx) => ticketQuery(ctx, new URL(req.url).searchParams, { paged: true }));

// POST /api/tickets — create a ticket on behalf of a contact
export const POST = route(async (req, ctx) => {
  const b = await readJson(req);
  const contact_id = uuid(b.contact_id, "Contact", { required: true })!;
  const contact = must(await ctx.db.from("contacts").select("id, email").eq("id", contact_id).single(), "Contact not found");
  const t = await createTicket(ctx.db, {
    subject: text(b.subject, "Subject", { required: true, max: 250 })!,
    body: text(b.body, "Description", { required: true, max: 20000 })!,
    contact_id,
    channel: oneOf(b.channel ?? "portal", "Source", CHANNELS.filter((c) => c !== "outbound_email")),
    priority: b.priority ? oneOf(b.priority, "Priority", PRIORITIES) : null,
    status: b.status ? oneOf(b.status, "Status", STATUSES) : "open",
    assignee_id: uuid(b.assignee_id, "Agent"),
    group_id: uuid(b.group_id, "Group"),
    type_id: uuid(b.type_id, "Type"),
    created_by: ctx.me.id,
    from_email: contact.email,
  }).catch((e: Error) => { throw new HttpError(400, e.message); });
  await audit(ctx, "ticket", t.id, "create", null, { ticket_number: t.ticket_number, subject: t.subject, contact_id });
  return t;
});
