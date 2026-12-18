import { NextResponse } from "next/server";
import { errorResponse, HttpError, readJson, text, isEmail } from "@/lib/api";
import { contactForm, copyToFreshdesk } from "@/lib/contact-form";
import { orderNumbers } from "@/lib/ingest-text";
import { createAdminClient } from "@/lib/supabase/admin";
import { createTicket } from "@/lib/ticket-service";
import { isBlocked } from "@/lib/tickets";

// POST /api/public/contact/:orgId {email, name?, subject?, message, type_id, website (hidden trap)} — no login.
// Kestrel keeps the message first; Freshdesk gets a copy while it is still in use, and its failure never loses a message.
export async function POST(req: Request, { params }: { params: Promise<{ orgId: string }> }) {
  try {
    const form = await contactForm((await params).orgId);
    const b = await readJson(req);
    const email = text(b.email, "Email", { required: true, max: 200 })!.trim().toLowerCase();
    if (!isEmail(email)) throw new HttpError(400, "Please enter a valid email address");
    const name = text(b.name, "Name", { max: 100 })?.trim() || null;
    const type = form.types.find((t) => t.id === b.type_id);
    if (!type) throw new HttpError(400, "Please choose a query type");
    const subject = text(b.subject, "Subject", { max: 250 })?.trim() || type.name;
    const body = text(b.message, "Message", { required: true, max: 10000 })!.trim();
    if (!body) throw new HttpError(400, "Please write your message");

    const db = createAdminClient();
    const { data: blocked } = await db.from("blocked_senders").select("pattern").eq("org_id", form.id);
    // Robots fill the hidden field. They and blocked senders get the normal thank-you, so they don't try another way.
    if (b.website || isBlocked(email, (blocked ?? []).map((x) => x.pattern as string))) return NextResponse.json({ ok: true });

    let { data: contact } = await db.from("contacts").select("id").eq("org_id", form.id).eq("email", email).maybeSingle();
    // ponytail: counts saved tickets, not IP addresses; add Vercel Firewall rules if robots ever get through
    const recent = (minutes: number) => db.from("tickets").select("id", { count: "exact", head: true }).eq("org_id", form.id).eq("channel", "widget").gte("created_at", new Date(Date.now() - minutes * 60_000).toISOString());
    const [mine, everyone] = await Promise.all([contact ? recent(60).eq("contact_id", contact.id) : { count: 0 }, recent(10)]);
    if ((mine.count ?? 0) >= 5 || (everyone.count ?? 0) >= 40) throw new HttpError(429, "We've received several messages already. Please try again in a little while.");

    if (!contact) {
      const made = await db.from("contacts").insert({ org_id: form.id, email, full_name: name ?? email.split("@")[0] }).select("id").single();
      if (made.error) throw new Error(made.error.message);
      contact = made.data;
    }
    const { data: agent } = await db.from("profiles").select("id").eq("org_id", form.id).eq("role", "agent").eq("is_active", true).order("created_at").limit(1).maybeSingle();
    const t = await createTicket(db, {
      subject, body, contact_id: contact!.id, channel: "widget", type_id: type.id, assignee_id: agent?.id ?? null,
      from_email: email, org_id: form.id, order_numbers: orderNumbers(`${subject}\n${body}`),
    });

    if (form.toFreshdesk) {
      try {
        const id = await copyToFreshdesk({ email, name, subject, body, type: type.name });
        await db.from("tickets").update({ external_ref: id }).eq("id", t.id);
      } catch (e) {
        console.error("[contact form] not copied to Freshdesk:", e instanceof Error ? e.message : e);
        await db.from("messages").insert({ ticket_id: t.id, direction: "outbound", is_internal_note: true, body_text: "This website message could not be copied to Freshdesk. It is only here in Kestrel." });
      }
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (!(e instanceof HttpError)) { console.error("[contact form]", e); return NextResponse.json({ error: "Your message could not be sent. Please try again." }, { status: 500 }); }
    return errorResponse(e);
  }
}
