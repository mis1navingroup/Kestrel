// Pure text helpers for email import (no app imports, so unit tests can load them).
import { htmlToText } from "./matcher.ts";

/** Gmail gives some emails (store/app notifications) only as HTML: show their text, not their code. */
export const emailText = (raw: string) => (/<(html|body|div|table|td|p|br)\b/i.test(raw) ? htmlToText(raw).text : raw);

type Part = { mimeType?: string; filename?: string; headers?: { name: string; value: string }[]; body?: { data?: string; attachmentId?: string; size?: number }; parts?: Part[] };
export const headerValue = (payload: Part | undefined, name: string) => (payload?.headers ?? []).find((x) => x.name.toLowerCase() === name)?.value ?? "";

/** Message-IDs this email answers: its direct parent, the thread's first email and the latest ones in between. */
export function replyRefs(payload?: Part): string[] {
  const ids = (s: string) => [...s.matchAll(/<([^<>\s]+)>/g)].map((x) => x[1]);
  const refs = ids(headerValue(payload, "references"));
  return [...new Set([...ids(headerValue(payload, "in-reply-to")), ...refs.slice(0, 1), ...refs.slice(-3)])];
}

export type FileRef = { name: string; type: string; size: number; gmail_attachment_id?: string; storage_path?: string };

/** The files attached to a Gmail message (not the logos and signature images inside the HTML). */
export function gmailAttachments(m: { payload?: Part; attachmentList?: { filename?: string; mimeType?: string; attachmentId?: string; size?: number }[] }): FileRef[] {
  const out: FileRef[] = [];
  const walk = (p?: Part) => {
    if (!p) return;
    const inline = (p.headers ?? []).some((h) => /^content-disposition$/i.test(h.name) && /^\s*inline/i.test(h.value))
      && (p.headers ?? []).some((h) => /^content-id$/i.test(h.name));
    if (p.filename && p.body?.attachmentId && !inline)
      out.push({ name: p.filename, type: p.mimeType || "application/octet-stream", size: p.body.size ?? 0, gmail_attachment_id: p.body.attachmentId });
    p.parts?.forEach(walk);
  };
  walk(m.payload);
  if (!out.length) for (const a of m.attachmentList ?? [])
    if (a.filename && a.attachmentId) out.push({ name: a.filename, type: a.mimeType || "application/octet-stream", size: a.size ?? 0, gmail_attachment_id: a.attachmentId });
  return out;
}
/**
 * The email's own text. Gmail's messageText glues the plain and HTML copies together (so text
 * showed twice); this reads one copy from the MIME parts: HTML converted to text, else plain.
 */
export function messageBody(m: { payload?: Part; messageText?: string; preview?: { body?: string } }) {
  const find = (p: Part | undefined, type: string): string | null => {
    if (!p) return null;
    if (p.mimeType === type && p.body?.data) return Buffer.from(p.body.data, "base64url").toString("utf8");
    for (const c of p.parts ?? []) { const r = find(c, type); if (r) return r; }
    return null;
  };
  const html = find(m.payload, "text/html");
  if (html) return htmlToText(html).text;
  return find(m.payload, "text/plain") ?? emailText(m.messageText ?? m.preview?.body ?? "");
}

/** Freshdesk ticket number quoted in its emails ("…/helpdesk/tickets/42238"). */
export const freshdeskRef = (text: string) => text.match(/helpdesk\/tickets\/(\d+)/)?.[1] ?? null;
/** Store order numbers like "#TR1240541". */
export const orderNumbers = (text: string) => [...new Set((text.match(/\bTR\d{6,}\b/gi) ?? []).map((o) => o.toUpperCase()))];

// "On <date>, <someone> wrote:" — mail apps (Freshdesk especially) wrap it over several lines.
const ATTRIBUTION = /(^|\n)[ \t>]*On\b([\s\S]{0,300}?)\bwrote:[ \t]*/;

/** Splits a message into what is new and the first quoted message under "On … wrote:". */
export function splitQuote(text: string): { body: string; header: string | null; quoted: string | null } {
  const m = text.match(ATTRIBUTION);
  if (!m) return { body: text.trim(), header: null, quoted: null };
  const body = text.slice(0, m.index).trim();
  const rest = text.slice(m.index! + m[0].length).replace(/^[ \t]*> ?/gm, "");
  return {
    body: body || text.trim(),
    header: `On ${m[2]} wrote:`.replace(/\s+/g, " ").replace(/\s+,/g, ","),
    quoted: splitQuote(rest).body || null, // only the first quoted message, not the whole chain
  };
}
/** Drops the quoted history so each message shows only what is new. */
export const stripQuoted = (text: string) => splitQuote(text).body;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** Date in a quote header ("On Mon, 14 Dec at 2:38 PM …"), read as India time; the year defaults to the reply's. */
export function quoteDate(header: string, replyAt: Date): Date | null {
  let day = 0, mon = -1, yr: number | null = null;
  for (const m of header.matchAll(/\b(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?,?\s*(\d{4})?|\b([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})\b,?\s*(\d{4})?/g)) {
    const name = (m[2] ?? m[4]).toLowerCase();
    if (!MONTHS.includes(name)) continue;
    mon = MONTHS.indexOf(name); day = Number(m[1] ?? m[5]); yr = m[3] || m[6] ? Number(m[3] ?? m[6]) : null;
    break;
  }
  if (mon < 0 || !day) return null;
  const t = header.match(/(\d{1,2}):(\d{2})\s*([ap]\.?m\.?)?/i);
  let h = t ? Number(t[1]) : 0;
  const min = t ? Number(t[2]) : 0;
  if (t?.[3]) { const pm = /p/i.test(t[3]); h = h === 12 ? (pm ? 12 : 0) : pm ? h + 12 : h; }
  const at = (y: number) => new Date(Date.UTC(y, mon, day, h, min) - 330 * 60_000);
  let d = at(yr ?? replyAt.getUTCFullYear());
  if (yr == null && d > replyAt) d = at(replyAt.getUTCFullYear() - 1); // "14 Dec" quoted in a January reply
  return d;
}
/** Email address in a quote header, if any. */
export const quoteSender = (header: string) => header.match(/<([^>\s]+@[^>\s]+)>/)?.[1]?.toLowerCase() ?? null;

/** Removes Freshdesk's machinery from a message (ticket link line, "42358:895385" marker) and extra blank lines. */
export const cleanBody = (text: string) => text
  .replace(/Ticket: https?:\/\/\S*freshdesk\.com\/helpdesk\/tickets\/\d+[ \t]*\n?/gi, "")
  .replace(/^[ \t]*\d+:\d+[ \t]*$/gm, "")
  .replace(/[ \t]+$/gm, "")
  .replace(/\n{3,}/g, "\n\n")
  .trim();
