// Checks the addresses and the attachment sent with a reply, forward or new email.
import { HttpError, text } from "@/lib/api";
import type { Attachment } from "@/lib/ticket-service";
import { MAX_ATTACHMENT_MB } from "@/lib/tickets";

const EMAIL = /^[^\s@,;<>"()]+@[^\s@,;<>"()]+\.[^\s@,;<>"()]+$/;

/** Addresses from a list or a "a@x.com, b@y.com" text. */
export function emailList(v: unknown, label: string, max = 20) {
  const list = (Array.isArray(v) ? v : String(v ?? "").split(/[,;\s]+/)).map((x) => String(x).trim().toLowerCase()).filter((x, i, a) => x && a.indexOf(x) === i);
  if (list.length > max) throw new HttpError(400, `${label} can have up to ${max} addresses`);
  const bad = list.find((x) => !EMAIL.test(x));
  if (bad) throw new HttpError(400, `${label}: "${bad.slice(0, 80)}" is not an email address`);
  return list;
}

/** {name, type, data (base64)} -> the file, or null when there is none. */
export function attachmentFrom(v: unknown): Attachment | null {
  if (!v) return null;
  const a = v as Record<string, unknown>;
  const data = Buffer.from(String(a.data ?? ""), "base64");
  if (!data.length) throw new HttpError(400, "The attachment is empty");
  if (data.length > MAX_ATTACHMENT_MB * 1024 * 1024) throw new HttpError(400, `Attachments can be up to ${MAX_ATTACHMENT_MB} MB`);
  return { name: text(a.name, "File name", { required: true, max: 200 })!.replace(/[\\/]/g, "_"), type: text(a.type, "File type", { max: 120 }) || "application/octet-stream", data };
}
