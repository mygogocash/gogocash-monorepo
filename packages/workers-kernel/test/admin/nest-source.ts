import { readFileSync } from "node:fs";

/**
 * The API's source, read by the specs that pin a port to it. Only API files
 * with no Nest or database imports are loaded as modules; the rest are read
 * as text.
 */
const API_SRC = new URL("../../../../apps/api/src/", import.meta.url);

export function nestSource(path: string): string {
  return readFileSync(new URL(path, API_SRC), "utf8");
}

/** Loads an API module (typed by the caller) without pulling it into the kernel's typecheck. */
export async function importNest<T>(path: string): Promise<T> {
  return (await import(/* @vite-ignore */ new URL(path, API_SRC).href)) as T;
}

/** Every `'...'` or `"..."` literal in the API file, as written, so a spec can require a message verbatim. */
export function nestStringLiterals(path: string): Set<string> {
  const literals = new Set<string>();
  for (const match of nestSource(path).matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g)) {
    literals.add((match[1] ?? match[2]).replace(/\\(.)/g, "$1"));
  }
  return literals;
}
