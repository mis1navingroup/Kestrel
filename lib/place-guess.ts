// Fills an organization's "Location" (state) and "Zone" dropdowns from the places an email names. Agents can correct them.
// Only used by organizations that have those fields, and only with choices those fields offer.
const CITIES: Record<string, string> = {
  Gujarat: "ahmedabad|surat|vadodara|baroda|rajkot|gandhinagar|mundra|jamnagar|bhavnagar|hazira|dahej|bharuch|ankleshwar|vapi|kutch|bhuj|gandhidham|kandla|morbi|mehsana|sanand",
  Maharashtra: "mumbai|pune|nagpur|nashik|nasik|thane|aurangabad|kolhapur|solapur|navi mumbai|bhiwandi|gondia|tiroda|chandrapur|raigad",
  Rajasthan: "jaipur|jodhpur|udaipur|kota|ajmer|bikaner|alwar|bhiwadi|jaisalmer|kawai",
  "Madhya Pradesh": "bhopal|indore|gwalior|jabalpur|ujjain|singrauli|rewa|satna|katni|pithampur",
  Chhattisgarh: "raipur|bilaspur|bhilai|korba|raigarh|durg|ambikapur",
  "Uttar Pradesh": "lucknow|kanpur|noida|ghaziabad|varanasi|agra|meerut|prayagraj|allahabad|bareilly|gorakhpur|aligarh|jhansi",
  Uttarakhand: "dehradun|haridwar|rudrapur|haldwani|roorkee", Haryana: "gurgaon|gurugram|faridabad|panipat|ambala|karnal|hisar|rohtak|sonipat|manesar",
  Punjab: "ludhiana|amritsar|jalandhar|patiala|bathinda|mohali", Delhi: "new delhi", "Himachal Pradesh": "shimla|baddi|solan|barmana|darlaghat",
  "Jammu and Kashmir": "jammu|srinagar(?! colony)|kashmir", Bihar: "patna|muzaffarpur|bhagalpur|darbhanga", Jharkhand: "ranchi|jamshedpur|dhanbad|bokaro|godda|deoghar",
  "West Bengal": "kolkata|howrah|siliguri|durgapur|asansol|haldia", Odisha: "orissa|bhubaneswar|cuttack|rourkela|sambalpur|dhamra|paradip|jharsuguda",
  Assam: "guwahati|silchar|dibrugarh", Karnataka: "bangalore|bengaluru|mysore|mysuru|hubli|mangalore|belgaum|udupi",
  "Tamil Nadu": "tamilnadu|chennai|coimbatore|madurai|salem|trichy|tiruppur|ennore|kattupalli", Kerala: "kochi|cochin|trivandrum|thiruvananthapuram|kozhikode|vizhinjam",
  Telangana: "hyderabad|secunderabad|warangal", "Andhra Pradesh": "vijayawada|visakhapatnam|vizag|guntur|nellore|tirupati|krishnapatnam|gangavaram",
};
const ZONES: Record<string, string> = {
  Northern: "Uttar Pradesh|Uttarakhand|Haryana|Punjab|Delhi|Himachal Pradesh|Jammu and Kashmir|Ladakh|Chandigarh",
  Southern: "Karnataka|Tamil Nadu|Kerala|Telangana|Andhra Pradesh|Puducherry|Lakshadweep|Andaman and Nicobar Islands",
  Eastern: "Bihar|Jharkhand|West Bengal|Odisha|Assam|Arunachal Pradesh|Manipur|Meghalaya|Mizoram|Nagaland|Sikkim|Tripura",
  Western: "Gujarat|Maharashtra|Rajasthan|Goa|Madhya Pradesh|Chhattisgarh|Dadra and Nagar Haveli and Daman and Diu",
};

/** The one state a text names (itself or through its cities); null when it names none or several. */
export function stateIn(text: string, states: string[]): string | null {
  const hit = states.filter((s) => new RegExp(`\\b(${s}${CITIES[s] ? `|${CITIES[s]}` : ""})\\b`, "i").test(text));
  return hit.length === 1 ? hit[0] : null;
}

/** Email addresses, and postal addresses (a line with a PIN code, and the line above it) are signatures: head offices, not where the person works. */
const withoutAddresses = (t: string) => { const l = t.split("\n"), pin = (x?: string) => /\b[1-9]\d{2}\s?\d{3}\b/.test(x ?? ""); return l.filter((x, i) => !x.includes("@") && !pin(x) && !pin(l[i + 1])).join("\n"); };

type Field = { id: string; label: string; kind: string; options: string[] };
/** Values for the ticket's `custom` column: the subject decides first, then the sender's own words. */
export function guessPlace(subject: string | null, body: string | null, fields: Field[]): Record<string, string> {
  const field = (label: string) => fields.find((f) => f.kind === "dropdown" && f.label.toLowerCase() === label);
  const loc = field("location"), zone = field("zone"), out: Record<string, string> = {};
  if (!loc) return out;
  const state = stateIn(subject ?? "", loc.options) ?? stateIn(withoutAddresses((body ?? "").slice(0, 3000)), loc.options);
  if (!state) return out;
  out[loc.id] = state;
  const z = Object.keys(ZONES).find((k) => ZONES[k].split("|").includes(state));
  if (zone && z && zone.options.includes(z)) out[zone.id] = z;
  return out;
}
