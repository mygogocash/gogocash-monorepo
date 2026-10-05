// The archive-age guard (#3027 S6, plan §3.1 archive rule): full-snapshot D2,
// D3 and D4, and the D0 census before them, use only an archive newer than
// the last apply. A purge or backfill rewrites production data, so an archive
// taken before it still holds what the apply removed; reading it would carry
// purged fields into the census, the contracts and the loader.
//
// WHICH TIME STANDS FOR THE ARCHIVE. The UTC stamp in its R2 key,
// mongo/<label>-<YYYY-MM-DDTHHMMSSZ>.archive.gz. scripts/backup/
// mongo-r2-backup.sh takes it before mongodump starts and keeps the first
// attempt's stamp on a retry, so it never postdates the data and is a safe
// lower bound of the dump's start. R2 LastModified is the end of the upload,
// which can postdate an apply that ran during the dump, and the archive
// prelude carries no time at all (packages/data-model/src/archive/
// read-archive.ts, Prelude). Only a final key is accepted: a .incoming/ key
// is an unverified, possibly partial upload.
//
// WHICH TIME STANDS FOR THE APPLY. The `applied_at` field of a ledger entry
// (docs/migration/ledger/entries/*.md, read with frontMatterFields from
// scripts/check-migration-ledger.mjs), a strict ISO 8601 UTC time no earlier
// than the moment the apply finished. Every entry whose step_id starts with
// `purge-` or `backfill-` counts, whatever its environment, its result (a
// FAIL may have changed part of the data) and whether it is signed yet. An
// apply entry without a valid `applied_at` fails closed: `approved_at` comes
// before the apply, so it cannot bound it. So does any entry whose step_id is
// not lowercase kebab-case (STEP_ID_PATTERN), since `Purge-...` could be an
// apply, any entry that repeats step_id or applied_at, since frontMatterFields
// reads only the first line (`step_id: images-off` ahead of `step_id:
// purge-...` would hide an apply, an early applied_at would date it too soon),
// and a missing entries directory, which entries/.gitkeep keeps in every
// checkout, so its absence means a wrong root or a partial checkout.
//
// WHICH LEDGER. The caller's checkout. The census workflow pins a main SHA
// and refuses one whose ledger differs from main's, since an older ledger
// holds fewer applies; the loader must do the same.
//
// The archive passes only when its stamp is strictly later than the latest
// apply. Every refusal is an ArchiveAgeError with a fixed code; its message
// may name a step id, an entry's file name and UTC times, and never a key, a
// path or anything else an entry holds.
//
// This module has no census dependency, so the D2-D4 loader can share it.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import {
  STEP_ID_PATTERN,
  frontMatterFields,
  repeatedFrontMatterKeys,
} from "../../check-migration-ledger.mjs";

export class ArchiveAgeError extends Error {
  constructor(code, detail) {
    super(`${code} ${detail}`);
    this.name = "ArchiveAgeError";
    this.code = code;
  }
}

/** The step ids whose entries record an apply. */
export const APPLY_STEP = /^(?:purge|backfill)-/;

/** The fields the rule reads; an entry that repeats one is refused. */
const RULE_FIELDS = ["step_id", "applied_at"];

// Exactly what mongo-r2-backup.sh promotes to its final key.
const ARCHIVE_KEY =
  /^mongo\/[a-z0-9]+(?:-[a-z0-9]+)*-(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})(\d{2})Z\.archive\.gz$/;
const APPLIED_AT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;
// What a message may print of an entry name: the shape ops-run and the
// ledger README give it. Anything else is described, not shown. A step id is
// printed only after it matched STEP_ID_PATTERN.
const PLAIN_ENTRY_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;

/**
 * Epoch ms of a UTC calendar time, or null when any part is out of range.
 * Date.UTC alone would roll 2026-02-30 over into March and map years below
 * 100 to the 1900s, so each part is checked first.
 */
function utcInstant(year, month, day, hour, minute, second, ms) {
  if (year < 1970 || month < 1 || month > 12) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > daysInMonth) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  return Date.UTC(year, month - 1, day, hour, minute, second, ms);
}

const isoOf = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
const entryText = (name) =>
  PLAIN_ENTRY_NAME.test(name) ? name : "an entry whose file name is not plain";

/** The shape census.json records. The label is not part of it. */
export const ARCHIVE_KEY_SHAPE = "mongo/<label>-<YYYY-MM-DDTHHMMSSZ>.archive.gz";

/**
 * The value-free shape of a final backup key: the pattern, and the UTC stamp
 * as calendar parts. Throws ARCHIVE_KEY_INVALID, without the key, for
 * anything else. The label is not returned.
 */
export function archiveKeyShape(key) {
  archiveStampFromKey(key);
  const match = ARCHIVE_KEY.exec(key);
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  return {
    key_shape: ARCHIVE_KEY_SHAPE,
    stamp: { year, month, day, hour, minute, second },
  };
}

/**
 * The UTC stamp of a final backup key, in epoch ms. Throws
 * ARCHIVE_KEY_INVALID, without the key, for anything else.
 */
export function archiveStampFromKey(key) {
  const match = typeof key === "string" ? ARCHIVE_KEY.exec(key) : null;
  const parts = match?.slice(1).map(Number);
  const stamp = parts ? utcInstant(...parts, 0) : null;
  if (stamp === null) {
    throw new ArchiveAgeError(
      "ARCHIVE_KEY_INVALID",
      "the archive key is not an exact final backup key, mongo/<label>-<YYYY-MM-DDTHHMMSSZ>.archive.gz, with a real UTC time",
    );
  }
  return stamp;
}

/** Epoch ms of a strict ISO 8601 UTC `applied_at`, or null. */
function appliedAtOf(value) {
  const match = typeof value === "string" ? APPLIED_AT.exec(value) : null;
  if (match === null) return null;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  const ms = match[7] === undefined ? 0 : Number(match[7].padEnd(3, "0"));
  return utcInstant(year, month, day, hour, minute, second, ms);
}

function unreadable(detail) {
  return new ArchiveAgeError("LEDGER_UNREADABLE", detail);
}

/**
 * The latest ledgered apply, `{ stepId, entry, appliedAt }` with appliedAt
 * in epoch ms, or null when the directory holds none. Reads `*.md` files
 * only. Throws LEDGER_ENTRY_UNREADABLE for an entry with no front matter, no
 * step_id or one that is not lowercase kebab-case (it cannot be told apart
 * from an apply), or a step_id or applied_at on more than one line, whatever
 * its step, LEDGER_APPLY_TIME_MISSING for an apply without a strict
 * UTC `applied_at`, and LEDGER_UNREADABLE when the directory is missing or
 * it or an entry cannot be read.
 */
export function lastLedgeredApply({ entriesDir } = {}) {
  if (typeof entriesDir !== "string" || entriesDir === "") {
    throw unreadable("no ledger entries directory was given");
  }
  let names;
  try {
    names = readdirSync(entriesDir).filter((name) => name.endsWith(".md")).sort();
  } catch (error) {
    // No ENOENT exception: entries/.gitkeep is tracked, so a missing
    // directory is a wrong root or a partial checkout, never an empty ledger.
    throw unreadable(`the ledger entries directory cannot be listed (${error?.code ?? "unknown error"})`);
  }
  let last = null;
  for (const name of names) {
    let text;
    try {
      text = readFileSync(join(entriesDir, name), "utf8");
    } catch (error) {
      throw unreadable(`${entryText(name)} cannot be read (${error?.code ?? "unknown error"})`);
    }
    const fields = frontMatterFields(text);
    const repeated = repeatedFrontMatterKeys(text) ?? [];
    const key = RULE_FIELDS.find((field) => repeated.includes(field));
    if (key !== undefined) {
      throw new ArchiveAgeError(
        "LEDGER_ENTRY_UNREADABLE",
        `${entryText(name)} has more than one ${key} line, so which apply it records, and when, is ambiguous`,
      );
    }
    const stepId = fields?.step_id ?? "";
    if (stepId === "") {
      throw new ArchiveAgeError(
        "LEDGER_ENTRY_UNREADABLE",
        `${entryText(name)} has no front matter with a step_id, so it cannot be told apart from an apply`,
      );
    }
    if (!STEP_ID_PATTERN.test(stepId)) {
      throw new ArchiveAgeError(
        "LEDGER_ENTRY_UNREADABLE",
        `${entryText(name)} has a step_id that is not lowercase kebab-case, so it cannot be told apart from an apply`,
      );
    }
    if (!APPLY_STEP.test(stepId)) continue;
    const appliedAt = appliedAtOf(fields.applied_at);
    if (appliedAt === null) {
      throw new ArchiveAgeError(
        "LEDGER_APPLY_TIME_MISSING",
        `${entryText(name)} records ${stepId} without a strict ISO 8601 UTC applied_at (YYYY-MM-DDTHH:MM:SSZ), so no archive can be shown to be newer`,
      );
    }
    if (last === null || appliedAt > last.appliedAt) last = { stepId, entry: name, appliedAt };
  }
  return last;
}

/**
 * Throws ARCHIVE_NOT_NEWER_THAN_LAST_APPLY unless `archiveTime` (epoch ms,
 * from archiveStampFromKey) is strictly later than the last ledgered apply.
 * Returns that apply, or null when there is none.
 */
export function assertArchiveNewerThanLastApply({ archiveTime, entriesDir } = {}) {
  if (!Number.isSafeInteger(archiveTime) || archiveTime < 0) {
    throw new ArchiveAgeError("ARCHIVE_TIME_INVALID", "the archive time must be whole epoch milliseconds");
  }
  const last = lastLedgeredApply({ entriesDir });
  if (last !== null && archiveTime <= last.appliedAt) {
    throw new ArchiveAgeError(
      "ARCHIVE_NOT_NEWER_THAN_LAST_APPLY",
      `the archive is stamped ${isoOf(archiveTime)}, not after ${last.stepId} applied at ${isoOf(last.appliedAt)} (${entryText(last.entry)}); take a fresh archive after the last apply`,
    );
  }
  return last;
}
