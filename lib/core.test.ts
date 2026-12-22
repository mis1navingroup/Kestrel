// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCsv, csvObjects } from "./csv.ts";
import { score, pickAnswer, htmlToText } from "./matcher.ts";
import { guessPlace } from "./place-guess.ts";
import { isOverdue, slaLabel, statusPatch, classifyPriority, dueDates, activeDue, dateWindow, isBlocked, closesThread } from "./tickets.ts";

test("csv: quotes, escaped quotes, commas and newlines inside cells", () => {
  assert.deepEqual(parseCsv('name,email\r\n"Doe, Jane","a""b@x.com"\n"multi\nline",z\n\n'), [
    ["name", "email"], ["Doe, Jane", 'a"b@x.com'], ["multi\nline", "z"],
  ]);
  assert.deepEqual(csvObjects("ï»¿Name,Email\nAna,ana@x.com"), [{ name: "Ana", email: "ana@x.com" }]);
});

test("sla: overdue uses resolution deadline once someone replied", () => {
  const now = Date.parse("2026-01-10T12:00:00Z");
  const past = "2026-01-10T11:00:00Z", future = "2026-01-12T00:00:00Z";
  assert.equal(isOverdue({ status: "open", first_responded_at: null, first_response_due_at: past, resolution_due_at: future }, now), true);
  assert.equal(isOverdue({ status: "open", first_responded_at: past, first_response_due_at: past, resolution_due_at: future }, now), false);
  assert.equal(isOverdue({ status: "resolved", first_responded_at: null, first_response_due_at: past, resolution_due_at: past }, now), false);
  assert.equal(isOverdue({ status: "pending", first_responded_at: past, first_response_due_at: past, resolution_due_at: past }, now), false); // on hold: clock paused
  assert.equal(activeDue({ status: "open", first_responded_at: past, first_response_due_at: past, resolution_due_at: future }), future);
  assert.match(slaLabel({ status: "open", first_responded_at: null, first_response_due_at: past, resolution_due_at: future }, now).text, /First response overdue by 1 hour/);
  assert.deepEqual(dueDates("2026-01-10T00:00:00Z", { first_response_minutes: 60, resolution_minutes: 1440 }), {
    first_response_due_at: "2026-01-10T01:00:00.000Z", resolution_due_at: "2026-01-11T00:00:00.000Z",
  });
});

test("status changes set and clear timestamps", () => {
  assert.equal(statusPatch("open", "resolved", "T").resolved_at, "T");
  assert.deepEqual(statusPatch("closed", "open", "T"), { status: "open", reopened_at: "T", resolved_at: null, closed_at: null, thread_closed_at: null });
  assert.equal(statusPatch("open", "pending", "T").reopened_at, undefined);
});

test("priority keywords", () => {
  assert.equal(classifyPriority("Chargeback filed"), "urgent");
  assert.equal(classifyPriority("Need a refund"), "high");
  assert.equal(classifyPriority("Where is my delivery"), "medium");
  assert.equal(classifyPriority("hello"), "low");
});

test("matcher: picks the best source, stems, falls back to null", () => {
  assert.ok(score("how do I reset my password", "Resetting your password") >= 1);
  assert.equal(score("what time is it", "Refund request for order"), 0);
  const k = [
    { id: "1", kind: "qa" as const, title: "How long does a refund take?", content: "5-7 days" },
    { id: "2", kind: "url" as const, title: "Shipping", content: "Intro text that is long enough to count.\n\nWe ship to 40 countries worldwide with tracked delivery." },
  ];
  const wf = [{ id: "w", name: "Human", trigger: "Customer asks to speak with a human agent", steps: [{ type: "handoff", text: "ok" }] }];
  assert.deepEqual(pickAnswer("when will my refund arrive", k, wf), { kind: "text", text: "5-7 days", source: { kind: "qa", id: "1", title: "How long does a refund take?" } });
  assert.equal((pickAnswer("which countries do you ship to", k, wf) as { text: string }).text, "We ship to 40 countries worldwide with tracked delivery.");
  assert.equal(pickAnswer("I want to speak to a human", k, wf)?.kind, "workflow");
  assert.equal(pickAnswer("hello there", k, wf), null);
});

test("html to text", () => {
  const r = htmlToText("<html><head><title> Help </title><style>x{}</style></head><body><p>One &amp; two</p><script>bad()</script><p>Three</p></body></html>");
  assert.equal(r.title, "Help");
  assert.equal(r.text, "One & two\n\nThree");
});

import { freshdeskRef, orderNumbers, stripQuoted } from "./ingest-text.ts";
test("email lineage helpers", () => {
  assert.equal(freshdeskRef("Ticket: https://x.freshdesk.com/helpdesk/tickets/42238\n"), "42238");
  assert.deepEqual(orderNumbers("Re: Non delivery - #TR1240541, also tr1240541 and #TR1240621"), ["TR1240541", "TR1240621"]);
  assert.equal(stripQuoted("Got it, thanks.\n\nOn Mon, Nov 30, 2026 at 12:15 PM REVO <support@x.com> wrote:\n> old"), "Got it, thanks.");
  assert.equal(stripQuoted("Need S size\n\nOn Sat, 5 Dec at 12:47 PM , Asha\nRao <a@b.com> wrote:\nold"), "Need S size");
  assert.equal(stripQuoted("no quote here"), "no quote here");
});

import { emailText, cleanBody } from "./ingest-text.ts";
test("html-only emails become readable text", () => {
  const t = emailText("<!DOCTYPE html><html><head><style>body{margin:0}</style></head><body><h2>Exchange Request Received</h2><p>Order #TR1240724<br>Size S</p></body></html>");
  assert.equal(t, "Exchange Request Received\n\nOrder #TR1240724\nSize S");
  assert.equal(emailText("plain reply, 2 < 3"), "plain reply, 2 < 3");
});

import { splitQuote, quoteDate, quoteSender, messageBody } from "./ingest-text.ts";
test("quoted history: split, date and sender (Freshdesk wraps the header over lines)", () => {
  const reply = "Sir, the shipment is delayed.\nRegards, Team\n\nOn\nMon, 14 Dec at 2:38 PM\n, Asha Rao <ARao@example.com> wrote:\n\nI have not received TR1240787.\n\nOn Sun, 13 Dec at 1:00 PM , X <x@y.com> wrote:\nolder";
  const q = splitQuote(reply);
  assert.equal(q.body, "Sir, the shipment is delayed.\nRegards, Team");
  assert.equal(q.quoted, "I have not received TR1240787.");
  assert.equal(quoteSender(q.header!), "arao@example.com");
  const at = new Date("2026-12-16T05:38:00Z");
  assert.equal(quoteDate(q.header!, at)?.toISOString(), "2026-12-14T09:08:00.000Z");
  assert.equal(quoteDate("On Mon, Nov 30, 2026 at 12:15 PM REVO <s@t.com> wrote:", at)?.toISOString(), "2026-11-30T06:45:00.000Z");
  assert.equal(quoteDate("On Mon, 30 Nov, 2026, 3:06 pm Asha Rao, <m@g.com> wrote:", at)?.toISOString(), "2026-11-30T09:36:00.000Z");
  assert.equal(quoteDate("On Thu, 31 Dec at 9:00 AM , A <a@b.com> wrote:", new Date("2027-01-02T00:00:00Z"))?.getUTCFullYear(), 2026);
});
test("message body uses one MIME copy, not plain + html glued", () => {
  const b64 = (s: string) => Buffer.from(s).toString("base64url");
  const m = { messageText: "Hi there Hi there<div>Hi there</div>", payload: { mimeType: "multipart/alternative", parts: [
    { mimeType: "text/plain", body: { data: b64("Hi there") } }, { mimeType: "text/html", body: { data: b64("<div>Hi <b>there</b></div>") } }] } };
  assert.equal(messageBody(m), "Hi there");
  assert.equal(messageBody({ messageText: "plain only" }), "plain only");
});

test("cleanBody drops an inline Freshdesk ticket link", () => {
  assert.equal(cleanBody("Hi Asha, Ticket: https://truerevo-india.freshdesk.com/helpdesk/tickets/42358 Thank you"), "Hi Asha, Thank you");
});

test("Freshdesk date filters become time windows", () => {
  const now = new Date(2026, 11, 16, 15, 0);
  const day = new Date(2026, 11, 16).getTime(), D = 86_400_000;
  assert.deepEqual(dateWindow("today", now).map((d) => d?.getTime() ?? null), [day, day + D]);
  assert.deepEqual(dateWindow("yesterday", now).map((d) => d?.getTime() ?? null), [day - D, day]);
  assert.deepEqual(dateWindow("overdue", now).map((d) => d?.getTime() ?? null), [null, now.getTime()]);
  assert.deepEqual(dateWindow("7", now).map((d) => d?.getTime() ?? null), [now.getTime() - 7 * D, null]);
  assert.deepEqual(dateWindow("bogus", now), [null, null]);
});

import { guessType } from "./ticket-type-guess.ts";
test("new tickets get the type the team would pick", () => {
  assert.equal(guessType("Where's my order?", ""), "Shipping/Tracking Inquiry");
  assert.equal(guessType("Wrong size received", "I got S instead of XL"), "Returns/Exchanges");
  assert.equal(guessType("Wrong Item Received", "I ordered the tank but got shorts"), "Incorrect order received");
  assert.equal(guessType("Collaboration proposal", "sponsor our event"), "Business/Partnership Inquiry");
  assert.equal(guessType("Security alert", "A new sign-in on Windows", ["Returns/Exchanges", "Shipping/Tracking Inquiry", "Question"]), null);
  // Navin Group: only its own types are considered; the subject wins over the quoted trail.
  const navin = ["F&F", "Insurance", "Attendance", "Mapping", "Expense", "Statutory Compliance", "Salary", "Software", "Onboarding", "Leave", "General"];
  const n = (s: string, b = "") => guessType(s, b, navin);
  assert.equal(n("F&F No Claim - Vishal Singh", "salary pending"), "F&F");
  assert.equal(n("Delay in salary", "invoice raised"), "Salary");
  assert.equal(n("Request for Approver Change"), "Mapping");
  assert.equal(n("Unable to approve the misspunch"), "Attendance");
  assert.equal(n("Pending TADA for September 2025"), "Expense");
  assert.equal(n("NEW PO No.2801125435"), "Statutory Compliance");
  assert.equal(n("Mediclaim card 2026-2027"), "Insurance");
  assert.equal(n("Navin, you have a good eye", "Get salary insights. Unsubscribe"), "General");
  assert.equal(n("Where's my order?"), null);
  // Navin Group catchall: the sender counts too, information-only mail is told apart from work.
  const ng = ["Invoices & Billing", "Payment Follow-up", "Shipping & Containers", "Fleet & Vehicles", "Tenders & RFQs", "HR & Manpower", "Recruitment", "Tax & Compliance", "Bank & Investment Alerts", "OTPs & Portal Notifications", "Newsletters & Promotions", "Other"];
  const g = (s: string, from = "x@client.com") => guessType(s, "", ng, from);
  assert.equal(g("Invoice SHPL/132/26-27 Rejected", "no@ansmtp.ariba.com"), "Invoices & Billing");
  assert.equal(g("Sent - Invoice SHPL/1146/26-27 - to Adani", "no@ansmtp.ariba.com"), "OTPs & Portal Notifications");
  assert.equal(g("Account Balance - Daily", "alerts@kotak.bank.in"), "Bank & Investment Alerts");
  assert.equal(g("A holiday menu from your notes?", "x@engage.canva.com"), "Newsletters & Promotions");
  assert.equal(g("Urgent Request for Release of Pending Payment – November 2026"), "Payment Follow-up");
  assert.equal(g("Bid # GEM/2026/B/8386870: Corrigendum issued on GeM", "x@gem.gov.in"), "Tenders & RFQs");
  assert.equal(g("BL DRAFT : CRO FOR 1 TANKS // HAZIRA - ANTWERP"), "Shipping & Containers");
  assert.equal(g("FITNESS renewal is due soon for Vehicle GJ05BX7601", "x@fleetx.ai"), "Fleet & Vehicles");
  assert.equal(g("Request for Port Entry & Gate Pass – APSEZ Mundra"), "HR & Manpower");
  assert.equal(g("Resignation letter - Satish Nayak (Lab Boy)"), "HR & Manpower");
  assert.equal(g("Action required: Chaudhari laxmi applied for Jr.Accountant role", "x@workindia.in"), "Recruitment");
  assert.equal(g("GST AUDIT NOTICE DOCUMENTS REQUIRED FOR FY 2023-2024"), "Tax & Compliance");
  assert.equal(g("NFASL_EGM not filed"), "Tax & Compliance");
  assert.equal(g("SIGNED CONTRACT: GFL/NAV GUJARAT"), null); // "Nav Gujarat" is the company, not a fund NAV
  assert.equal(g("Spreadsheet shared with you: Incident Summary", "drive-shares-noreply@google.com"), null);
});

import { gmailAttachments } from "./ingest-text.ts";
test("email attachments are listed, signature logos are not", () => {
  const m = { payload: { parts: [
    { mimeType: "text/plain", body: { data: "aGk" } },
    { mimeType: "image/jpeg", filename: "damaged.jpg", body: { attachmentId: "A1", size: 2048 }, headers: [{ name: "Content-Disposition", value: "attachment; filename=damaged.jpg" }] },
    { mimeType: "image/png", filename: "logo.png", body: { attachmentId: "A2", size: 900 }, headers: [{ name: "Content-Disposition", value: "inline" }, { name: "Content-ID", value: "<logo>" }] },
  ] } };
  assert.deepEqual(gmailAttachments(m), [{ name: "damaged.jpg", type: "image/jpeg", size: 2048, gmail_attachment_id: "A1" }]);
});

test("block list matches an address or a whole domain", () => {
  assert.equal(isBlocked("PostMaster@adani.com", ["postmaster@adani.com"]), true);
  assert.equal(isBlocked("anyone@adani.com", ["@adani.com"]), true);
  assert.equal(isBlocked("x@notadani.com", ["@adani.com"]), false);
  assert.equal(isBlocked("x@adani.com", ["y@adani.com"]), false);
});

test("three full stops at the end of a line of the team's reply close the thread", () => {
  const sign = "\n\nRegards,\nKalgi Shah\nPrint only if necessary.. Save Paper..";
  for (const s of ["Done...", "Dear Sir,\nSalary is paid...  ", "Done\n...", "Paidâ€¦", "Paid...\r"]) assert.ok(closesThread(s + sign), s);
  for (const s of ["Done", "Done.", "Done..", "Done....", "Wait... we are checking", "", "Ok\n> please help...", "Ok\nFrom: a@b.co\nplease help...", "Ok\n---------- Forwarded message ---------\nhelp..."]) assert.ok(!closesThread(s + sign), s);
  assert.ok(!closesThread(null));
});

test("location and zone come from the place named, not from signatures", () => {
  const F = [{ id: "L", label: "Location", kind: "dropdown", options: ["Gujarat", "Punjab", "Telangana", "Jammu and Kashmir"] }, { id: "Z", label: "Zone", kind: "dropdown", options: ["Northern", "Southern", "Western"] }];
  assert.deepEqual(guessPlace("Salary", "I work at Ambuja, Ludhiana.", F), { L: "Punjab", Z: "Northern" });
  assert.deepEqual(guessPlace("Salary", "Please help\nSouth wing, Shantigram, Ahmedabad - 382421, Gujarat", F), {}, "head office address");
  assert.deepEqual(guessPlace("Salary", "Transfer from Surat to Ludhiana", F), {}, "two places: leave it to the team");
  assert.deepEqual(guessPlace("Salary", "Srinagar Colony, Banjara Hills\nhyderabad@x.com", F), {});
  assert.deepEqual(guessPlace("Salary in Surat", "hi", []), {});
});
