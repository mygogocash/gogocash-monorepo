import { Types } from 'mongoose';

import { captureEveryLog } from 'src/test-support/capture-every-log';

import type {
  SupportCampaignInboxPurgePort,
  SupportCampaignInboxTarget,
} from './support-campaign-inbox-purge.port';

/**
 * The contract every `SupportCampaignInboxPurgePort` adapter keeps (#6468
 * Part 10c). The MongoDB adapter runs it now, on a fake store in CI and on a
 * real replica set; a later adapter runs the same suite. Data is synthetic.
 *
 * The harness writes items and cursors outside the port, with chosen ids,
 * exactly as given: a field left `undefined` is never stored, and any other
 * value (a date, text, `null`) is stored as it is.
 *
 * What it pins, clause by clause. Every clause of a rule has a decoy that
 * meets every other clause and misses that one alone, a time bound has a row
 * one millisecond inside it and a row exactly on it, and each missing or
 * non-date stored form of a time is a decoy:
 * - an item: `created_at` strictly before the cutoff, and an id minted in an
 *   earlier second than the cutoff's (an id from the cutoff's own second is a
 *   decoy, with a time inside the line);
 * - a cursor: `read_through_at` and `updatedAt` both strictly before the
 *   cutoff, whatever second its id is from;
 * - each target reads its own collection only (the other holds rows that
 *   would match);
 * - the count's limit, and no limit; a page's id order, its limit, and the
 *   strict start after an id; the delete's id list and the rule tested again;
 *   whether one more expired row exists, from an id and from the front;
 * - nothing logged; and a store failure: every method rejects.
 */
export interface SupportCampaignInboxPurgeContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): SupportCampaignInboxPurgePort;
  /** Empties both collections. */
  reset(): Promise<void>;
  /** Writes one "GoGoCash updates" item exactly as given, outside the port. */
  storeItem(row: StoredCampaignInboxFixture): Promise<void>;
  /** Writes one read cursor exactly as given, outside the port. */
  storeCursor(row: StoredCampaignInboxFixture): Promise<void>;
  /** The ids of every stored item, read outside the port, as hex in id order. */
  storedItemIds(): Promise<string[]>;
  /** The ids of every stored cursor, read the same way. */
  storedCursorIds(): Promise<string[]>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): SupportCampaignInboxPurgePort;
  /** Set false on typed SQL schemas where `created_at`/`read_through_at` are `timestamptz NOT NULL`. */
  supportsNonTimestampDates?: boolean;
}

/**
 * An item or a cursor as stored: `undefined` leaves a field out of the row,
 * and any other value is stored as it is. `user_id` and `campaign_id` are
 * stored as ids.
 */
export type StoredCampaignInboxFixture = {
  _id: string;
  user_id: string;
  campaign_id?: string;
  created_at?: unknown;
  read_through_at?: unknown;
  updatedAt?: unknown;
};

/** The retention line of every case: half a second into its second. */
const CUTOFF = new Date('2025-11-15T05:00:00.500Z');
const CUTOFF_SECOND = Math.floor(CUTOFF.getTime() / 1000);
const DAY_MS = 24 * 60 * 60 * 1000;
const ms = (offset: number) => new Date(CUTOFF.getTime() + offset);

/**
 * An id minted `secondsFromCutoff` seconds from the cutoff's second, made
 * unique by `n`: a larger `n` sorts later within a second.
 */
function idAt(secondsFromCutoff: number, n: number): string {
  const seconds = (CUTOFF_SECOND + secondsFromCutoff)
    .toString(16)
    .padStart(8, '0');
  return `${seconds}${n.toString(16).padStart(16, '0')}`;
}
const member = (n: number) => `65d0${n.toString(16).padStart(20, '0')}`;
const CAMPAIGN = '65e000000000000000000001';
const oid = (hex: string) => new Types.ObjectId(hex);

function item(
  id: string,
  createdAt: unknown,
  n: number,
): StoredCampaignInboxFixture {
  return {
    _id: id,
    user_id: member(n),
    campaign_id: CAMPAIGN,
    created_at: createdAt,
  };
}

function cursor(
  id: string,
  readThroughAt: unknown,
  updatedAt: unknown,
  n: number,
): StoredCampaignInboxFixture {
  return {
    _id: id,
    user_id: member(n),
    read_through_at: readThroughAt,
    updatedAt,
  };
}

/** Expired items, in id order. */
const ITEM_OLD = idAt(-400 * 24 * 3600, 1);
const ITEM_INSIDE = idAt(-1, 2);
/** Decoys: each misses one clause of the item rule. */
const ITEM_SAME_SECOND = idAt(0, 3);
const ITEM_ON_LINE = idAt(-1, 4);
const ITEM_NO_TIME = idAt(-1, 5);
const ITEM_NULL_TIME = idAt(-1, 6);
const ITEM_TEXT_TIME = idAt(-1, 7);
const ITEM_NEW = idAt(-1, 8);

/** Expired cursors, in id order; the last has an id newer than the cutoff. */
const CURSOR_OLD = idAt(-500 * 24 * 3600, 1);
const CURSOR_INSIDE = idAt(-2, 2);
const CURSOR_NEW_ID = idAt(3600, 3);
/** Decoys: each misses one clause of the cursor rule. */
const CURSOR_READ_ON_LINE = idAt(-2, 4);
const CURSOR_WRITTEN_ON_LINE = idAt(-2, 5);
const CURSOR_NO_READ = idAt(-2, 6);
const CURSOR_NO_WRITE = idAt(-2, 7);
const CURSOR_TEXT_READ = idAt(-2, 8);

/**
 * Every item form, stored out of id order so a page that lost its sort
 * shows. The decoys meet every clause of the rule but one.
 */
async function storeItemWorld(
  h: SupportCampaignInboxPurgeContractHarness,
): Promise<void> {
  await h.storeItem(item(ITEM_INSIDE, ms(-1), 2));
  await h.storeItem(item(ITEM_SAME_SECOND, ms(-1), 3));
  await h.storeItem(item(ITEM_OLD, ms(-400 * DAY_MS), 1));
  await h.storeItem(item(ITEM_ON_LINE, CUTOFF, 4));
  if (h.supportsNonTimestampDates !== false) {
    await h.storeItem(item(ITEM_NO_TIME, undefined, 5));
    await h.storeItem(item(ITEM_NULL_TIME, null, 6));
    await h.storeItem(item(ITEM_TEXT_TIME, ms(-DAY_MS).toISOString(), 7));
  }
  await h.storeItem(item(ITEM_NEW, ms(DAY_MS), 8));
}

/** Every cursor form, stored out of id order. */
async function storeCursorWorld(
  h: SupportCampaignInboxPurgeContractHarness,
): Promise<void> {
  await h.storeCursor(cursor(CURSOR_NEW_ID, ms(-1), ms(-1), 3));
  await h.storeCursor(cursor(CURSOR_INSIDE, ms(-1), ms(-1), 2));
  await h.storeCursor(
    cursor(CURSOR_OLD, ms(-500 * DAY_MS), ms(-500 * DAY_MS), 1),
  );
  await h.storeCursor(cursor(CURSOR_READ_ON_LINE, CUTOFF, ms(-1), 4));
  await h.storeCursor(cursor(CURSOR_WRITTEN_ON_LINE, ms(-1), CUTOFF, 5));
  if (h.supportsNonTimestampDates !== false) {
    await h.storeCursor(cursor(CURSOR_NO_READ, undefined, ms(-1), 6));
    await h.storeCursor(
      cursor(CURSOR_TEXT_READ, ms(-DAY_MS).toISOString(), ms(-1), 8),
    );
  }
  await h.storeCursor(cursor(CURSOR_NO_WRITE, ms(-1), undefined, 7));
}

/** Every stored id, in id order (hex order is id order). */
const itemsInWorld = (includeNonTimestamp: boolean) =>
  [
    ITEM_OLD,
    ITEM_INSIDE,
    ITEM_SAME_SECOND,
    ITEM_ON_LINE,
    ...(includeNonTimestamp
      ? [ITEM_NO_TIME, ITEM_NULL_TIME, ITEM_TEXT_TIME]
      : []),
    ITEM_NEW,
  ].sort();
const cursorsInWorld = (includeNonTimestamp: boolean) =>
  [
    CURSOR_OLD,
    CURSOR_INSIDE,
    CURSOR_READ_ON_LINE,
    CURSOR_WRITTEN_ON_LINE,
    ...(includeNonTimestamp ? [CURSOR_NO_READ, CURSOR_TEXT_READ] : []),
    CURSOR_NO_WRITE,
    CURSOR_NEW_ID,
  ].sort();
const without = (all: string[], gone: string[]) =>
  all.filter((id) => !gone.includes(id));
const hexOf = (ids: readonly Types.ObjectId[]) =>
  ids.map((id) => {
    expect(id).toBeInstanceOf(Types.ObjectId);
    return id.toHexString();
  });

export function describeSupportCampaignInboxPurgePortContract(
  label: string,
  makeHarness: () => SupportCampaignInboxPurgeContractHarness,
): void {
  describe(`SupportCampaignInboxPurgePort contract (${label})`, () => {
    let h: SupportCampaignInboxPurgeContractHarness;

    beforeAll(() => {
      h = makeHarness();
    });

    beforeEach(async () => {
      await h.reset();
    });

    describe('countExpired', () => {
      it('counts the items delivered before the cutoff whose id is from an earlier second, and no other item and no cursor', async () => {
        await storeItemWorld(h);
        await storeCursorWorld(h);
        await expect(
          h.port().countExpired('items', CUTOFF, null),
        ).resolves.toBe(2);
      });

      it('counts the cursors neither moved nor written since before the cutoff, whatever second their id is from, and no item', async () => {
        await storeItemWorld(h);
        await storeCursorWorld(h);
        await expect(
          h.port().countExpired('cursors', CUTOFF, null),
        ).resolves.toBe(3);
      });

      it('counts at most the limit given, and every expired row when the limit is null', async () => {
        await storeCursorWorld(h);
        const port = h.port();
        await expect(port.countExpired('cursors', CUTOFF, 2)).resolves.toBe(2);
        await expect(port.countExpired('cursors', CUTOFF, 3)).resolves.toBe(3);
        await expect(port.countExpired('cursors', CUTOFF, 4)).resolves.toBe(3);
        await expect(port.countExpired('cursors', CUTOFF, null)).resolves.toBe(
          3,
        );
      });

      it('counts zero when nothing is stored', async () => {
        const port = h.port();
        await expect(port.countExpired('items', CUTOFF, 5)).resolves.toBe(0);
        await expect(port.countExpired('cursors', CUTOFF, null)).resolves.toBe(
          0,
        );
      });
    });

    describe('listExpiredIds', () => {
      it('answers the ids of the expired rows of the target only, in id order', async () => {
        await storeItemWorld(h);
        await storeCursorWorld(h);
        const port = h.port();
        const items = await port.listExpiredIds('items', {
          cutoff: CUTOFF,
          after: null,
          limit: 10,
        });
        expect(hexOf(items)).toEqual([ITEM_OLD, ITEM_INSIDE]);
        const cursors = await port.listExpiredIds('cursors', {
          cutoff: CUTOFF,
          after: null,
          limit: 10,
        });
        expect(hexOf(cursors)).toEqual([
          CURSOR_OLD,
          CURSOR_INSIDE,
          CURSOR_NEW_ID,
        ]);
      });

      it('answers at most the limit, from the front of id order', async () => {
        await storeCursorWorld(h);
        const page = await h.port().listExpiredIds('cursors', {
          cutoff: CUTOFF,
          after: null,
          limit: 2,
        });
        expect(hexOf(page)).toEqual([CURSOR_OLD, CURSOR_INSIDE]);
      });

      it('starts strictly after the id given, for items and for cursors', async () => {
        await storeItemWorld(h);
        await storeCursorWorld(h);
        const port = h.port();
        const items = await port.listExpiredIds('items', {
          cutoff: CUTOFF,
          after: oid(ITEM_OLD),
          limit: 10,
        });
        expect(hexOf(items)).toEqual([ITEM_INSIDE]);
        const cursors = await port.listExpiredIds('cursors', {
          cutoff: CUTOFF,
          after: oid(CURSOR_INSIDE),
          limit: 10,
        });
        expect(hexOf(cursors)).toEqual([CURSOR_NEW_ID]);
      });

      it('answers an empty list past the last expired row and when nothing is stored', async () => {
        const port = h.port();
        await expect(
          port.listExpiredIds('items', {
            cutoff: CUTOFF,
            after: null,
            limit: 10,
          }),
        ).resolves.toEqual([]);
        await storeItemWorld(h);
        await expect(
          port.listExpiredIds('items', {
            cutoff: CUTOFF,
            after: oid(ITEM_INSIDE),
            limit: 10,
          }),
        ).resolves.toEqual([]);
      });
    });

    describe('deleteExpired', () => {
      it('deletes the listed rows that are still expired, answers how many, and leaves the other target alone', async () => {
        await storeItemWorld(h);
        await storeCursorWorld(h);
        const port = h.port();
        const allItems = itemsInWorld(h.supportsNonTimestampDates !== false);
        const allCursors = cursorsInWorld(
          h.supportsNonTimestampDates !== false,
        );
        await expect(
          port.deleteExpired('items', CUTOFF, [
            oid(ITEM_OLD),
            oid(ITEM_INSIDE),
          ]),
        ).resolves.toBe(2);
        expect(await h.storedItemIds()).toEqual(
          without(allItems, [ITEM_OLD, ITEM_INSIDE]),
        );
        expect(await h.storedCursorIds()).toEqual(allCursors);
        await expect(
          port.deleteExpired('cursors', CUTOFF, [oid(CURSOR_NEW_ID)]),
        ).resolves.toBe(1);
        expect(await h.storedCursorIds()).toEqual(
          without(allCursors, [CURSOR_NEW_ID]),
        );
      });

      it('keeps a listed row that is no longer expired by its time fields, and every expired row not listed', async () => {
        await storeItemWorld(h);
        await storeCursorWorld(h);
        const port = h.port();
        const nonTs = h.supportsNonTimestampDates !== false;
        const allItems = itemsInWorld(nonTs);
        const allCursors = cursorsInWorld(nonTs);
        // Every decoy listed, with one expired row each, and one expired row
        // of each target left off the list.
        await expect(
          port.deleteExpired('cursors', CUTOFF, [
            oid(CURSOR_INSIDE),
            oid(CURSOR_READ_ON_LINE),
            oid(CURSOR_WRITTEN_ON_LINE),
            ...(nonTs ? [oid(CURSOR_NO_READ), oid(CURSOR_TEXT_READ)] : []),
            oid(CURSOR_NO_WRITE),
          ]),
        ).resolves.toBe(1);
        expect(await h.storedCursorIds()).toEqual(
          without(allCursors, [CURSOR_INSIDE]),
        );
        await expect(
          port.deleteExpired('items', CUTOFF, [
            oid(ITEM_INSIDE),
            oid(ITEM_ON_LINE),
            ...(nonTs
              ? [oid(ITEM_NO_TIME), oid(ITEM_NULL_TIME), oid(ITEM_TEXT_TIME)]
              : []),
            oid(ITEM_NEW),
          ]),
        ).resolves.toBe(1);
        expect(await h.storedItemIds()).toEqual(
          without(allItems, [ITEM_INSIDE]),
        );
      });

      it('tests a listed item again on its delivery time alone, as the sweep did: an id from the cutoff second still goes', async () => {
        await storeItemWorld(h);
        const allItems = itemsInWorld(h.supportsNonTimestampDates !== false);
        await expect(
          h.port().deleteExpired('items', CUTOFF, [oid(ITEM_SAME_SECOND)]),
        ).resolves.toBe(1);
        expect(await h.storedItemIds()).toEqual(
          without(allItems, [ITEM_SAME_SECOND]),
        );
      });

      it('deletes nothing and answers 0 for an empty list or ids that are not stored', async () => {
        await storeItemWorld(h);
        await storeCursorWorld(h);
        const allItems = itemsInWorld(h.supportsNonTimestampDates !== false);
        const allCursors = cursorsInWorld(
          h.supportsNonTimestampDates !== false,
        );
        const port = h.port();
        await expect(port.deleteExpired('items', CUTOFF, [])).resolves.toBe(0);
        await expect(
          port.deleteExpired('cursors', CUTOFF, [oid(idAt(-9, 99))]),
        ).resolves.toBe(0);
        expect(await h.storedItemIds()).toEqual(allItems);
        expect(await h.storedCursorIds()).toEqual(allCursors);
      });
    });

    describe('hasExpiredAfter', () => {
      it('answers true while an expired row of the target sorts strictly after the id given, and false when none does', async () => {
        await storeItemWorld(h);
        await storeCursorWorld(h);
        const port = h.port();
        await expect(
          port.hasExpiredAfter('items', CUTOFF, oid(ITEM_OLD)),
        ).resolves.toBe(true);
        await expect(
          port.hasExpiredAfter('items', CUTOFF, oid(ITEM_INSIDE)),
        ).resolves.toBe(false);
        await expect(
          port.hasExpiredAfter('cursors', CUTOFF, oid(CURSOR_INSIDE)),
        ).resolves.toBe(true);
        await expect(
          port.hasExpiredAfter('cursors', CUTOFF, oid(CURSOR_NEW_ID)),
        ).resolves.toBe(false);
      });

      it('answers from the front when no id is given, and false when the target holds no expired row', async () => {
        await storeCursorWorld(h);
        const port = h.port();
        await expect(
          port.hasExpiredAfter('cursors', CUTOFF, null),
        ).resolves.toBe(true);
        // The cursors would match the item rule's times, but items are read.
        await expect(port.hasExpiredAfter('items', CUTOFF, null)).resolves.toBe(
          false,
        );
      });
    });

    describe('logging', () => {
      it('logs nothing at any level and writes nothing to a stream, whether a call finds rows, finds none, or the database fails', async () => {
        await storeItemWorld(h);
        await storeCursorWorld(h);
        const logs = captureEveryLog();
        try {
          const port = h.port();
          const broken = h.brokenPort();
          for (const target of ['items', 'cursors'] as const) {
            await port.countExpired(target, CUTOFF, 5);
            const ids = await port.listExpiredIds(target, {
              cutoff: CUTOFF,
              after: null,
              limit: 5,
            });
            await port.deleteExpired(target, CUTOFF, ids);
            await port.hasExpiredAfter(target, CUTOFF, null);
            for (const call of failingCalls) {
              await call[1](broken, target).catch(() => undefined);
            }
          }
          expect(logs.calls).toEqual([]);
          expect(logs.writes).toEqual([]);
          expect(logs.dump()).not.toContain(member(1));
        } finally {
          logs.restore();
        }
      });
    });

    describe('a store failure', () => {
      it.each(failingCalls)(
        'a store failure: %s rejects for items and for cursors, and never answers in its place',
        async (_name, call) => {
          for (const target of ['items', 'cursors'] as const) {
            await expect(call(h.brokenPort(), target)).rejects.toThrow();
          }
        },
      );
    });
  });
}

const failingCalls: Array<
  [
    string,
    (
      port: SupportCampaignInboxPurgePort,
      target: SupportCampaignInboxTarget,
    ) => Promise<unknown>,
  ]
> = [
  ['countExpired', (port, target) => port.countExpired(target, CUTOFF, 5)],
  [
    'listExpiredIds',
    (port, target) =>
      port.listExpiredIds(target, { cutoff: CUTOFF, after: null, limit: 5 }),
  ],
  [
    'deleteExpired',
    (port, target) =>
      port.deleteExpired(target, CUTOFF, [oid(ITEM_OLD), oid(CURSOR_OLD)]),
  ],
  [
    'hasExpiredAfter',
    (port, target) => port.hasExpiredAfter(target, CUTOFF, null),
  ],
];
