import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import mongoose, { Types } from 'mongoose';

import { parityAllUsersCli } from '../../../scripts/parity-all-users';
import { hmacId } from '../hmac-id';
import {
  type ParitySide,
  type UserParity,
  ParityDriverError,
  compareAllUsers,
  compareRawGathers,
  mongoParitySide,
} from './compare-all-users';
import {
  RAW_GATHER_SECTIONS,
  type ParityBackend,
  type RawGatherResult,
  type SectionName,
} from './gather-for-user-raw';
import type { ReadOnlyCollection, ReadOnlySource } from '../read-only-source';

const KEY = Buffer.alloc(32, 7);
const { BSON, Double, Int32 } = mongoose.mongo;

type Doc = Record<string, unknown>;
type Sections = Partial<Record<SectionName, Doc[]>>;
/** Member hex id -> that member's rows; a member without `users` is absent. */
type Store = Record<string, Sections>;

function raw(doc: Doc): Uint8Array {
  return new Uint8Array(BSON.serialize(doc));
}

function gathered(
  backend: ParityBackend,
  hex: string,
  sections: Sections | undefined,
): RawGatherResult {
  const present = (sections?.users?.length ?? 0) > 0;
  const result = {
    backend,
    user_present: present,
    sections: new Map(
      RAW_GATHER_SECTIONS.map((section) => [
        section.name,
        present ? (sections?.[section.name] ?? []).map(raw) : [],
      ]),
    ),
  };
  return Object.defineProperty(result, 'user_id', {
    value: hex,
    enumerable: false,
  }) as unknown as RawGatherResult;
}

function fakeSide(
  backend: ParityBackend,
  store: Store,
  overrides: Partial<ParitySide> = {},
) {
  const gatheredIds: string[] = [];
  const listCalls: { after: string | null; limit: number }[] = [];
  const side: ParitySide = {
    backend,
    listUserIds: async (after, limit) => {
      listCalls.push({ after, limit });
      return Object.keys(store)
        .filter((hex) => (store[hex].users?.length ?? 0) > 0)
        .sort()
        .filter((hex) => after === null || hex > after)
        .slice(0, limit);
    },
    countUngatherableUsers: async () => 0,
    gather: async (userId) => {
      const hex = String(userId);
      gatheredIds.push(hex);
      return gathered(backend, hex, store[hex]);
    },
    ...overrides,
  };
  return { side, gatheredIds, listCalls };
}

/** A synthetic member: a users row, two points rows and a withdrawal. */
function member(hex: string, extra: Sections = {}): Sections {
  const oid = new Types.ObjectId(hex);
  return {
    users: [
      {
        _id: oid,
        email: `${hex}@example.test`,
        lock_seq: new Int32(3),
      },
    ],
    points: [
      {
        _id: new Types.ObjectId(`${hex.slice(0, 22)}a1`),
        user_id: oid,
        point: new Int32(5),
      },
      {
        _id: new Types.ObjectId(`${hex.slice(0, 22)}a2`),
        user_id: oid,
        point: new Double(2.5),
      },
    ],
    withdraws: [
      {
        _id: new Types.ObjectId(`${hex.slice(0, 22)}b1`),
        user_id: oid,
        status: 'pending',
        amount: new Double(120.5),
      },
    ],
    ...extra,
  };
}

const ID = (n: number) =>
  `64b0000000000000000000${n.toString(16).padStart(2, '0')}`;

/**
 * A resume token after member `n` with the chain's counts so far: the member's
 * HMAC, the two counts and a keyed check.
 */
const TOKEN = (n: number, compared: number, differing: number, key = KEY) =>
  new RegExp(
    `^${hmacId(key, ID(n))}\\.${compared}\\.${differing}\\.[0-9a-f]{16}$`,
  );

function store(...ids: number[]): Store {
  return Object.fromEntries(ids.map((n) => [ID(n), member(ID(n))]));
}

/** A deep copy of a store, so one side can be edited without the other. */
function copy(source: Store): Store {
  return Object.fromEntries(
    Object.entries(source).map(([hex, sections]) => [
      hex,
      Object.fromEntries(
        Object.entries(sections).map(([name, rows]) => [
          name,
          rows.map((row) =>
            BSON.deserialize(BSON.serialize(row), {
              promoteValues: false,
            }),
          ),
        ]),
      ),
    ]),
  );
}

async function run(
  a: Store,
  b: Store,
  options: Partial<Parameters<typeof compareAllUsers>[0]> = {},
) {
  const findings: UserParity[] = [];
  const pages: { cursor: string; users_compared: number }[] = [];
  const sideA = fakeSide('mongo', a);
  const sideB = fakeSide('mongo', b);
  const summary = await compareAllUsers({
    a: sideA.side,
    b: sideB.side,
    hmacKey: KEY,
    onFinding: (finding) => findings.push(finding),
    onPage: (page) => pages.push(page),
    ...options,
  });
  return { summary, findings, pages, sideA, sideB };
}

describe('compareRawGathers (#3011, per member)', () => {
  const HEX = ID(1);

  it('finds nothing in two identical gathers', () => {
    const sections = member(HEX);
    expect(
      compareRawGathers(
        gathered('mongo', HEX, sections),
        gathered('postgres', HEX, copy({ [HEX]: sections })[HEX]),
      ),
    ).toEqual({ user_present: { a: true, b: true }, sections: [] });
  });

  it('reports an Int32 that became a Double as a v1 type diff, value-free', () => {
    const b = copy({ [HEX]: member(HEX) });
    b[HEX].points[0].point = new Double(5);

    const result = compareRawGathers(
      gathered('mongo', HEX, member(HEX)),
      gathered('postgres', HEX, b[HEX]),
    );

    expect(result.sections).toEqual([
      expect.objectContaining({
        name: 'points',
        a_rows: 2,
        b_rows: 2,
        changed: 1,
        only_a: 0,
        only_b: 0,
        duplicate_a: 0,
        duplicate_b: 0,
        diffs: [{ path: 'point', kind: 'type', aType: 'int', bType: 'double' }],
      }),
    ]);
  });

  it('reports a row only one side holds, matched by _id type and value', () => {
    const b = copy({ [HEX]: member(HEX) });
    b[HEX].points.pop();
    // The same id as a string is a different row (I7: type and value).
    b[HEX].withdraws[0]._id = (
      b[HEX].withdraws[0]._id as Types.ObjectId
    ).toHexString();

    const result = compareRawGathers(
      gathered('mongo', HEX, member(HEX)),
      gathered('postgres', HEX, b[HEX]),
    );

    // Sections come in RAW_GATHER_SECTIONS order: withdraws before points.
    expect(result.sections).toEqual([
      expect.objectContaining({ name: 'withdraws', only_a: 1, only_b: 1 }),
      expect.objectContaining({ name: 'points', only_a: 1, only_b: 0 }),
    ]);
  });

  it('reports a row returned twice under one _id as a duplicate', () => {
    const b = copy({ [HEX]: member(HEX) });
    b[HEX].withdraws.push({ ...b[HEX].withdraws[0] });

    const result = compareRawGathers(
      gathered('mongo', HEX, member(HEX)),
      gathered('postgres', HEX, b[HEX]),
    );

    expect(result.sections).toEqual([
      expect.objectContaining({
        name: 'withdraws',
        a_rows: 1,
        b_rows: 2,
        duplicate_a: 0,
        duplicate_b: 1,
        changed: 0,
      }),
    ]);
  });

  it('counts a row without an _id as unkeyed, never as equal', () => {
    const b = copy({ [HEX]: member(HEX) });
    delete b[HEX].withdraws[0]._id;

    const [section] = compareRawGathers(
      gathered('mongo', HEX, member(HEX)),
      gathered('postgres', HEX, b[HEX]),
    ).sections;

    expect(section).toEqual(
      expect.objectContaining({ name: 'withdraws', only_a: 1, unkeyed_b: 1 }),
    );
  });

  it('counts identical unkeyed rows on both sides as a difference', () => {
    const a = member(HEX);
    delete a.withdraws[0]._id;
    const b = copy({ [HEX]: a });

    const [section] = compareRawGathers(
      gathered('mongo', HEX, a),
      gathered('postgres', HEX, b[HEX]),
    ).sections;

    expect(section).toEqual(
      expect.objectContaining({
        name: 'withdraws',
        unkeyed_a: 1,
        unkeyed_b: 1,
        only_a: 0,
        only_b: 0,
        changed: 0,
      }),
    );
  });

  it('reports a row side A returns twice under one _id as a duplicate', () => {
    const a = member(HEX);
    a.withdraws.push({ ...a.withdraws[0] });

    const result = compareRawGathers(
      gathered('mongo', HEX, a),
      gathered('postgres', HEX, copy({ [HEX]: member(HEX) })[HEX]),
    );

    expect(result.sections).toEqual([
      expect.objectContaining({
        name: 'withdraws',
        duplicate_a: 1,
        duplicate_b: 0,
      }),
    ]);
  });

  it('keeps at most 20 diffs per section and counts the rest', () => {
    const wide: Doc = { _id: new Types.ObjectId(`${HEX.slice(0, 22)}c1`) };
    for (let i = 0; i < 25; i += 1) wide[`f${i}`] = new Int32(i);
    const a = member(HEX, { walletadjustments: [wide] });
    const b = copy({ [HEX]: a });
    for (let i = 0; i < 25; i += 1) {
      b[HEX].walletadjustments[0][`f${i}`] = new Double(i);
    }

    const [section] = compareRawGathers(
      gathered('mongo', HEX, a),
      gathered('postgres', HEX, b[HEX]),
    ).sections;

    expect(section.diffs).toHaveLength(20);
    expect(section.diffs_omitted).toBe(5);
  });
});

describe('compareAllUsers (#3011, every member)', () => {
  it('passes identical stores, gathering each member once per side', async () => {
    const a = store(1, 2, 3, 4, 5);
    const { summary, findings, sideA, sideB } = await run(a, copy(a), {
      pageSize: 2,
    });

    expect(findings).toEqual([]);
    expect(summary).toEqual(
      expect.objectContaining({
        equal: true,
        complete: true,
        users_compared: 5,
        users_with_differences: 0,
        ungatherable_users: { a: 0, b: 0 },
        sections_with_differences: {},
        cursor: expect.stringMatching(TOKEN(5, 5, 0)),
      }),
    );
    expect(sideA.gatheredIds).toEqual([1, 2, 3, 4, 5].map(ID));
    expect(sideB.gatheredIds).toEqual([1, 2, 3, 4, 5].map(ID));
  });

  it('finds the four planted differences and names members by HMAC only', async () => {
    const a = store(1, 2, 3, 4, 5);
    const b = copy(a);
    b[ID(1)].points[0].point = new Double(5); // type drift
    b[ID(2)].points.pop(); // missing row
    b[ID(3)].withdraws.push({ ...b[ID(3)].withdraws[0] }); // duplicate
    delete b[ID(4)]; // missing member

    const { summary, findings } = await run(a, b, { pageSize: 2 });

    expect(summary.equal).toBe(false);
    expect(summary.users_compared).toBe(5);
    expect(summary.users_with_differences).toBe(4);
    expect(summary.sections_with_differences).toEqual({
      points: 3,
      withdraws: 2,
      users: 1,
    });
    expect(findings.map((finding) => finding.user)).toEqual(
      [1, 2, 3, 4].map((n) => hmacId(KEY, ID(n))),
    );
    const byUser = new Map(findings.map((f) => [f.user, f]));
    expect(byUser.get(hmacId(KEY, ID(1))).sections).toEqual([
      expect.objectContaining({ name: 'points', changed: 1 }),
    ]);
    expect(byUser.get(hmacId(KEY, ID(2))).sections).toEqual([
      expect.objectContaining({ name: 'points', only_a: 1 }),
    ]);
    expect(byUser.get(hmacId(KEY, ID(3))).sections).toEqual([
      expect.objectContaining({ name: 'withdraws', duplicate_b: 1 }),
    ]);
    const missing = byUser.get(hmacId(KEY, ID(4)));
    expect(missing.user_present).toEqual({ a: true, b: false });
    expect(missing.listed).toEqual({ a: true, b: false });
    expect(missing.sections.map((section) => section.name)).toEqual([
      'users',
      'withdraws',
      'points',
    ]);

    const text = JSON.stringify({ summary, findings });
    for (const n of [1, 2, 3, 4, 5]) expect(text).not.toContain(ID(n));
    expect(text).not.toContain('@example.test');
    expect(text).not.toContain('120.5');
    expect(text).not.toContain('pending');
  });

  it('finds a member only side B holds', async () => {
    const a = store(1, 3);
    const b = { ...copy(a), ...store(2) };

    const { summary, findings } = await run(a, b, { pageSize: 1 });

    expect(summary.users_compared).toBe(3);
    expect(findings).toEqual([
      expect.objectContaining({
        user: hmacId(KEY, ID(2)),
        user_present: { a: false, b: true },
        listed: { a: false, b: true },
      }),
    ]);
  });

  it('merges pages from both sides so no member is skipped or repeated', async () => {
    const a = store(1, 2, 3, 4, 5, 6, 9);
    const b = { ...store(2, 3, 7, 8), ...copy(store(9)) };

    const { summary, sideA, sideB } = await run(a, b, { pageSize: 2 });

    const all = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(ID);
    expect(summary.users_compared).toBe(9);
    expect(sideA.gatheredIds).toEqual(all);
    expect(sideB.gatheredIds).toEqual(all);
  });

  it('reports a resume token after each page and resumes after it', async () => {
    const a = store(1, 2, 3, 4, 5);
    const first = await run(a, copy(a), { pageSize: 2 });
    expect(first.pages).toEqual([
      expect.objectContaining({
        cursor: expect.stringMatching(TOKEN(2, 2, 0)),
      }),
      expect.objectContaining({
        cursor: expect.stringMatching(TOKEN(4, 4, 0)),
      }),
      expect.objectContaining({
        cursor: expect.stringMatching(TOKEN(5, 5, 0)),
      }),
    ]);

    const resumed = await run(a, copy(a), {
      pageSize: 2,
      resumeAfter: first.pages[0].cursor,
    });

    expect(resumed.sideA.gatheredIds).toEqual([3, 4, 5].map(ID));
    expect(resumed.summary).toEqual(
      expect.objectContaining({
        equal: true,
        resumed: true,
        prior: { users_compared: 2, users_with_differences: 0 },
        users_compared: 5,
        users_with_differences: 0,
        cursor: expect.stringMatching(TOKEN(5, 5, 0)),
      }),
    );
  });

  it('carries earlier differences through the resume token, so a resumed run past them still fails', async () => {
    const a = store(1, 2, 3, 4, 5);
    const b = copy(a);
    b[ID(1)].points[0].point = new Double(5);
    const first = await run(a, b, { pageSize: 2 });
    expect(first.pages[0].cursor).toMatch(TOKEN(2, 2, 1));

    // Past the difference: members 3 to 5 are equal, and the run still fails.
    const resumed = await run(a, b, {
      pageSize: 2,
      resumeAfter: first.pages[0].cursor,
    });
    expect(resumed.findings).toEqual([]);
    expect(resumed.sideA.gatheredIds).toEqual([3, 4, 5].map(ID));
    expect(resumed.summary).toEqual(
      expect.objectContaining({
        equal: false,
        resumed: true,
        prior: { users_compared: 2, users_with_differences: 1 },
        users_compared: 5,
        users_with_differences: 1,
      }),
    );

    // From the last token nothing is left to compare, and it still fails.
    const last = await run(a, b, {
      pageSize: 2,
      resumeAfter: first.summary.cursor,
    });
    expect(last.sideA.gatheredIds).toEqual([]);
    expect(last.summary).toEqual(
      expect.objectContaining({
        equal: false,
        users_compared: 5,
        users_with_differences: 1,
        cursor: first.summary.cursor,
      }),
    );
  });

  it('resumes a run that failed after reporting a difference into a failing verdict', async () => {
    const a = store(1, 2, 3, 4, 5);
    const b = copy(a);
    b[ID(1)].points[0].point = new Double(5);
    const pages: { cursor: string }[] = [];
    // The read for member 4 fails, as SnapshotTooOld does on a long run.
    const failing = fakeSide('mongo', b, {
      gather: async (userId) => {
        if (String(userId) === ID(4)) throw new Error('SnapshotTooOld');
        return gathered('mongo', String(userId), b[String(userId)]);
      },
    }).side;
    const error = await compareAllUsers({
      a: fakeSide('mongo', a).side,
      b: failing,
      hmacKey: KEY,
      pageSize: 2,
      onPage: (page) => pages.push(page),
    }).catch((thrown: unknown) => thrown);
    expect((error as Error).message).toBe('SnapshotTooOld');
    expect(pages.map((page) => page.cursor)).toEqual([
      expect.stringMatching(TOKEN(2, 2, 1)),
    ]);

    const resumed = await run(a, b, {
      pageSize: 2,
      resumeAfter: pages[0].cursor,
    });

    expect(resumed.summary).toEqual(
      expect.objectContaining({
        equal: false,
        users_compared: 5,
        users_with_differences: 1,
      }),
    );
  });

  it('refuses a resume token whose counts were edited or that another key issued, before any read', async () => {
    const a = store(1, 2, 3);
    const b = copy(a);
    b[ID(1)].points[0].point = new Double(5);
    const { pages } = await run(a, b, { pageSize: 2 });
    const token = pages[0].cursor;
    const [cursor, compared, , check] = token.split('.');
    const otherKey = await run(a, b, {
      pageSize: 2,
      hmacKey: Buffer.alloc(32, 8),
    });

    for (const forged of [
      `${cursor}.${compared}.0.${check}`,
      `${cursor}.9.1.${check}`,
      otherKey.pages[0].cursor,
    ]) {
      const sideA = fakeSide('mongo', a);
      const error = await compareAllUsers({
        a: sideA.side,
        b: fakeSide('mongo', b).side,
        hmacKey: KEY,
        resumeAfter: forged,
      }).catch((thrown: unknown) => thrown);
      expect((error as ParityDriverError).code).toBe('PARITY_CONFIG');
      expect(sideA.listCalls).toEqual([]);
    }
  });

  it('refuses a resume token that names no listed member', async () => {
    const a = store(1, 2, 9);
    const { pages } = await run(a, copy(a), { pageSize: 2 });
    const later = { [ID(1)]: a[ID(1)], [ID(2)]: a[ID(2)] };
    const error = await run(later, copy(later), {
      resumeAfter: pages[pages.length - 1].cursor,
    }).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(ParityDriverError);
    expect((error as ParityDriverError).code).toBe(
      'PARITY_RESUME_CURSOR_NOT_FOUND',
    );
  });

  it.each([
    ['unsorted', async () => [ID(2), ID(1)]],
    ['repeated', async () => [ID(1), ID(1)]],
    ['not canonical hex', async () => [ID(1).toUpperCase()]],
    ['beyond the limit', async () => [ID(1), ID(2), ID(3)]],
    [
      'at or below the cursor',
      async (after: string | null) =>
        after === null ? [ID(1), ID(2)] : [ID(2)],
    ],
  ])('refuses a side that lists ids %s', async (_label, listUserIds) => {
    const a = store(1, 2);
    const error = await compareAllUsers({
      a: fakeSide('mongo', a).side,
      b: fakeSide('mongo', copy(a), { listUserIds }).side,
      hmacKey: KEY,
      pageSize: 2,
    }).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(ParityDriverError);
    expect((error as ParityDriverError).code).toBe('PARITY_ID_ORDER');
  });

  it('fails a run with members it cannot gather, without naming them', async () => {
    const a = store(1);
    const { summary } = await run(a, copy(a), {
      b: fakeSide('mongo', copy(a), { countUngatherableUsers: async () => 2 })
        .side,
    });

    expect(summary.equal).toBe(false);
    expect(summary.ungatherable_users).toEqual({ a: 0, b: 2 });

    const onA = await run(a, copy(a), {
      a: fakeSide('mongo', a, { countUngatherableUsers: async () => 1 }).side,
    });
    expect(onA.summary.equal).toBe(false);
    expect(onA.summary.ungatherable_users).toEqual({ a: 1, b: 0 });
  });

  it('reports a member a side lists but gathers absent, or gathers but never listed', async () => {
    const a = store(1, 2);
    const absent = (base: Store): Partial<ParitySide> => ({
      // Both sides list member 1, and both gathers come back without it.
      gather: async (userId) =>
        gathered(
          'mongo',
          String(userId),
          String(userId) === ID(1) ? undefined : base[String(userId)],
        ),
    });
    const listedAbsent = await run(a, copy(a), {
      a: fakeSide('mongo', a, absent(a)).side,
      b: fakeSide('mongo', copy(a), absent(a)).side,
    });
    expect(listedAbsent.findings).toEqual([
      expect.objectContaining({
        user: hmacId(KEY, ID(1)),
        user_present: { a: false, b: false },
        listed: { a: true, b: true },
        sections: [],
      }),
    ]);

    // Side B gathers member 2 in full but its listing leaves it out.
    const unlisted = await run(a, copy(a), {
      b: fakeSide('mongo', copy(a), {
        listUserIds: async (after) => (after === null ? [ID(1)] : []),
      }).side,
    });
    expect(unlisted.findings).toEqual([
      expect.objectContaining({
        user: hmacId(KEY, ID(2)),
        user_present: { a: true, b: true },
        listed: { a: true, b: false },
        sections: [],
      }),
    ]);
  });

  it('refuses a gather that answers for another member (PARITY_SIDE_CONTRACT)', async () => {
    const a = store(1, 2);
    const error = await run(a, copy(a), {
      b: fakeSide('mongo', copy(a), {
        gather: async () => gathered('mongo', ID(2), a[ID(2)]),
      }).side,
    }).catch((thrown: unknown) => thrown);

    expect((error as ParityDriverError).code).toBe('PARITY_SIDE_CONTRACT');
  });

  it('reports each side snapshot and refuses a side that did not pin one', async () => {
    const a = store(1);
    const pinned = await run(a, copy(a), {
      a: fakeSide('mongo', a, { snapshot: () => 'atClusterTime 1700000000.1' })
        .side,
    });
    expect(pinned.summary.snapshots).toEqual({
      a: 'atClusterTime 1700000000.1',
      b: null,
    });

    const error = await run(a, copy(a), {
      b: fakeSide('mongo', copy(a), { snapshot: () => null }).side,
    }).catch((thrown: unknown) => thrown);
    expect((error as ParityDriverError).code).toBe(
      'PARITY_SNAPSHOT_NOT_PINNED',
    );
  });

  it('reads each side once alone before any concurrent read, so the first read pins its snapshot', async () => {
    const a = store(1, 2, 3);
    const order: string[] = [];
    const tracked = (name: string, base: ParitySide): ParitySide => ({
      ...base,
      countUngatherableUsers: async () => {
        order.push(`${name}:count`);
        return 0;
      },
      listUserIds: async (after, limit) => {
        order.push(`${name}:list`);
        return base.listUserIds(after, limit);
      },
    });

    await compareAllUsers({
      a: tracked('a', fakeSide('mongo', a).side),
      b: tracked('b', fakeSide('mongo', copy(a)).side),
      hmacKey: KEY,
    });

    expect(order.slice(0, 2).sort()).toEqual(['a:count', 'b:count']);
  });

  it('sends a side no list or gather call until its first read settles', async () => {
    const a = store(1, 2, 3);
    const events: string[] = [];
    const slowCount = (name: string, base: ParitySide, ms: number) => ({
      ...base,
      countUngatherableUsers: async () => {
        events.push(`${name}:count-start`);
        await new Promise((done) => setTimeout(done, ms));
        events.push(`${name}:count-settled`);
        return 0;
      },
      listUserIds: async (after: string | null, limit: number) => {
        events.push(`${name}:list`);
        return base.listUserIds(after, limit);
      },
      gather: async (userId: Parameters<ParitySide['gather']>[0]) => {
        events.push(`${name}:gather`);
        return base.gather(userId);
      },
    });

    await compareAllUsers({
      a: slowCount('a', fakeSide('mongo', a).side, 40),
      b: slowCount('b', fakeSide('mongo', copy(a)).side, 5),
      hmacKey: KEY,
    });

    for (const name of ['a', 'b']) {
      const settled = events.indexOf(`${name}:count-settled`);
      const firstOther = events.findIndex(
        (event) => event === `${name}:list` || event === `${name}:gather`,
      );
      expect(settled).toBeGreaterThan(-1);
      expect(firstOther).toBeGreaterThan(settled);
    }
  });

  it('keeps at most `concurrency` members in flight', async () => {
    const a = store(1, 2, 3, 4, 5, 6, 7, 8);
    let inFlight = 0;
    let peak = 0;
    const slow = (base: ParitySide): ParitySide => ({
      ...base,
      gather: async (userId) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((done) => setTimeout(done, 5));
        inFlight -= 1;
        return base.gather(userId);
      },
    });

    const { summary } = await run(a, copy(a), {
      a: slow(fakeSide('mongo', a).side),
      b: slow(fakeSide('mongo', copy(a)).side),
      concurrency: 2,
    });

    expect(summary.users_compared).toBe(8);
    // Two members at a time, each gathered on both sides at once.
    expect(peak).toBe(4);
  });

  it('stops scheduling after a failed gather and rejects once in-flight reads settle', async () => {
    const a = store(1, 2, 3, 4, 5, 6);
    const started: string[] = [];
    let settled = 0;
    const failing: ParitySide = {
      ...fakeSide('mongo', a).side,
      gather: async (userId) => {
        started.push(String(userId));
        // Member 1 is still in flight when member 2 fails.
        const delay = String(userId) === ID(1) ? 40 : 5;
        await new Promise((done) => setTimeout(done, delay));
        settled += 1;
        if (String(userId) === ID(2)) throw new Error('read failed');
        return gathered('mongo', String(userId), a[String(userId)]);
      },
    };

    const error = await run(a, copy(a), {
      a: failing,
      concurrency: 2,
    }).catch((thrown: unknown) => thrown);

    expect((error as Error).message).toBe('read failed');
    expect(started).toEqual([ID(1), ID(2)]);
    expect(settled).toBe(2);
  });

  it.each([
    ['a zero page size', { pageSize: 0 }],
    ['a fractional page size', { pageSize: 1.5 }],
    ['a page size above 10000', { pageSize: 10_001 }],
    ['a zero concurrency', { concurrency: 0 }],
    ['a concurrency above 64', { concurrency: 65 }],
    ['a malformed resume token', { resumeAfter: 'not-an-hmac' }],
    [
      'a bare member HMAC without its counts',
      { resumeAfter: hmacId(KEY, ID(1)) },
    ],
  ])('refuses %s before any read', async (_label, options) => {
    const a = store(1);
    const sideA = fakeSide('mongo', a);
    const error = await compareAllUsers({
      a: sideA.side,
      b: fakeSide('mongo', copy(a)).side,
      hmacKey: KEY,
      ...options,
    }).catch((thrown: unknown) => thrown);

    expect((error as ParityDriverError).code).toBe('PARITY_CONFIG');
    expect(sideA.listCalls).toEqual([]);
  });

  it('refuses a short HMAC key before any read', async () => {
    const a = store(1);
    const sideA = fakeSide('mongo', a);
    await expect(
      compareAllUsers({
        a: sideA.side,
        b: fakeSide('mongo', copy(a)).side,
        hmacKey: Buffer.alloc(8, 1),
      }),
    ).rejects.toMatchObject({ code: 'HMAC_KEY_TOO_SHORT' });
    expect(sideA.listCalls).toEqual([]);
  });
});

describe('mongoParitySide (#3011)', () => {
  type Call = { collection: string; method: string; args: unknown[] };

  function recordingSource(userIds: Types.ObjectId[], ungatherable = 0) {
    const calls: Call[] = [];
    const source: ReadOnlySource = {
      collection: (name) => ({
        find: (async (...args: unknown[]) => {
          calls.push({ collection: name, method: 'find', args });
          return userIds.map((_id) => ({ _id }));
        }) as unknown as ReadOnlyCollection['find'],
        countDocuments: async (...args: unknown[]) => {
          calls.push({ collection: name, method: 'countDocuments', args });
          return ungatherable;
        },
        aggregate: async () => [],
      }),
    };
    return { source, calls };
  }

  it('lists ObjectId member ids from users in _id order, above the cursor', async () => {
    const ids = [ID(1), ID(2)].map((hex) => new Types.ObjectId(hex));
    const { source, calls } = recordingSource(ids);
    const side = mongoParitySide(source);

    await expect(side.listUserIds(null, 2)).resolves.toEqual([ID(1), ID(2)]);
    await side.listUserIds(ID(2), 2);

    expect(side.backend).toBe('mongo');
    expect(calls).toEqual([
      {
        collection: 'users',
        method: 'find',
        args: [
          { _id: { $type: 'objectId' } },
          { projection: { _id: 1 }, sort: { _id: 1 }, limit: 2 },
        ],
      },
      {
        collection: 'users',
        method: 'find',
        args: [
          { _id: { $type: 'objectId', $gt: new Types.ObjectId(ID(2)) } },
          { projection: { _id: 1 }, sort: { _id: 1 }, limit: 2 },
        ],
      },
    ]);
  });

  it('counts members whose _id is not an ObjectId', async () => {
    const { source, calls } = recordingSource([], 3);
    await expect(
      mongoParitySide(source).countUngatherableUsers(),
    ).resolves.toBe(3);
    expect(calls).toEqual([
      {
        collection: 'users',
        method: 'countDocuments',
        args: [{ _id: { $not: { $type: 'objectId' } } }],
      },
    ]);
  });

  it('describes the snapshot a session is pinned to, and null before its first read', () => {
    const { source } = recordingSource([]);
    const session = { snapshotEnabled: true } as {
      snapshotEnabled: boolean;
      snapshotTime?: unknown;
    };
    const side = mongoParitySide(
      source,
      session as unknown as mongoose.mongo.ClientSession,
    );

    expect(side.snapshot()).toBeNull();
    session.snapshotTime = new mongoose.mongo.Timestamp({
      t: 1700000000,
      i: 7,
    });
    expect(side.snapshot()).toBe('atClusterTime 1700000000.7');
    expect(mongoParitySide(source).snapshot).toBeUndefined();
  });
});

describe('parity-all-users CLI (#3011)', () => {
  // The path is fixed here but the directory is made in beforeAll: a describe
  // body also runs when every test in it is filtered out, and then no afterAll
  // runs to remove it.
  const dir = join('/tmp', `parity-cli-spec-${randomUUID()}`);
  const keyFile = join(dir, 'key');
  const CLI_KEY = Buffer.from('ab'.repeat(32), 'hex');
  const URI = 'mongodb://reader:s3cret-pass@127.0.0.1:1/source';
  const TARGET_URI = 'mongodb://reader:s3cret-pass@127.0.0.1:1/restored';
  const ENV = {
    PARITY_MONGO_URI: URI,
    PARITY_TARGET_MONGO_URI: TARGET_URI,
    PARITY_HMAC_KEY_FILE: keyFile,
  };
  const MONGO = ['--target=mongo'];

  beforeAll(() => {
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(keyFile, `${'ab'.repeat(32)}\n`, { mode: 0o600 });
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function cli(
    argv: string[],
    env: NodeJS.ProcessEnv,
    openSide?: Parameters<typeof parityAllUsersCli>[0]['openSide'],
  ) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await parityAllUsersCli({
      argv,
      env,
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      openSide,
    });
    return { code, out, err, text: [...out, ...err].join('\n') };
  }

  /** Fake sides in place of Mongo: the source URI opens `a`, the target `b`. */
  function fakeOpen(
    a: Store,
    b: Store,
    overrides: { a?: Partial<ParitySide>; b?: Partial<ParitySide> } = {},
  ) {
    return async (uri: string) => ({
      side:
        uri === URI
          ? fakeSide('mongo', a, overrides.a).side
          : fakeSide('mongo', b, overrides.b).side,
      close: async () => undefined,
    });
  }

  const lines = (out: string[], type: string) =>
    out
      .map((line) => JSON.parse(line) as { type: string } & Doc)
      .filter((line) => line.type === type);

  it('prints usage for --help and exits 0', async () => {
    const { code, out } = await cli(['--help'], {});
    expect(code).toBe(0);
    expect(out.join('\n')).toContain('PARITY_HMAC_KEY_FILE');
  });

  it.each([
    ['a write-looking flag', [...MONGO, '--apply'], ENV],
    ['an unknown flag', [...MONGO, '--everything'], ENV],
    ['no target', [], ENV],
    ['an unknown target', ['--target=mysql'], ENV],
    ['no source URI', MONGO, { ...ENV, PARITY_MONGO_URI: undefined }],
    [
      'a source URI it cannot describe safely',
      MONGO,
      { ...ENV, PARITY_MONGO_URI: 'postgres://reader:s3cret-pass@db/x' },
    ],
    ['no key file', MONGO, { ...ENV, PARITY_HMAC_KEY_FILE: undefined }],
    [
      'a mongo target without its URI',
      MONGO,
      { ...ENV, PARITY_TARGET_MONGO_URI: undefined },
    ],
    [
      'a mongo target that is the source itself',
      MONGO,
      { ...ENV, PARITY_TARGET_MONGO_URI: URI },
    ],
    ['a bad page size', [...MONGO, '--page-size=0'], ENV],
    ['a bad concurrency', [...MONGO, '--concurrency=x'], ENV],
    ['a bad max-time-ms', [...MONGO, '--max-time-ms=-5'], ENV],
    ['a malformed resume token', [...MONGO, '--resume-after=abc'], ENV],
    [
      'a bare member HMAC as the resume token',
      [...MONGO, `--resume-after=${'a'.repeat(64)}`],
      ENV,
    ],
  ])('refuses %s with exit 2 before connecting', async (_label, argv, env) => {
    const { code, text } = await cli(argv, env);
    expect(code).toBe(2);
    expect(text).not.toContain('s3cret-pass');
  });

  it('exits 3 when a run that failed after a difference is resumed, and its hint carries the count', async () => {
    const a = store(1, 2, 3, 4, 5);
    const b = copy(a);
    b[ID(1)].points[0].point = new Double(5);
    // The read for member 4 fails, as SnapshotTooOld does on a long run.
    const failing: Partial<ParitySide> = {
      gather: async (userId) => {
        if (String(userId) === ID(4)) throw new Error('SnapshotTooOld');
        return gathered('mongo', String(userId), b[String(userId)]);
      },
    };

    const first = await cli(
      [...MONGO, '--page-size=2'],
      ENV,
      fakeOpen(a, b, { b: failing }),
    );
    expect(first.code).toBe(1);
    expect(lines(first.out, 'user')).toHaveLength(1);
    const [page] = lines(first.out, 'page');
    expect(page.cursor).toMatch(TOKEN(2, 2, 1, CLI_KEY));
    expect(first.err).toContain(
      `parity-all-users: resume with --resume-after=${page.cursor as string}`,
    );
    expect(first.err.join('\n')).toContain('1 member with differences so far');

    const resumed = await cli(
      [...MONGO, '--page-size=2', `--resume-after=${page.cursor as string}`],
      ENV,
      fakeOpen(a, b),
    );
    expect(resumed.code).toBe(3);
    expect(lines(resumed.out, 'user')).toEqual([]);
    expect(lines(resumed.out, 'summary')).toEqual([
      expect.objectContaining({
        equal: false,
        resumed: true,
        users_compared: 5,
        users_with_differences: 1,
      }),
    ]);
  });

  it('exits 0 for a resumed run only when no run of its chain found a difference', async () => {
    const a = store(1, 2, 3);
    const first = await cli([...MONGO], ENV, fakeOpen(a, copy(a)));
    expect(first.code).toBe(0);
    const [summary] = lines(first.out, 'summary');

    const resumed = await cli(
      [...MONGO, `--resume-after=${summary.cursor as string}`],
      ENV,
      fakeOpen(a, copy(a)),
    );

    expect(resumed.code).toBe(0);
    expect(lines(resumed.out, 'summary')).toEqual([
      expect.objectContaining({ equal: true, users_compared: 3 }),
    ]);
  });

  it('refuses an edited resume token with exit 2 and no resume hint', async () => {
    const a = store(1, 2, 3);
    const b = copy(a);
    b[ID(1)].points[0].point = new Double(5);
    const first = await cli([...MONGO, '--page-size=2'], ENV, fakeOpen(a, b));
    const [cursor, compared, , check] = (
      lines(first.out, 'page')[0].cursor as string
    ).split('.');

    const { code, err } = await cli(
      [...MONGO, `--resume-after=${cursor}.${compared}.0.${check}`],
      ENV,
      fakeOpen(a, b),
    );

    expect(code).toBe(2);
    expect(err.join('\n')).toContain('PARITY_CONFIG');
    expect(err.join('\n')).not.toContain('resume with');
  });

  it('refuses the postgres target until its gatherer exists, before connecting', async () => {
    const { code, err } = await cli(['--target=postgres'], ENV);
    expect(code).toBe(2);
    expect(err.join('\n')).toContain('PARITY_BACKEND_NOT_IMPLEMENTED');
  });

  it.each([
    ['readable by others', (path: string) => chmodSync(path, 0o644)],
    ['too short', (path: string) => writeFileSync(path, 'ab'.repeat(8))],
    ['not hex', (path: string) => writeFileSync(path, 'zz'.repeat(32))],
  ])(
    'refuses a key file that is %s, without printing it',
    async (_l, spoil) => {
      const bad = join(dir, `bad-${Math.random().toString(16).slice(2)}`);
      writeFileSync(bad, 'cd'.repeat(32), { mode: 0o600 });
      spoil(bad);

      const { code, text } = await cli(MONGO, {
        ...ENV,
        PARITY_HMAC_KEY_FILE: bad,
      });

      expect(code).toBe(2);
      expect(text).not.toContain(bad);
      expect(text).not.toContain('cdcdcdcd');
    },
  );

  it('refuses a key file reached through a symbolic link', async () => {
    const link = join(dir, 'key-link');
    symlinkSync(keyFile, link);
    const { code } = await cli(MONGO, { ...ENV, PARITY_HMAC_KEY_FILE: link });
    expect(code).toBe(2);
  });
});
