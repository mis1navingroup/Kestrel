import { route, readJson, uuid, requireAdmin, audit, must, HttpError } from "@/lib/api";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrgSettings } from "@/lib/tickets";

// PATCH /api/organizations/settings {simple_desk?: boolean, dashboard_types?: [type ids]} (admins) — the organization that is open now
export const PATCH = route(async (req, ctx) => {
  requireAdmin(ctx);
  const b = await readJson(req);
  const before = must<{ settings: OrgSettings }>(await ctx.db.from("organizations").select("settings").eq("id", ctx.me.org_id).single()).settings;
  const after: OrgSettings = { ...before };
  if ("simple_desk" in b) after.simple_desk = b.simple_desk === true;
  if ("dashboard_types" in b) {
    if (!Array.isArray(b.dashboard_types) || b.dashboard_types.length > 100) throw new HttpError(400, "Types must be a list");
    const ids = b.dashboard_types.map((x: unknown) => uuid(x, "Type", { required: true })!);
    const mine = must<{ id: string }[]>(await ctx.db.from("ticket_types").select("id")).map((t) => t.id);
    if (ids.some((x) => !mine.includes(x))) throw new HttpError(400, "Unknown type");
    after.dashboard_types = [...new Set(ids)];
  }
  must(await createAdminClient().from("organizations").update({ settings: after }).eq("id", ctx.me.org_id).select("id").single());
  await audit(ctx, "organization", ctx.me.org_id, "settings", before, after);
  return after;
});
