// Server-side plumbing shared by every API route: auth, errors, input
// validation and the audit trail.
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// supabase-js without generated DB types: rows are untyped.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;
export type DB = Awaited<ReturnType<typeof createClient>>;
export type Profile = { id: string; full_name: string | null; email: string | null; role: "admin" | "agent"; is_active: boolean;
  /** The organization open now (an admin with access can switch). */ org_id: string;
  /** The organization this login belongs to. */ home_org_id: string };
export type Ctx = { db: DB; me: Profile };

type Handler<P> = (req: Request, ctx: Ctx, params: P) => Promise<unknown>;

/** Wraps an authenticated API handler: session check, JSON out, errors -> status codes. */
export function route<P = Record<string, string>>(fn: Handler<P>) {
  return async (req: Request, opts: { params: Promise<P> }) => {
    try {
      const db = await createClient();
      const { data: { user } } = await db.auth.getUser();
      if (!user) throw new HttpError(401, "Not signed in");
      // current_org() is what every database policy uses, so the API and the policies can't disagree.
      const [{ data: me }, { data: org }] = await Promise.all([
        db.from("profiles").select("id, full_name, email, role, is_active, org_id").eq("id", user.id).single(),
        db.rpc("current_org"),
      ]);
      if (!me || !me.is_active) throw new HttpError(403, "Your account is disabled");
      const out = await fn(req, { db, me: { ...me, org_id: org ?? me.org_id, home_org_id: me.org_id } as Profile }, await opts.params);
      return out instanceof Response ? out : NextResponse.json(out ?? { ok: true });
    } catch (e) {
      return errorResponse(e);
    }
  };
}

export function errorResponse(e: unknown) {
  if (e instanceof HttpError) return NextResponse.json({ error: e.message }, { status: e.status });
  console.error("[api]", e);
  return NextResponse.json({ error: e instanceof Error ? e.message : "Something went wrong" }, { status: 500 });
}

/** Unwraps a supabase result: DB errors -> 400 (or 404 for "no rows"), optional not-found check. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function must<T = any>(res: { data: unknown; error: { message: string; code?: string } | null }, notFound?: string): T {
  if (res.error) throw new HttpError(res.error.code === "PGRST116" ? 404 : 400, notFound && res.error.code === "PGRST116" ? notFound : res.error.message);
  if (res.data == null && notFound) throw new HttpError(404, notFound);
  if (res.data == null) throw new HttpError(404, "Not found");
  return res.data as T;
}

export async function readJson<T = Record<string, unknown>>(req: Request): Promise<T> {
  try {
    const v = await req.json();
    if (!v || typeof v !== "object") throw new Error();
    return v as T;
  } catch {
    throw new HttpError(400, "Request body must be JSON");
  }
}

export function requireAdmin(ctx: Ctx) {
  if (ctx.me.role !== "admin") throw new HttpError(403, "Only admins can do that");
}

// ---- input validation -------------------------------------------------
export function text(v: unknown, field: string, opts: { required?: boolean; max?: number } = {}): string | null {
  if (v === undefined || v === null || v === "") {
    if (opts.required) throw new HttpError(400, `${field} is required`);
    return null;
  }
  if (typeof v !== "string" && typeof v !== "number") throw new HttpError(400, `${field} must be text`);
  const s = String(v).trim();
  if (opts.required && !s) throw new HttpError(400, `${field} is required`);
  if (opts.max && s.length > opts.max) throw new HttpError(400, `${field} must be at most ${opts.max} characters`);
  return s || null;
}
export function oneOf<T extends string>(v: unknown, field: string, allowed: readonly T[]): T {
  if (!allowed.includes(v as T)) throw new HttpError(400, `${field} must be one of: ${allowed.join(", ")}`);
  return v as T;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function uuid(v: unknown, field: string, opts: { required?: boolean } = {}): string | null {
  if (v === undefined || v === null || v === "") {
    if (opts.required) throw new HttpError(400, `${field} is required`);
    return null;
  }
  if (typeof v !== "string" || !UUID.test(v)) throw new HttpError(400, `${field} is not a valid id`);
  return v;
}
export const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

// ---- audit trail ------------------------------------------------------
/** Records who changed what (before -> after). Never blocks the change itself. */
export async function audit(ctx: Ctx, entity: string, entityId: string, action: string, before?: unknown, after?: unknown) {
  const { error } = await ctx.db.from("audit_log").insert({
    entity, entity_id: entityId, action, actor_id: ctx.me.id, before: before ?? null, after: after ?? null,
  });
  if (error) console.error("[audit]", error.message);
}

/** Only the keys whose values changed, as {before, after}. */
export function diff<T extends Record<string, unknown>>(before: T, patch: Partial<T>) {
  const b: Record<string, unknown> = {}, a: Record<string, unknown> = {};
  for (const k of Object.keys(patch)) {
    if (JSON.stringify(before[k] ?? null) !== JSON.stringify(patch[k] ?? null)) {
      b[k] = before[k] ?? null;
      a[k] = patch[k] ?? null;
    }
  }
  return { before: b, after: a, changed: Object.keys(a).length > 0 };
}

export function csvResponse(filename: string, rows: unknown[][]) {
  const cell = (v: unknown) => {
    const s = String(v ?? "");
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return new Response("﻿" + rows.map((r) => r.map(cell).join(",")).join("\r\n"), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"` },
  });
}
