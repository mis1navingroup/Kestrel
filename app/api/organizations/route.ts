import { route, readJson, text, requireAdmin, audit, isEmail, must, HttpError, type Row } from "@/lib/api";
import { createAdminClient } from "@/lib/supabase/admin";

// GET /api/organizations — yours, plus ones you set up
export const GET = route(async (_req, { db, me }) => {
  const orgs = must<Row[]>(await db.from("organizations").select("id, name, created_by, created_at").order("created_at"));
  const { data: people } = await createAdminClient().from("profiles").select("org_id").in("org_id", orgs.map((o) => o.id));
  return { rows: orgs.map((o) => ({ ...o, mine: o.id === me.org_id, people: (people ?? []).filter((p) => p.org_id === o.id).length })) };
});

// POST /api/organizations {name, admin_name, admin_email, admin_password} (admins)
// Creates a separate organization with its own data and its first admin login.
export const POST = route(async (req, ctx) => {
  requireAdmin(ctx);
  const b = await readJson(req);
  const name = text(b.name, "Organization name", { required: true, max: 120 })!;
  const full_name = text(b.admin_name, "Admin name", { required: true, max: 120 })!;
  const email = text(b.admin_email, "Admin email", { required: true, max: 200 })!.toLowerCase();
  if (!isEmail(email)) throw new HttpError(400, "Admin email is not valid");
  const password = String(b.admin_password ?? "");
  if (password.length < 8) throw new HttpError(400, "Password must be at least 8 characters");

  const admin = createAdminClient();
  const { data: org, error } = await admin.from("organizations").insert({ name, created_by: ctx.me.id }).select("id, name").single();
  if (error || !org) throw new HttpError(400, error?.message ?? "Could not create the organization");
  try {
    // Starting setup copied from yours: SLA targets, groups and ticket types.
    const [sla, groups, types] = await Promise.all([
      admin.from("sla_policies").select("name, priority, first_response_minutes, resolution_minutes, is_active").eq("org_id", ctx.me.org_id),
      admin.from("groups").select("name").eq("org_id", ctx.me.org_id),
      admin.from("ticket_types").select("name").eq("org_id", ctx.me.org_id),
    ]);
    for (const [table, rows] of [["sla_policies", sla.data], ["groups", groups.data], ["ticket_types", types.data]] as const) {
      if (rows?.length) {
        const { error: e } = await admin.from(table).insert(rows.map((r) => ({ ...r, org_id: org.id })));
        if (e) throw new Error(e.message);
      }
    }
    const { data: u, error: ue } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name, org_id: org.id } });
    if (ue || !u.user) throw new Error(ue?.message ?? "Could not create the login");
    await admin.from("profiles").update({ full_name, email, role: "admin", org_id: org.id }).eq("id", u.user.id);
    // Whoever sets it up can switch to it (and back).
    await admin.from("org_access").upsert([org.id, ctx.me.home_org_id].map((org_id) => ({ profile_id: ctx.me.id, org_id })), { onConflict: "profile_id,org_id", ignoreDuplicates: true });
  } catch (e) {
    await admin.from("organizations").delete().eq("id", org.id); // nothing half-made is left behind
    throw new HttpError(400, e instanceof Error ? e.message : "Could not create the organization");
  }
  await audit(ctx, "organization", org.id, "create", null, { name, admin_email: email });
  return org;
});
