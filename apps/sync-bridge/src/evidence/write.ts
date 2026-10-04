// Writes the D4 evidence files (#3020 S4) so the exit tracker never reads a
// half-written one.
//
// Every file is first written in full to a temporary file in the same
// directory, created exclusively with mode 0600 and synced, and only then
// renamed over its final name; rename within one directory is atomic, so a
// reader sees the old file or the new one. A temporary name ends in `.tmp`,
// which the tracker lists as not-json-file and never parses. All checks run
// and all temporary files are written before the first rename, so a refused
// name, an oversized record or a failed write replaces nothing.
//
// The names are the ones the tracker prints: lowercase kebab case ending in
// .json, with no run of 9 or more hex digits (scripts/migration/
// d4-exit-status.mjs PLAIN_EVIDENCE_NAME and ID_LIKE_RUN). A file over 1 MiB
// is refused, as the tracker would not read it.

import { randomBytes } from "node:crypto";
import { open, rename, rm, unlink } from "node:fs/promises";
import { join } from "node:path";

import { EvidenceError } from "./records.ts";

const PLAIN_EVIDENCE_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*\.json$/;
const ID_LIKE_RUN = /[0-9a-f]{9,}/;
const MAX_EVIDENCE_BYTES = 1024 * 1024;
const FILE_MODE = 0o600;

/** True for a name the tracker reads and prints as it is. */
export function isPrintableEvidenceName(name: string): boolean {
  return typeof name === "string" && PLAIN_EVIDENCE_NAME.test(name) && !ID_LIKE_RUN.test(name);
}

export interface EvidenceFile {
  /** A plain name (isPrintableEvidenceName), written into the directory. */
  readonly name: string;
  readonly record: object;
}

/**
 * Writes each record as JSON under its name in `dir`, replacing any earlier
 * file of that name. Throws an EvidenceError (name-unprintable, too-large)
 * before anything is written, or the file system's error. When a rename
 * fails, the files renamed before it stay replaced.
 */
export async function writeEvidenceFiles(dir: string, files: readonly EvidenceFile[]): Promise<void> {
  const prepared = files.map(({ name, record }) => {
    if (!isPrintableEvidenceName(name)) throw new EvidenceError("name-unprintable");
    const bytes = Buffer.from(`${JSON.stringify(record, null, 2)}\n`, "utf8");
    if (bytes.length > MAX_EVIDENCE_BYTES) throw new EvidenceError("too-large");
    return { target: join(dir, name), temp: join(dir, `.${name}.${randomBytes(6).toString("hex")}.tmp`), bytes };
  });

  const written: string[] = [];
  try {
    for (const { temp, bytes } of prepared) {
      // wx: never follow or reuse an existing path.
      const handle = await open(temp, "wx", FILE_MODE);
      written.push(temp);
      try {
        // The umask may have narrowed the mode further; 0600 exactly.
        await handle.chmod(FILE_MODE);
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    for (const { temp, target } of prepared) {
      await rename(temp, target);
      written.splice(written.indexOf(temp), 1);
    }
  } finally {
    // Whatever was not renamed is removed; a failure here adds nothing to the error in flight.
    await Promise.allSettled(written.map((temp) => rm(temp, { force: true })));
  }
}

/**
 * Removes the evidence file `name` from `dir`, so the tracker finds no
 * export rather than an earlier one that no longer holds. True when a file
 * was removed, false when there was none; throws the file system's error
 * otherwise, and an EvidenceError (name-unprintable) for a name it would
 * never have written.
 */
export async function removeEvidenceFile(dir: string, name: string): Promise<boolean> {
  if (!isPrintableEvidenceName(name)) throw new EvidenceError("name-unprintable");
  try {
    await unlink(join(dir, name));
    return true;
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "ENOENT") return false;
    throw error;
  }
}
