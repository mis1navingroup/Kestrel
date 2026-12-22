// Ticket rules shared by the API and the UI (no server imports here).

export const STATUSES = ["new", "open", "pending", "resolved", "closed"] as const;
export const UNRESOLVED = ["new", "open", "pending"] as const;
export const PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export const CHANNELS = ["email", "portal", "widget", "chat", "phone", "facebook", "instagram", "whatsapp", "shopify", "outbound_email"] as const;

/** Vercel refuses requests over 4.5 MB, and a file grows by a third on its way there. */
export const MAX_ATTACHMENT_MB = 3;
export type Status = (typeof STATUSES)[number];
export type Priority = (typeof PRIORITIES)[number];

export const VIEWS: Record<string, string> = {
  unresolved: "Unresolved tickets",
  overdue: "Overdue tickets",
  duetoday: "Due today",
  unassigned: "Unassigned tickets",
  mine: "My tickets",
  new: "New tickets",
  open: "Open tickets",
  pending: "On hold tickets",
  resolved: "Resolved tickets",
  closed: "Closed tickets",
  sent: "Sent emails",
  all: "All tickets",
};

export const SORTS: Record<string, string> = {
  created: "Date created",
  updated: "Last updated",
  priority: "Priority",
  due: "Due soonest",
};

export const PER_PAGE = 30;

/** Per-organization choices (organizations.settings). */
export type OrgSettings = {
  /** Unresolved tickets only; a team reply resolves; a reply line ending in "..." closes the thread; dashboard by type. */
  simple_desk?: boolean;
  /** Ticket type ids shown as boxes on that dashboard. */
  dashboard_types?: string[];
  /** Public website form at /contact/<organization id>. "freshdesk": each message also goes to the Freshdesk account in .env (set by the server owner, not in the app). */
  contact_form?: "on" | "freshdesk";
  /** People whose mail can be picked on the dashboard and ticket list: emails sent or copied to any of their addresses. */
  hods?: { name: string; emails: string[] }[];
  /** Information-only ticket type ids: new emails of these types arrive resolved, with no notifications. */
  auto_resolve_types?: string[];
  /** Email domains of the team ("navingroup.in"): mail from these counts as the team's, not a customer's (a catchall inbox). */
  team_domains?: string[];
};

/** The team's code word: a line of their own reply ends in exactly "..." (phones may turn it into "…"). Quoted emails below don't count. */
export const closesThread = (reply?: string | null) =>
  /(^|[^.…])(\.\.\.|…)[^\S\n]*$/m.test((reply ?? "").split(/^[^\S\n]*(?:>|\*?From:|-{2,}[^\S\n]*(?:Original|Forwarded))/im)[0]);

export const isUnresolved = (s: string) => (UNRESOLVED as readonly string[]).includes(s);

type DueFields = {
  status: string;
  first_responded_at: string | null;
  first_response_due_at: string | null;
  resolution_due_at: string | null;
  resolved_at?: string | null;
};

/** The deadline that matters now: first response until someone replies, then resolution. */
export const activeDue = (t: DueFields) => (t.first_responded_at ? t.resolution_due_at : t.first_response_due_at);

export function isOverdue(t: DueFields, now = Date.now()) {
  const due = activeDue(t);
  // On hold: the deadline clock is paused while waiting for the customer (as in Freshdesk).
  return isUnresolved(t.status) && t.status !== "pending" && !!due && new Date(due).getTime() < now;
}

export function duration(ms: number): string {
  ms = Math.abs(ms);
  const p = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (ms < 3_600_000) return p(Math.max(1, Math.round(ms / 60_000)), "minute");
  if (ms < 86_400_000) return p(Math.round(ms / 3_600_000), "hour");
  return p(Math.round(ms / 86_400_000), "day");
}

export function ago(iso: string | null | undefined, now = Date.now()) {
  if (!iso) return "—";
  const d = now - new Date(iso).getTime();
  return d < 60_000 ? "just now" : `${duration(d)} ago`;
}

export function slaLabel(t: DueFields, now = Date.now()): { text: string; overdue: boolean } {
  if (!isUnresolved(t.status)) {
    const label = t.status === "closed" ? "Closed" : "Resolved";
    return { text: t.resolved_at ? `${label} ${ago(t.resolved_at, now)}` : label, overdue: false };
  }
  if (t.status === "pending") return { text: "On hold, waiting for the customer", overdue: false };
  const due = activeDue(t);
  if (!due) return { text: "No deadline", overdue: false };
  const ms = new Date(due).getTime() - now;
  const what = t.first_responded_at ? "Resolution" : "First response";
  return ms < 0
    ? { text: `${what} overdue by ${duration(ms)}`, overdue: true }
    : { text: `${what} due in ${duration(ms)}`, overdue: false };
}

/** Keyword-based starting priority for new tickets; agents can always change it. */
export function classifyPriority(text: string): Priority {
  const t = text.toLowerCase();
  const has = (words: string[]) => words.some((w) => t.includes(w));
  if (has(["legal", "lawyer", "chargeback", "fraud", "dispute", "court", "police", "consumer forum", "scam"])) return "urgent";
  if (has(["refund", "urgent", "asap", "immediately", "broken", "defective", "damaged", "not working", "complaint",
    "cancel", "wrong", "missing", "return", "worst", "angry", "escalate"])) return "high";
  if (has(["delivery", "shipping", "delay", "exchange", "size", "order status", "tracking", "warranty", "payment", "invoice"])) return "medium";
  return "low";
}

/** Due dates from an SLA policy, measured from when the ticket was created. */
export function dueDates(createdAt: string | Date, policy: { first_response_minutes: number; resolution_minutes: number }) {
  const t = new Date(createdAt).getTime();
  return {
    first_response_due_at: new Date(t + policy.first_response_minutes * 60_000).toISOString(),
    resolution_due_at: new Date(t + policy.resolution_minutes * 60_000).toISOString(),
  };
}

/** Timestamp side-effects of a status change. */
export function statusPatch(from: string, to: string, now = new Date().toISOString()) {
  const p: Record<string, string | null> = { status: to };
  if (to === "resolved") p.resolved_at = now;
  if (to === "closed") { p.closed_at = now; }
  if ((from === "resolved" || from === "closed") && isUnresolved(to)) {
    p.reopened_at = now;
    p.resolved_at = null;
    p.closed_at = null;
    p.thread_closed_at = null; // reopening by hand lets the thread in again
  }
  return p;
}

/** Freshdesk's relative date filters ("today", "7" = last 7 days, "overdue", "8h"…) as [from, to) in local time. */
export function dateWindow(choice: string, now = new Date()): [Date | null, Date | null] {
  const day = new Date(now); day.setHours(0, 0, 0, 0);
  const plus = (d: Date, ms: number) => new Date(d.getTime() + ms), D = 86_400_000;
  switch (choice) {
    case "today": return [day, plus(day, D)];
    case "yesterday": return [plus(day, -D), day];
    case "tomorrow": return [plus(day, D), plus(day, 2 * D)];
    case "month": return [new Date(day.getFullYear(), day.getMonth(), 1), null];
    case "overdue": return [null, now];
    case "8h": return [now, plus(now, 8 * 3_600_000)];
    case "week": return [now, plus(now, 7 * D)];
    default: return /^\d+$/.test(choice) ? [plus(now, -Number(choice) * D), null] : [null, null];
  }
}

/** True when an address is on the block list: the exact address, or its domain as @domain. */
export const isBlocked = (email: string, patterns: string[]) => {
  const e = email.toLowerCase();
  return patterns.some((p) => (p.startsWith("@") ? e.endsWith(p) : e === p));
};
