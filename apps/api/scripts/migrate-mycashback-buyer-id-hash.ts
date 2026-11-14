/**
 * #2229 decision 1 (founder, 13 Nov 2026): replace `usermycashbacks.buyerId` and
 * `conversions.aff_sub1` with one keyed hash, applied the same way to both, so
 * the reward join keeps working. For a MyCashBack buyer both hold `tmn.` plus the
 * member's phone. The hash (mycashback-buyer-id-hash.ts) keeps the prefix and is
 * written as 32 digits, so everything that reads the shape still does.
 *
 * DRY RUN IS THE DEFAULT and prints counts only: no id, no phone, no hash, no
 * key. A dry run needs no key (given one it prints the key check value, 8 hex
 * digits of a keyed hash of a public label, which is not the key). This script
 * does not run itself against anything; running it is the founder's go, after a
 * backup.
 *
 * HOW IT KEEPS THE JOIN WHOLE
 *  - A buyer that has conversions is rewritten together with them in ONE
 *    transaction, so no reader ever sees the row hashed and its conversions not
 *    (or the other way round). The same transaction rewrites the plain copies the
 *    postback left in `conversions.raw` (`raw.aff_sub1`, `raw.aff_sub`), which the
 *    admin screens return: a plain copy beside the hash would put a phone next to
 *    what names its buyer. A buyer is any plain id found in aff_sub1 OR in one of
 *    those two raw keys.
 *  - The same transaction recomputes `lifecycle_payload_hash` (and the hash half of
 *    `lifecycle_ordering_key`) of each of the buyer's conversions that carries
 *    one. The task-v2 lifecycle hashes the owner of a conversion, which is
 *    `aff_sub1` while it has no `user_id`, and reads an unchanged re-pull as a
 *    duplicate only when that stored hash matches. Left stale, a re-read carrying
 *    the stored id would be a new version or a parked notice, and the stale hash
 *    would let anyone with the database test candidate phone numbers against it
 *    without the key. Only this run knows the plain id, so only it can first check
 *    that a stored hash reproduces from the row (as the member merge requires)
 *    before it replaces it. A row whose hash does not reproduce is counted and
 *    left.
 *  - A row with no conversion needs no such care and goes in batches.
 *  - The hash of an id is the same in both collections, and a hashed id is never
 *    hashed again, so a stopped run is finished by running it again.
 *  - Before and after, the run counts the join the way the reward reconciler
 *    reads it (distinct ids in conversions, and how many have a row), and is not
 *    ok when it got worse: a match lost, or a new id left behind. A run that
 *    repairs a half-done buyer may merge a plain id with its hash, so the counts
 *    need not be equal.
 *
 * WHAT IT REFUSES TO WRITE OVER (nothing is written; the dry run reports the same)
 *  - ids that look like phone ids in another spelling (padded, upper case): some
 *    reader treats them as phones, so a person decides what they are;
 *  - a plain conversion created or updated in the last `--quiet-days` days (35):
 *    `aff_sub1` is write-once in the partner ingest, so a re-pull that still
 *    carries the plain value against a hashed stored one is parked as
 *    `immutable_attribution_conflict`, with the plain id in the quarantine row;
 *  - a target that is not a replica set, has no unique index on buyerId, or has no
 *    index on conversions that starts with aff_sub1 (none of them hidden, partial
 *    or built with a collation other than simple: the planner cannot use those).
 *    Without that index each
 *    buyer's update scans the collection, and the server writes any statement
 *    slower than `slowms` to its own log with the whole command: the plain id
 *    beside its hash, outside the database and outside every backup;
 *  - and a run that starts with a MONGODB_LOG_* variable set: the driver reads
 *    those and would print every command it sends, plain ids included.
 */
import mongoose from 'mongoose';
import { conversionLifecyclePayloadHash } from '../src/quest-task-engine/conversion-lifecycle.service';
import { describeMongoTarget } from './read-only-audit-cli';
import {
  MinimiseUsageError,
  UnsafeStateError,
  assertApplyAllowed,
  effectiveDatabase,
  linkKey,
  parseMinimiseOptions,
} from './minimise-usermycashbacks';
import type {
  CliConnection,
  CliDeps,
  MinimiseOptions,
} from './minimise-usermycashbacks';
import {
  HASHED_BUYER_ID_REGEX,
  HASH_KEY_ENV,
  HashInputError,
  HashKeyError,
  LOOK_ALIKE_BUYER_ID_REGEX,
  OTHER_PREFIX_BUYER_ID_REGEX,
  PLAIN_BUYER_ID_REGEX,
  TMN_PREFIXED_BUYER_ID_REGEX,
  classifyBuyerId,
  hashBuyerId,
  keyCheckValue,
  parseHashKey,
} from './mycashback-buyer-id-hash';

export type HashOptions = MinimiseOptions & {
  /** A plain conversion touched this recently blocks an apply. 0 to 365. */
  quietDays: number;
  /**
   * The key check value an apply must be given back (8 hex digits, lower case):
   * the one an earlier run printed for the key it was given. Null when not given.
   */
  confirmKeyCheck: string | null;
};

const DAY_MS = 86_400_000;
const DEFAULT_QUIET_DAYS = 35;
const MAX_QUIET_DAYS = 365;

/**
 * The Minimise script's flags, plus `--quiet-days` and `--confirm-key-check`. The
 * rest of the line is parsed by the Minimise parser, so every refusal there
 * (unknown flag, repeated flag, a value out of range, `--dry-run` beating
 * `--apply`) is the same here. No refusal repeats what was typed after a flag. A
 * `--confirm-backup` that holds a run of 64 hex digits (the shape of a key) is
 * refused too.
 */
export function parseHashOptions(argv: readonly string[]): HashOptions {
  let quietDays = DEFAULT_QUIET_DAYS;
  let seenQuietDays = false;
  let confirmKeyCheck: string | null = null;
  let seenKeyCheck = false;
  const rest: string[] = [];
  for (const arg of argv) {
    const quiet = /^--quiet-days(?:=(.*))?$/.exec(arg);
    if (quiet) {
      if (seenQuietDays) {
        throw new MinimiseUsageError('--quiet-days was given more than once');
      }
      seenQuietDays = true;
      const value = quiet[1];
      if (value === undefined || value === '') {
        throw new MinimiseUsageError(
          `--quiet-days needs a value: --quiet-days=<0-${MAX_QUIET_DAYS}>`,
        );
      }
      const parsed = /^\d+$/.test(value) ? Number(value) : NaN;
      if (!Number.isSafeInteger(parsed) || parsed > MAX_QUIET_DAYS) {
        throw new MinimiseUsageError(
          `--quiet-days must be a whole number from 0 to ${MAX_QUIET_DAYS}`,
        );
      }
      quietDays = parsed;
      continue;
    }
    // A key pasted here would be printed in the mode line and sit in the process
    // arguments. Refused before anything else, and the value is never repeated.
    const backup = /^--confirm-backup=([\s\S]*)$/.exec(arg);
    if (backup && /[0-9a-fA-F]{64}/.test(backup[1])) {
      throw new MinimiseUsageError(
        '--confirm-backup holds a run of 64 hexadecimal digits, which is the shape of a key. Give your own reference for the backup, never a key. Nothing was run, and the value is not repeated here.',
      );
    }
    const keyCheck = /^--confirm-key-check(?:=(.*))?$/.exec(arg);
    if (keyCheck) {
      if (seenKeyCheck) {
        throw new MinimiseUsageError(
          '--confirm-key-check was given more than once',
        );
      }
      seenKeyCheck = true;
      const value = keyCheck[1];
      if (value === undefined || value === '') {
        throw new MinimiseUsageError(
          '--confirm-key-check needs a value: --confirm-key-check=<8 hex digits>',
        );
      }
      if (!/^[0-9a-fA-F]{8}$/.test(value)) {
        throw new MinimiseUsageError(
          '--confirm-key-check must be the 8 hexadecimal digits a run printed as the key check value',
        );
      }
      confirmKeyCheck = value.toLowerCase();
      continue;
    }
    rest.push(arg);
  }
  return { ...parseMinimiseOptions(rest), quietDays, confirmKeyCheck };
}

export type Census = {
  usermycashbacks: {
    scanned: number;
    plain: number;
    hashed: number;
    other_prefix: number;
    look_alike: number;
    /**
     * Begins like a phone id and is none of the above (`tmn.081 2345678`,
     * `tmn.081-234-5678`, `tmn.+66812345678`, a trailing letter, digits of another
     * script). Reported, never rewritten and never a stop: a person decides. What
     * is left here after a run still carries something that looks like a phone.
     */
    tmn_other: number;
    other: number;
  };
  conversions: {
    plain_rows: number;
    plain_values: number;
    hashed_rows: number;
    look_alike_rows: number;
    /** As `usermycashbacks.tmn_other`, for `aff_sub1`: reported, never rewritten. */
    tmn_other_rows: number;
    /** Plain rows created, updated or converted inside the quiet window. */
    plain_rows_recent: number;
    /**
     * Conversions whose `raw` payload also holds a plain id, under `aff_sub1` or
     * `aff_sub`: a postback stores its whole query there. An apply rewrites them
     * with their buyer, so after a complete run both counts are 0, and the run is
     * not ok while either is not.
     */
    raw_aff_sub1_plain_rows: number;
    raw_aff_sub_plain_rows: number;
    /**
     * Plain rows that carry a string `lifecycle_payload_hash`: the task-v2
     * lifecycle's hash of the row, which covers `aff_sub1` while there is no
     * `user_id`. An apply recomputes each one that reproduces from its row and
     * counts the rest as left, so after a complete run this is 0.
     */
    plain_rows_with_lifecycle_hash: number;
    /** The newest of those dates over all plain rows, as a UTC day: never a time or an id. */
    newest_plain_activity: string | null;
  };
  /**
   * `quest_conversion_quarantine`: a parked partner notice keeps the whole
   * incoming conversion as `payload`, plain id included. The payload is immutable
   * evidence, so this is counted and never written, and it never stops a run: the
   * founder decides from the number.
   */
  quest_conversion_quarantine: { payload_aff_sub1_plain_rows: number };
};

/** The join as the reward reconciler reads it: the distinct ids in conversions, and how many of them name a row. */
export type JoinCounts = { values: number; matched: number };

/** A plain id, and the conversions (`_id`, hex) that hold it in a raw key and so must be rewritten with it. */
export type ConversionTarget = { plain: string; rawCopyIds: string[] };

export type Preflight = {
  replica_set: boolean;
  buyer_id_unique_index: boolean;
  /** An index on conversions whose first key is aff_sub1, not partial: what the per-buyer update seeks by. */
  conversions_aff_sub1_index: boolean;
};

export type HashReads = {
  preflight(): Promise<Preflight>;
  census(since: Date): Promise<Census>;
  joinCounts(): Promise<JoinCounts>;
  /**
   * Every plain id found in conversions, in `aff_sub1` or in `raw.aff_sub1` or
   * `raw.aff_sub` (the union of the three), each with the conversions that hold it
   * in a raw key. Held in memory and never printed.
   */
  plainConversionTargets(): Promise<ConversionTarget[]>;
  plainRowBatch(
    afterId: string | null,
    limit: number,
  ): Promise<Array<{ id: string; buyerId: string }>>;
};

export type HashWrites = {
  /**
   * ONE transaction: the row named `plain`, the stored lifecycle hash of every
   * conversion that carries it in `aff_sub1` (recomputed, by `_id`, for each that
   * reproduces), every such conversion's `aff_sub1`, and the raw copies of it in
   * the conversions listed (by `_id`, so no write scans the collection for them).
   */
  hashBuyer(
    plain: string,
    hashed: string,
    rawCopyIds: readonly string[],
  ): Promise<{
    rows: number;
    conversions: number;
    raw_copies: number;
    /** Stored lifecycle hashes recomputed with the hashed id. */
    lifecycle_hashes: number;
    /** Stored lifecycle hashes that do not reproduce from the row: counted, not written. */
    lifecycle_hashes_left: number;
  }>;
  /** One batch of rows with no conversion, each written only while it still holds `plain`. */
  hashRows(
    rows: ReadonlyArray<{ id: string; plain: string; hashed: string }>,
  ): Promise<{ matched: number; modified: number }>;
};

export type HashReport = {
  mode: 'dry-run' | 'apply';
  /** False when the run stopped early (--max-batches or a failure). A rerun continues. */
  complete: boolean;
  /** Finished batches: groups of buyers with conversions, then batches of rows. */
  steps: number;
  quiet_days: number;
  /**
   * The key check value of the key this run was given, or null when it had none:
   * 8 hex digits, never the key. An apply is given it back by `--confirm-key-check`.
   */
  key_check: string | null;
  preflight: Preflight;
  before: Census;
  after: Census | null;
  join: { before: JoinCounts; after: JoinCounts | null };
  would_rewrite: {
    rows: number;
    conversion_values: number;
    conversion_rows: number;
    /** Plain copies in `conversions.raw`, per key: what the census counted. */
    raw_copies: number;
    /**
     * Plain conversions with a stored lifecycle hash: what the census counted.
     * An apply recomputes the ones that reproduce from their row, and counts
     * the others as left (`rewritten.lifecycle_hashes_left`).
     */
    lifecycle_hash_rows: number;
  };
  rewritten: {
    rows: number;
    conversion_rows: number;
    /** Plain copies in `conversions.raw` rewritten with their buyer. */
    raw_copies: number;
    buyers_in_one_step: number;
    /** Stored lifecycle hashes recomputed with the hashed id (and their ordering keys). */
    lifecycle_hashes: number;
    /** Stored lifecycle hashes that do not reproduce from their row, so were not touched. */
    lifecycle_hashes_left: number;
  };
  /** Rows that changed between being read and being written, so were left. */
  skipped_changed_rows: number;
  ok: boolean;
  problems: string[];
};

/** What an apply must not start over. A dry run reports the same, as problems. */
function blockingProblems(
  preflight: Preflight,
  census: Census,
  quietDays: number,
): string[] {
  const problems: string[] = [];
  if (!preflight.replica_set) {
    problems.push(
      'The target is not a replica set, so a buyer and its conversions cannot be rewritten in one transaction.',
    );
  }
  if (!preflight.buyer_id_unique_index) {
    problems.push(
      'usermycashbacks has no unique index on buyerId that is visible and has the simple collation, so a clash between two hashed ids could not be caught and the query planner would not seek by it.',
    );
  }
  if (!preflight.conversions_aff_sub1_index) {
    problems.push(
      "There is no usable index on conversions that starts with aff_sub1 (not partial, not hidden, simple collation), so each buyer's rewrite would scan the whole collection, and the server writes any statement slower than its slow-operation threshold to its own log with the plain id and its hash side by side. Create the existing index first: npm run migrate:conversion-aff-sub1-status-index -w apps/api (dry run by default; read its flags).",
    );
  }
  const lookRows = census.usermycashbacks.look_alike;
  const lookConversions = census.conversions.look_alike_rows;
  if (lookRows + lookConversions > 0) {
    problems.push(
      `${lookRows + lookConversions} stored id(s) look like phone ids in another spelling (padded or upper case): ${lookRows} row(s) in usermycashbacks and ${lookConversions} in conversions. A person must decide what they are before anything is rewritten.`,
    );
  }
  if (census.conversions.plain_rows_recent > 0) {
    problems.push(
      `${census.conversions.plain_rows_recent} conversion(s) with a plain id were created or updated in the last ${quietDays} days. A partner re-pull of one would be parked as an immutable attribution conflict, with the plain id in the quarantine row.`,
    );
  }
  return problems;
}

/** The error's name and code name, never its message: a duplicate-key message carries the value. */
function errorName(error: unknown): string {
  const e = error as { name?: string; codeName?: string };
  return typeof e?.codeName === 'string'
    ? `${e.name ?? 'Error'} ${e.codeName}`
    : (e?.name ?? 'Error');
}

export async function runHashMigration(args: {
  reads: HashReads;
  writes: HashWrites | null;
  options: HashOptions;
  key: Buffer | null;
  now?: Date;
  log?: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
}): Promise<HashReport> {
  const { reads, writes, options, key } = args;
  const now = args.now ?? new Date();
  const log = args.log ?? (() => undefined);
  const sleep =
    args.sleep ?? ((ms: number) => new Promise((done) => setTimeout(done, ms)));
  if (writes && key === null) {
    throw new MinimiseUsageError(`Apply needs ${HASH_KEY_ENV}.`);
  }

  const since = new Date(now.getTime() - options.quietDays * DAY_MS);
  const preflight = await reads.preflight();
  const before = await reads.census(since);
  const joinBefore = await reads.joinCounts();
  const blocking = blockingProblems(preflight, before, options.quietDays);

  const report: HashReport = {
    mode: writes ? 'apply' : 'dry-run',
    complete: true,
    steps: 0,
    quiet_days: options.quietDays,
    key_check: key === null ? null : keyCheckValue(key),
    preflight,
    before,
    after: null,
    join: { before: joinBefore, after: null },
    would_rewrite: {
      rows: before.usermycashbacks.plain,
      conversion_values: before.conversions.plain_values,
      conversion_rows: before.conversions.plain_rows,
      raw_copies:
        before.conversions.raw_aff_sub1_plain_rows +
        before.conversions.raw_aff_sub_plain_rows,
      lifecycle_hash_rows: before.conversions.plain_rows_with_lifecycle_hash,
    },
    rewritten: {
      rows: 0,
      conversion_rows: 0,
      raw_copies: 0,
      buyers_in_one_step: 0,
      lifecycle_hashes: 0,
      lifecycle_hashes_left: 0,
    },
    skipped_changed_rows: 0,
    ok: true,
    problems: [],
  };
  log(
    `mode ${report.mode}; ${before.usermycashbacks.scanned} row(s), ${before.usermycashbacks.plain} plain; ${before.conversions.plain_rows} plain conversion(s) for ${before.conversions.plain_values} buyer(s)`,
  );

  if (!writes || key === null) {
    report.problems.push(...blocking);
    report.ok = report.problems.length === 0;
    log(
      `done: dry-run, ${report.ok ? 'ok' : `${report.problems.length} problem(s)`}`,
    );
    return report;
  }
  if (blocking.length > 0) {
    throw new UnsafeStateError(`${blocking.join(' ')} Nothing was written.`);
  }

  const stopEarly = (): boolean => {
    if (options.maxBatches !== null && report.steps >= options.maxBatches) {
      report.complete = false;
      return true;
    }
    return false;
  };
  const hashOf = (plain: string): string => {
    try {
      return hashBuyerId(key, plain);
    } catch (error) {
      if (error instanceof HashInputError) {
        throw new UnsafeStateError(
          'A read returned an id that is not a plain MyCashBack id. Nothing more was written.',
        );
      }
      throw error;
    }
  };

  try {
    // Buyers that have conversions, one transaction each, in groups. A buyer is a
    // plain id found in aff_sub1 or in a raw copy, so one that only raw holds is
    // rewritten with its row too and not left for the batches below.
    const targets = (await reads.plainConversionTargets())
      .slice()
      .sort((a, b) => (a.plain < b.plain ? -1 : a.plain > b.plain ? 1 : 0));
    for (let start = 0; start < targets.length; start += options.batchSize) {
      if (stopEarly()) break;
      for (const target of targets.slice(start, start + options.batchSize)) {
        const result = await writes.hashBuyer(
          target.plain,
          hashOf(target.plain),
          target.rawCopyIds,
        );
        report.rewritten.rows += result.rows;
        report.rewritten.conversion_rows += result.conversions;
        report.rewritten.raw_copies += result.raw_copies;
        report.rewritten.lifecycle_hashes += result.lifecycle_hashes;
        report.rewritten.lifecycle_hashes_left += result.lifecycle_hashes_left;
        report.rewritten.buyers_in_one_step += 1;
      }
      report.steps += 1;
      log(
        `buyers with conversions: ${report.rewritten.buyers_in_one_step} of ${targets.length} done`,
      );
      if (options.sleepMs > 0) await sleep(options.sleepMs);
    }

    // Rows that have none, in batches, by _id so a skipped row cannot loop.
    let after: string | null = null;
    while (report.complete) {
      if (stopEarly()) break;
      const page = await reads.plainRowBatch(after, options.batchSize);
      if (page.length === 0) break;
      const batch = page.map((row) => {
        if (classifyBuyerId(row.buyerId) !== 'plain') {
          throw new UnsafeStateError(
            'A read returned a row whose id is not a plain MyCashBack id. Nothing more was written.',
          );
        }
        return { id: row.id, plain: row.buyerId, hashed: hashOf(row.buyerId) };
      });
      const result = await writes.hashRows(batch);
      report.rewritten.rows += result.modified;
      report.skipped_changed_rows += batch.length - result.matched;
      report.steps += 1;
      after = page[page.length - 1].id;
      if (report.steps === 1 || report.steps % 20 === 0) {
        log(`rows: ${report.rewritten.rows} rewritten so far`);
      }
      if (page.length < options.batchSize) break;
      if (options.sleepMs > 0) await sleep(options.sleepMs);
    }
  } catch (error) {
    // A mistake about WHAT is safe to act on stops the run. Anything else (a
    // timeout, a dropped connection, a clash) keeps the report of what was done:
    // every finished step is complete and a buyer is never half done.
    if (
      error instanceof UnsafeStateError ||
      error instanceof MinimiseUsageError
    ) {
      throw error;
    }
    report.complete = false;
    report.problems.push(
      `stopped after ${report.steps} finished step${report.steps === 1 ? '' : 's'} by ${errorName(error)}. If the cause was a timeout or a dropped connection, run again; otherwise fix it first.`,
    );
  }

  const attempt = async <T>(
    what: string,
    read: () => Promise<T>,
  ): Promise<T | null> => {
    try {
      return await read();
    } catch (error) {
      report.problems.push(
        `${what} could not run (${errorName(error)}); check it with a dry run.`,
      );
      return null;
    }
  };
  report.after = await attempt('the final recount', () => reads.census(since));
  report.join.after = await attempt('the final join count', () =>
    reads.joinCounts(),
  );

  if (report.skipped_changed_rows > 0) {
    report.problems.push(
      `${report.skipped_changed_rows} row(s) changed between being read and being written and were not hashed; run again to finish them.`,
    );
  }
  if (report.complete && report.after) {
    const rowsLeft = report.after.usermycashbacks.plain;
    const conversionsLeft = report.after.conversions.plain_rows;
    const rawLeft =
      report.after.conversions.raw_aff_sub1_plain_rows +
      report.after.conversions.raw_aff_sub_plain_rows;
    if (rowsLeft + conversionsLeft + rawLeft > 0) {
      report.problems.push(
        `${rowsLeft} row(s), ${conversionsLeft} conversion(s) and ${rawLeft} copy(ies) in conversions.raw still hold a plain id after a complete run; run again.`,
      );
    }
  }
  if (report.join.after) {
    const was = report.join.before;
    const is = report.join.after;
    // A run may merge a plain id with its hash (fewer ids) and may match more
    // (it repaired a buyer that was half done), and a conversion may arrive
    // mid-run for a buyer that has a row (one more id, one more match). It must
    // never lose a match or leave an id with no row that was not there before: it
    // is the ids WITHOUT a row that count, not the number of ids.
    const unmatchedWas = was.values - was.matched;
    const unmatchedIs = is.values - is.matched;
    if (is.matched < was.matched || unmatchedIs > unmatchedWas) {
      report.problems.push(
        `The reward join is worse after the run (ids in conversions ${was.values} to ${is.values}, with a row ${was.matched} to ${is.matched}). Check it before anything reads it.`,
      );
    }
  }
  report.ok = report.problems.length === 0;
  log(
    `done: apply, ${report.complete ? 'complete' : 'stopped early'}, ${report.rewritten.rows} row(s) and ${report.rewritten.conversion_rows} conversion(s) rewritten, ${report.ok ? 'ok' : `${report.problems.length} problem(s)`}`,
  );
  return report;
}

const ObjectId = mongoose.Types.ObjectId;
const DEFAULT_MAX_TIME_MS = 120_000;
const DEFAULT_COMMIT_TIME_MS = 30_000;
/** Ids per `$in` when the join is counted. */
const JOIN_CHUNK = 1000;

const PLAIN = { $regex: PLAIN_BUYER_ID_REGEX };
const HASHED = { $regex: HASHED_BUYER_ID_REGEX };
/** Every spelling of a phone id: plain, hashed and the look-alikes. */
const PHONE_SHAPE = { $regex: LOOK_ALIKE_BUYER_ID_REGEX, $options: 'i' };
/** Everything that begins like a phone id. Every phone-shaped value is one of these. */
const TMN_PREFIXED = { $regex: TMN_PREFIXED_BUYER_ID_REGEX, $options: 'i' };

/**
 * An index the query planner can use for an equality on a plain string: not hidden
 * (a hidden index is kept up to date but the planner ignores it), and with the
 * simple collation (a query that names no collation compares in binary, and an
 * index built with another one cannot serve it). A statement that cannot use the
 * index scans the collection, and a slow one is logged with the plain id and its
 * hash (privacy review of #6303, N2).
 */
function plannerCanUse(entry: {
  hidden?: unknown;
  collation?: { locale?: unknown };
}): boolean {
  return (
    entry.hidden !== true &&
    (entry.collation === undefined || entry.collation.locale === 'simple')
  );
}

/** Exactly one key, `buyerId`, unique and not partial: the index that catches a clash. */
function isBuyerIdUniqueIndex(index: unknown): boolean {
  const entry = index as {
    key?: Record<string, unknown>;
    unique?: unknown;
    partialFilterExpression?: unknown;
    hidden?: unknown;
    collation?: { locale?: unknown };
  };
  const keys = Object.keys(entry.key ?? {});
  return (
    keys.length === 1 &&
    keys[0] === 'buyerId' &&
    entry.unique === true &&
    entry.partialFilterExpression === undefined &&
    plannerCanUse(entry)
  );
}

/**
 * An index the per-buyer update can seek by: its first key is `aff_sub1`, it is
 * not partial (a query that does not repeat the partial filter cannot use one),
 * and the planner can use it (not hidden, simple collation).
 */
function isAffSub1LeadingIndex(index: unknown): boolean {
  const entry = index as {
    key?: Record<string, unknown>;
    partialFilterExpression?: unknown;
    hidden?: unknown;
    collation?: { locale?: unknown };
  };
  return (
    Object.keys(entry.key ?? {})[0] === 'aff_sub1' &&
    entry.partialFilterExpression === undefined &&
    plannerCanUse(entry)
  );
}

/** A document's own _id: an ObjectId and nothing else, or the run stops. */
function documentId(value: unknown, what: string): string {
  const key =
    typeof value === 'object' && value !== null ? linkKey(value) : null;
  if (key === null) {
    throw new UnsafeStateError(
      `${what} has an _id that is not an ObjectId. Nothing more was written.`,
    );
  }
  return key;
}
const rowId = (value: unknown): string =>
  documentId(value, 'A usermycashbacks row');

/** The two keys of a postback's own query that can hold the buyer's id a second time. */
const RAW_KEYS = ['raw.aff_sub1', 'raw.aff_sub'] as const;

const onlyText = (values: readonly unknown[]): string[] =>
  values.filter((value): value is string => typeof value === 'string');

/**
 * Reads. Counts and the plain ids only; nothing here prints, and `plainRowBatch`
 * and `plainConversionValues` hand ids to the run, which never prints them. Every
 * read carries a time limit.
 */
export function mongoHashReads(
  db: mongoose.mongo.Db,
  maxTimeMS: number = DEFAULT_MAX_TIME_MS,
): HashReads {
  const rows = () => db.collection('usermycashbacks');
  const conversions = () => db.collection('conversions');
  const options = { maxTimeMS };

  return {
    async preflight() {
      const hello = (await db.command({ hello: 1 })) as { setName?: unknown };
      const indexes = await rows().indexes();
      const conversionIndexes = await conversions().indexes();
      return {
        replica_set: typeof hello.setName === 'string' && hello.setName !== '',
        buyer_id_unique_index: indexes.some(isBuyerIdUniqueIndex),
        conversions_aff_sub1_index: conversionIndexes.some(
          isAffSub1LeadingIndex,
        ),
      };
    },

    async census(since) {
      // One query at a time: each reads the whole collection, and this runs
      // against production.
      const scanned = await rows().countDocuments({}, options);
      const plain = await rows().countDocuments({ buyerId: PLAIN }, options);
      const hashed = await rows().countDocuments({ buyerId: HASHED }, options);
      const otherPrefix = await rows().countDocuments(
        { buyerId: { $regex: OTHER_PREFIX_BUYER_ID_REGEX } },
        options,
      );
      const phoneShaped = await rows().countDocuments(
        { buyerId: PHONE_SHAPE },
        options,
      );
      const lookAlike = Math.max(0, phoneShaped - plain - hashed);
      const tmnPrefixed = await rows().countDocuments(
        { buyerId: TMN_PREFIXED },
        options,
      );
      const tmnOther = Math.max(0, tmnPrefixed - phoneShaped);

      const plainRows = await conversions().countDocuments(
        { aff_sub1: PLAIN },
        options,
      );
      const hashedRows = await conversions().countDocuments(
        { aff_sub1: HASHED },
        options,
      );
      const phoneShapedRows = await conversions().countDocuments(
        { aff_sub1: PHONE_SHAPE },
        options,
      );
      const tmnPrefixedRows = await conversions().countDocuments(
        { aff_sub1: TMN_PREFIXED },
        options,
      );
      const plainValues = onlyText(
        await conversions().distinct('aff_sub1', { aff_sub1: PLAIN }, options),
      );
      const recent = await conversions().countDocuments(
        {
          aff_sub1: PLAIN,
          $or: [
            { createdAt: { $gte: since } },
            { updatedAt: { $gte: since } },
            { datetime_conversion: { $gte: since } },
          ],
        },
        options,
      );
      const rawAffSub1 = await conversions().countDocuments(
        { 'raw.aff_sub1': PLAIN },
        options,
      );
      const rawAffSub = await conversions().countDocuments(
        { 'raw.aff_sub': PLAIN },
        options,
      );
      const lifecycleHashRows = await conversions().countDocuments(
        { aff_sub1: PLAIN, lifecycle_payload_hash: { $type: 'string' } },
        options,
      );
      const newest = (await conversions()
        .aggregate(
          [
            { $match: { aff_sub1: PLAIN } },
            {
              $group: {
                _id: null,
                newest: {
                  $max: {
                    $max: ['$createdAt', '$updatedAt', '$datetime_conversion'],
                  },
                },
              },
            },
          ],
          options,
        )
        .toArray()) as Array<{ newest?: unknown }>;
      const newestDate = newest[0]?.newest;
      const quarantinePayload = await db
        .collection('quest_conversion_quarantine')
        .countDocuments({ 'payload.aff_sub1': PLAIN }, options);

      return {
        usermycashbacks: {
          scanned,
          plain,
          hashed,
          other_prefix: otherPrefix,
          look_alike: lookAlike,
          tmn_other: tmnOther,
          other: Math.max(
            0,
            scanned - plain - hashed - otherPrefix - lookAlike - tmnOther,
          ),
        },
        conversions: {
          plain_rows: plainRows,
          plain_values: plainValues.length,
          hashed_rows: hashedRows,
          look_alike_rows: Math.max(
            0,
            phoneShapedRows - plainRows - hashedRows,
          ),
          tmn_other_rows: Math.max(0, tmnPrefixedRows - phoneShapedRows),
          plain_rows_recent: recent,
          raw_aff_sub1_plain_rows: rawAffSub1,
          raw_aff_sub_plain_rows: rawAffSub,
          plain_rows_with_lifecycle_hash: lifecycleHashRows,
          newest_plain_activity:
            newestDate instanceof Date
              ? newestDate.toISOString().slice(0, 10)
              : null,
        },
        quest_conversion_quarantine: {
          payload_aff_sub1_plain_rows: quarantinePayload,
        },
      };
    },

    async joinCounts() {
      const values = onlyText(
        await conversions().distinct(
          'aff_sub1',
          { $or: [{ aff_sub1: PLAIN }, { aff_sub1: HASHED }] },
          options,
        ),
      );
      let matched = 0;
      for (let start = 0; start < values.length; start += JOIN_CHUNK) {
        matched += await rows().countDocuments(
          { buyerId: { $in: values.slice(start, start + JOIN_CHUNK) } },
          options,
        );
      }
      return { values: values.length, matched };
    },

    async plainConversionTargets() {
      // The distinct plain ids up top, then ONE scan for the raw copies. That scan
      // reads the plain ids out of raw once, so that no per-buyer write has to look
      // for them: the per-buyer writes go by _id.
      const topLevel = onlyText(
        await conversions().distinct('aff_sub1', { aff_sub1: PLAIN }, options),
      );
      const found = await conversions()
        .find(
          { $or: [{ 'raw.aff_sub1': PLAIN }, { 'raw.aff_sub': PLAIN }] },
          {
            projection: { _id: 1, 'raw.aff_sub1': 1, 'raw.aff_sub': 1 },
            maxTimeMS,
          },
        )
        .toArray();
      const byValue = new Map<string, Set<string>>(
        topLevel.map((value) => [value, new Set<string>()]),
      );
      for (const doc of found) {
        // Raw that is not an object (missing, null, text, a list) holds no key.
        const raw: unknown = doc.raw;
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
          continue;
        }
        for (const key of ['aff_sub1', 'aff_sub']) {
          const value = (raw as Record<string, unknown>)[key];
          if (typeof value === 'string' && classifyBuyerId(value) === 'plain') {
            const ids = byValue.get(value) ?? new Set<string>();
            ids.add(documentId(doc._id, 'A conversion'));
            byValue.set(value, ids);
          }
        }
      }
      return [...byValue].map(([plain, ids]) => ({
        plain,
        rawCopyIds: [...ids],
      }));
    },

    async plainRowBatch(afterId, limit) {
      const found = await rows()
        .find(
          {
            ...(afterId === null
              ? {}
              : { _id: { $gt: new ObjectId(afterId) } }),
            buyerId: PLAIN,
          },
          {
            projection: { _id: 1, buyerId: 1 },
            sort: { _id: 1 },
            limit,
            maxTimeMS,
          },
        )
        .toArray();
      return found.map((doc) => ({
        id: rowId(doc._id),
        buyerId: doc.buyerId as string,
      }));
    },
  };
}

/**
 * Writes. Only `$set` of the id fields and of the stored lifecycle hash and its
 * ordering key: nothing here deletes, inserts, replaces or drops, and no
 * timestamp is touched, because the driver does not run Mongoose timestamps. Each write names the plain value it replaces, so a
 * row or conversion that changed since it was read, or was hashed by another run,
 * simply does not match.
 */
export function mongoHashWrites(
  db: mongoose.mongo.Db,
  maxCommitTimeMS: number = DEFAULT_COMMIT_TIME_MS,
): HashWrites {
  const rows = () => db.collection('usermycashbacks');
  const conversions = () => db.collection('conversions');

  return {
    async hashBuyer(plain, hashed, rawCopyIds) {
      const session = db.client.startSession();
      try {
        let result = {
          rows: 0,
          conversions: 0,
          raw_copies: 0,
          lifecycle_hashes: 0,
          lifecycle_hashes_left: 0,
        };
        await session.withTransaction(
          async () => {
            const row = await rows().updateOne(
              { buyerId: plain },
              { $set: { buyerId: hashed } },
              { session },
            );
            // The stored lifecycle hashes, BEFORE the id changes: only now can each
            // be checked against the row it was made from. Read in the same
            // session, by the aff_sub1 index; a row whose hash does not reproduce
            // is left as it is, and the member merge's rule is the same.
            let lifecycleHashes = 0;
            let lifecycleLeft = 0;
            const stored = await conversions()
              .find(
                {
                  aff_sub1: plain,
                  lifecycle_payload_hash: { $type: 'string' },
                },
                { session },
              )
              .toArray();
            for (const doc of stored) {
              const oldHash = doc.lifecycle_payload_hash as string;
              if (conversionLifecyclePayloadHash(doc) !== oldHash) {
                lifecycleLeft += 1;
                continue;
              }
              const newHash = conversionLifecyclePayloadHash({
                ...doc,
                aff_sub1: hashed,
              });
              // A conversion owned by a member hashes the member, not aff_sub1.
              if (newHash === oldHash) continue;
              const ordering = doc.lifecycle_ordering_key;
              const set: Record<string, unknown> = {
                lifecycle_payload_hash: newHash,
              };
              // `<iso time>:<hash>`: the time half stays, the hash half follows.
              if (
                typeof ordering === 'string' &&
                ordering.endsWith(`:${oldHash}`)
              ) {
                set.lifecycle_ordering_key = `${ordering.slice(0, -oldHash.length)}${newHash}`;
              }
              const written = await conversions().updateOne(
                { _id: doc._id, lifecycle_payload_hash: oldHash },
                { $set: set },
                { session },
              );
              if (written.modifiedCount === 1) lifecycleHashes += 1;
              else lifecycleLeft += 1;
            }
            const converted = await conversions().updateMany(
              { aff_sub1: plain },
              { $set: { aff_sub1: hashed } },
              { session },
            );
            // The raw copies, by _id: an update that named `raw.aff_sub1` alone
            // has no index to seek by and would scan `conversions` once per
            // buyer, and a slow statement is logged with the plain id. Each key
            // names the plain id it replaces, so a copy that changed since it
            // was read does not match.
            let rawCopies = 0;
            if (rawCopyIds.length > 0) {
              const ids = rawCopyIds.map((id) => new ObjectId(id));
              for (const key of RAW_KEYS) {
                const copied = await conversions().updateMany(
                  { _id: { $in: ids }, [key]: plain },
                  { $set: { [key]: hashed } },
                  { session },
                );
                rawCopies += copied.modifiedCount;
              }
            }
            // Set on every attempt: the callback may run again after a
            // transient error, and only the committed attempt is reported.
            result = {
              rows: row.modifiedCount,
              conversions: converted.modifiedCount,
              raw_copies: rawCopies,
              lifecycle_hashes: lifecycleHashes,
              lifecycle_hashes_left: lifecycleLeft,
            };
          },
          {
            readConcern: { level: 'snapshot' },
            writeConcern: { w: 'majority' },
            maxCommitTimeMS,
          },
        );
        return result;
      } finally {
        await session.endSession();
      }
    },

    async hashRows(batch) {
      const result = await rows().bulkWrite(
        batch.map((entry) => ({
          updateOne: {
            filter: { _id: new ObjectId(entry.id), buyerId: entry.plain },
            update: { $set: { buyerId: entry.hashed } },
          },
        })),
        { ordered: false },
      );
      return { matched: result.matchedCount, modified: result.modifiedCount };
    },
  };
}

/** A dry run is never given a write port: there is nothing to call. */
export function buildHashPorts(
  db: mongoose.mongo.Db,
  options: HashOptions,
): { reads: HashReads; writes: HashWrites | null } {
  return {
    reads: mongoHashReads(db, options.scanTimeoutSec * 1000),
    writes: options.apply ? mongoHashWrites(db) : null,
  };
}

export const HASH_USAGE = `migrate-mycashback-buyer-id-hash (#2229, decision 1)

Replaces usermycashbacks.buyerId and conversions.aff_sub1 for MyCashBack buyers
("tmn." and a phone) with one keyed hash, applied the same way to both, so the
reward join keeps working. The hash keeps the prefix and is 32 digits. A dry run
is the default: it needs no key, prints counts only and changes nothing.

  --dry-run                      the default; it beats --apply when both are given
  --apply                        write; needs the three confirmations below and the key
  --database=<name>              the database, when MONGO_URI names none (preview
                                 runs on "test"); it must match one that is named
  --confirm-target=<hosts>/<db>  the target exactly as a dry run prints it
  --confirm-environment=<name>   the Railway environment you are in (production,
                                 preview): it must equal RAILWAY_ENVIRONMENT_NAME
  --confirm-backup=<reference>   your reference for the backup taken for this run
  --confirm-key-check=<8 hex>    the key check value an earlier run printed for the key
                                 (a dry run given the key prints it): an apply needs it,
                                 so two steps cannot use two keys
  --quiet-days=<0-365>           refuse while a plain conversion was created or
                                 updated this many days ago or less (default 35)
  --batch-size=<1-5000>          buyers per group, then rows per batch (default 1000)
  --sleep-ms=<0-5000>            pause between batches (default 25)
  --max-batches=<n>              stop after n batches, for a staged first run
  --scan-timeout-sec=<60-7200>   time limit for each read over a whole collection;
                                 default 600

Reads MONGO_URI from the environment, and only from the environment: a .env file
is not loaded. An apply also reads ${HASH_KEY_ENV}: at least 32 random bytes as
hex digits (for example "openssl rand -hex 32"), kept in the password manager and
never a flag, a file or a Railway variable. A dry run reads it only when it is set,
to print the key check value. Refuses to start when any MONGODB_LOG_* variable is
set: the driver would log every command it sends, plain ids included.

Exit codes: 0 ok (a --max-batches stop too: the report says complete is false),
1 failed, 2 usage, 3 an unsafe state, a failed check, or a run that a failure
stopped part way (the report says which). Take a backup before --apply.`;

const TAG = '[migrate-mycashback-buyer-id-hash]';

/** The connection options, in one place so a spec can pin them: the primary, and majority writes. */
export function hashConnectionOptions(database: string | null) {
  return {
    appName: 'migrate-mycashback-buyer-id-hash',
    readPreference: 'primary' as const,
    writeConcern: { w: 'majority' as const },
    ...(database ? { dbName: database } : {}),
  };
}

/**
 * The whole command, with its connection and printing handed in so the order of
 * refusals can be tested: help, then flags, then MONGO_URI, then the MONGODB_LOG_
 * variables, then the apply gate
 * and the key, and only then a connection. Returns the exit code: 0 ok (a
 * --max-batches stop too), 1 failed, 2 usage, 3 unsafe state, a failed check, or a
 * run that a failure stopped part way.
 */
export async function runHashMigrationCli(
  argv: readonly string[],
  env: {
    MONGO_URI?: string;
    RAILWAY_ENVIRONMENT_NAME?: string;
    MYCASHBACK_BUYER_ID_HASH_KEY?: string;
    [name: string]: string | undefined;
  },
  deps: CliDeps,
): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    deps.out(HASH_USAGE);
    return 0;
  }

  let options: HashOptions;
  try {
    options = parseHashOptions(argv);
  } catch (error) {
    deps.err(`${TAG} ${(error as Error).message}`);
    return 2;
  }

  const uri = env.MONGO_URI;
  if (!uri) {
    deps.err(`${TAG} MONGO_URI is not set. Aborting.`);
    return 2;
  }
  const target = describeMongoTarget(uri);
  if (!target) {
    deps.err(
      `${TAG} MONGO_URI is not a mongodb:// or mongodb+srv:// URI this script can describe safely. Refusing to connect.`,
    );
    return 2;
  }
  // The driver reads these from the environment (connection_string.js hands all
  // eight to its logger) and, when one asks for it, writes every command it sends,
  // with its filter, to stdout or stderr. The per-buyer update and the join count
  // carry plain ids, a dry run's join count included. Set is set: only the names
  // are printed, never a value.
  const driverLogVariables = Object.keys(env)
    .filter((name) => name.startsWith('MONGODB_LOG_'))
    .sort();
  if (driverLogVariables.length > 0) {
    const many = driverLogVariables.length > 1;
    deps.err(
      `${TAG} ${driverLogVariables.join(', ')} ${many ? 'are' : 'is'} set in the environment. The MongoDB driver would write every command it sends, filter included, to a log, and this script's updates and join counts carry plain buyer ids. Unset ${many ? 'them' : 'it'} and run again. Nothing was connected.`,
    );
    return 2;
  }
  let database: string | null;
  let key: Buffer | null = null;
  try {
    database = effectiveDatabase(target, options);
    if (options.apply) assertApplyAllowed(options, uri, env);
    // An apply needs the key. A dry run reads it only when one is given, so that it
    // can print the check value: that is how the value is learned before an apply.
    // A key that is given must be a good one.
    const given = env[HASH_KEY_ENV];
    if (options.apply || (given !== undefined && given !== '')) {
      key = parseHashKey(given);
    }
    if (key !== null) {
      const check = keyCheckValue(key);
      if (options.apply && options.confirmKeyCheck === null) {
        throw new MinimiseUsageError(
          'Apply requires --confirm-key-check=<8 hex digits>: the key check value that the dry run, or an earlier step, printed for this key. Neither this message nor any refusal prints it.',
        );
      }
      // Never the expected value: pasting what a refusal said would confirm
      // whatever key happened to be in the environment.
      if (
        options.confirmKeyCheck !== null &&
        options.confirmKeyCheck !== check
      ) {
        throw new MinimiseUsageError(
          `--confirm-key-check does not match the key in ${HASH_KEY_ENV}. Use the key that the earlier run printed that value for.`,
        );
      }
    }
  } catch (error) {
    // A usage error and a key error say what is wrong and never the value.
    deps.err(`${TAG} ${(error as Error).message}`);
    return 2;
  }

  const label = `${target.hosts.join(',')}/${database ?? '(driver default)'}`;
  deps.out(
    `${TAG} mode: ${options.apply ? 'APPLY (writes)' : 'DRY RUN (writes nothing)'}; target ${label}${
      options.apply ? `; backup reference ${options.confirmBackup}` : ''
    }`,
  );
  if (!database) {
    deps.out(
      `${TAG} MONGO_URI names no database, so the driver's default is used. To apply, name the database with --database=<name>.`,
    );
  }
  if (key !== null) {
    deps.out(
      `${TAG} key check value ${keyCheckValue(key)} (8 digits of a keyed hash of a public label, not the key: an apply is given it back with --confirm-key-check)`,
    );
  }

  let connection: CliConnection | undefined;
  try {
    connection = await deps.connect(uri, options.database);
    const { reads, writes } = buildHashPorts(connection.db, options);
    const report = await runHashMigration({
      reads,
      writes,
      options,
      key,
      log: (line) => deps.out(`${TAG} ${line}`),
    });
    deps.out(JSON.stringify(report, null, 2));
    for (const problem of report.problems) {
      deps.err(`${TAG} problem: ${problem}`);
    }
    return report.ok ? 0 : 3;
  } catch (error) {
    if (error instanceof UnsafeStateError) {
      // Its message is written here and holds counts only.
      deps.err(`${TAG} stopped: ${error.message}`);
      return 3;
    }
    // A database error can carry a stored value (a duplicate-key message names
    // it), so only its name is printed.
    deps.err(
      `${TAG} failed: ${errorName(error)} (the message is not printed: a database error can carry a stored id)`,
    );
    return error instanceof HashKeyError ? 2 : 1;
  } finally {
    await connection?.close().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  process.exitCode = await runHashMigrationCli(
    process.argv.slice(2),
    process.env,
    {
      connect: async (uri, database) => {
        const connection = await mongoose
          .createConnection(uri, hashConnectionOptions(database))
          .asPromise();
        return {
          db: connection.db!,
          close: async () => {
            await connection.close();
          },
        };
      },
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    },
  );
}

// Guard so the exported helpers can be unit-tested without connecting to Mongo.
if (require.main === module) {
  void main();
}
