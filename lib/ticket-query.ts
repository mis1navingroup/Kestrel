// Builds the ticket list query from URL filters (list page and CSV export share it).
import { HttpError, type Ctx } from "@/lib/api";
import { PRIORITIES, STATUSES, UNRESOLVED, VIEWS, PER_PAGE, type OrgSettings } from "@/lib/tickets";

export const TICKET_COLUMNS =
  "id, ticket_number, subject, status, priority, channel, assignee_id, group_id, type_id, created_at, updated_at, " +
  "first_response_due_at, resolution_due_at, first_responded_at, resolved_at, last_customer_msg_at, last_agent_msg_at, gmail_thread_id, external_ref, order_numbers, tags, " +
  "starred, custom, contacts(id, full_name, email), groups(name), ticket_types(name)";

const iso = (v: string | null, field: string) => {
  if (!v) return null;
  if (Number.isNaN(Date.parse(v))) throw new HttpError(400, `${field} must be a date`);
  return new Date(v).toISOString();
};

/** Custom fields: cf_<field id>=value (dropdowns take several, comma-separated; text matches part of the value). */
export async function customFilters(db: Ctx["db"], sp: URLSearchParams, orgId?: string) {
  const cf = [...sp.keys()].filter((k) => k.startsWith("cf_") && sp.get(k)?.trim());
  const defs = cf.length ? (await db.from("ticket_fields").select("id, kind")).data ?? [] : [];
  // hod=<name>: mail sent by, to or copied to any address of that person (the organization's settings list them).
  const hodName = sp.get("hod")?.trim();
  const hod = hodName && orgId
    ? ((await db.from("organizations").select("settings").eq("id", orgId).single()).data?.settings as OrgSettings | undefined)?.hods?.find((h) => h.name === hodName)
    : undefined;
  if (hodName && !hod) throw new HttpError(400, `No one called "${hodName}" in this organization's people list`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the filter chain changes builder types as it goes
  return (q: any) => {
    if (hod) q = q.overlaps("recipients", hod.emails.map((e) => e.toLowerCase()));
    for (const k of cf) {
      const f = defs.find((x: { id: string }) => x.id === k.slice(3));
      if (!f) continue;
      const v = sp.get(k)!.trim(), col = `custom->>${f.id}`;
      if (f.kind === "dropdown") q = q.in(col, v.split(",").map((x) => x.trim()).filter(Boolean));
      else if (f.kind === "text") q = q.ilike(col, `%${v.replace(/[%_\\]/g, " ")}%`);
      else if (f.kind === "checkbox") q = v === "true" ? q.eq(col, "true") : q.or(`${col}.is.null,${col}.eq.false`);
      else q = q.eq(col, v);
    }
    return q;
  };
}

export async function ticketQuery(ctx: Ctx, sp: URLSearchParams, { paged }: { paged: boolean }) {
  const view = VIEWS[sp.get("view") ?? ""] ? sp.get("view")! : "unresolved";
  const now = new Date().toISOString();
  const dayEnd = iso(sp.get("day_end"), "day_end") ?? new Date(Date.now() + 86_400_000).toISOString();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the filter chain changes builder types as it goes
  let q: any = ctx.db.from("tickets").select(TICKET_COLUMNS, { count: "exact" });

  const statuses = (sp.get("status") ?? "").split(",").filter(Boolean);
  if (statuses.some((x) => !(STATUSES as readonly string[]).includes(x))) throw new HttpError(400, "Unknown status");
  // A status filter replaces the view's own status rule (as in Freshdesk).
  if (!statuses.length && view !== "all" && view !== "sent" && !(STATUSES as readonly string[]).includes(view)) q = q.in("status", UNRESOLVED);
  if (!statuses.length && (STATUSES as readonly string[]).includes(view)) q = q.eq("status", view);
  if (view === "unassigned") q = q.neq("status", "pending").is("assignee_id", null);
  if (view === "sent") q = q.eq("channel", "outbound_email"); // emails the team started, whatever their status
  if (view === "mine") q = q.eq("assignee_id", ctx.me.id);
  // Same rules as the dashboard (and Freshdesk).
  // On-hold tickets have their deadline clock paused, so they are never overdue or due (as in Freshdesk).
  if (view === "overdue") q = q.neq("status", "pending").lt("resolution_due_at", now);
  if (view === "duetoday") q = q.neq("status", "pending").gte("resolution_due_at", new Date(Date.parse(dayEnd) - 86_400_000).toISOString()).lt("resolution_due_at", dayEnd); // whole day, as Freshdesk

  // Freshdesk-style filters: every list takes several comma-separated values ("none" = not set).
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const list = (k: string) => (sp.get(k) ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const ids = (k: string) => { const v = list(k); if (v.some((x) => x !== "none" && !UUID.test(x))) throw new HttpError(400, `Unknown ${k}`); return v; };
  const oneOfList = (k: string, allowed: readonly string[]) => { const v = list(k); if (v.some((x) => !allowed.includes(x))) throw new HttpError(400, `Unknown ${k}`); return v; };
  const byId = (col: string, v: string[]) => {
    const real = v.filter((x) => x !== "none");
    if (!v.includes("none")) q = q.in(col, real);
    else q = real.length ? q.or(`${col}.is.null,${col}.in.(${real.join(",")})`) : q.is(col, null);
  };
  for (const [k, col] of [["agent", "assignee_id"], ["group", "group_id"], ["type", "type_id"], ["contact", "contact_id"]] as const) {
    const v = ids(k); if (v.length) byId(col, v);
  }
  if (statuses.length) q = q.in("status", statuses);
  const priorities = oneOfList("priority", PRIORITIES); if (priorities.length) q = q.in("priority", priorities);
  const channels = list("channel"); if (channels.length) q = q.in("channel", channels);
  const tags = list("tag"); if (tags.length) q = q.overlaps("tags", tags);
  const companies = ids("company").filter((x) => x !== "none");
  if (companies.length) {
    const { data: cs } = await ctx.db.from("contacts").select("id").in("company_id", companies).limit(5000);
    q = q.in("contact_id", (cs ?? []).map((c: { id: string }) => c.id));
  }
  // Date windows: <column>_gte / <column>_lt (the browser turns "Today", "Last 7 days", "Overdue"… into times).
  for (const col of ["created_at", "closed_at", "resolved_at", "resolution_due_at", "first_response_due_at"]) {
    const from = iso(sp.get(`${col}_gte`), col), to = iso(sp.get(`${col}_lt`), col);
    if (from) q = q.gte(col, from);
    if (to) q = q.lt(col, to);
  }
  q = (await customFilters(ctx.db, sp, ctx.me.org_id))(q);
  const since = iso(sp.get("created_after"), "created_after");
  if (since) q = q.gte("created_at", since);

  // Free text: subject, #number, or the contact's name/email.
  const s = (sp.get("q") ?? "").replace(/[",()\\*%]/g, " ").trim().slice(0, 100);
  if (s) {
    const { data: cs } = await ctx.db.from("contacts").select("id")
      .or(`full_name.ilike."*${s}*",email.ilike."*${s}*"`).limit(200);
    const ors = [`subject.ilike."*${s}*"`];
    const n = Number(s.replace(/^#/, ""));
    if (Number.isInteger(n) && n > 0) ors.push(`ticket_number.eq.${n}`);
    if (cs?.length) ors.push(`contact_id.in.(${cs.map((c: { id: string }) => c.id).join(",")})`);
    q = q.or(ors.join(","));
  }

  switch (sp.get("sort")) {
    case "updated": q = q.order("updated_at", { ascending: false }); break;
    case "priority": q = q.order("priority", { ascending: false }).order("created_at", { ascending: false }); break;
    case "due": q = q.order("first_response_due_at", { ascending: true, nullsFirst: false }); break;
    default: q = q.order("created_at", { ascending: false });
  }

  const page = Math.max(0, Number(sp.get("page")) || 0);
  q = paged ? q.range(page * PER_PAGE, page * PER_PAGE + PER_PAGE - 1) : q.limit(10000);
  const { data, count, error } = await q;
  if (error) throw new HttpError(400, error.message);
  return { rows: data ?? [], total: count ?? 0, page, view };
}
