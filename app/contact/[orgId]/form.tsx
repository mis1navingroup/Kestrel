"use client";
import { useState } from "react";
import { api } from "@/components/kit";

export function ContactUs({ orgId, types }: { orgId: string; types: { id: string; name: string }[] }) {
  const [state, setState] = useState<"form" | "busy" | "sent">("form");
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.currentTarget));
    setState("busy"); setError(null);
    try { await api("POST", `/api/public/contact/${orgId}`, body); setState("sent"); }
    catch (err) { setError((err as Error).message); setState("form"); }
  };
  if (state === "sent") return (
    <div className="contactform" role="status">
      <h2>Thank you</h2>
      <p>We&apos;ve received your message and will reply to you by email.</p>
      <button className="cf-send" onClick={() => setState("form")}>Send another message</button>
    </div>
  );
  return (
    <form className="contactform" onSubmit={submit}>
      <input name="email" type="email" required maxLength={200} autoComplete="email" placeholder="Email *" aria-label="Email" />
      <input name="name" maxLength={100} autoComplete="name" placeholder="Name" aria-label="Name" />
      <label>Query Type *<select name="type_id" required defaultValue=""><option value="" disabled>Choose one</option>{types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
      <input name="subject" maxLength={250} placeholder="Subject" aria-label="Subject" />
      <textarea name="message" rows={6} required maxLength={10000} placeholder="Message * (if it's about an order, please add your order number)" aria-label="Message" />
      <div className="cf-trap" aria-hidden="true"><input name="website" tabIndex={-1} autoComplete="off" /></div>
      {error ? <p className="cf-error" role="alert">{error}</p> : null}
      <button className="cf-send" disabled={state === "busy"}>{state === "busy" ? "Sending…" : "Send message"}</button>
    </form>
  );
}
