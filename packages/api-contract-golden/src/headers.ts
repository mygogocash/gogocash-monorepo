// Which response headers a golden fixture compares: all of them except the
// transport headers Node's HTTP server adds and a Worker's Response never
// carries. Nothing else is dropped or rewritten, so a header a port forgets,
// adds or spells differently fails the replay.
import type { GoldenHeaders } from "./fixture.ts";

/** Node's server adds these; they say nothing about the API's answer. */
export const TRANSPORT_HEADERS: ReadonlySet<string> = new Set(["date", "connection", "keep-alive", "transfer-encoding"]);

/** Lowercase names, transport headers dropped, repeated names joined with ", " (as fetch's Headers joins them), sorted by name. */
export function goldenHeaders(entries: Iterable<readonly [string, string]>): GoldenHeaders {
  const picked = new Map<string, string>();
  for (const [rawName, value] of entries) {
    const name = rawName.toLowerCase();
    if (TRANSPORT_HEADERS.has(name)) continue;
    const seen = picked.get(name);
    picked.set(name, seen === undefined ? value : `${seen}, ${value}`);
  }
  return Object.fromEntries([...picked.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
