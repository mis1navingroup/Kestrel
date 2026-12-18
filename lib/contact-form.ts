// The public website contact form: which organization it belongs to, and the copy sent to Freshdesk.
import { HttpError } from "@/lib/api";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrgSettings } from "@/lib/tickets";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The organization's form (name, query types), or 404 when it has none. */
export async function contactForm(orgId: string) {
  if (!UUID.test(orgId)) throw new HttpError(404, "This form doesn't exist");
  const db = createAdminClient();
  const [{ data: org }, { data: types }] = await Promise.all([
    db.from("organizations").select("id, name, settings").eq("id", orgId).maybeSingle(),
    db.from("ticket_types").select("id, name").eq("org_id", orgId).order("name"),
  ]);
  const mode = (org?.settings as OrgSettings | undefined)?.contact_form;
  if (!org || !mode) throw new HttpError(404, "This form doesn't exist");
  return { id: org.id as string, name: org.name as string, toFreshdesk: mode === "freshdesk", types: (types ?? []) as { id: string; name: string }[] };
}

/** Makes the same ticket in Freshdesk (source 9 = its own website form) and returns its number. */
export async function copyToFreshdesk(t: { email: string; name: string | null; subject: string; body: string; type: string }) {
  const host = (process.env.FRESHDESK_DOMAIN ?? "").replace(/^https?:\/\//, "").replace(/\/.*$/, ""), key = process.env.FRESHDESK_API_KEY;
  if (!host || !key) throw new Error("Freshdesk is not set up on this server");
  const html = t.body.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br/>");
  const res = await fetch(`https://${host.includes(".") ? host : `${host}.freshdesk.com`}/api/v2/tickets`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from(`${key}:X`).toString("base64")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email: t.email, ...(t.name ? { name: t.name } : {}), subject: t.subject, description: html, type: t.type, status: 2, priority: 1, source: 9 }),
    signal: AbortSignal.timeout(10_000),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.id) throw new Error(`Freshdesk answered ${res.status}: ${JSON.stringify(json?.errors ?? json?.message ?? json ?? "").slice(0, 300)}`);
  return String(json.id);
}
