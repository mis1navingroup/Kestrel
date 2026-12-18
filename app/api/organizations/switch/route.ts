import { route, readJson, uuid, requireAdmin, audit, HttpError } from "@/lib/api";
import { createAdminClient } from "@/lib/supabase/admin";

// POST /api/organizations/switch {org_id} — an admin opens another organization they were given access to.
export const POST = route(async (req, ctx) => {
  requireAdmin(ctx);
  const org_id = uuid((await readJson(req)).org_id, "Organization", { required: true })!;
  const admin = createAdminClient();
  const { data: ok } = await admin.from("org_access").select("org_id").eq("profile_id", ctx.me.id).eq("org_id", org_id).maybeSingle();
  if (!ok) throw new HttpError(403, "You don't have access to that organization");
  const { error } = await admin.from("profiles").update({ active_org_id: org_id }).eq("id", ctx.me.id);
  if (error) throw new HttpError(400, error.message);
  await audit(ctx, "organization", org_id, "switch", { org_id: ctx.me.org_id }, { org_id }); // recorded in the organization now open
  return { ok: true };
});
