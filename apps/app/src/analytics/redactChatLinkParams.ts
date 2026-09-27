import { isChatEntryPoint } from "@gogocash/analytics-schema";

/**
 * Chat links carry `?src=<entry>` and `?context=<kind>:<record id>` (in-app
 * support chat plan §15, S13) on `/wallet`, `/wallet/support` and
 * `/wallet/updates`. The app maps `src` onto the entry-point enum for its own
 * events, but web analytics also copy the page URL into what they send:
 * PostHog's `$current_url`, the session entry URL, `$initial_current_url` in
 * `$set_once`, heatmap buffers keyed by URL, autocaptured hrefs; GA4's
 * `page_location`. A LINE landing on
 * `/wallet/support?src=<anything>&context=missing_order:<id>` would otherwise
 * ship the raw string and the claim id to a vendor.
 *
 * On those routes, in any string (or object key): `context` is dropped, and
 * `src` is kept only when it is a `CHAT_ENTRY_POINTS` value. Every other
 * parameter and every other URL is left as written. The same holds for a chat
 * link nested, percent-encoded, in another URL's parameter (`/login?callbackUrl=
 * %2Fwallet%2Fsupport%3F…`, or the LINE Login `redirect_uri` that wraps it),
 * at any encoding depth; a nested query that cannot be decoded is dropped
 * whole. Runs in the web PostHog client's `before_send` and on every GA4 hit.
 */

const CHAT_PATH = String.raw`\/wallet(?:\/(?:support|updates))?\/?`;
const CHAT_ROUTE_QUERY = new RegExp(`(${CHAT_PATH})\\?([^#\\s"'<>]*)`, "g");
const CHAT_ROUTE_HINT = new RegExp(`${CHAT_PATH}\\?`);

/** `/` or its percent-encoding at any depth (`%2F`, `%252F`, …). */
const ENCODED_SLASH = String.raw`(?:\/|%(?:25)*2F)`;
const ENCODED_CHAT_PATH = `${ENCODED_SLASH}wallet(?:${ENCODED_SLASH}(?:support|updates))?${ENCODED_SLASH}?`;
/**
 * A chat path followed by an encoded `?` (`%3F`, `%253F`, …): group 1 is the
 * path as written, group 2 the extra `25`s (the encoding depth), group 3 the
 * nested query up to the enclosing URL's next literal `&` or `#`.
 */
const ENCODED_CHAT_ROUTE = new RegExp(
  `(${ENCODED_CHAT_PATH})%((?:25)*)3F([^&#\\s"'<>]*)`,
  "gi",
);
const ENCODED_CHAT_ROUTE_HINT = new RegExp(`${ENCODED_CHAT_PATH}%(?:25)*3F`, "i");

/** Deep enough for `$elements[i].attr__href` and `$heatmap_data[url][i]`. */
const MAX_DEPTH = 4;

function decode(value: string): string | null {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return null;
  }
}

function keepParam(segment: string): boolean {
  const split = segment.indexOf("=");
  const rawKey = split === -1 ? segment : segment.slice(0, split);
  const key = decode(rawKey.replace(/^amp;/i, ""))?.trim().toLowerCase();
  if (key === "context") return false;
  if (key === "src") return isChatEntryPoint(decode(split === -1 ? "" : segment.slice(split + 1)));
  return true;
}

function keptSegments(query: string): string[] {
  return query.split("&").filter((segment) => segment !== "" && keepParam(segment));
}

function scrubNestedQuery(_match: string, path: string, extraDepth: string, query: string): string {
  const depth = extraDepth.length / 2 + 1;
  let decoded = query;
  try {
    for (let level = 0; level < depth; level += 1) decoded = decodeURIComponent(decoded);
  } catch {
    return path;
  }
  const kept = keptSegments(decoded);
  if (kept.length === 0) return path;
  let encoded = kept.join("&");
  for (let level = 0; level < depth; level += 1) encoded = encodeURIComponent(encoded);
  return `${path}%${extraDepth}3F${encoded}`;
}

function scrubQuery(_match: string, path: string, query: string): string {
  const kept = keptSegments(query);
  return kept.length > 0 ? `${path}?${kept.join("&")}` : path;
}

/** The text with every chat link's `context` and raw `src` removed. */
export function redactChatLinkText(value: string): string {
  let next = value;
  // Nested links first: a literal chat URL keeps its other params as written,
  // and one of them may itself carry an encoded chat link.
  if (ENCODED_CHAT_ROUTE_HINT.test(next)) next = next.replace(ENCODED_CHAT_ROUTE, scrubNestedQuery);
  if (CHAT_ROUTE_HINT.test(next)) next = next.replace(CHAT_ROUTE_QUERY, scrubQuery);
  return next;
}

function scrubValue(value: unknown, depth: number): unknown {
  if (typeof value === "string") return redactChatLinkText(value);
  if (depth >= MAX_DEPTH || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const scrubbed = scrubValue(item, depth + 1);
      if (scrubbed !== item) changed = true;
      return scrubbed;
    });
    return changed ? next : value;
  }
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const scrubbedKey = redactChatLinkText(key);
    const scrubbed = scrubValue(item, depth + 1);
    if (scrubbedKey !== key || scrubbed !== item) changed = true;
    next[scrubbedKey] = scrubbed;
  }
  return changed ? next : value;
}

export function redactChatLinkParams<
  T extends {
    properties?: Record<string, unknown>;
    $set?: Record<string, unknown>;
    $set_once?: Record<string, unknown>;
  },
>(event: T | null): T | null {
  if (!event) return event;
  let next: T | null = null;
  for (const field of ["properties", "$set", "$set_once"] as const) {
    const current = event[field];
    if (!current) continue;
    const scrubbed = scrubValue(current, 0);
    if (scrubbed !== current) {
      next = next ?? { ...event };
      (next as Record<string, unknown>)[field] = scrubbed;
    }
  }
  return next ?? event;
}
