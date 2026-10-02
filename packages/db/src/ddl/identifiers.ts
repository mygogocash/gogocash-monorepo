// Postgres identifiers for Mongo names (plan §4): always quoted, at most 63
// bytes, unique after truncation, and case collisions get a deterministic
// suffix so no two columns differ only in case.

import { createHash } from "node:crypto";

export const MAX_IDENTIFIER_BYTES = 63;

export function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/** `name`, or a deterministic truncation with an 8-hex hash when too long. */
export function pgName(name: string): string {
  if (Buffer.byteLength(name, "utf8") <= MAX_IDENTIFIER_BYTES) return name;
  const hash = createHash("sha256")
    .update(name, "utf8")
    .digest("hex")
    .slice(0, 8);
  let head = "";
  for (const ch of name) {
    if (Buffer.byteLength(head + ch, "utf8") > MAX_IDENTIFIER_BYTES - 9) break;
    head += ch;
  }
  return `${head}_${hash}`;
}

/**
 * Hands out names one at a time, each unique against every name handed out
 * before it: truncated, then case collisions suffixed __2, __3.
 */
export function nameAllocator(): (name: string) => string {
  const seen = new Map<string, number>();
  const taken = new Set<string>();
  return (name) => {
    const base = pgName(name);
    const fold = base.toLowerCase();
    let count = seen.get(fold) ?? 0;
    let candidate: string;
    do {
      count += 1;
      candidate = count === 1 ? base : pgName(`${base}__${count}`);
    } while (taken.has(candidate.toLowerCase()));
    seen.set(fold, count);
    taken.add(candidate.toLowerCase());
    return candidate;
  };
}

/** Names in order, made unique: truncated, then case collisions suffixed __2, __3. */
export function uniqueNames(names: readonly string[]): string[] {
  return names.map(nameAllocator());
}
