// Synthetic disposition registers and HMAC key files for the B-1 tests
// (#3020). Nothing here is the real register or a real key: every key is
// fresh random bytes, made per test run. A copy of
// apps/migration-compare/test/support/disposition.ts, not an import.

import { randomBytes } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Decision } from "../../../../packages/data-model/src/index.ts";

export interface RowSpec {
  readonly path: string;
  readonly decision: Decision;
  /** Default 'signed'. */
  readonly status?: "proposed" | "signed";
}

export interface PatternSpec {
  readonly id: string;
  readonly regex: string;
}

/** A register export in the shape of docs/migration/disposition-register.json. */
export function registerExport(
  rows: readonly RowSpec[],
  patterns: readonly PatternSpec[] = [],
): unknown {
  return {
    version: 1,
    register: "synthetic-register.md",
    rows: rows.map(({ path, decision, status = "signed" }) => ({
      path,
      source: "code",
      dataClass: "synthetic",
      decision,
      status,
    })),
    sensitive: {
      patterns: patterns.map(({ id, regex }) => ({
        id,
        dataClass: "synthetic",
        scope: "segment",
        regex,
        flags: "",
      })),
      exemptions: [],
    },
  };
}

/** Writes a register export to `dir/name` and returns its path. */
export function writeRegister(
  dir: string,
  name: string,
  rows: readonly RowSpec[],
  patterns: readonly PatternSpec[] = [],
): string {
  const path = join(dir, name);
  writeFileSync(path, `${JSON.stringify(registerExport(rows, patterns), null, 2)}\n`);
  return path;
}

/** A fresh random 32-byte key as 64 lowercase hex characters. */
export const syntheticKeyHex = (): string => randomBytes(32).toString("hex");

/** Writes `text` (default a fresh key and a newline) to `dir/name` with `mode`. */
export function writeKeyFile(
  dir: string,
  name: string,
  options: { readonly mode?: number; readonly text?: string } = {},
): { readonly path: string; readonly hex: string } {
  const hex = options.text ?? syntheticKeyHex();
  const path = join(dir, name);
  writeFileSync(path, options.text === undefined ? `${hex}\n` : hex, { mode: 0o600 });
  chmodSync(path, options.mode ?? 0o600);
  return { path, hex };
}
