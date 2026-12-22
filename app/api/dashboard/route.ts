import { route, must, HttpError } from "@/lib/api";
import { customFilters } from "@/lib/ticket-query";
import { UNRESOLVED } from "@/lib/tickets";

// GET /api/dashboard?day_start=<local midnight ISO>&channel=&cf_<field id>=
// Counts come from the database; the browser buckets timestamps into its own time zone.
export const GET = route(async (req, { db, me }) => {
  const sp = new URL(req.url).searchParams;
  const dayStartRaw = sp.get("day_start");
  if (!dayStartRaw || Number.isNaN(Date.parse(dayStartRaw))) throw new HttpError(400, "day_start is required");
  const dayStart = new Date(dayStartRaw);
  const dayEnd = new Date(dayStart.getTime() + 86_400_000).toISOString();
  const yesterday = new Date(dayStart.getTime() - 86_400_000).toISOString();
  const now = new Date().toISOString();
  const channel = sp.get("channel");
  const custom = await customFilters(db, sp, me.org_id);

  const base = () => {
    const q = db.from("tickets").select("id", { count: "exact", head: true }).in("status", UNRESOLVED);
    custom(q); // filters are added to q in place
    return channel ? q.eq("channel", channel) : q;
  };
  const rows = (cols: string) => {
    const q = db.from("tickets").select(cols);
    custom(q);
    return channel ? q.eq("channel", channel) : q;
  };

  const [unresolved, overdue, dueToday, open, pending, unassigned, created, resolved, responded, workload] = await Promise.all([
    base(),
    // Same rules as Freshdesk's dashboard: overdue/due today go by the resolution time; on-hold tickets
    // have their clock paused, so they are never overdue (checked against Freshdesk's live numbers);
    // unassigned leaves on-hold tickets out.
    base().neq("status", "pending").lt("resolution_due_at", now),
    base().neq("status", "pending").gte("resolution_due_at", dayStart.toISOString()).lt("resolution_due_at", dayEnd), // whole day, even once past (as Freshdesk)
    base().in("status", ["new", "open"]),
    base().eq("status", "pending"),
    base().neq("status", "pending").is("assignee_id", null),
    rows("created_at").gte("created_at", yesterday).limit(5000),
    rows("resolved_at, resolution_due_at, assignee_id").gte("resolved_at", dayStart.toISOString()).limit(5000),
    rows("created_at, first_responded_at").gte("first_responded_at", dayStart.toISOString()).limit(5000),
    rows("assignee_id, type_id, status, first_responded_at, first_response_due_at, resolution_due_at").in("status", UNRESOLVED).limit(10000),
  ]);
  for (const r of [unresolved, overdue, dueToday, open, pending, unassigned]) if (r.error) throw new HttpError(400, r.error.message);

  return {
    kpis: {
      unresolved: unresolved.count ?? 0, overdue: overdue.count ?? 0, duetoday: dueToday.count ?? 0,
      open: open.count ?? 0, pending: pending.count ?? 0, unassigned: unassigned.count ?? 0,
    },
    created: must(created),
    resolvedToday: must(resolved),
    respondedToday: must(responded),
    workload: must(workload),
  };
});
