import { Types } from 'mongoose';

import type { CommandOwnedStoredMediaAsset } from 'src/media/stored-media.service';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  QuestMediaCleanupPort,
  QuestMediaCleanupTombstone,
} from './quest-media-cleanup.port';
import { QUEST_BANNER_FIELDS } from './quest-media.validation';

/**
 * The contract every `QuestMediaCleanupPort` adapter keeps (#6403 Part 12a).
 * The MongoDB adapter runs it on a real replica set
 * (`quest-media-cleanup.port.contract.mongo.spec.ts`) and over collection
 * stand-ins in CI (`quest-media-cleanup.port.contract.fake.spec.ts`).
 *
 * Every predicate of a filter has a decoy row that meets every other
 * predicate, and every `$or` branch has a row that matches only through it.
 * Rows are seeded with fixed ids, so `_id` order is known. A store failure
 * rejects with an error whose message is not the unbuilt-port sentinel, so
 * the red run, which points the port at a stub that throws it, fails on the
 * assertion. Data is synthetic.
 */
const UNBUILT_QUEST_MEDIA_CLEANUP_PORT =
  'quest media cleanup port is not built';

type Row = Record<string, unknown>;

export interface QuestMediaCleanupContractHarness {
  port(): QuestMediaCleanupPort;
  /** A port over stores whose every read fails and every write is refused. */
  brokenPort(): QuestMediaCleanupPort;
  reset(): Promise<void>;
  /** Rows written outside the port, as stored (ids and dates as given). */
  seed(rows: {
    tombstones?: Row[];
    commands?: Row[];
    quests?: Row[];
  }): Promise<void>;
  /** Every tombstone as stored, read outside the port, in `_id` order. */
  storedTombstones(): Promise<Row[]>;
}

const QUEST = new Types.ObjectId('64030c12a000000000000001');
const KEY = 'quest-media:contract-key';
const OTHER_KEY = 'quest-media:contract-other-key';
const NOW = new Date('2026-11-30T05:00:00.000Z');
const BEFORE = new Date(NOW.getTime() - 1);
const AFTER = new Date(NOW.getTime() + 1);
const LEASE_UNTIL = new Date(NOW.getTime() + 60_000);
const FAR_PAST = new Date('2020-01-01T00:00:00.000Z');
const FAR_FUTURE = new Date('2099-01-01T00:00:00.000Z');

function id(serial: number) {
  return new Types.ObjectId(
    `64030c12b0000000000000${String(serial).padStart(2, '0')}`,
  );
}

function asset(over: Partial<CommandOwnedStoredMediaAsset> = {}) {
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: 'quest-media:owner-command',
    owner_attempt_token: 'owner-attempt',
    url: 'https://media.example/quests/owner-attempt/banner_en.png',
    bucket: 'media',
    object_key: 'quests/owner-attempt/banner_en.png',
    sha256: 'c'.repeat(64),
    original_name: 'banner_en.png',
    content_type: 'image/png',
    ...over,
  } as CommandOwnedStoredMediaAsset;
}

/** A pending tombstone of KEY with no lease and no confirm time. */
function tombstone(serial: number, over: Row = {}): Row {
  return {
    _id: id(serial),
    quest_id: QUEST,
    cleanup_key: KEY,
    payload_hash: `hash-${serial}`,
    replacement_revision: 1,
    reason: 'replaced-after-commit',
    asset: asset({ object_key: `quests/owner-attempt/object-${serial}.png` }),
    status: 'pending',
    attempts: 0,
    createdAt: FAR_PAST,
    updatedAt: FAR_PAST,
    ...over,
  };
}

export function journalOf(over: Partial<QuestMediaCleanupTombstone> = {}) {
  return {
    questId: QUEST,
    cleanupKey: KEY,
    payloadHash: 'first-hash',
    replacementRevision: 2,
    reason: 'precommit-failure' as const,
    asset: asset(),
    ...over,
  };
}

function ids(rows: ReadonlyArray<{ _id?: unknown }>) {
  return rows.map((row) => String(row._id));
}

/** A row without its two timestamps, which the store's clock sets. */
function withoutTimes(row: object | null | undefined) {
  if (!row) return row;
  const { createdAt: _c, updatedAt: _u, ...rest } = row as Row;
  return rest;
}

export function describeQuestMediaCleanupPortContract(
  name: string,
  harness: () => QuestMediaCleanupContractHarness,
): void {
  describe(`QuestMediaCleanupPort contract: ${name}`, () => {
    let h: QuestMediaCleanupContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    async function stored(serial: number) {
      return (await h.storedTombstones()).find(
        (row) => String(row._id) === String(id(serial)),
      );
    }

    it('journals a new tombstone as pending with no attempt', async () => {
      await h.port().ensureIndexes();
      await h.port().recordTombstone(journalOf());

      const rows = await h.storedTombstones();
      expect(rows).toHaveLength(1);
      // Mongoose's upsert stores a version key of 0, as before the move.
      expect(withoutTimes(rows[0])).toEqual({
        _id: expect.any(Types.ObjectId),
        __v: 0,
        quest_id: QUEST,
        cleanup_key: KEY,
        payload_hash: 'first-hash',
        replacement_revision: 2,
        reason: 'precommit-failure',
        asset: asset(),
        status: 'pending',
        attempts: 0,
      });
      expect(rows[0].createdAt).toBeInstanceOf(Date);
      expect(rows[0].updatedAt).toBeInstanceOf(Date);
    });

    it('journals one key and object once: a second journal changes no field but the store’s own stamp', async () => {
      await h.port().ensureIndexes();
      await h.port().recordTombstone(journalOf());
      const [first] = await h.storedTombstones();

      await h.port().recordTombstone(
        journalOf({
          questId: new Types.ObjectId('64030c12a000000000000002'),
          payloadHash: 'second-hash',
          replacementRevision: 3,
          reason: 'qa-acceptance',
          asset: asset({ url: 'https://media.example/other.png' }),
        }),
      );

      const rows = await h.storedTombstones();
      expect(rows).toHaveLength(1);
      expect(withoutTimes(rows[0])).toEqual(withoutTimes(first));
      expect(rows[0].createdAt).toEqual(first.createdAt);
      // `updatedAt` is the model's own stamp: the MongoDB spec pins that it
      // moves, because a store without that field cannot be asked for it.
    });

    it('journals another object of the key, and the object under another key, as their own rows', async () => {
      await h.port().ensureIndexes();
      await h.port().recordTombstone(journalOf());
      await h.port().recordTombstone(
        journalOf({
          asset: asset({ object_key: 'quests/owner-attempt/x.png' }),
        }),
      );
      await h.port().recordTombstone(journalOf({ cleanupKey: OTHER_KEY }));

      const rows = await h.storedTombstones();
      expect(
        rows
          .map(
            (row) =>
              `${row.cleanup_key as string}|${(row.asset as Row).object_key as string}`,
          )
          .sort(),
      ).toEqual(
        [
          `${KEY}|quests/owner-attempt/banner_en.png`,
          `${KEY}|quests/owner-attempt/x.png`,
          `${OTHER_KEY}|quests/owner-attempt/banner_en.png`,
        ].sort(),
      );
    });

    it('two journals of one key and object at once leave one row, and both resolve', async () => {
      await h.port().ensureIndexes();
      const results = await Promise.allSettled([
        h.port().recordTombstone(journalOf({ payloadHash: 'racer-a' })),
        h.port().recordTombstone(journalOf({ payloadHash: 'racer-b' })),
      ]);

      expect(results.map((result) => result.status)).toEqual([
        'fulfilled',
        'fulfilled',
      ]);
      const rows = await h.storedTombstones();
      expect(rows).toHaveLength(1);
      expect(['racer-a', 'racer-b']).toContain(rows[0].payload_hash);
    });

    it('answers whether a key has a pending tombstone', async () => {
      await h.seed({
        tombstones: [
          tombstone(1),
          tombstone(2, { cleanup_key: OTHER_KEY, status: 'deleted' }),
        ],
      });

      await expect(h.port().hasPendingTombstones(KEY)).resolves.toBe(true);
      // A deleted row of the key does not count.
      await expect(h.port().hasPendingTombstones(OTHER_KEY)).resolves.toBe(
        false,
      );
      // A pending row of another key does not count.
      await expect(
        h.port().hasPendingTombstones('quest-media:no-such-key'),
      ).resolves.toBe(false);
    });

    it('pages a key’s pending tombstones in _id order after the given id', async () => {
      await h.seed({
        tombstones: [
          tombstone(3),
          tombstone(1),
          tombstone(4, { status: 'deleted' }),
          tombstone(2),
          tombstone(5, { cleanup_key: OTHER_KEY }),
        ],
      });

      const all = await h.port().pendingTombstones(KEY, undefined, 10);
      expectPlainRow(all);
      expect(ids(all)).toEqual(ids([tombstone(1), tombstone(2), tombstone(3)]));
      expect(all[0]).toEqual(tombstone(1));

      expect(ids(await h.port().pendingTombstones(KEY, id(1), 10))).toEqual(
        ids([tombstone(2), tombstone(3)]),
      );
      expect(ids(await h.port().pendingTombstones(KEY, undefined, 2))).toEqual(
        ids([tombstone(1), tombstone(2)]),
      );
      await expect(h.port().pendingTombstones(KEY, id(3), 10)).resolves.toEqual(
        [],
      );
    });

    it('claims a due tombstone: token, lease and one more attempt, answered as stored', async () => {
      // Both decoys are stored before the target: a claim that drops the id
      // takes the first due row, which must not be row 1.
      await h.seed({
        tombstones: [
          tombstone(2),
          tombstone(3, { cleanup_key: OTHER_KEY }),
          tombstone(1, { attempts: 2, last_error: 'earlier' }),
        ],
      });

      const claimed = await h
        .port()
        .claimTombstone(id(1), 'worker-a', NOW, LEASE_UNTIL);

      expectPlainRow(claimed);
      expect(withoutTimes(claimed!)).toEqual(
        withoutTimes({
          ...tombstone(1, { attempts: 3, last_error: 'earlier' }),
          worker_token: 'worker-a',
          lease_expires_at: LEASE_UNTIL,
        }),
      );
      expect(withoutTimes(await stored(1))).toEqual(withoutTimes(claimed!));
      // The claim of one id leaves another due row alone, of its key or not.
      expect(await stored(2)).toEqual(tombstone(2));
      expect(await stored(3)).toEqual(tombstone(3, { cleanup_key: OTHER_KEY }));
    });

    it.each([
      ['an absent lease and confirm time', {}],
      ['a lease that ended before now', { lease_expires_at: BEFORE }],
      ['a lease that ends exactly now', { lease_expires_at: NOW }],
      ['a confirm time before now', { delete_confirm_after: BEFORE }],
      ['a confirm time exactly now', { delete_confirm_after: NOW }],
      [
        'a passed lease and a passed confirm time',
        { lease_expires_at: FAR_PAST, delete_confirm_after: FAR_PAST },
      ],
    ])('takes a tombstone with %s', async (_label, over) => {
      await h.seed({ tombstones: [tombstone(1, over)] });

      const claimed = await h
        .port()
        .claimTombstone(id(1), 'worker-a', NOW, LEASE_UNTIL);

      expect(claimed?.worker_token).toBe('worker-a');
      expect((await stored(1))?.attempts).toBe(1);
    });

    it.each([
      ['a live lease', { lease_expires_at: AFTER }],
      ['a null lease', { lease_expires_at: null }],
      ['a future confirm time', { delete_confirm_after: AFTER }],
      ['a null confirm time', { delete_confirm_after: null }],
      ['a deleted status', { status: 'deleted' }],
    ])('does not take a tombstone with %s', async (_label, over) => {
      const row = tombstone(1, over);
      await h.seed({ tombstones: [row] });

      await expect(
        h.port().claimTombstone(id(1), 'worker-a', NOW, LEASE_UNTIL),
      ).resolves.toBeNull();
      expect(await stored(1)).toEqual(row);
    });

    it('two claimers of one due tombstone: one wins and attempts move by one', async () => {
      await h.seed({ tombstones: [tombstone(1)] });

      const answers = await Promise.all([
        h.port().claimTombstone(id(1), 'worker-a', NOW, LEASE_UNTIL),
        h.port().claimTombstone(id(1), 'worker-b', NOW, LEASE_UNTIL),
      ]);

      const winners = answers.filter((answer) => answer !== null);
      expect(winners).toHaveLength(1);
      const row = await stored(1);
      expect(row?.worker_token).toBe(winners[0]!.worker_token);
      expect(row?.attempts).toBe(1);
    });

    it('checks the owner command holds the exact object, in one planned asset', async () => {
      const owned = asset();
      const plan = (over: Partial<CommandOwnedStoredMediaAsset>) => ({
        role: 'banner_en',
        folder: 'quests',
        upload_state: 'confirmed',
        asset: asset(over),
      });
      const command = (serial: number, over: Row) => ({
        _id: id(serial),
        request_key: owned.owner_key,
        attempt_token: owned.owner_attempt_token,
        planned_assets: [plan({})],
        ...over,
      });

      await h.seed({ commands: [command(1, {})] });
      await expect(h.port().ownerCommandHolds(owned)).resolves.toBe(true);

      for (const decoy of [
        command(2, { request_key: 'quest-media:another-command' }),
        command(3, { attempt_token: 'another-attempt' }),
        command(4, {
          planned_assets: [plan({ url: 'https://media.example/x.png' })],
        }),
        command(5, { planned_assets: [plan({ object_key: 'quests/x.png' })] }),
        // The object key in one planned asset and the URL in another.
        command(6, {
          planned_assets: [
            plan({ url: 'https://media.example/x.png' }),
            plan({ object_key: 'quests/x.png' }),
          ],
        }),
      ]) {
        await h.reset();
        await h.seed({ commands: [decoy] });
        await expect(h.port().ownerCommandHolds(owned)).resolves.toBe(false);
      }
    });

    it('checks every banner field and banner asset URL of every quest for a live reference', async () => {
      const url = 'https://media.example/quests/live.png';
      let serial = 0;
      for (const { key } of QUEST_BANNER_FIELDS) {
        for (const quest of [
          { [key]: url },
          { banner_assets: { [key]: { url } } },
        ]) {
          serial += 1;
          await h.reset();
          await h.seed({
            quests: [
              {
                _id: id(serial),
                name: 'decoy',
                [key]: 'https://media.example/other.png',
              },
              { _id: id(serial + 50), name: 'live', ...quest },
            ],
          });
          await expect(h.port().questStillReferences(url)).resolves.toBe(true);
        }
      }

      await h.reset();
      await h.seed({
        quests: [
          {
            _id: id(1),
            banner_en: 'https://media.example/other.png',
            banner_assets: {
              banner_en: { url: 'https://media.example/other.png' },
            },
          },
        ],
      });
      await expect(h.port().questStillReferences(url)).resolves.toBe(false);
    });

    describe('changes only the pending row the worker still holds', () => {
      const held = () =>
        tombstone(1, {
          worker_token: 'worker-a',
          lease_expires_at: FAR_FUTURE,
          last_error: 'earlier',
        });
      const others = () => [
        tombstone(2, {
          worker_token: 'worker-a',
          lease_expires_at: FAR_FUTURE,
        }),
        tombstone(3, {
          worker_token: 'worker-a',
          lease_expires_at: FAR_FUTURE,
          status: 'deleted',
        }),
      ];

      const writes: Array<
        [
          string,
          (
            port: QuestMediaCleanupPort,
            row: Types.ObjectId,
            token: string,
          ) => Promise<void>,
          Row,
        ]
      > = [
        [
          'markFirstDeleteDone',
          (port, row, token) =>
            port.markFirstDeleteDone(row, token, NOW, LEASE_UNTIL),
          {
            initial_delete_completed_at: NOW,
            delete_confirm_after: LEASE_UNTIL,
          },
        ],
        [
          'markTombstoneDeleted',
          (port, row, token) => port.markTombstoneDeleted(row, token, NOW),
          { status: 'deleted', deleted_at: NOW },
        ],
        [
          'releaseTombstone',
          (port, row, token) => port.releaseTombstone(row, token, 'gave up'),
          { last_error: 'gave up' },
        ],
      ];

      it.each(writes)(
        '%s with the holder’s token',
        async (_m, write, changes) => {
          await h.seed({ tombstones: [held(), ...others()] });

          await write(h.port(), id(1), 'worker-a');

          const {
            worker_token: _t,
            lease_expires_at: _l,
            last_error: _e,
            ...kept
          } = held();
          expect(withoutTimes(await stored(1))).toEqual(
            withoutTimes({ ...kept, ...changes }),
          );
          // The holder of id 2 and the deleted row 3 are left as they were.
          expect(await stored(2)).toEqual(others()[0]);
          expect(await stored(3)).toEqual(others()[1]);
        },
      );

      it.each(writes)(
        '%s with a stale token changes nothing',
        async (_m, write) => {
          await h.seed({ tombstones: [held(), ...others()] });

          await write(h.port(), id(1), 'worker-stale');
          await write(h.port(), id(3), 'worker-a');

          expect(await stored(1)).toEqual(held());
          expect(await stored(3)).toEqual(others()[1]);
        },
      );
    });

    it('lists due tombstones in _id order on the adapter clock', async () => {
      await h.seed({
        tombstones: [
          tombstone(9, { delete_confirm_after: null }),
          tombstone(7, { cleanup_key: OTHER_KEY }),
          tombstone(3, { delete_confirm_after: FAR_PAST }),
          tombstone(1),
          tombstone(4, { lease_expires_at: FAR_FUTURE }),
          tombstone(5, { delete_confirm_after: FAR_FUTURE }),
          tombstone(6, { status: 'deleted' }),
          tombstone(2, { lease_expires_at: FAR_PAST }),
          tombstone(8, { lease_expires_at: null }),
        ],
      });

      const due = await h.port().dueTombstones(10);
      expectPlainRow(due);
      expect(ids(due)).toEqual(ids([1, 2, 3, 7].map((n) => tombstone(n))));
      expect(due[0]).toEqual(tombstone(1));
      expect(ids(await h.port().dueTombstones(2))).toEqual(
        ids([tombstone(1), tombstone(2)]),
      );
    });

    it('rejects every method when the store fails', async () => {
      await h.seed({ tombstones: [tombstone(1)] });
      const broken = h.brokenPort();
      const calls: Array<[string, () => Promise<unknown>]> = [
        ['ensureIndexes', () => broken.ensureIndexes()],
        ['recordTombstone', () => broken.recordTombstone(journalOf())],
        ['hasPendingTombstones', () => broken.hasPendingTombstones(KEY)],
        [
          'pendingTombstones',
          () => broken.pendingTombstones(KEY, undefined, 10),
        ],
        [
          'claimTombstone',
          () => broken.claimTombstone(id(1), 'worker-a', NOW, LEASE_UNTIL),
        ],
        ['ownerCommandHolds', () => broken.ownerCommandHolds(asset())],
        [
          'questStillReferences',
          () => broken.questStillReferences(asset().url),
        ],
        [
          'markFirstDeleteDone',
          () => broken.markFirstDeleteDone(id(1), 'worker-a', NOW, LEASE_UNTIL),
        ],
        [
          'markTombstoneDeleted',
          () => broken.markTombstoneDeleted(id(1), 'worker-a', NOW),
        ],
        [
          'releaseTombstone',
          () => broken.releaseTombstone(id(1), 'worker-a', 'x'),
        ],
        ['dueTombstones', () => broken.dueTombstones(10)],
      ];
      for (const [method, call] of calls) {
        const error = await call().then(
          () => undefined,
          (e: unknown) => e,
        );
        expect({ method, rejected: error instanceof Error }).toEqual({
          method,
          rejected: true,
        });
        expect((error as Error).message).not.toBe(
          UNBUILT_QUEST_MEDIA_CLEANUP_PORT,
        );
      }
    });
  });
}
