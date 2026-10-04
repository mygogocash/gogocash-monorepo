import mongoose, { Types } from 'mongoose';

// Relation v1 and its walker, so the oracle and the D2/D3 verifies share one
// implementation (plan §0.1). Imported by package specifier, never by a
// relative path into packages/ (contracts-import-path.sweep.spec.ts), and by
// subpath: the package root also pulls in the archive and roundtrip code.
import { walkDocument } from '@gogocash/data-model/bson-walk';
import { type DiffV1, equivalentV1 } from '@gogocash/data-model/equivalence';
import { type HmacKey, hmacId } from '../hmac-id';
import type { ReadOnlySource } from '../read-only-source';
import {
  type ParityBackend,
  RAW_GATHER_SECTIONS,
  type RawGatherResult,
  type RawGatherer,
  type SectionName,
  selectRawGatherer,
} from './gather-for-user-raw';

/**
 * Every-user parity driver (#3011, plan §9.5): "every user on the same
 * snapshot with mongo and with postgres, blocking in-window".
 *
 * It walks the union of the member ids two sides list, in ascending id order,
 * gathers each member on both sides with a `RawGatherer`, and compares every
 * section row by row under relation v1 (`equivalentV1`, packages/data-model).
 * Rows are matched by their `_id` element, type byte and value bytes both, so
 * an ObjectId and its hex string are different rows (I7). Per section it
 * counts rows only one side holds, extra rows under one `_id` (a duplicate),
 * rows with no `_id`, and matched rows that differ, with the first v1 diffs.
 *
 * Output is value-free: members appear only as keyed HMAC ids (`hmac-id.ts`),
 * sections by name, and diffs as a path, a kind and two BSON type names, which
 * `equivalentV1` already reduces to positions where a name looks like a value.
 * No id, document value, connection string or key is ever returned or passed
 * to a callback.
 *
 * Snapshot. A side may say which point in time it reads (`snapshot`). The
 * first read on each side is sent alone, before any concurrent read, so a Mongo
 * snapshot session pins its `atClusterTime` there and every later read
 * carries the same one. A side that offers a snapshot but has not pinned one
 * after that read stops the run (PARITY_SNAPSHOT_NOT_PINNED).
 *
 * Resume. After each fully compared page the driver reports a resume token:
 * the HMAC of the page's last member, the members compared and the members
 * with a difference so far, and a keyed check over all three. A later run
 * given `resumeAfter` lists from the start, finds the member with that HMAC
 * and continues after it, so no raw id is ever written down. It starts its
 * counts from the token's, so its summary and `equal` cover every run of the
 * chain: a difference found before a failure still fails the resumed run, even
 * when that run compares nothing. A token whose counts were edited, or that
 * another key issued, is refused before any read, and so is one no listed
 * member matches.
 *
 * Read only: a side gets read-only sources (`read-only-source.ts`), and the
 * driver itself never writes, logs or stores anything.
 */

export type ParitySide = {
  readonly backend: ParityBackend;
  /**
   * Up to `limit` member ids greater than `after` (null: from the start), as
   * canonical lowercase 24-hex, strictly ascending. Anything else stops the
   * run (PARITY_ID_ORDER), because the merge would then skip members.
   */
  listUserIds(after: string | null, limit: number): Promise<readonly string[]>;
  /** Members this side cannot list or gather, such as a non-ObjectId `_id`. */
  countUngatherableUsers(): Promise<number>;
  readonly gather: RawGatherer;
  /**
   * A value-free description of the point in time this side reads at, or null
   * while it has not pinned one. Omitted by a side that reads no snapshot.
   */
  readonly snapshot?: () => string | null;
};

export type SectionParity = {
  readonly name: SectionName;
  readonly a_rows: number;
  readonly b_rows: number;
  /** Distinct `_id`s only side A holds, and only side B. */
  readonly only_a: number;
  readonly only_b: number;
  /** Rows beyond the first under one `_id`, per side. */
  readonly duplicate_a: number;
  readonly duplicate_b: number;
  /** Rows with no readable top-level `_id`, per side. */
  readonly unkeyed_a: number;
  readonly unkeyed_b: number;
  /** `_id`s on both sides whose first rows differ under relation v1. */
  readonly changed: number;
  /** The first DIFF_CAP v1 diffs across the changed rows, value-free. */
  readonly diffs: readonly DiffV1[];
  readonly diffs_omitted: number;
};

export type RawGatherComparison = {
  readonly user_present: { readonly a: boolean; readonly b: boolean };
  /** Only the sections that differ, in RAW_GATHER_SECTIONS order. */
  readonly sections: readonly SectionParity[];
};

export type UserParity = RawGatherComparison & {
  /** The member's keyed HMAC id. */
  readonly user: string;
  /** Which sides listed the member. */
  readonly listed: { readonly a: boolean; readonly b: boolean };
};

/** Counts since the first run of a resume chain. */
export type ParityCounts = {
  readonly users_compared: number;
  readonly users_with_differences: number;
};

export type ParityPage = ParityCounts & {
  /** A resume token after the page's last member: pass it as `resumeAfter`. */
  readonly cursor: string;
};

export type ParitySummary = {
  /**
   * True only when no member compared in this run or in an earlier run of its
   * resume chain differed, and no member is ungatherable.
   */
  readonly equal: boolean;
  /** Every listed member after the resume point was compared. */
  readonly complete: true;
  readonly resumed: boolean;
  /** What the resume token carried from the earlier runs; zero when fresh. */
  readonly prior: ParityCounts;
  readonly backends: { readonly a: ParityBackend; readonly b: ParityBackend };
  readonly snapshots: { readonly a: string | null; readonly b: string | null };
  /** Across the resume chain: `prior` plus this run. */
  readonly users_compared: number;
  readonly users_with_differences: number;
  readonly ungatherable_users: { readonly a: number; readonly b: number };
  /**
   * This run's members with a difference, per section; sections without one
   * omitted. An earlier run's "user" findings name its own.
   */
  readonly sections_with_differences: Readonly<
    Partial<Record<SectionName, number>>
  >;
  /**
   * A resume token after the last member compared (the one given, when this
   * run compared none); null when no run of the chain compared a member.
   */
  readonly cursor: string | null;
};

export type CompareAllUsersOptions = {
  readonly a: ParitySide;
  readonly b: ParitySide;
  readonly hmacKey: HmacKey;
  /** A resume token from an earlier run with the same key, as printed. */
  readonly resumeAfter?: string | null;
  /** Member ids listed per side per page; 1 to 10000, default 500. */
  readonly pageSize?: number;
  /** Members gathered at once, each on both sides; 1 to 64, default 4. */
  readonly concurrency?: number;
  /** Each member with a difference, in id order within a page. */
  readonly onFinding?: (finding: UserParity) => void;
  /** After each fully compared page. */
  readonly onPage?: (page: ParityPage) => void;
};

export type ParityDriverErrorCode =
  | 'PARITY_CONFIG'
  | 'PARITY_ID_ORDER'
  | 'PARITY_SIDE_CONTRACT'
  | 'PARITY_SNAPSHOT_NOT_PINNED'
  | 'PARITY_RESUME_CURSOR_NOT_FOUND';

/** The message carries a code and a fixed sentence, never an id or value. */
export class ParityDriverError extends Error {
  override name = 'ParityDriverError';

  constructor(
    readonly code: ParityDriverErrorCode,
    detail: string,
  ) {
    super(`${code}: ${detail}`);
  }
}

const DIFF_CAP = 20;
const DEFAULT_PAGE_SIZE = 500;
const MAX_PAGE_SIZE = 10_000;
const DEFAULT_CONCURRENCY = 4;
const MAX_CONCURRENCY = 64;
const MEMBER_HEX = /^[0-9a-f]{24}$/;
/** `<member HMAC>.<users compared>.<users with differences>.<check>`. */
const RESUME_TOKEN =
  /^([0-9a-f]{64})\.(0|[1-9][0-9]{0,14})\.(0|[1-9][0-9]{0,14})\.([0-9a-f]{16})$/;
/** Keeps the token check apart from every member HMAC under the same key. */
const RESUME_CHECK_DOMAIN = 'gogocash.parity-resume.v1:';
/** "_id" as bytes. */
const ID_NAME = [0x5f, 0x69, 0x64] as const;

/** Compares one member's two gathers, section by section. */
export function compareRawGathers(
  a: RawGatherResult,
  b: RawGatherResult,
): RawGatherComparison {
  const sections: SectionParity[] = [];
  for (const { name } of RAW_GATHER_SECTIONS) {
    const parity = compareSection(
      name,
      a.sections.get(name),
      b.sections.get(name),
    );
    if (parity) sections.push(parity);
  }
  return {
    user_present: { a: a.user_present, b: b.user_present },
    sections,
  };
}

export async function compareAllUsers(
  options: CompareAllUsersOptions,
): Promise<ParitySummary> {
  const { a, b, hmacKey } = options;
  const pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE;
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const resumeAfter = options.resumeAfter ?? null;
  if (!isIntegerIn(pageSize, 1, MAX_PAGE_SIZE)) {
    throw new ParityDriverError(
      'PARITY_CONFIG',
      `pageSize must be an integer from 1 to ${MAX_PAGE_SIZE}.`,
    );
  }
  if (!isIntegerIn(concurrency, 1, MAX_CONCURRENCY)) {
    throw new ParityDriverError(
      'PARITY_CONFIG',
      `concurrency must be an integer from 1 to ${MAX_CONCURRENCY}.`,
    );
  }
  const resumeCounts =
    resumeAfter === null ? null : resumeTokenCounts(resumeAfter);
  if (resumeAfter !== null && resumeCounts === null) {
    throw new ParityDriverError(
      'PARITY_CONFIG',
      'resumeAfter must be a resume token as an earlier run printed it.',
    );
  }
  const hmac = (hex: string) => hmacId(hmacKey, hex);
  // Refuses a missing or short key before any read.
  hmac('0'.repeat(24));
  const resumeCursor =
    resumeAfter === null
      ? null
      : resumeAfter.slice(0, resumeAfter.indexOf('.'));
  if (
    resumeAfter !== null &&
    resumeToken(hmacKey, resumeCursor, resumeCounts) !== resumeAfter
  ) {
    throw new ParityDriverError(
      'PARITY_CONFIG',
      'resumeAfter carries counts this key did not issue; pass the token exactly as printed.',
    );
  }
  const prior: ParityCounts = resumeCounts ?? {
    users_compared: 0,
    users_with_differences: 0,
  };

  // The first read on each side, sent alone: it pins a snapshot session.
  const [ungatherableA, ungatherableB] = await Promise.all([
    countUngatherable(a, 'a'),
    countUngatherable(b, 'b'),
  ]);
  const snapshots = { a: pinnedSnapshot(a, 'a'), b: pinnedSnapshot(b, 'b') };

  let after: string | null = null;
  let skipping = resumeAfter !== null;
  let cursor: string | null = resumeAfter;
  let compared = prior.users_compared;
  let differing = prior.users_with_differences;
  const perSection = new Map<SectionName, number>();

  for (;;) {
    const [idsA, idsB] = await Promise.all([
      listPage(a, 'a', after, pageSize),
      listPage(b, 'b', after, pageSize),
    ]);
    const fullA = idsA.length === pageSize;
    const fullB = idsB.length === pageSize;
    // A full page may stop short of the other side's ids, so only ids up to
    // the lowest full page's last id are known on both sides.
    let boundary: string | null = null;
    if (fullA) boundary = idsA[idsA.length - 1];
    if (fullB && (boundary === null || idsB[idsB.length - 1] < boundary)) {
      boundary = idsB[idsB.length - 1];
    }
    const page = mergeAscending(idsA, idsB).filter(
      (id) => boundary === null || id <= boundary,
    );
    if (page.length === 0) break;
    const listedA = new Set(idsA);
    const listedB = new Set(idsB);

    let ids = page;
    if (skipping) {
      const index = page.findIndex((id) => hmac(id) === resumeCursor);
      ids = index === -1 ? [] : page.slice(index + 1);
      skipping = index === -1;
    }

    const findings: (UserParity | null)[] = Array.from(
      { length: ids.length },
      () => null,
    );
    await runPool(ids, concurrency, async (id, index) => {
      const [gatheredA, gatheredB] = await gatherBoth(a, b, id);
      const comparison = compareRawGathers(gatheredA, gatheredB);
      const listed = { a: listedA.has(id), b: listedB.has(id) };
      if (differs(comparison, listed)) {
        findings[index] = { user: hmac(id), listed, ...comparison };
      }
    });
    compared += ids.length;
    for (const finding of findings) {
      if (finding === null) continue;
      differing += 1;
      for (const section of finding.sections) {
        perSection.set(section.name, (perSection.get(section.name) ?? 0) + 1);
      }
      options.onFinding?.(finding);
    }
    if (!skipping) {
      const counts = {
        users_compared: compared,
        users_with_differences: differing,
      };
      cursor = resumeToken(hmacKey, hmac(page[page.length - 1]), counts);
      options.onPage?.({ ...counts, cursor });
    }
    if (!fullA && !fullB) break;
    after = page[page.length - 1];
  }

  if (skipping) {
    throw new ParityDriverError(
      'PARITY_RESUME_CURSOR_NOT_FOUND',
      'no listed member matches the resume cursor; start a fresh run.',
    );
  }
  return {
    equal: differing === 0 && ungatherableA === 0 && ungatherableB === 0,
    complete: true,
    resumed: resumeAfter !== null,
    prior,
    backends: { a: a.backend, b: b.backend },
    snapshots,
    users_compared: compared,
    users_with_differences: differing,
    ungatherable_users: { a: ungatherableA, b: ungatherableB },
    sections_with_differences: Object.fromEntries(
      RAW_GATHER_SECTIONS.filter(({ name }) => perSection.has(name)).map(
        ({ name }) => [name, perSection.get(name)],
      ),
    ),
    cursor,
  };
}

/**
 * The counts a resume token carries, or null when it does not have a token's
 * shape. Only `compareAllUsers` can tell whether its key issued them.
 */
export function resumeTokenCounts(token: string): ParityCounts | null {
  const match = typeof token === 'string' ? RESUME_TOKEN.exec(token) : null;
  if (match === null) return null;
  const counts = {
    users_compared: Number(match[2]),
    users_with_differences: Number(match[3]),
  };
  return counts.users_with_differences <= counts.users_compared ? counts : null;
}

/** The token for a cursor and the chain's counts, with its keyed check. */
function resumeToken(
  hmacKey: HmacKey,
  cursor: string,
  counts: ParityCounts,
): string {
  const body = `${cursor}.${counts.users_compared}.${counts.users_with_differences}`;
  const check = hmacId(hmacKey, `${RESUME_CHECK_DOMAIN}${body}`).slice(0, 16);
  return `${body}.${check}`;
}

/**
 * The Mongo side: members from `users` (ObjectId `_id`s only, in `_id`
 * order), gathered with `gatherForUserRaw`. Give it the snapshot session the
 * source reads in, and it reports the session's pinned `atClusterTime`.
 */
export function mongoParitySide(
  source: ReadOnlySource,
  session?: mongoose.mongo.ClientSession,
): ParitySide {
  // The gather's own `users` section, so the read stays on its one literal
  // `.collection('users')` site (#3044).
  const users = RAW_GATHER_SECTIONS.find((section) => section.name === 'users');
  const side: {
    -readonly [K in keyof ParitySide]: ParitySide[K];
  } = {
    backend: 'mongo',
    listUserIds: async (after, limit) => {
      const filter =
        after === null
          ? { _id: { $type: 'objectId' } }
          : { _id: { $type: 'objectId', $gt: new Types.ObjectId(after) } };
      const rows = await users.open(source).find(filter, {
        projection: { _id: 1 },
        sort: { _id: 1 },
        limit,
      });
      return rows.map((row) => (row._id as Types.ObjectId).toHexString());
    },
    countUngatherableUsers: () =>
      users.open(source).countDocuments({
        _id: { $not: { $type: 'objectId' } },
      }),
    gather: selectRawGatherer('mongo', { mongo: source }),
  };
  if (session) side.snapshot = () => describeMongoSnapshot(session);
  return side;
}

/**
 * The `atClusterTime` a snapshot session is pinned to, or null before its
 * first read. The driver keeps it on the session as `snapshotTime`, which its
 * public types leave out; a driver that drops the field reports null, and the
 * run then stops rather than claim a snapshot it cannot show.
 */
function describeMongoSnapshot(
  session: mongoose.mongo.ClientSession,
): string | null {
  const time = (session as unknown as { snapshotTime?: unknown })
    .snapshotTime as { t?: unknown; i?: unknown } | undefined;
  if (
    time === null ||
    typeof time !== 'object' ||
    !Number.isSafeInteger(time.t) ||
    !Number.isSafeInteger(time.i)
  ) {
    return null;
  }
  return `atClusterTime ${time.t as number}.${time.i as number}`;
}

function compareSection(
  name: SectionName,
  rowsA: readonly Uint8Array[] | undefined,
  rowsB: readonly Uint8Array[] | undefined,
): SectionParity | null {
  const a = groupById(rowsA ?? []);
  const b = groupById(rowsB ?? []);
  let onlyA = 0;
  let onlyB = 0;
  let duplicateA = 0;
  let duplicateB = 0;
  let changed = 0;
  let omitted = 0;
  const diffs: DiffV1[] = [];
  for (const [key, rows] of a.keyed) {
    duplicateA += rows.length - 1;
    const other = b.keyed.get(key);
    if (other === undefined) {
      onlyA += 1;
      continue;
    }
    const result = equivalentV1(rows[0], other[0]);
    if (result.equal) continue;
    changed += 1;
    for (const diff of result.diffs) {
      if (diffs.length < DIFF_CAP) {
        diffs.push({
          path: diff.path,
          kind: diff.kind,
          aType: diff.aType,
          bType: diff.bType,
        });
      } else {
        omitted += 1;
      }
    }
  }
  for (const [key, rows] of b.keyed) {
    duplicateB += rows.length - 1;
    if (!a.keyed.has(key)) onlyB += 1;
  }
  const differs =
    onlyA + onlyB + duplicateA + duplicateB + changed + a.unkeyed + b.unkeyed >
    0;
  if (!differs) return null;
  return {
    name,
    a_rows: rowsA?.length ?? 0,
    b_rows: rowsB?.length ?? 0,
    only_a: onlyA,
    only_b: onlyB,
    duplicate_a: duplicateA,
    duplicate_b: duplicateB,
    unkeyed_a: a.unkeyed,
    unkeyed_b: b.unkeyed,
    changed,
    diffs,
    diffs_omitted: omitted,
  };
}

/** Rows by their `_id` key, in gather order, and the count without one. */
function groupById(rows: readonly Uint8Array[]): {
  keyed: Map<string, Uint8Array[]>;
  unkeyed: number;
} {
  const keyed = new Map<string, Uint8Array[]>();
  let unkeyed = 0;
  for (const row of rows) {
    const key = idKey(row);
    if (key === null) {
      unkeyed += 1;
      continue;
    }
    const group = keyed.get(key);
    if (group === undefined) keyed.set(key, [row]);
    else group.push(row);
  }
  return { keyed, unkeyed };
}

/**
 * The first top-level `_id` element as `type:value-hex`, read from the bytes
 * without parsing, or null when the row has none or its top level is
 * malformed. In-process only: the key holds the id and never leaves here.
 */
function idKey(row: Uint8Array): string | null {
  let elements: ReturnType<typeof walkDocument>;
  try {
    elements = walkDocument(row);
  } catch {
    return null;
  }
  const id = elements.find(
    (el) =>
      el.nameEnd - el.nameStart === ID_NAME.length &&
      ID_NAME.every((byte, index) => row[el.nameStart + index] === byte),
  );
  if (id === undefined) return null;
  return `${id.type}:${Buffer.from(
    row.buffer,
    row.byteOffset + id.valueStart,
    id.valueEnd - id.valueStart,
  ).toString('hex')}`;
}

function differs(
  comparison: RawGatherComparison,
  listed: { a: boolean; b: boolean },
): boolean {
  const { user_present: present } = comparison;
  return (
    comparison.sections.length > 0 ||
    present.a !== present.b ||
    present.a !== listed.a ||
    present.b !== listed.b
  );
}

async function countUngatherable(
  side: ParitySide,
  label: 'a' | 'b',
): Promise<number> {
  const count = await side.countUngatherableUsers();
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new ParityDriverError(
      'PARITY_SIDE_CONTRACT',
      `side ${label} returned an ungatherable count that is not a count.`,
    );
  }
  return count;
}

function pinnedSnapshot(side: ParitySide, label: 'a' | 'b'): string | null {
  if (side.snapshot === undefined) return null;
  const snapshot = side.snapshot();
  if (typeof snapshot !== 'string' || snapshot.length === 0) {
    throw new ParityDriverError(
      'PARITY_SNAPSHOT_NOT_PINNED',
      `side ${label} offers a snapshot but has none pinned after its first read.`,
    );
  }
  return snapshot;
}

async function listPage(
  side: ParitySide,
  label: 'a' | 'b',
  after: string | null,
  limit: number,
): Promise<readonly string[]> {
  const ids = await side.listUserIds(after, limit);
  const refuse = (detail: string) =>
    new ParityDriverError('PARITY_ID_ORDER', `side ${label} ${detail}`);
  if (!Array.isArray(ids)) throw refuse('listed something other than ids.');
  if (ids.length > limit) throw refuse('listed more ids than the limit.');
  let previous = after;
  for (const id of ids as unknown[]) {
    if (typeof id !== 'string' || !MEMBER_HEX.test(id)) {
      throw refuse('listed an id that is not canonical lowercase hex.');
    }
    if (previous !== null && id <= previous) {
      throw refuse(
        'listed ids out of ascending order or not after the cursor.',
      );
    }
    previous = id;
  }
  return ids;
}

/** Both gathers, waiting for both to settle before a failure is thrown. */
async function gatherBoth(
  a: ParitySide,
  b: ParitySide,
  id: string,
): Promise<[RawGatherResult, RawGatherResult]> {
  const [fromA, fromB] = await Promise.allSettled([a.gather(id), b.gather(id)]);
  if (fromA.status === 'rejected') throw fromA.reason;
  if (fromB.status === 'rejected') throw fromB.reason;
  checkGather(fromA.value, a.backend, id, 'a');
  checkGather(fromB.value, b.backend, id, 'b');
  return [fromA.value, fromB.value];
}

function checkGather(
  result: RawGatherResult,
  backend: ParityBackend,
  id: string,
  label: 'a' | 'b',
): void {
  const valid =
    result !== null &&
    typeof result === 'object' &&
    result.backend === backend &&
    result.user_id === id &&
    typeof result.user_present === 'boolean' &&
    result.sections instanceof Map &&
    RAW_GATHER_SECTIONS.every(({ name }) =>
      Array.isArray(result.sections.get(name)),
    );
  if (!valid) {
    throw new ParityDriverError(
      'PARITY_SIDE_CONTRACT',
      `side ${label} returned a gather without its member, backend or every section.`,
    );
  }
}

function mergeAscending(a: readonly string[], b: readonly string[]): string[] {
  const merged: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (j >= b.length || (i < a.length && a[i] < b[j])) merged.push(a[i++]);
    else if (i >= a.length || b[j] < a[i]) merged.push(b[j++]);
    else {
      merged.push(a[i]);
      i += 1;
      j += 1;
    }
  }
  return merged;
}

/**
 * Runs `task` over `items`, at most `concurrency` at once. After the first
 * failure nothing new starts; the failure is thrown once in-flight tasks end.
 */
async function runPool<T>(
  items: readonly T[],
  concurrency: number,
  task: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  let failure: { error: unknown } | null = null;
  const worker = async () => {
    while (failure === null && next < items.length) {
      const index = next;
      next += 1;
      try {
        await task(items[index], index);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, worker),
  );
  if (failure !== null) throw failure.error;
}

function isIntegerIn(value: unknown, min: number, max: number): boolean {
  return (
    Number.isSafeInteger(value) &&
    (value as number) >= min &&
    (value as number) <= max
  );
}
