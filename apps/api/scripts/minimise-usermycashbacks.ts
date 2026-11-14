/**
 * #2229 "Minimise": the founder's 1 Nov 2026 decision for the legacy MyCashBack
 * rows. Keep the rows that are linked to a member or still hold money. Strip
 * name, phone, email, birth date, address and photo from every other row. Empty
 * the old withdrawal password on every row. On 13 Nov 2026 he added seven more
 * personal fields to the strip: the four social handles, gender, note and
 * bannedNote.
 *
 * DRY RUN IS THE DEFAULT and prints counts only: no value, no id, no password.
 * This script does not run itself against anything; running it is the
 * founder's go, after a backup.
 */

import mongoose from 'mongoose';
import { PHONE_BEARING_BUYER_ID_REGEX } from './mycashback-buyer-id-hash';
import { describeMongoTarget, redactSecrets } from './read-only-audit-cli';

/**
 * What happens to every top-level path of the `usermycashbacks` schema. A spec
 * derives the set of paths from the real schema and fails when this table and
 * the schema disagree, so a field added later cannot be forgotten here.
 *
 *   stripped            removed from an unlinked row that holds no money
 *   cleared_everywhere  removed from every row, linked or not
 *   kept                not removed, with the reason
 *   open                personal data this script leaves untouched on purpose,
 *                       because something else settles it (see each entry)
 */
export type FieldDisposition =
  | { kind: 'stripped' }
  | { kind: 'cleared_everywhere' }
  | { kind: 'kept'; why: string }
  | { kind: 'open'; why: string };

export const FIELD_DISPOSITION: Readonly<Record<string, FieldDisposition>> = {
  _id: { kind: 'kept', why: 'the row identity other collections point at' },
  buyerId: {
    kind: 'open',
    why: 'for a MyCashBack buyer it is "tmn." plus the phone number, and the reward reconciler joins conversions on it, so it cannot just be stripped; the founder decided on 13 Nov to replace it with a keyed hash, applied the same way to conversions.aff_sub1, in a separate reviewed migration, and it is left untouched until that has run',
  },
  buyerToken: {
    kind: 'open',
    why: 'a legacy credential-shaped token, shown in admin only as its last 4 characters; the schema requires it, so clearing it is its own decision',
  },
  phoneNumber: { kind: 'stripped' },
  email: { kind: 'stripped' },
  publisherId: {
    kind: 'kept',
    why: 'points at the publisher record, not at a person',
  },
  balance: {
    kind: 'kept',
    why: 'the only record of money owed to a former member; it also decides which rows this script may touch',
  },
  binded: { kind: 'kept', why: 'a flag with no contact data' },
  firstName: { kind: 'stripped' },
  lastName: { kind: 'stripped' },
  facebookIdentity: { kind: 'stripped' },
  instagramIdentity: { kind: 'stripped' },
  twitterIdentity: { kind: 'stripped' },
  lineIdentity: { kind: 'stripped' },
  metadata: {
    kind: 'kept',
    why: 'bonus counters and a display language, no contact data',
  },
  rating: { kind: 'kept', why: 'a number with no contact data' },
  address: { kind: 'stripped' },
  city: { kind: 'stripped' },
  zipCode: { kind: 'stripped' },
  banned: {
    kind: 'kept',
    why: 'a flag the platform needs if the row is ever linked again',
  },
  bannedNote: { kind: 'stripped' },
  note: { kind: 'stripped' },
  gender: { kind: 'stripped' },
  creditScoreType: { kind: 'kept', why: 'a number with no contact data' },
  isReSeller: { kind: 'kept', why: 'a flag with no contact data' },
  dateOfBirth: { kind: 'stripped' },
  emailVerified: {
    kind: 'kept',
    why: 'a flag; it describes an email this script removes and names no one',
  },
  phoneNumberVerified: {
    kind: 'kept',
    why: 'a flag; it describes a number this script removes and names no one',
  },
  flags: { kind: 'kept', why: 'two booleans from the legacy app' },
  pictureProfile: { kind: 'stripped' },
  withdrawalPassword: { kind: 'cleared_everywhere' },
  createdAt: {
    kind: 'kept',
    why: 'row history; the governance audit reports its range',
  },
  updatedAt: {
    kind: 'kept',
    why: 'row history; this script never writes it, so the audit last-activity range stays true',
  },
  __v: { kind: 'kept', why: 'the Mongoose version key' },
};

/**
 * Fields a dry run found STORED on the rows that the schema does not declare,
 * once someone has decided what each one is. Empty until then. The schema is
 * strict, so it hides what it does not declare; the rows were imported from
 * the legacy app and may carry more. A name that is in neither table stops
 * apply (see `fieldCensus`), because it could hold personal data this script
 * would not remove, or money it would not see.
 */
export const UNDECLARED_FIELD_DISPOSITION: Readonly<
  Record<string, FieldDisposition>
> = {};

/**
 * The known field names one level down. A spec compares each list with the
 * paths of the real sub-schema, so a field added there fails until decided.
 * `balance` is the one that matters most: money held in an entry sub-field this
 * script does not know would be invisible to both of its money checks.
 */
export const NESTED_KNOWN: Readonly<
  Record<'balance' | 'metadata' | 'flags', readonly string[]>
> = {
  balance: [
    'amount',
    'currency',
    'lastUpdated',
    '_id',
    'createdAt',
    'updatedAt',
  ],
  metadata: [
    'currentLanguage',
    'firstTimeBonusAmount',
    'gotFirstTimeBonus',
    'joinedStairSequenceBonus',
    'joinedStairSequenceBonusAt',
    'joinedVipBonus',
    'joinedVipBonusAt',
  ],
  flags: ['hasRequestTNGDToken', 'isRedirectedFromBrowser'],
};

function pathsOfKind(kind: FieldDisposition['kind']): readonly string[] {
  return [
    ...Object.entries(FIELD_DISPOSITION),
    ...Object.entries(UNDECLARED_FIELD_DISPOSITION),
  ]
    .filter(([, disposition]) => disposition.kind === kind)
    .map(([path]) => path);
}

/** Removed from every unlinked row that holds no money. */
export const STRIP_FIELDS = pathsOfKind('stripped');
/** Removed from every row. */
export const CLEAR_EVERYWHERE_FIELDS = pathsOfKind('cleared_everywhere');
/** Personal data this script leaves untouched on purpose; reported, never touched. */
export const OPEN_FIELDS = pathsOfKind('open');

export type MinimiseOptions = {
  apply: boolean;
  batchSize: number;
  sleepMs: number;
  maxBatches: number | null;
  /** The longest, in seconds, one read over the whole collection may take. */
  scanTimeoutSec: number;
  database: string | null;
  confirmTarget: string | null;
  confirmEnvironment: string | null;
  confirmBackup: string | null;
};

/** A refusal caused by how the script was asked to run. Exit code 2. */
export class MinimiseUsageError extends Error {
  override name = 'MinimiseUsageError';
}

const NUMBER_FLAGS: Record<
  string,
  {
    key: 'batchSize' | 'sleepMs' | 'maxBatches' | 'scanTimeoutSec';
    min: number;
    max: number;
  }
> = {
  'batch-size': { key: 'batchSize', min: 1, max: 5000 },
  'sleep-ms': { key: 'sleepMs', min: 0, max: 5000 },
  'max-batches': { key: 'maxBatches', min: 1, max: 1_000_000 },
  'scan-timeout-sec': { key: 'scanTimeoutSec', min: 60, max: 7200 },
};

const TEXT_FLAGS: Record<
  string,
  {
    key: 'database' | 'confirmTarget' | 'confirmEnvironment' | 'confirmBackup';
    pattern?: RegExp;
    rule?: string;
  }
> = {
  database: {
    key: 'database',
    pattern: /^[A-Za-z0-9_-]{1,63}$/,
    rule: 'letters, digits, _ and - (1 to 63 characters)',
  },
  'confirm-target': { key: 'confirmTarget' },
  'confirm-environment': {
    key: 'confirmEnvironment',
    pattern: /^[A-Za-z0-9_-]{1,40}$/,
    rule: 'letters, digits, _ and - (1 to 40 characters)',
  },
  'confirm-backup': { key: 'confirmBackup' },
};

/**
 * Own keys only. A plain object also answers `in` for `constructor` and its
 * kin, which would let `--constructor=1` through as if it were a flag.
 */
const hasOwn = (table: object, name: string): boolean =>
  Object.prototype.hasOwnProperty.call(table, name);

/**
 * The flag's own name, and nothing that follows it. An argument that is not a
 * flag is not repeated at all: it may be a connection string typed in the
 * wrong place.
 */
function flagName(arg: string): string {
  const match = /^--[a-z][a-z-]{0,30}/.exec(arg);
  return match ? match[0] : 'an argument that is not a flag';
}

/**
 * `--dry-run` beats `--apply`: an operator passing both is contradicting
 * themselves, and this script strips personal data, so ambiguity must never
 * resolve to the destructive reading. Unknown flags are refused, so a typo
 * cannot quietly change what runs.
 */
export function parseMinimiseOptions(argv: readonly string[]): MinimiseOptions {
  let apply = false;
  let dryRun = false;
  const seen = new Set<string>();
  const options: MinimiseOptions = {
    apply: false,
    batchSize: 1000,
    sleepMs: 25,
    maxBatches: null,
    scanTimeoutSec: 600,
    database: null,
    confirmTarget: null,
    confirmEnvironment: null,
    confirmBackup: null,
  };

  for (const arg of argv) {
    if (arg === '--apply') {
      apply = true;
      continue;
    }
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    const match = /^--([a-z][a-z-]*)=(.*)$/.exec(arg);
    const name = match?.[1] ?? arg.replace(/^--/, '');
    const isNumber = hasOwn(NUMBER_FLAGS, name);
    const isText = hasOwn(TEXT_FLAGS, name);
    if (!isNumber && !isText) {
      throw new MinimiseUsageError(`Unknown argument: ${flagName(arg)}`);
    }
    if (!match || match[2] === '') {
      throw new MinimiseUsageError(
        `--${name} needs a value: --${name}=<value>`,
      );
    }
    if (seen.has(name)) {
      throw new MinimiseUsageError(`--${name} was given more than once`);
    }
    seen.add(name);
    const value = match[2];
    if (isNumber) {
      const { key, min, max } = NUMBER_FLAGS[name];
      const parsed = /^\d+$/.test(value) ? Number(value) : NaN;
      if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
        throw new MinimiseUsageError(
          `--${name} must be a whole number from ${min} to ${max}`,
        );
      }
      options[key] = parsed;
    } else {
      const { key, pattern, rule } = TEXT_FLAGS[name];
      if (pattern && !pattern.test(value)) {
        throw new MinimiseUsageError(`--${name} must use ${rule}`);
      }
      options[key] = value;
    }
  }

  options.apply = apply && !dryRun;
  return options;
}

/**
 * The database a run uses: the one MONGO_URI names, or the one typed with
 * --database when the URI names none (preview's MONGO_URI carries no path and
 * its database is `test`). Two different names are a conflict, never a choice.
 */
export function effectiveDatabase(
  target: { database: string | null },
  options: Pick<MinimiseOptions, 'database'>,
): string | null {
  if (
    target.database &&
    options.database &&
    target.database !== options.database
  ) {
    throw new MinimiseUsageError(
      `MONGO_URI names database ${target.database}, which conflicts with --database=${options.database}.`,
    );
  }
  return target.database ?? options.database ?? null;
}

/** The operator's own reference for the backup taken before this run. */
const BACKUP_REFERENCE = /^[A-Za-z0-9._:/+-]{8,120}$/;

/**
 * Apply needs three things typed by a person, plus a backup reference: the
 * exact target (so a URI in the shell cannot be applied to the wrong database
 * by accident) and the Railway environment it is running in (so a command
 * rehearsed on preview cannot run on production just because both databases
 * carry the same name). Returns the target label. No message here ever
 * carries the URI or its credentials.
 */
export function assertApplyAllowed(
  options: MinimiseOptions,
  mongoUri: string,
  env: { RAILWAY_ENVIRONMENT_NAME?: string },
): string {
  const target = describeMongoTarget(mongoUri);
  if (!target) {
    throw new MinimiseUsageError(
      'MONGO_URI could not be read safely; refusing to apply.',
    );
  }
  const database = effectiveDatabase(target, options);
  if (!database) {
    throw new MinimiseUsageError(
      'Apply requires a database to be named: MONGO_URI names none, so the driver would pick its own default. Name it with --database=<name> (preview runs on "test").',
    );
  }
  const label = `${target.hosts.join(',')}/${database}`;
  if (options.confirmTarget !== label) {
    throw new MinimiseUsageError(`Apply requires --confirm-target=${label}.`);
  }
  const environment = env.RAILWAY_ENVIRONMENT_NAME?.trim();
  if (!environment) {
    throw new MinimiseUsageError(
      'Apply needs RAILWAY_ENVIRONMENT_NAME in the environment, so it runs only inside a Railway container.',
    );
  }
  if (options.confirmEnvironment !== environment) {
    throw new MinimiseUsageError(
      `Apply requires --confirm-environment=${environment}.`,
    );
  }
  if (!options.confirmBackup || !BACKUP_REFERENCE.test(options.confirmBackup)) {
    throw new MinimiseUsageError(
      'Apply requires --confirm-backup=<your reference for the backup taken for this run> (8 to 120 characters: letters, digits and . _ : / + -).',
    );
  }
  return label;
}

export type BalanceVerdict = 'none' | 'money' | 'unreadable';

/**
 * Does this row hold money? `none` only when the balance is provably nothing:
 * missing, null, an empty list, or a list whose every entry is an object with
 * a numeric amount of exactly 0. A debt is not nothing. Anything that cannot be
 * read (a balance that is present but not a list, or a list entry that is text,
 * null, a nested list, has no amount, or has an amount that is NaN, text or a
 * Decimal128) is `unreadable`, and an unreadable balance keeps its row: a wrong
 * "no money" would destroy the only record of what a former member is owed. A
 * missing or null balance holds no money, so its row is not kept for that
 * reason. A spec runs the same cases against Mongo's own `$expr` guard on a
 * real server.
 */
export function classifyBalance(balance: unknown): BalanceVerdict {
  if (balance === undefined || balance === null) return 'none';
  if (!Array.isArray(balance)) return 'unreadable';
  let unreadable = false;
  for (const entry of balance) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      unreadable = true;
      continue;
    }
    const amount = (entry as { amount?: unknown }).amount;
    if (typeof amount !== 'number' || !Number.isFinite(amount)) {
      unreadable = true;
      continue;
    }
    if (amount !== 0) return 'money';
  }
  return unreadable ? 'unreadable' : 'none';
}

const HEX_ID = /^[0-9a-fA-F]{24}$/;

/**
 * The one key a row id and a link entry are compared by: lower-case hex.
 * `users.mycashback_linked_ids` is a Mixed path, so a link may be stored as an
 * ObjectId or as hex text, and either must find its row. An ObjectId is
 * recognised by its bson type tag rather than `instanceof`, so a second copy
 * of the bson package does not hide a link. Anything else is not a key.
 */
export function linkKey(value: unknown): string | null {
  if (typeof value === 'string') {
    return HEX_ID.test(value) ? value.toLowerCase() : null;
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const candidate = value as { _bsontype?: unknown; toHexString?: unknown };
    if (
      candidate._bsontype === 'ObjectId' &&
      typeof candidate.toHexString === 'function'
    ) {
      const hex: unknown = (candidate.toHexString as () => unknown).call(value);
      return typeof hex === 'string' && HEX_ID.test(hex)
        ? hex.toLowerCase()
        : null;
    }
  }
  return null;
}

/** A state the script cannot prove safe to act on. Exit code 3, nothing written for it. */
export class UnsafeStateError extends Error {
  override name = 'UnsafeStateError';
}

export type MinimiseRow = { id: string; balance: unknown };

/** How often each stored field NAME occurs, never a value. */
export type FieldCensus = {
  top: Record<string, number>;
  balance: Record<string, number>;
  metadata: Record<string, number>;
  flags: Record<string, number>;
};
export type UndeclaredField = { path: string; count: number };
export type WriteResult = { matched: number; modified: number };

export type MinimiseReads = {
  rowBatch(afterId: string | null, limit: number): Promise<MinimiseRow[]>;
  linkEntriesHolding(rowIds: readonly string[]): Promise<unknown[]>;
  allLinkEntries(): Promise<unknown[]>;
  allWithdrawReferences(): Promise<unknown[]>;
  nonObjectIdRows(): Promise<number>;
  fieldCensus(): Promise<FieldCensus>;
  buyerIdsCarryingPhone(rowIds: readonly string[]): Promise<number>;
  rowsWithIdentity(rowIds: readonly string[]): Promise<number>;
  passwordsInSpan(afterId: string | null, uptoId: string): Promise<number>;
  passwordsRemaining(): Promise<number>;
  linkedRowsWithoutIdentity(rowIds: readonly string[]): Promise<number>;
};

export type MinimiseWrites = {
  stripIdentity(rowIds: readonly string[]): Promise<WriteResult>;
  clearPasswords(afterId: string | null, uptoId: string): Promise<WriteResult>;
};

export type MinimiseReport = {
  mode: 'dry-run' | 'apply';
  complete: boolean;
  batches: number;
  scanned: number;
  kept: {
    linked: number;
    withdraw_history: number;
    money: number;
    unreadable_balance: number;
  };
  eligible: number;
  eligible_with_identity: number;
  eligible_buyer_id_carries_phone: number;
  identity_stripped: number;
  write_guard_rejected: number;
  withdrawal_password: {
    non_empty_seen: number;
    cleared: number;
    non_empty_after: number | null;
  };
  undeclared_fields: UndeclaredField[];
  /** Null or undefined link and reference entries skipped: they name no row. */
  ignored_null_entries: number;
  linked_rows: number;
  linked_rows_without_identity: { before: number; after: number | null };
  fields: {
    stripped: string[];
    cleared_everywhere: string[];
    open_left_untouched: string[];
  };
  ok: boolean;
  problems: string[];
};

/**
 * The account ids in a list of raw link or reference entries. A null or an
 * undefined names no row (the runtime resolver skips them too), so it is
 * counted and left out; anything else that is not an account id is
 * `unreadable`, and unreadable stops the run.
 */
function readEntryKeys(entries: readonly unknown[]): {
  keys: Set<string>;
  unreadable: number;
  nulls: number;
} {
  const out = { keys: new Set<string>(), unreadable: 0, nulls: 0 };
  for (const entry of entries) {
    if (entry === null || entry === undefined) {
      out.nulls += 1;
      continue;
    }
    const key = linkKey(entry);
    if (key === null) out.unreadable += 1;
    else out.keys.add(key);
  }
  return out;
}

/**
 * What a failed read is called in a report: its name and code, never its
 * message, which may quote the connection string.
 */
function errorName(error: unknown): string {
  const e = error as { name?: string; codeName?: string };
  return typeof e?.codeName === 'string'
    ? `${e.name ?? 'Error'} ${e.codeName}`
    : (e?.name ?? 'Error');
}

const PLAIN_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
// A long run of hex digits is an id (a LINE user id is "U" and 32 of them), and
// a run of nine or more digits is a phone number or a numeric id: neither is a
// field name, even though a letter in front makes it pass for an identifier.
// This is a heuristic that only widens what is hidden; it is not a guarantee.
const LOOKS_LIKE_A_VALUE = /[0-9a-fA-F]{16,}|[0-9]{9,}/;
const UNUSUAL_NAME = '(a name that is not a plain identifier)';

/**
 * The stored field names that neither table knows, with how often each occurs.
 * A name that is not a plain identifier is never shown: a key can itself be a
 * value (a phone number, an email), so those are counted under one fixed label.
 */
function undeclaredFields(census: FieldCensus): UndeclaredField[] {
  const knownTop = new Set([
    ...Object.keys(FIELD_DISPOSITION),
    ...Object.keys(UNDECLARED_FIELD_DISPOSITION),
  ]);
  const found: UndeclaredField[] = [];
  let unusual = 0;
  const collect = (
    prefix: string,
    names: Record<string, number>,
    known: ReadonlySet<string>,
  ) => {
    for (const [name, count] of Object.entries(names)) {
      if (known.has(name)) continue;
      if (!PLAIN_NAME.test(name) || LOOKS_LIKE_A_VALUE.test(name)) {
        unusual += count;
        continue;
      }
      found.push({ path: prefix ? `${prefix}.${name}` : name, count });
    }
  };
  collect('', census.top, knownTop);
  collect('balance', census.balance, new Set(NESTED_KNOWN.balance));
  collect('metadata', census.metadata, new Set(NESTED_KNOWN.metadata));
  collect('flags', census.flags, new Set(NESTED_KNOWN.flags));
  found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  if (unusual > 0) found.push({ path: UNUSUAL_NAME, count: unusual });
  return found;
}

/**
 * The whole decision, over two small ports so it can be tested without Mongo.
 *
 * Order matters:
 *  1. Preflight, before a single row is read: every link on every user and
 *     every account a withdrawal names must be readable as an account id.
 *     Otherwise "linked" cannot be proved, and the run stops with nothing
 *     written.
 *  2. Per batch of rows, in _id order: links are read again for exactly those
 *     rows, so a member who links while the run is going is spared.
 *  3. Each row is counted once, in this precedence: linked, then withdrawal
 *     history, then money, then an unreadable balance. Only a row that is none
 *     of those is eligible.
 *  4. Apply strips the personal fields of the eligible rows and empties the
 *     withdrawal password on EVERY row of the span, linked or not.
 *  5. Afterwards: no withdrawal password may remain, and no linked row may have
 *     lost its personal data.
 *
 * Nothing here reads, logs or returns a personal value or an id: the ports hand
 * back ids and balances only, and the report is counts.
 */
export async function runMinimise(args: {
  reads: MinimiseReads;
  writes: MinimiseWrites | null;
  options: MinimiseOptions;
  log?: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
}): Promise<MinimiseReport> {
  const { reads, writes, options } = args;
  const log = args.log ?? (() => undefined);
  const sleep =
    args.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  if (options.apply && !writes) {
    throw new MinimiseUsageError('Apply needs a write port; none was given.');
  }
  if (!options.apply && writes) {
    throw new MinimiseUsageError(
      'A dry run must never be given a write port; refusing.',
    );
  }

  const nonObjectIdRows = await reads.nonObjectIdRows();
  if (nonObjectIdRows > 0) {
    throw new UnsafeStateError(
      `${nonObjectIdRows} usermycashbacks row(s) have an _id that is not an ObjectId, so links to them cannot be proved. Nothing was written.`,
    );
  }

  const linkedRead = readEntryKeys(await reads.allLinkEntries());
  if (linkedRead.unreadable > 0) {
    throw new UnsafeStateError(
      `${linkedRead.unreadable} link entr(ies) on users cannot be read as an account id, so the set of linked rows cannot be proved complete. Nothing was written.`,
    );
  }
  const linked = linkedRead.keys;
  const withdrawnRead = readEntryKeys(await reads.allWithdrawReferences());
  if (withdrawnRead.unreadable > 0) {
    throw new UnsafeStateError(
      `${withdrawnRead.unreadable} account reference(s) on withdraws cannot be read as an account id, so money in flight cannot be ruled out. Nothing was written.`,
    );
  }
  const withdrawn = withdrawnRead.keys;

  // What is actually stored, by name only. A field neither table knows could be
  // personal data this script would not remove, or money it would not see, so
  // apply refuses; a dry run reports it and carries on so both can be read.
  const undeclared = undeclaredFields(await reads.fieldCensus());
  const undeclaredText =
    undeclared.length === 0
      ? ''
      : `${undeclared.length} stored field name(s) are not in the field table: ${undeclared
          .map((field) => `${field.path} (${field.count})`)
          .join(
            ', ',
          )}. A field outside the table could hold personal data the script would not remove, or money it would not see.`;
  if (undeclared.length > 0 && writes) {
    throw new UnsafeStateError(`${undeclaredText} Nothing was written.`);
  }

  const report: MinimiseReport = {
    mode: options.apply ? 'apply' : 'dry-run',
    complete: true,
    batches: 0,
    scanned: 0,
    kept: { linked: 0, withdraw_history: 0, money: 0, unreadable_balance: 0 },
    eligible: 0,
    eligible_with_identity: 0,
    eligible_buyer_id_carries_phone: 0,
    identity_stripped: 0,
    write_guard_rejected: 0,
    withdrawal_password: {
      non_empty_seen: 0,
      cleared: 0,
      non_empty_after: null,
    },
    undeclared_fields: undeclared,
    ignored_null_entries: linkedRead.nulls + withdrawnRead.nulls,
    linked_rows: linked.size,
    linked_rows_without_identity: {
      before: await reads.linkedRowsWithoutIdentity([...linked]),
      after: null,
    },
    fields: {
      stripped: [...STRIP_FIELDS],
      cleared_everywhere: [...CLEAR_EVERYWHERE_FIELDS],
      open_left_untouched: [...OPEN_FIELDS],
    },
    ok: true,
    problems: [],
  };
  if (undeclared.length > 0) {
    report.problems.push(
      `${undeclaredText} Decide each one, add it to the field table, then run again.`,
    );
  }
  log(
    `mode ${report.mode}; ${linked.size} linked row(s), ${withdrawn.size} row(s) named by withdrawals`,
  );

  let after: string | null = null;
  try {
    for (;;) {
      if (options.maxBatches !== null && report.batches >= options.maxBatches) {
        report.complete = false;
        break;
      }
      const page = await reads.rowBatch(after, options.batchSize);
      if (page.length === 0) break;

      const rows = page.map((row) => {
        const id = linkKey(row.id);
        if (id === null) {
          throw new UnsafeStateError(
            'A row id could not be read as an ObjectId. Nothing more was written.',
          );
        }
        return { id, balance: row.balance };
      });
      const ids = rows.map((row) => row.id);

      const freshRead = readEntryKeys(await reads.linkEntriesHolding(ids));
      if (freshRead.unreadable > 0) {
        throw new UnsafeStateError(
          'A link entry that cannot be read as an account id appeared during the run. Nothing more was written.',
        );
      }
      const fresh = freshRead.keys;

      // This batch's counts are kept apart and added to the report only once its
      // reads are done, so a read that fails part way cannot leave a report whose
      // counts disagree with each other.
      const batch = {
        linked: 0,
        withdraw_history: 0,
        money: 0,
        unreadable_balance: 0,
      };
      let eligible: string[] = [];
      for (const row of rows) {
        if (linked.has(row.id) || fresh.has(row.id)) {
          batch.linked += 1;
        } else if (withdrawn.has(row.id)) {
          batch.withdraw_history += 1;
        } else {
          const verdict = classifyBalance(row.balance);
          if (verdict === 'money') batch.money += 1;
          else if (verdict === 'unreadable') batch.unreadable_balance += 1;
          else eligible.push(row.id);
        }
      }
      let withIdentity =
        eligible.length > 0 ? await reads.rowsWithIdentity(eligible) : 0;
      // A phone survives the strip inside `buyerId` ("tmn." plus the number): the
      // count is what the founder needs to decide whether to pseudonymise it.
      let withPhone =
        eligible.length > 0 ? await reads.buyerIdsCarryingPhone(eligible) : 0;
      const upto = ids[ids.length - 1];
      const passwords = await reads.passwordsInSpan(after, upto);

      // The last look, apply only and only when there is something to strip, just
      // before the write: links are read once more for the rows about to lose
      // their data. A link written since the read at the top of the batch spares
      // its row. The window cannot be closed (the link lives in another
      // collection), only shrunk to one round trip, and the check after the run
      // is the net for what still gets through.
      if (writes && withIdentity > 0) {
        const lateRead = readEntryKeys(
          await reads.linkEntriesHolding(eligible),
        );
        if (lateRead.unreadable > 0) {
          throw new UnsafeStateError(
            'A link entry that cannot be read as an account id appeared during the run. Nothing more was written.',
          );
        }
        const late = lateRead.keys;
        const spared = eligible.filter((id) => late.has(id));
        if (spared.length > 0) {
          eligible = eligible.filter((id) => !late.has(id));
          batch.linked += spared.length;
          withIdentity =
            eligible.length > 0 ? await reads.rowsWithIdentity(eligible) : 0;
          withPhone =
            eligible.length > 0
              ? await reads.buyerIdsCarryingPhone(eligible)
              : 0;
        }
      }
      report.scanned += rows.length;
      report.kept.linked += batch.linked;
      report.kept.withdraw_history += batch.withdraw_history;
      report.kept.money += batch.money;
      report.kept.unreadable_balance += batch.unreadable_balance;
      report.eligible += eligible.length;
      report.eligible_with_identity += withIdentity;
      report.eligible_buyer_id_carries_phone += withPhone;
      report.withdrawal_password.non_empty_seen += passwords;

      if (writes) {
        if (withIdentity > 0) {
          const result = await writes.stripIdentity(eligible);
          report.identity_stripped += result.modified;
          report.write_guard_rejected += Math.max(
            0,
            withIdentity - result.matched,
          );
        }
        if (passwords > 0) {
          const result = await writes.clearPasswords(after, upto);
          report.withdrawal_password.cleared += result.modified;
        }
      }

      // `batches` counts finished batches: a failure names how many are done.
      report.batches += 1;
      after = upto;
      if (report.batches === 1 || report.batches % 20 === 0) {
        log(
          `batch ${report.batches}: scanned ${report.scanned}, eligible ${report.eligible}, identity removed ${report.identity_stripped}, passwords emptied ${report.withdrawal_password.cleared}`,
        );
      }
      if (page.length < options.batchSize) break;
      if (options.sleepMs > 0) await sleep(options.sleepMs);
    }
  } catch (error) {
    // A mistake about WHAT is safe to act on stops the run, as before. Anything
    // else (a timeout, a dropped connection) keeps the report of what was
    // already written: every finished batch is complete, so a rerun continues.
    if (
      error instanceof UnsafeStateError ||
      error instanceof MinimiseUsageError
    ) {
      throw error;
    }
    report.complete = false;
    const finished = report.batches;
    report.problems.push(
      `stopped after ${finished} finished batch${finished === 1 ? '' : 'es'} by ${errorName(error)}; the next batch may be partly written, and every finished batch is complete. If the cause was a timeout or a dropped connection, run again; otherwise fix it first.`,
    );
  }

  if (writes) {
    // The writes are done. A check that fails now (a timeout on the full scan,
    // a dropped connection) must not lose the report of what was written, so
    // each one becomes a named problem instead of an exception.
    const attempt = async <T>(
      what: string,
      read: () => Promise<T>,
    ): Promise<T | null> => {
      try {
        return await read();
      } catch (error) {
        report.problems.push(
          `${what} could not run (${errorName(error)}); check it with the audit instead.`,
        );
        return null;
      }
    };

    if (report.write_guard_rejected > 0) {
      report.problems.push(
        `${report.write_guard_rejected} row(s) changed between being read and being written and were not stripped; run again to finish them.`,
      );
    }
    if (report.complete) {
      const remaining = await attempt(
        'the final withdrawal password recount',
        () => reads.passwordsRemaining(),
      );
      report.withdrawal_password.non_empty_after = remaining;
      if (remaining !== null && remaining > 0) {
        report.problems.push(
          `${remaining} row(s) still carry a withdrawal password after a complete run; run again, then re-run the audit.`,
        );
      }
    }
    const linkedNow = await attempt('the final read of links', async () => {
      const now = new Set(linked);
      for (const entry of await reads.allLinkEntries()) {
        const key = linkKey(entry);
        if (key !== null) now.add(key);
      }
      return now;
    });
    if (linkedNow) {
      report.linked_rows = linkedNow.size;
      const blankAfter = await attempt('the final check of linked rows', () =>
        reads.linkedRowsWithoutIdentity([...linkedNow]),
      );
      report.linked_rows_without_identity.after = blankAfter;
      if (
        blankAfter !== null &&
        blankAfter > report.linked_rows_without_identity.before
      ) {
        report.problems.push(
          `linked row(s) with no personal data left rose from ${report.linked_rows_without_identity.before} to ${blankAfter}; compare with the backup before running again.`,
        );
      }
    }
  }

  report.ok = report.problems.length === 0;
  log(
    `done: ${report.mode}, ${report.complete ? 'complete' : 'stopped early'}, scanned ${report.scanned}, ${report.ok ? 'ok' : `${report.problems.length} problem(s)`}`,
  );
  return report;
}

const ObjectId = mongoose.Types.ObjectId;
const DEFAULT_MAX_TIME_MS = 120_000;
/** The reads that cover the whole collection run once and get longer. */
const FULL_SCAN_MAX_TIME_MS = 600_000;
const CHUNK = 1000;

/**
 * The write-time twin of `classifyBalance`: a row passes only when its balance
 * is missing, null or a list whose every entry is an object with an `amount`
 * equal to exactly 0 (numeric equality, so 0, -0 and a long or Decimal128 zero
 * pass; text, null, a missing amount, NaN and any non-zero value do not). Mongo
 * evaluates it on the row as it is when the write lands, so a balance that
 * changed after the read still cannot be stripped. The JS classifier is
 * stricter on one shape (a Decimal128 zero reads as unreadable there), which
 * only ever keeps a row. A spec runs both against a real server.
 *
 * The `$type: 'object'` test below is redundant with the amount equality: a
 * non-document has no `amount`, so `$eq` is already false for it. A mutation
 * run confirmed that removing it changes no result. It stays so the rule reads
 * on its face, and the clause that matters (the balance type test above) is
 * the one a mutation run does catch.
 */
export const NO_MONEY_GUARD = {
  $expr: {
    $and: [
      { $in: [{ $type: '$balance' }, ['missing', 'null', 'array']] },
      {
        $eq: [
          {
            $size: {
              $filter: {
                input: { $cond: [{ $isArray: '$balance' }, '$balance', []] },
                as: 'entry',
                cond: {
                  $not: [
                    {
                      $and: [
                        { $eq: [{ $type: '$$entry' }, 'object'] },
                        { $eq: ['$$entry.amount', 0] },
                      ],
                    },
                  ],
                },
              },
            },
          },
          0,
        ],
      },
    ],
  },
};

// Present: not null and not empty (`$nin` with null also drops a missing
// field), or a stored array of any kind. Mongo matches an array when ANY
// element does, so `['hash', '']` would otherwise slip past `$nin: [null, '']`
// and be reported as empty by the recount and by the audit alike.
const present = (field: string) => ({
  $or: [{ [field]: { $nin: [null, ''] } }, { [field]: { $type: 'array' } }],
});
// Missing, null or empty, and not an array.
const blankField = (field: string) => ({
  $and: [
    { [field]: { $in: [null, ''] } },
    { [field]: { $not: { $type: 'array' } } },
  ],
});
const anyStripFieldPresent = () => ({ $or: STRIP_FIELDS.map(present) });
const everyStripFieldBlank = () => ({ $and: STRIP_FIELDS.map(blankField) });
const anyPasswordPresent = () => ({
  $or: CLEAR_EVERYWHERE_FIELDS.map(present),
});
const unsetOf = (fields: readonly string[]) =>
  Object.fromEntries(fields.map((field) => [field, '']));

const objectIds = (ids: readonly string[]) => ids.map((id) => new ObjectId(id));

// A MyCashBack buyer id that still carries the member's phone: "tmn." and the
// phone digits, in any case, with stray spaces ignored (transactions.service.ts
// reads it the same way). An id with exactly 32 digits is not counted: it is a
// hash (the keyed-hash migration, #2229 decision 1), with the shape of a phone id
// and no phone in it.
const PHONE_BUYER_ID = PHONE_BEARING_BUYER_ID_REGEX;

function chunksOf<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    out.push(items.slice(index, index + size));
  }
  return out;
}

/** The rows' own _id: an ObjectId and nothing else, or the run stops. */
function rowObjectId(value: unknown): string {
  const key =
    typeof value === 'object' && value !== null ? linkKey(value) : null;
  if (key === null) {
    throw new UnsafeStateError(
      'A usermycashbacks row has an _id that is not an ObjectId. Nothing more was written.',
    );
  }
  return key;
}

/** Every raw entry of a link or reference field: a list's items, or a stray value as is. */
function entriesOf(docs: readonly unknown[], field: string): unknown[] {
  return docs.flatMap((doc) => {
    const value = (doc as Record<string, unknown>)[field];
    return Array.isArray(value) ? value : [value];
  });
}

/** Arrays with at least one item, plus any value that is not an array at all. */
const hasEntries = (field: string) => ({
  $or: [
    { [`${field}.0`]: { $exists: true } },
    { [field]: { $exists: true, $not: { $type: 'array' }, $ne: null } },
  ],
});

const spanOf = (afterId: string | null, uptoId: string) =>
  afterId === null
    ? { $lte: new ObjectId(uptoId) }
    : { $gt: new ObjectId(afterId), $lte: new ObjectId(uptoId) };

/**
 * Reads only. A row is read as `_id` and `balance` and nothing else: no
 * personal field and no credential is ever projected into this process.
 */
export function mongoReads(
  db: mongoose.mongo.Db,
  maxTimeMS: number = DEFAULT_MAX_TIME_MS,
  fullScanMaxTimeMS: number = FULL_SCAN_MAX_TIME_MS,
): MinimiseReads {
  const rows = () => db.collection('usermycashbacks');
  const users = () => db.collection('users');
  const withdraws = () => db.collection('withdraws');

  return {
    async rowBatch(afterId, limit) {
      const filter =
        afterId === null ? {} : { _id: { $gt: new ObjectId(afterId) } };
      const docs = await rows()
        .find(filter, {
          projection: { _id: 1, balance: 1 },
          sort: { _id: 1 },
          limit,
          maxTimeMS,
        })
        .toArray();
      return docs.map((doc) => ({
        id: rowObjectId(doc._id),
        balance: doc.balance as unknown,
      }));
    },

    // Matches an entry stored as an ObjectId or as lower-case hex text. A link
    // stored as upper-case text is not matched here; the preflight read of
    // every link covers it as of the start of the run.
    async linkEntriesHolding(rowIds) {
      if (rowIds.length === 0) return [];
      const forms = rowIds.flatMap((id) => [new ObjectId(id), id]);
      const docs = await users()
        .find(
          {
            'mycashback_linked_ids.0': { $exists: true },
            mycashback_linked_ids: { $in: forms },
          },
          {
            projection: { mycashback_linked_ids: 1 },
            // By name: the schema and the migration both create it as
            // `uniq_user_mycashback_linked_id`, and a hint to a name that does not
            // exist fails loudly instead of scanning.
            hint: 'uniq_user_mycashback_linked_id',
            maxTimeMS,
          },
        )
        .toArray();
      return entriesOf(docs, 'mycashback_linked_ids');
    },

    async allLinkEntries() {
      const docs = await users()
        .find(hasEntries('mycashback_linked_ids'), {
          projection: { mycashback_linked_ids: 1 },
          maxTimeMS: fullScanMaxTimeMS,
        })
        .toArray();
      return entriesOf(docs, 'mycashback_linked_ids');
    },

    async allWithdrawReferences() {
      const docs = await withdraws()
        .find(hasEntries('mycashback_id'), {
          projection: { mycashback_id: 1 },
          maxTimeMS: fullScanMaxTimeMS,
        })
        .toArray();
      return entriesOf(docs, 'mycashback_id');
    },

    nonObjectIdRows: () =>
      rows().countDocuments(
        { _id: { $not: { $type: 'objectId' } } },
        { maxTimeMS: fullScanMaxTimeMS },
      ),

    // One pass over the collection, folded on the server into name counts: no
    // value leaves Mongo. `$facet` runs the four counts over the same scan.
    async fieldCensus() {
      const namesOf = (path: string) => ({
        $map: { input: { $objectToArray: path }, as: 'kv', in: '$$kv.k' },
      });
      const count = [
        { $unwind: '$k' },
        { $group: { _id: '$k', n: { $sum: 1 } } },
      ];
      // The exact type, by the aggregation operator. In a query `$match`,
      // `{ field: { $type: 'object' } }` also matches an ARRAY that holds an
      // object, so a nested list reached `$objectToArray` and crashed the census
      // on a real server.
      const typeIs = (path: string, type: string) => ({
        $match: { $expr: { $eq: [{ $type: path }, type] } },
      });
      const nested = (field: string) => [
        typeIs('$' + field, 'object'),
        { $project: { _id: 0, k: namesOf('$' + field) } },
        ...count,
      ];
      const [found] = await rows()
        .aggregate(
          [
            {
              $facet: {
                top: [{ $project: { _id: 0, k: namesOf('$$ROOT') } }, ...count],
                balance: [
                  typeIs('$balance', 'array'),
                  { $unwind: '$balance' },
                  typeIs('$balance', 'object'),
                  { $project: { _id: 0, k: namesOf('$balance') } },
                  ...count,
                ],
                metadata: nested('metadata'),
                flags: nested('flags'),
              },
            },
          ],
          { maxTimeMS: fullScanMaxTimeMS },
        )
        .toArray();
      const fold = (groups: unknown): Record<string, number> =>
        Object.fromEntries(
          ((groups ?? []) as Array<{ _id: unknown; n: number }>).map(
            (group) => [String(group._id), group.n],
          ),
        );
      return {
        top: fold(found?.top),
        balance: fold(found?.balance),
        metadata: fold(found?.metadata),
        flags: fold(found?.flags),
      };
    },

    buyerIdsCarryingPhone: async (rowIds) =>
      rowIds.length === 0
        ? 0
        : rows().countDocuments(
            {
              _id: { $in: objectIds(rowIds) },
              buyerId: { $regex: PHONE_BUYER_ID, $options: 'i' },
            },
            { maxTimeMS },
          ),

    rowsWithIdentity: (rowIds) =>
      rows().countDocuments(
        { _id: { $in: objectIds(rowIds) }, ...anyStripFieldPresent() },
        { maxTimeMS },
      ),

    passwordsInSpan: (afterId, uptoId) =>
      rows().countDocuments(
        { _id: spanOf(afterId, uptoId), ...anyPasswordPresent() },
        { maxTimeMS },
      ),

    passwordsRemaining: () =>
      rows().countDocuments(anyPasswordPresent(), {
        maxTimeMS: fullScanMaxTimeMS,
      }),

    async linkedRowsWithoutIdentity(rowIds) {
      let total = 0;
      for (const chunk of chunksOf(rowIds, CHUNK)) {
        total += await rows().countDocuments(
          { _id: { $in: objectIds(chunk) }, ...everyStripFieldBlank() },
          { maxTimeMS },
        );
      }
      return total;
    },
  };
}

/**
 * Writes. Only ever `updateMany` with `$unset`: nothing here deletes, inserts,
 * replaces or drops, and `updatedAt` is not touched because the driver does not
 * run Mongoose timestamps. The strip write carries the money guard; the
 * password write is for every row, linked or not, as the decision says.
 */
export function mongoWrites(
  db: mongoose.mongo.Db,
  maxTimeMS: number = DEFAULT_MAX_TIME_MS,
): MinimiseWrites {
  const rows = () => db.collection('usermycashbacks');
  return {
    async stripIdentity(rowIds) {
      const result = await rows().updateMany(
        {
          _id: { $in: objectIds(rowIds) },
          ...NO_MONEY_GUARD,
          ...anyStripFieldPresent(),
        },
        { $unset: unsetOf(STRIP_FIELDS) },
        { maxTimeMS },
      );
      return { matched: result.matchedCount, modified: result.modifiedCount };
    },

    async clearPasswords(afterId, uptoId) {
      const result = await rows().updateMany(
        { _id: spanOf(afterId, uptoId), ...anyPasswordPresent() },
        { $unset: unsetOf(CLEAR_EVERYWHERE_FIELDS) },
        { maxTimeMS },
      );
      return { matched: result.matchedCount, modified: result.modifiedCount };
    },
  };
}

/** A dry run is never given a write port: there is nothing to call. */
export function buildPorts(
  db: mongoose.mongo.Db,
  options: MinimiseOptions,
): { reads: MinimiseReads; writes: MinimiseWrites | null } {
  return {
    reads: mongoReads(db, undefined, options.scanTimeoutSec * 1000),
    writes: options.apply ? mongoWrites(db) : null,
  };
}

export type CliConnection = {
  db: mongoose.mongo.Db;
  close: () => Promise<void>;
};

export type CliDeps = {
  /** `database` is the one typed with --database, or null when MONGO_URI names it. */
  connect: (uri: string, database: string | null) => Promise<CliConnection>;
  out: (line: string) => void;
  err: (line: string) => void;
};

export const USAGE = `minimise-usermycashbacks (#2229)

Keeps the legacy MyCashBack rows that are linked to a member, named by a
withdrawal, or holding money. Removes name, phone, email, birth date, address
and photo from every other row, and empties the withdrawal password on every
row. A dry run is the default: it prints counts only and changes nothing.

  --dry-run                      the default; it beats --apply when both are given
  --apply                        write; needs the three confirmations below
  --database=<name>              the database, when MONGO_URI names none (preview
                                 runs on "test"); it must match one that is named
  --confirm-target=<hosts>/<db>  the target exactly as a dry run prints it
  --confirm-environment=<name>   the Railway environment you are in (production,
                                 preview): it must equal RAILWAY_ENVIRONMENT_NAME
  --confirm-backup=<reference>   your reference for the backup taken for this run
  --batch-size=<1-5000>          rows per batch (default 1000)
  --sleep-ms=<0-5000>            pause between batches (default 25)
  --max-batches=<n>              stop after n batches, for a staged first run
  --scan-timeout-sec=<60-7200>   time limit for each read over the whole collection
                                 (the links on users, the references on withdraws,
                                 the rows check, the census, the final recount);
                                 default 600

Reads MONGO_URI from the environment. Exit codes: 0 ok, 1 failed, 2 usage,
3 unsafe state, a failed check, or a run that stopped part way (the report
says which). Take a backup before --apply.`;

const TAG = '[minimise-usermycashbacks]';

function describeError(error: unknown): string {
  const e = error as { name?: string; message?: string; codeName?: string };
  return typeof e?.codeName === 'string'
    ? `${e.name ?? 'Error'} ${e.codeName}`
    : `${e?.name ?? 'Error'}: ${e?.message ?? String(error)}`;
}

/**
 * The connection options, in one place so a spec can pin them. The primary, so
 * a link written a moment ago is never missed to replica lag, and majority
 * writes, so a strip is not reported before it is safe. The audit scripts read
 * from a secondary; this one must not.
 */
export function connectionOptions(database: string | null) {
  return {
    appName: 'minimise-usermycashbacks',
    readPreference: 'primary' as const,
    writeConcern: { w: 'majority' as const },
    ...(database ? { dbName: database } : {}),
  };
}

/**
 * The whole command, with its connection and printing handed in so the order
 * of refusals can be tested: help, then flags, then MONGO_URI, then the apply
 * gate, and only then a connection. Returns the exit code: 0 ok, 1 failed,
 * 2 usage, 3 unsafe state, a failed check, or a run that stopped part way
 * (any report that is not `ok`).
 */
export async function runMinimiseCli(
  argv: readonly string[],
  env: { MONGO_URI?: string; RAILWAY_ENVIRONMENT_NAME?: string },
  deps: CliDeps,
): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    deps.out(USAGE);
    return 0;
  }

  let options: MinimiseOptions;
  try {
    options = parseMinimiseOptions(argv);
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
  let database: string | null;
  try {
    database = effectiveDatabase(target, options);
    if (options.apply) assertApplyAllowed(options, uri, env);
  } catch (error) {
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

  let connection: CliConnection | undefined;
  try {
    connection = await deps.connect(uri, options.database);
    const { reads, writes } = buildPorts(connection.db, options);
    const report = await runMinimise({
      reads,
      writes,
      options,
      log: (line) => deps.out(`${TAG} ${line}`),
    });
    deps.out(JSON.stringify(report, null, 2));
    for (const problem of report.problems) {
      deps.err(`${TAG} problem: ${problem}`);
    }
    return report.ok ? 0 : 3;
  } catch (error) {
    deps.err(`${TAG} failed: ${redactSecrets(describeError(error), uri)}`);
    return error instanceof UnsafeStateError ? 3 : 1;
  } finally {
    await connection?.close().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  // The environment file is read here, when this script is run, and not when it is
  // imported: the keyed-hash migration imports this module for its flag parser and
  // its types, and an import must not read a `.env` (which could supply that
  // script's key, which is never to come from a file, or its database). Run on its
  // own, this script loads a `.env` from the working directory as it always did.
  await import('dotenv/config');
  process.exitCode = await runMinimiseCli(process.argv.slice(2), process.env, {
    connect: async (uri, database) => {
      const connection = await mongoose
        .createConnection(uri, connectionOptions(database))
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
  });
}

// Guard so the exported helpers can be unit-tested without connecting to Mongo.
if (require.main === module) {
  void main();
}
