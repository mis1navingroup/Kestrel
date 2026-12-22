// Guesses a new ticket's type from its words, the way each company's team labelled past emails.
// TRUEREVO: checked against its 144 Freshdesk tickets. Navin Group: built from the MIS sheet (Jun–Dec 2026).
// A rule only applies when the ticket's org has that type, so one list serves every org.
// ponytail: keyword rules; swap in the AI agent if accuracy stops being good enough.
// The optional third part matches the sender's address (bank alerts, portals), on the first pass only.
const RULES: [type: string, words: RegExp, from?: RegExp][] = [
  // TRUEREVO (shop orders)
  ["Incorrect order received", /\b(wrong|incorrect|different) (item|product|colou?r|order|article)s?\b|\bincorrect order/i],
  ["Product Defects", /\b(defect|defective|damaged?|torn|tear|hole|stitch(ing)?|broken|faulty|quality issue|fad(ed|ing))/i],
  // Size problems are filed as returns/exchanges by the team, not as incorrect orders.
  ["Returns/Exchanges", /\b(return|exchange|refund|replace(ment)?|wrong size|size (issue|change|mismatch)|too (small|big|tight|loose)|oversize|undersize)/i],
  ["Shipping/Tracking Inquiry", /\b(where'?s my|where is my|not (yet )?(been )?(received|delivered)|haven'?t (yet )?received|order status|status of (my )?order|update on (my )?order|track(ing)?|awb|in transit|out for delivery|non.?delivery|pickup scheduled|deliver|courier|shipment|shipping|dispatch|delay)/i],
  ["Business/Partnership Inquiry", /\b(collaborat|partnership|sponsor|influencer|wholesale|bulk order|distribut|vendor|supplier|manufacturer|proposal|marketing services|website design|backlink)/i],
  ["Career Inquiry", /\b(job|career|intern(ship)?|vacanc|hiring|resume|cv|opening)\b/i],

  // Navin Group (staffing payroll). Newsletters first: they mention salary, hiring and the rest.
  ["General", /^(automatic reply|out of office)|unsubscribe|view (this|it|the) (email|message|content)|in your browser|newsletter|webinar|\bno-?reply@/i],
  ["F&F", /\b(f\s?(&|and|n)\s?f|fnf|ful+\s*(and|&|n)\s*fa?i?nal|final settle|handover|no[-\s]?claim|settlement report|resign|relieving|releaving|experience (letter|certificate)|last working day|separation|discontinu|exit)/i],
  ["Attendance", /\b(att[ea]nd[ae]n[cs]e|punch|miss[-\s]?punch|regulari[sz]|lop|absent|weekly off)/i],
  ["Mapping", /\b(approver|reporting manager|reporting|mapping|line manager)\b/i],
  ["Expense", /\b(expens|expanse|reimburs|ta\s?\/?\s?da|tada|claim|night stay|conveyance)/i],
  ["Statutory Compliance", /\b(invoice|po|purchase order|vikrix|kronos?|epfo?|pf|uan|esic?|wc policy|workmen|gst|lwf|compliance|checklist|clms|credit note|bill)\b/i],
  ["Insurance", /\b(insurance|mediclaim|medical (card|policy)|gmc|gpa)\b/i],
  ["Salary", /\b(sall?ary|salaray|wages?|payment advice|utr|pay ?slip|ctc|arrears?|deduction|increment|payment)/i],
  ["Software", /\b(log ?in|app|application|staffing ?go|staffingo|credentials?|password|otp|portal|error)\b/i],
  ["Onboarding", /\b(offer letter|appointment letter|on ?board|joining|joinee|bgv|background verification|cv|manpower|recruit|interview|candidate)/i],
  ["Leave", /\bleaves?\b/i],
  ["Other", /\bform\s?16\b/i],
  // Navin Group (catchall of the whole company). Information-only mail first: it mentions every topic.
  ["Invoices & Billing", /\b(rejected|not reflecting|discrepanc|mismatch)/i],
  ["Newsletters & Promotions", /unsubscribe|webinar|newsletter|register (now|to attend)|holiday|festive|discount|\d+ new tenders?|tender results|upcoming mdps|subs?criptions?\b|see just how far|wishes you|conference|summit|pavilion|\bexpo\b|recently posted|in your network|\d+% off|our gift to you|welcome aboard|bumper housie/i, /canva\.com|tenderdetail|amaindia|emailer\.|@engage\.|@news(letter)?\.|openai\.com|linkedin\.com|indianchemicalnews|allianceexpo|softlinkglobal|cii\.in|tradeindia|grammarly|quillbot|eurekaforbes|hlag\.com|cmacgm|tenders247|eauctions|mails\.org|unitedsmes|ourtreasury|mmaglobal|aumcap|prasadityaidea/i],
  ["OTPs & Portal Notifications", /\botp\b|one.?time password|verification code|requested password|forgot password|password (reset|expir)|security alert|failed attempts|^(approved|sent|submitted) - |service sheet|has been (approved|sent|submitted|received|paid|processed)|degradation|happening now|inviting you to a video call|^automatic reply|out of office|delivery status notification|undeliverable|report generated|daily summary|attendance report - |status of your recent request|complete your onboarding|action required: \d+ overdue|invited you to sign|^ep created|cancellation ep|right ship agency on/i, /ariba\.com|ondemand\.com|accounts\.google\.com|googlemail\.com|jiosign|read\.ai|myspeedpost|appstaffinggo|positiivplus/i],
  ["Bank & Investment Alerts", /withdrawal|account balance|credit card|debit card|demat|folio|mutual fund|purchase receipt|provisional credit|thank you for investing|transactions? (in|alert|on)|statement of account|e-?statement|margin statement|contract note|trades executed|payment successful|\bsip\b/i, /bank|kfintech|cdsl|nsdl|axisdirect|axissecurities|camsonline|zerodha|nse\.co|mnclgroup|razorpay|binarycapital|bandhanamc/i],
  ["Payment Follow-up", /outstanding|over ?due|pending payment|release of (pending )?payment|payment (follow|reminder|status|pending|due|request|receipt|deduction)|advance payment|usage charges|po mapping|ledger|reconcil|remittance|\butr\b/i],
  ["Tenders & RFQs", /tender|\bbids?\b|gem\/|\brfq|\brfp\b|quotation|enquiry|\bquotes?\b|corrigendum|\beoi\b/i, /gem\.gov\.in/i],
  ["Invoices & Billing", /invoice|\binv\b|inv\.? no|billing|\bbills?\b|checklist key|credit note|debit note|purchase order|\bpo\b|\birn\b|\bses\b/i],
  ["Tax & Compliance", /\bgst|\btds\b|income ?tax|\bitr\b|audit|compliance|labour|\bclra\b|licen[cs]e|statutory|\broc\b|refund failure|(^|[^a-z])egm([^a-z]|$)|commissioner|apr submission|disinvestment/i, /incometax\.gov|gst\.gov|\.gov\.in$/i],
  ["Recruitment", /applied for|candidate|resume|\bcv\b|interview|hiring|recruit|vacanc|job (opening|application)|employment verification|background verification|ready to join|offer letter/i, /workindia|naukri|iscreening|apna\.co|indeed|ritepickhr/i],
  ["HR & Manpower", /gate pass/i],
  ["Shipping & Containers", /container|\bb\/?l\b|bl (no|draft)|\bcro\b|iso tank|tank no|vessel|booking|vanning|stuffing|shipping bill|\bimport|\bexport|re-?import|cargo|\bport\b|\bcfs\b|\bicd\b|freight|delivery order|\blolo\b|\bdctf\b|\bm\/v\b|heavy damage|\blc no/i],
  ["Fleet & Vehicles", /vehicle|truck|trailer|driver|\btrips?\b|transport|fitness|\bpuc\b|permit|\btoll|diesel|\bfuel|tyre|\bgps\b|device disconnect|speed violation|odometer|e-?way ?bill|\blr\b|\bgj ?\d/i, /fleetx|starcomplc/i],
  ["HR & Manpower", /resign|relieving|joining|onboard|attendance|\bleaves?\b|sick|absent|manpower|deployment|wage|salary|payroll|employee|\bemp id|uniform|\bpf\b|esic|bonus|appraisal|notice period|f\s?&\s?f|no claim|gratuity|\bnoc\b|experience letter|toolbox talk|\bclms\b/i],
];

/** Type name, or null when no rule fits (the agent picks one). `types` = the org's type names; omitted = all rules. */
export function guessType(subject: string | null, body: string | null, types?: string[], from?: string | null): string | null {
  const has = (t: string) => !types || types.includes(t);
  const rules = RULES.filter(([t]) => has(t));
  const full = `${subject ?? ""}\n${(body ?? "").slice(0, 1500)}`;
  // Subject first: bodies carry quoted trails that mention every topic.
  const sender = (from ?? "").toLowerCase();
  for (const [i, text] of [subject ?? "", full].entries()) for (const [type, words, by] of rules) if (words.test(text) || (i === 0 && by && sender && by.test(sender))) return type;
  return has("Question") && /\?|\b(how|what|which|can i|do you|is there)\b/i.test(full) ? "Question" : null;
}
