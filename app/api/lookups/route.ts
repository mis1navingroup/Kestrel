import { route, must } from "@/lib/api";
import { createAdminClient } from "@/lib/supabase/admin";
import { CHANNELS, PRIORITIES, STATUSES } from "@/lib/tickets";

// GET /api/lookups — everything the UI needs for menus: me, agents, groups, types, SLA, custom fields.
export const GET = route(async (_req, { db, me }) => {
  const [org, agents, groups, types, sla, fields, access] = await Promise.all([
    db.from("organizations").select("id, name, settings").eq("id", me.org_id).single(),
    db.from("profiles").select("id, full_name, email, role, is_active").order("full_name"),
    db.from("groups").select("id, name").order("name"),
    db.from("ticket_types").select("id, name").order("created_at"), // Freshdesk's order
    db.from("sla_policies").select("priority, first_response_minutes, resolution_minutes, is_active").order("first_response_minutes"),
    db.from("ticket_fields").select("id, label, kind, options").order("position").order("created_at"),
    me.role === "admin" ? createAdminClient().from("org_access").select("organizations(id, name)").eq("profile_id", me.id) : { data: [] },
  ]);
  return {
    me,
    org: must(org),
    // Organizations this login can switch between (empty for everyone without extra access).
    orgs: ((access.data ?? []) as unknown as { organizations: { id: string; name: string } }[]).map((a) => a.organizations).sort((a, b) => a.name.localeCompare(b.name)),
    agents: must(agents),
    groups: must(groups),
    types: must(types),
    sla: must(sla),
    fields: must(fields),
    statuses: STATUSES,
    priorities: PRIORITIES,
    channels: CHANNELS,
  };
});
