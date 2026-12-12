/**
 * Personal-data scrub for catalog reads (`admin_read`).
 *
 * The curated read tools each have a field-by-field redactor (redact.ts).
 * Catalog reads reach many more routes, so they get one conservative pass that
 * works on any JSON: it drops fields whose names hold contact, identity,
 * banking, device or credential data, drops a person's name wherever the same
 * object also carries contact or member-id fields, and masks email addresses
 * inside any remaining text. Money, ids, statuses, dates and offer or brand
 * names pass through.
 *
 * This keeps member personal data out of the AI provider's hands. It is not a
 * substitute for the API's own RBAC and market scope, which still apply.
 */

const DROP_KEY =
  /^(?:e?mail(?:_?address)?|.*_email|email_.*|phone(?:_?number)?|.*_phone|phone_.*|mobile|tel|telephone|msisdn|first_?name|last_?name|full_?name|display_?name|real_?name|nick_?name|address(?:_?line\d?)?|.*_address|street|postcode|postal_?code|zip|national_?id|.*national_id|citizen_?id|id_?card|id_?number|passport.*|tax_?id|birth.*|dob|date_?of_?birth|gender|bank.*|.*_bank|account_?(?:no|number|name|holder)|acc_?no|iban|swift|routing.*|promptpay.*|wallet_?address|.*_wallet_address|tx_?hash|password.*|pass_?hash|.*secret.*|.*token.*|otp.*|pin|api_?key|.*credential.*|slip.*|.*_slip|receipt_?(?:url|image)|ip|ip_?address|.*_ip|user_?agent|device.*|fingerprint|fcm.*|push_?token|line_?(?:id|user_?id)|telegram.*|facebook.*|google_?id|apple_?id|firebase_?uid|uid|avatar.*|photo.*|selfie.*|profile_?(?:image|picture)|signature)$/i;

const PERSON_MARKERS = /^(?:e?mail|phone|mobile|user_?id|userid|member_?id|uid|firebase_?uid|customer_?id)$/i;

const NAME_KEY = /^(?:name|username|user_?name)$/i;

const EMAIL_LOCAL_CHAR = /[A-Za-z0-9._%+-]/;
const EMAIL_DOMAIN_CHAR = /[A-Za-z0-9.-]/;
/** A domain must end in a dot and two or more letters; checked on ≤253 chars. */
const EMAIL_DOMAIN_END = /^(.*\.[A-Za-z]{2,})/;
const EMAIL_LOCAL_MAX = 256;
const EMAIL_DOMAIN_MAX = 253;

const MAX_DEPTH = 12;

const SCRUB_REMOVED = "[removed]";

/**
 * Mask email addresses in text. Work starts only at each `@` and is bounded
 * on both sides, so the cost stays linear in the length of the text (a
 * backtracking regex over long text with no `@` is not).
 */
function scrubText(value: string): string {
  let at = value.indexOf("@");
  if (at === -1) return value;
  let out = "";
  let last = 0;
  while (at !== -1) {
    let start = at;
    while (
      start > last &&
      at - start < EMAIL_LOCAL_MAX &&
      EMAIL_LOCAL_CHAR.test(value[start - 1] ?? "")
    ) {
      start -= 1;
    }
    let end = at + 1;
    while (
      end < value.length &&
      end - at - 1 < EMAIL_DOMAIN_MAX &&
      EMAIL_DOMAIN_CHAR.test(value[end] ?? "")
    ) {
      end += 1;
    }
    const domain = EMAIL_DOMAIN_END.exec(value.slice(at + 1, end));
    if (start < at && domain?.[1]) {
      out += `${value.slice(last, start)}[email]`;
      last = at + 1 + domain[1].length;
      at = value.indexOf("@", last);
    } else {
      at = value.indexOf("@", at + 1);
    }
  }
  return out + value.slice(last);
}

function scrubValue(value: unknown, depth: number, dropped: { count: number }): unknown {
  if (typeof value === "string") return scrubText(value);
  if (value === null || typeof value !== "object") return value;
  if (depth > MAX_DEPTH) return SCRUB_REMOVED;
  if (Array.isArray(value)) {
    return value.map((item) => scrubValue(item, depth + 1, dropped));
  }
  const entries = Object.entries(value as Record<string, unknown>);
  const isPerson = entries.some(([key]) => PERSON_MARKERS.test(key));
  const out: Record<string, unknown> = {};
  for (const [key, inner] of entries) {
    if (DROP_KEY.test(key) || (isPerson && NAME_KEY.test(key))) {
      dropped.count += 1;
      continue;
    }
    out[key] = scrubValue(inner, depth + 1, dropped);
  }
  return out;
}

/** Scrub a whole API body; also says how many fields were dropped. */
export function scrubPersonalData(body: unknown): {
  data: unknown;
  removed_fields: number;
} {
  const dropped = { count: 0 };
  const data = scrubValue(body, 0, dropped);
  return { data, removed_fields: dropped.count };
}
