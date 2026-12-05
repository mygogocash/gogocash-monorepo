import { Logger } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import {
  type ConversionLifecycleOptions,
  type ConversionLifecycleOutcome,
  QuestConversionLifecycleService,
} from './conversion-lifecycle.service';
import { MongoConversionLifecycleAdapter } from './conversion-lifecycle.mongo.adapter';
import {
  QuestConversionQuarantine,
  QuestConversionQuarantineSchema,
} from './schemas/quest-conversion-quarantine.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from './schemas/quest-conversion-transition.schema';
import { QuestOutbox, QuestOutboxSchema } from './schemas/quest-outbox.schema';

/**
 * #6358 Part 2 (A1), on a real replica set: the guard on the legacy
 * conversion update path, behind its own switch
 * (`CONVERSION_UPDATE_GUARD_ENABLED`, on only at the literal `1`).
 *
 * The legacy path reads the stored row once, judges the notice on that read
 * (a backwards move is refused), and then writes. Today the write matches
 * only the identity, so a writer that lands between the read and the write
 * is overwritten: last write wins. A lost first insert re-reads the winner
 * and writes over it with no backwards-move check.
 *
 * With the switch on, the write also needs the `updatedAt`, status and
 * payout it read. A miss writes nothing and judges the notice again from a
 * fresh read, at most twice; a third miss answers `stale` and logs
 * `conversion_update_raced`. A first insert never writes over a row that
 * appeared after its read. With the switch unset, everything is as today.
 *
 * Each case stops one writer right after its read of the row (`afterReads`)
 * and lets another writer land before it writes. The conversions collection
 * carries the legacy production index (`conversion_id_1`, unique), which is
 * the only unique key on the legacy path (the provider identity index is a
 * task-v2 artifact).
 *
 * Its own database, dropped in afterAll. `npm run test:mongo -w gogocash-api
 * -- src/quest-task-engine/conversion-lifecycle.update-guard.mongo.spec.ts`
 * starts one.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type AnyModel = Model<Record<string, unknown>>;
type Outcome = ConversionLifecycleOutcome;

const SWITCH = 'CONVERSION_UPDATE_GUARD_ENABLED';
const DAY_MS = 24 * 60 * 60 * 1000;
const POSTBACK: ConversionLifecycleOptions = { adapter: 'postback' };
const PULL: ConversionLifecycleOptions = {
  adapter: 'authoritative_pull',
  authoritative: true,
};
const ROUNDS = 12;

/** The switch values that must keep the guard off, and the one that turns it on. */
const OFF_VALUES: ReadonlyArray<[string, string | undefined]> = [
  ['unset', undefined],
  ['"0"', '0'],
  ['"true"', 'true'],
  ['" 1 "', ' 1 '],
];

function setSwitch(value: string | undefined): void {
  if (value === undefined) delete process.env[SWITCH];
  else process.env[SWITCH] = value;
}

/** Each party waits until all have arrived (or 2 s pass), so they leave together. */
function lineUp(parties: number): () => Promise<void> {
  let arrived = 0;
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  const fallback = setTimeout(() => open(), 2_000);
  return async () => {
    arrived += 1;
    if (arrived >= parties) {
      clearTimeout(fallback);
      open();
    }
    await opened;
  };
}

/**
 * The legacy path's own read of the row: `findOne(filter)` with the guard off
 * (as on main), or `findOne(filter, null, { lean: true })` with it on, which
 * reads the stored types (#6358 Part 2 A1b). Other reads pass a projection
 * or a session.
 */
function isLegacyRowRead(args: unknown[]): boolean {
  return (
    args.length === 1 ||
    (args.length === 3 &&
      args[1] === null &&
      (args[2] as { lean?: unknown } | undefined)?.lean === true)
  );
}

function duplicateKeyError(): Error {
  return Object.assign(
    new Error(
      'E11000 duplicate key error collection: conversions index: conversion_id_1',
    ),
    { code: 11000 },
  );
}

/** The status a conversions write sets, whichever operator carries it. */
function writtenStatus(update: unknown): unknown {
  const value = update as {
    $set?: Record<string, unknown>;
    $setOnInsert?: Record<string, unknown>;
  };
  return (
    value?.$set?.conversion_status ?? value?.$setOnInsert?.conversion_status
  );
}

describeLocalMongo(
  'the guard on the legacy conversion update (real Mongo, #6358 Part 2 A1)',
  () => {
    jest.setTimeout(60_000);
    const database = `conversion_update_guard_${process.pid}_${Date.now()}`;
    const savedSwitch = process.env[SWITCH];
    let connection: Connection;
    let conversionModel: AnyModel;
    const member = new Types.ObjectId().toHexString();
    const orderedAt = new Date(Date.now() - 2 * DAY_MS);
    let nextId = 71_000;

    /** The lifecycle as production runs it (legacy writer) or on task-v2. */
    const buildLifecycle = (durableJournal: boolean) =>
      new QuestConversionLifecycleService(
        connection,
        new MongoConversionLifecycleAdapter(
          conversionModel as never,
          connection.model(
            QuestConversionTransition.name,
            QuestConversionTransitionSchema,
          ) as never,
          connection.model(
            QuestConversionQuarantine.name,
            QuestConversionQuarantineSchema,
          ) as never,
          connection.model(QuestOutbox.name, QuestOutboxSchema) as never,
          connection,
        ),
        {
          durableJournalRequired: async () => durableJournal,
          assertReady: async () => undefined,
        } as never,
        { freezeMatchingInSession: async () => 0 } as never,
      );

    const newOrder = () => {
      const id = nextId;
      nextId += 1;
      return id;
    };

    /** A partner notice for one order, as the ingest hands it to the lifecycle. */
    const notice = (
      conversionId: number,
      conversionStatus: string,
      payout: number,
      extra: Record<string, unknown> = {},
    ): Record<string, unknown> => ({
      conversion_id: conversionId,
      source: 'involve',
      offer_id: 10,
      offer_name: 'Shop',
      merchant_id: 77,
      aff_sub1: `user_id:${member}`,
      conversion_status: conversionStatus,
      datetime_conversion: orderedAt,
      currency: 'THB',
      sale_amount: 1000,
      payout,
      ...extra,
    });

    const stored = (conversionId: number) =>
      connection
        .collection('conversions')
        .findOne({ conversion_id: conversionId });

    const rows = (conversionId: number) =>
      connection
        .collection('conversions')
        .countDocuments({ conversion_id: conversionId });

    /**
     * Waits until the clock is past the row's stored `updatedAt`, so the next
     * write through the model really moves it. Mongoose stamps `updatedAt`
     * from the clock, to the millisecond: a write in the same millisecond as
     * the row's last write stores the same `updatedAt`, and a writer that
     * changes no field the guard compares then moves nothing the guard reads.
     */
    const clockPastStoredUpdatedAt = async (conversionId: number) => {
      const updatedAt = (await stored(conversionId))?.updatedAt;
      if (!(updatedAt instanceof Date)) {
        throw new Error(`conversion ${conversionId} has no stored updatedAt`);
      }
      while (Date.now() <= updatedAt.getTime()) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
    };

    /**
     * Lets `between` run right after the writer's own read of the row (the
     * legacy path's read, `isLegacyRowRead`), before it writes: another writer
     * landing in between. Only the first `times` such reads are held; the
     * reads `between` makes itself pass straight through.
     */
    const afterReads = (
      times: number,
      between: (read: number) => Promise<void>,
    ) => {
      const realFindOne = conversionModel.findOne.bind(conversionModel) as (
        ...args: unknown[]
      ) => PromiseLike<unknown>;
      const held = { reads: 0, restore: () => undefined as void };
      let inside = false;
      const spy = jest.spyOn(conversionModel, 'findOne');
      held.restore = () => spy.mockRestore();
      spy.mockImplementation(((...args: unknown[]) => {
        const query = realFindOne(...args);
        if (inside || !isLegacyRowRead(args) || held.reads >= times) {
          return query;
        }
        held.reads += 1;
        const read = held.reads;
        return (async () => {
          const row = await query;
          inside = true;
          try {
            await between(read);
          } finally {
            inside = false;
          }
          return row;
        })();
      }) as never);
      return held;
    };

    const racedLogs = (warn: jest.SpyInstance) =>
      warn.mock.calls
        .map(([message]) => String(message))
        .filter((message) => message.startsWith('conversion_update_raced'));

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const hello = await connection.db.admin().command({ hello: 1 });
      if (connection.db.databaseName !== database || !hello.setName) {
        throw new Error(
          'This suite needs a loopback replica set and its own database; run it with npm run test:mongo -w gogocash-api.',
        );
      }
      conversionModel = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as unknown as AnyModel;
      connection.model(
        QuestConversionTransition.name,
        QuestConversionTransitionSchema,
      );
      connection.model(
        QuestConversionQuarantine.name,
        QuestConversionQuarantineSchema,
      );
      connection.model(QuestOutbox.name, QuestOutboxSchema);
      // #4805: let every model's init settle, so no index build outlives the
      // database; then make the collections the writers use.
      await Promise.allSettled(
        Object.values(connection.models).map((model) => model.init()),
      );
      for (const name of [
        'conversions',
        'quest_conversion_transitions',
        'quest_conversion_quarantine',
        'quest_outbox',
        'conversion_merchant_order_claims',
      ]) {
        await connection.createCollection(name);
      }
      // The legacy production index: `conversion_id_1` unique
      // (affiliate/network-conversion-id.ts). The task-v2 migration recreates
      // it non-unique; the legacy path runs before that migration.
      await connection
        .collection('conversions')
        .createIndex(
          { conversion_id: 1 },
          { name: 'conversion_id_1', unique: true },
        );
    });

    afterAll(async () => {
      setSwitch(savedSwitch);
      if (connection) {
        await Promise.allSettled(
          Object.values(connection.models).map((model) => model.init()),
        );
        await connection.dropDatabase();
        await connection.close();
      }
    });

    let warn: jest.SpyInstance;
    beforeEach(() => {
      warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
    });

    afterEach(() => {
      jest.restoreAllMocks();
      setSwitch(savedSwitch);
    });

    /**
     * A late "pending" reads the row while it is still pending; another
     * writer approves it with a new payout; then the late writer writes.
     */
    const latePendingRace = async (lifecycle = buildLifecycle(false)) => {
      const id = newOrder();
      await expect(
        lifecycle.ingest(notice(id, 'pending', 40), POSTBACK),
      ).resolves.toEqual({ outcome: 'legacy_applied' });
      let other: Outcome | undefined;
      const held = afterReads(1, async () => {
        other = await lifecycle.ingest(notice(id, 'approved', 55), PULL);
      });
      const late = await lifecycle.ingest(notice(id, 'pending', 40), POSTBACK);
      held.restore();
      expect(other).toEqual({ outcome: 'legacy_applied' });
      return { id, late, row: await stored(id) };
    };

    describe('a late "pending" that read the row before another writer approved it with a new payout', () => {
      const race = () => latePendingRace();

      it("switch on: the row keeps the other writer's status and payout, and the late writer, judged again on the fresh row, is refused as a backwards move", async () => {
        setSwitch('1');
        const { late, row } = await race();
        expect(late).toEqual({
          outcome: 'ignored_regression',
          from_status: 'approved',
          to_status: 'pending',
          high_water_version: 0,
          ignore_reason: 'status_regression_ignored',
        });
        expect(row).toMatchObject({
          conversion_status: 'approved',
          payout: 55,
        });
        expect(racedLogs(warn)).toEqual([]);
      });

      it.each(OFF_VALUES)(
        'switch %s: last write wins, as today (the approval and its payout are overwritten)',
        async (_label, value) => {
          setSwitch(value);
          const { late, row } = await race();
          expect(late).toEqual({ outcome: 'duplicate' });
          expect(row).toMatchObject({
            conversion_status: 'pending',
            payout: 40,
          });
        },
      );
    });

    describe('the switch is read on every ingest, never remembered', () => {
      it('one service, switch unset and then on: the first race is last write wins, the second is guarded', async () => {
        const lifecycle = buildLifecycle(false);
        setSwitch(undefined);
        const first = await latePendingRace(lifecycle);
        expect(first.late).toEqual({ outcome: 'duplicate' });
        expect(first.row).toMatchObject({ conversion_status: 'pending' });
        setSwitch('1');
        const second = await latePendingRace(lifecycle);
        expect(second.late).toMatchObject({ outcome: 'ignored_regression' });
        expect(second.row).toMatchObject({
          conversion_status: 'approved',
          payout: 55,
        });
      });

      it('one service, switch on and then unset: the first race is guarded, the second is last write wins', async () => {
        const lifecycle = buildLifecycle(false);
        setSwitch('1');
        const first = await latePendingRace(lifecycle);
        expect(first.late).toMatchObject({ outcome: 'ignored_regression' });
        setSwitch(undefined);
        const second = await latePendingRace(lifecycle);
        expect(second.late).toEqual({ outcome: 'duplicate' });
        expect(second.row).toMatchObject({
          conversion_status: 'pending',
          payout: 40,
        });
      });
    });

    describe('stored types the model casts: the read state is the value as stored (#6358 Part 2 A1b)', () => {
      /**
       * Each stored type the model reads as something else: the row as
       * stored, and the write another writer makes past the model, which
       * moves a compared field and keeps the stored type (a write through
       * the model would turn `updatedAt` back into a date).
       */
      const STORED_TYPES: ReadonlyArray<
        [string, () => Record<string, unknown>, () => Record<string, unknown>]
      > = [
        [
          'payout stored as text',
          () => ({ payout: '40' }),
          () => ({ payout: '42' }),
        ],
        // Without `$literal` the server would read it as a field path.
        [
          'payout stored as text that starts with $',
          () => ({ payout: '$40' }),
          () => ({ payout: '$42' }),
        ],
        [
          'payout stored as NaN',
          () => ({ payout: Number.NaN }),
          () => ({ updatedAt: new Date(Date.now() + 60_000) }),
        ],
        [
          'payout stored as Decimal128',
          () => ({ payout: Types.Decimal128.fromString('40.1') }),
          () => ({ payout: Types.Decimal128.fromString('40.2') }),
        ],
        [
          'updatedAt stored as text',
          () => ({ updatedAt: '2026-11-01T00:00:00.000Z' }),
          () => ({ updatedAt: '2026-11-02T00:00:00.000Z' }),
        ],
        [
          'updatedAt stored as a number',
          () => ({ updatedAt: 1_793_491_200_000 }),
          () => ({ updatedAt: 1_793_577_600_000 }),
        ],
      ];

      /** A pending order whose stored row then carries `fields`, written past the model. */
      const seed = async (
        lifecycle: QuestConversionLifecycleService,
        fields: Record<string, unknown>,
      ) => {
        const id = newOrder();
        await lifecycle.ingest(notice(id, 'pending', 40), POSTBACK);
        await connection
          .collection('conversions')
          .updateOne({ conversion_id: id }, { $set: fields });
        return id;
      };

      it.each(STORED_TYPES)(
        'switch on, %s and no other writer: the row matches its own read, so the write lands on the first try',
        async (_label, fields) => {
          setSwitch('1');
          const lifecycle = buildLifecycle(false);
          const id = await seed(lifecycle, fields());
          const write = jest.spyOn(conversionModel, 'findOneAndUpdate');
          await expect(
            lifecycle.ingest(notice(id, 'pending', 41), PULL),
          ).resolves.toEqual({ outcome: 'duplicate' });
          expect(write).toHaveBeenCalledTimes(1);
          expect(await stored(id)).toMatchObject({
            conversion_status: 'pending',
            payout: 41,
          });
          expect(racedLogs(warn)).toEqual([]);
        },
      );

      it.each(STORED_TYPES)(
        'switch on, %s and another writer moves the row in between, keeping the type: the miss is still seen, and the second try writes',
        async (_label, fields, moved) => {
          setSwitch('1');
          const lifecycle = buildLifecycle(false);
          const id = await seed(lifecycle, fields());
          const held = afterReads(1, async () => {
            await connection
              .collection('conversions')
              .updateOne({ conversion_id: id }, { $set: moved() });
          });
          const write = jest.spyOn(conversionModel, 'findOneAndUpdate');
          await expect(
            lifecycle.ingest(notice(id, 'pending', 41), PULL),
          ).resolves.toEqual({ outcome: 'duplicate' });
          // One write landed in between: the first try missed, the second wrote.
          expect(held.reads).toBe(1);
          expect(write).toHaveBeenCalledTimes(2);
          expect(await stored(id)).toMatchObject({ payout: 41 });
          expect(racedLogs(warn)).toEqual([]);
        },
      );
    });

    describe('fields missing from the stored row (#6358 Part 2 A1b review, Low 3)', () => {
      /**
       * Each compared field missing on its own, and an old Involve row that
       * also lacks the fields the schema fills with a default on read
       * (`source: 'involve'`, `provider_account: 'default'`). Unset past the
       * model.
       */
      const MISSING: ReadonlyArray<[string, Record<string, ''>]> = [
        ['updatedAt missing', { updatedAt: '' }],
        ['payout missing', { payout: '' }],
        ['conversion_status missing', { conversion_status: '' }],
        [
          'updatedAt, source and provider_account missing (an old Involve row)',
          { updatedAt: '', source: '', provider_account: '' },
        ],
      ];

      it.each(MISSING)(
        'switch on, %s: the row matches its own read, the write lands on the first try, and no schema default is written back',
        async (_label, unset) => {
          setSwitch('1');
          const lifecycle = buildLifecycle(false);
          const id = newOrder();
          await lifecycle.ingest(notice(id, 'pending', 40), POSTBACK);
          await connection
            .collection('conversions')
            .updateOne({ conversion_id: id }, { $unset: unset });
          const before = await stored(id);
          const write = jest.spyOn(conversionModel, 'findOneAndUpdate');
          await expect(
            lifecycle.ingest(notice(id, 'pending', 41), PULL),
          ).resolves.toEqual({ outcome: 'duplicate' });
          // One try: a missing field reads as null on both sides of the
          // clause, so the write matched.
          expect(write).toHaveBeenCalledTimes(1);
          const row = await stored(id);
          expect(row).toMatchObject({ payout: 41 });
          // The judgement reads the row through the model, whose defaults
          // count as present: nothing is backfilled where the row had none.
          expect(row?.source).toEqual(before?.source);
          expect(row?.provider_account).toEqual(before?.provider_account);
          expect(racedLogs(warn)).toEqual([]);
        },
      );
    });

    describe('the read state is the status as stored, not as the ingest normalises it', () => {
      it.each([
        ['"paid" (a legacy stored word for approved)', 'paid', 'approved'],
        ['" Pending" (another spelling)', ' Pending', 'pending'],
      ])(
        'switch on, a row stored as %s and no other writer: the write lands on the first try',
        async (_label, storedStatus, incomingStatus) => {
          setSwitch('1');
          const lifecycle = buildLifecycle(false);
          const id = newOrder();
          await lifecycle.ingest(notice(id, incomingStatus, 40), POSTBACK);
          await connection
            .collection('conversions')
            .updateOne(
              { conversion_id: id },
              { $set: { conversion_status: storedStatus } },
            );
          const write = jest.spyOn(conversionModel, 'findOneAndUpdate');
          await expect(
            lifecycle.ingest(notice(id, incomingStatus, 41), PULL),
          ).resolves.toEqual({ outcome: 'duplicate' });
          // One try: one write, which matched.
          expect(write).toHaveBeenCalledTimes(1);
          expect(await stored(id)).toMatchObject({
            conversion_status: incomingStatus,
            payout: 41,
          });
          expect(racedLogs(warn)).toEqual([]);
        },
      );
    });

    describe('a lost first insert whose winner cannot be read', () => {
      it.each([
        ['on', '1'],
        ['unset', undefined],
      ])(
        'switch %s: quarantined as an attribution conflict, as today, before any re-run',
        async (_label, value) => {
          setSwitch(value);
          const lifecycle = buildLifecycle(false);
          const id = newOrder();
          // Every insert of this order loses on a unique key, and no row of
          // it can be read (the duplicate is on another key).
          const realWrite = conversionModel.findOneAndUpdate.bind(
            conversionModel,
          ) as (...args: unknown[]) => PromiseLike<unknown>;
          let lost = 0;
          jest.spyOn(conversionModel, 'findOneAndUpdate').mockImplementation(((
            ...args: unknown[]
          ) => {
            const options = args[2] as { upsert?: boolean } | undefined;
            if (options?.upsert === true) {
              lost += 1;
              return Promise.reject(duplicateKeyError());
            }
            return realWrite(...args);
          }) as never);
          await expect(
            lifecycle.ingest(notice(id, 'approved', 55), PULL),
          ).resolves.toMatchObject({ outcome: 'quarantined' });
          expect(lost).toBe(1);
          expect(await rows(id)).toBe(0);
          expect(
            await connection
              .collection('quest_conversion_quarantine')
              .countDocuments({
                provider_conversion_id: String(id),
                reason: 'immutable_attribution_conflict',
              }),
          ).toBe(1);
          expect(racedLogs(warn)).toEqual([]);
        },
      );
    });

    describe('a writer that changes only the status and keeps updatedAt (timestamps: false) lands between the read and the write', () => {
      const race = async () => {
        const lifecycle = buildLifecycle(false);
        const id = newOrder();
        await lifecycle.ingest(notice(id, 'pending', 40), POSTBACK);
        const before = await stored(id);
        afterReads(1, async () => {
          await conversionModel.updateOne(
            { conversion_id: id },
            { $set: { conversion_status: 'approved' } },
            { timestamps: false },
          );
          const moved = await stored(id);
          // Only the status moved: same updatedAt, same payout.
          expect(moved?.updatedAt).toEqual(before?.updatedAt);
          expect(moved?.payout).toBe(40);
        });
        const late = await lifecycle.ingest(
          notice(id, 'pending', 40),
          POSTBACK,
        );
        return { late, row: await stored(id) };
      };

      it('switch on: the status the read saw is part of the write, so the late pending is judged again and refused', async () => {
        setSwitch('1');
        const { late, row } = await race();
        expect(late).toMatchObject({ outcome: 'ignored_regression' });
        expect(row).toMatchObject({ conversion_status: 'approved' });
      });

      it('switch unset: overwritten, as today', async () => {
        setSwitch(undefined);
        const { late, row } = await race();
        expect(late).toEqual({ outcome: 'duplicate' });
        expect(row).toMatchObject({ conversion_status: 'pending' });
      });
    });

    describe('two first inserts of one order, approved and pending', () => {
      /**
       * The pending notice reads no row; the approval inserts the row before
       * the pending writes. The pending's write then finds a row it never
       * read.
       */
      const sequential = async () => {
        const lifecycle = buildLifecycle(false);
        const id = newOrder();
        let approved: Outcome | undefined;
        afterReads(1, async () => {
          approved = await lifecycle.ingest(notice(id, 'approved', 55), PULL);
        });
        const pending = await lifecycle.ingest(
          notice(id, 'pending', 40),
          POSTBACK,
        );
        expect(approved).toEqual({ outcome: 'legacy_applied' });
        return { id, pending, row: await stored(id) };
      };

      /**
       * As above, but the pending's insert loses on `conversion_id_1` at the
       * server (the two inserts met there): the lost-insert path. The server's
       * answer is injected, because two real inserts meet only by chance (the
       * rounds below race them for real).
       */
      const lostInsert = async () => {
        const lifecycle = buildLifecycle(false);
        const id = newOrder();
        let approved: Outcome | undefined;
        afterReads(1, async () => {
          approved = await lifecycle.ingest(notice(id, 'approved', 55), PULL);
        });
        const realWrite = conversionModel.findOneAndUpdate.bind(
          conversionModel,
        ) as (...args: unknown[]) => PromiseLike<unknown>;
        let injected = 0;
        jest.spyOn(conversionModel, 'findOneAndUpdate').mockImplementation(((
          ...args: unknown[]
        ) => {
          const [, update, options] = args as [
            unknown,
            unknown,
            { upsert?: boolean } | undefined,
          ];
          if (
            injected === 0 &&
            options?.upsert === true &&
            writtenStatus(update) === 'pending'
          ) {
            injected += 1;
            return Promise.reject(duplicateKeyError());
          }
          return realWrite(...args);
        }) as never);
        const pending = await lifecycle.ingest(
          notice(id, 'pending', 40),
          POSTBACK,
        );
        expect(approved).toEqual({ outcome: 'legacy_applied' });
        expect(injected).toBe(1);
        return { id, pending, row: await stored(id) };
      };

      it("switch on, the second insert finds the first one's row: it writes nothing over it, runs again from that row, and the backwards-move rule refuses it", async () => {
        setSwitch('1');
        const { id, pending, row } = await sequential();
        expect(pending).toMatchObject({
          outcome: 'ignored_regression',
          from_status: 'approved',
          to_status: 'pending',
        });
        expect(row).toMatchObject({
          conversion_status: 'approved',
          payout: 55,
        });
        expect(await rows(id)).toBe(1);
      });

      it("switch unset, the second insert finds the first one's row: it overwrites it, as today", async () => {
        setSwitch(undefined);
        const { id, pending, row } = await sequential();
        expect(pending).toEqual({ outcome: 'legacy_applied' });
        expect(row).toMatchObject({ conversion_status: 'pending', payout: 40 });
        expect(await rows(id)).toBe(1);
      });

      it("switch on, the second insert loses on the unique key: the loser runs again from the winner's row and the backwards-move rule refuses it", async () => {
        setSwitch('1');
        const { id, pending, row } = await lostInsert();
        expect(pending).toMatchObject({
          outcome: 'ignored_regression',
          from_status: 'approved',
          to_status: 'pending',
        });
        expect(row).toMatchObject({
          conversion_status: 'approved',
          payout: 55,
        });
        expect(await rows(id)).toBe(1);
      });

      it('switch unset, the second insert loses on the unique key: the loser overwrites the winner, as today', async () => {
        setSwitch(undefined);
        const { id, pending, row } = await lostInsert();
        expect(pending).toEqual({ outcome: 'legacy_applied' });
        expect(row).toMatchObject({ conversion_status: 'pending', payout: 40 });
        expect(await rows(id)).toBe(1);
      });

      it(`switch on, ${ROUNDS} rounds of the two inserts sent together: one row, approved, with the approval's payout`, async () => {
        setSwitch('1');
        const lifecycle = buildLifecycle(false);
        const realWrite = conversionModel.findOneAndUpdate.bind(
          conversionModel,
        ) as (...args: unknown[]) => PromiseLike<unknown>;
        const realFindOne = conversionModel.findOne.bind(conversionModel) as (
          ...args: unknown[]
        ) => PromiseLike<unknown>;
        let duplicateKeys = 0;
        const pendingOutcomes: string[] = [];
        for (let round = 0; round < ROUNDS; round += 1) {
          const id = newOrder();
          // Both read no row, then both send their insert at once.
          const atRead = lineUp(2);
          const atWrite = lineUp(2);
          let reads = 0;
          let inserts = 0;
          const readSpy = jest
            .spyOn(conversionModel, 'findOne')
            .mockImplementation(((...args: unknown[]) => {
              const query = realFindOne(...args);
              if (!isLegacyRowRead(args) || reads >= 2) return query;
              reads += 1;
              return (async () => {
                const row = await query;
                await atRead();
                return row;
              })();
            }) as never);
          const writeSpy = jest
            .spyOn(conversionModel, 'findOneAndUpdate')
            .mockImplementation(((...args: unknown[]) => {
              const options = args[2] as { upsert?: boolean } | undefined;
              const first = options?.upsert === true && inserts < 2;
              if (first) inserts += 1;
              return (async () => {
                if (first) await atWrite();
                try {
                  return await realWrite(...args);
                } catch (error) {
                  if ((error as { code?: unknown }).code === 11000) {
                    duplicateKeys += 1;
                  }
                  throw error;
                }
              })();
            }) as never);
          const [approved, pending] = await Promise.all([
            lifecycle.ingest(notice(id, 'approved', 55), PULL),
            lifecycle.ingest(notice(id, 'pending', 40), POSTBACK),
          ]);
          readSpy.mockRestore();
          writeSpy.mockRestore();
          expect(await rows(id)).toBe(1);
          expect(await stored(id)).toMatchObject({
            conversion_status: 'approved',
            payout: 55,
          });
          expect(approved.outcome).toBe('legacy_applied');
          // Pending first and then approved over it, or approved first and the
          // pending refused: never the pending over the approval.
          expect(['legacy_applied', 'ignored_regression']).toContain(
            pending.outcome,
          );
          pendingOutcomes.push(pending.outcome);
        }
        // How the two inserts met at the server; shown in the run's output,
        // not asserted, because it is chance.
        process.stdout.write(
          `[update-guard rounds] real duplicate-key losses: ${duplicateKeys} of ${ROUNDS}; pending outcomes: ${pendingOutcomes.join(',')}\n`,
        );
      });
    });

    describe('three misses in a row', () => {
      /** Each kind of change the guard must see on its own. */
      const KINDS: ReadonlyArray<
        [string, (id: number, n: number) => Promise<unknown>, string]
      > = [
        [
          'a payout change that keeps updatedAt (timestamps: false)',
          (id, n) =>
            conversionModel.updateOne(
              { conversion_id: id },
              { $set: { payout: 40 + n } },
              { timestamps: false },
            ),
          'payout',
        ],
        [
          'a change to another field, which moves only updatedAt',
          async (id, n) => {
            await clockPastStoredUpdatedAt(id);
            return conversionModel.updateOne(
              { conversion_id: id },
              { $set: { sale_amount: 1000 + n } },
            );
          },
          'sale_amount',
        ],
        [
          'a change to a field the write sets, in the same millisecond as the row (#7121)',
          async (id, n) => {
            const updatedAt = (await stored(id))?.updatedAt;
            if (!(updatedAt instanceof Date)) {
              throw new Error(`conversion ${id} has no stored updatedAt`);
            }
            const now = jest.spyOn(mongoose, 'now').mockReturnValue(updatedAt);
            try {
              await conversionModel.updateOne(
                { conversion_id: id },
                { $set: { sale_amount: 1000 + n } },
              );
            } finally {
              now.mockRestore();
            }
            // The stamp did not move: only the field's own value shows the change.
            expect((await stored(id))?.updatedAt).toEqual(updatedAt);
          },
          'sale_amount',
        ],
      ];

      describe.each(KINDS)('caused by %s', (_label, interfere, field) => {
        const run = async (misses: number) => {
          const lifecycle = buildLifecycle(false);
          const id = newOrder();
          await lifecycle.ingest(notice(id, 'pending', 40), POSTBACK);
          let lastInterference: unknown;
          const held = afterReads(misses, async (n) => {
            await interfere(id, n);
            lastInterference = await stored(id);
          });
          const outcome = await lifecycle.ingest(
            notice(id, 'pending', 40),
            POSTBACK,
          );
          return {
            outcome,
            reads: held.reads,
            row: await stored(id),
            lastInterference,
          };
        };

        it('switch on: writes nothing, answers stale and logs conversion_update_raced', async () => {
          setSwitch('1');
          const { outcome, reads, row, lastInterference } = await run(3);
          expect(outcome).toEqual({
            outcome: 'stale',
            stale_reason: 'conversion_update_raced',
          });
          // Exactly three tries: the first and two re-runs, no fourth read.
          expect(reads).toBe(3);
          // Nothing of the late writer landed: the row is as the third change left it.
          expect(row).toEqual(lastInterference);
          expect(row?.[field]).toBe(field === 'payout' ? 43 : 1003);
          const logs = racedLogs(warn);
          expect(logs).toHaveLength(1);
          expect(logs[0]).toContain('attempts=3');
          expect(logs[0]).toContain('adapter=postback');
          expect(logs[0]).not.toContain(member);
        });

        it('switch on, two misses: the third try writes', async () => {
          setSwitch('1');
          const { outcome, reads, row } = await run(2);
          expect(outcome).toEqual({ outcome: 'duplicate' });
          expect(reads).toBe(2);
          expect(row?.[field]).toBe(field === 'payout' ? 40 : 1000);
          expect(racedLogs(warn)).toEqual([]);
        });

        it('switch unset: the first try writes over the change, as today', async () => {
          setSwitch(undefined);
          const { outcome, reads, row } = await run(3);
          expect(outcome).toEqual({ outcome: 'duplicate' });
          expect(reads).toBe(1);
          expect(row?.[field]).toBe(field === 'payout' ? 40 : 1000);
          expect(racedLogs(warn)).toEqual([]);
        });
      });
    });

    describe('the first-attribution backfill fence misses while the row is still as read', () => {
      it.each([
        ['on', '1'],
        ['unset', undefined],
      ])(
        'switch %s: the miss keeps its answer, quarantined as an attribution conflict, with no re-run',
        async (_label, value) => {
          setSwitch(value);
          const lifecycle = buildLifecycle(false);
          const id = newOrder();
          // Stored with no member tag, so the next notice backfills the owner.
          await lifecycle.ingest(
            notice(id, 'pending', 40, { aff_sub1: undefined }),
            POSTBACK,
          );
          const before = await stored(id);
          expect(before?.user_id).toBeUndefined();
          const held = afterReads(1, async () => {
            // Another writer backfills the same owner and moves nothing the
            // guard compares (no timestamps, same status and payout).
            await conversionModel.updateOne(
              { conversion_id: id },
              {
                $set: {
                  user_id: new Types.ObjectId(member),
                  aff_sub1: `user_id:${member}`,
                },
              },
              { timestamps: false },
            );
          });
          await expect(
            lifecycle.ingest(notice(id, 'pending', 40), POSTBACK),
          ).resolves.toMatchObject({ outcome: 'quarantined' });
          expect(held.reads).toBe(1);
          expect(
            await connection
              .collection('quest_conversion_quarantine')
              .countDocuments({
                provider_conversion_id: String(id),
                reason: 'immutable_attribution_conflict',
              }),
          ).toBe(1);
          expect(racedLogs(warn)).toEqual([]);
        },
      );
    });

    describe("a caller's own onlyIfStoredMatches", () => {
      it("switch on: a miss caused by the caller's condition still answers precondition_failed, with no re-run", async () => {
        setSwitch('1');
        const lifecycle = buildLifecycle(false);
        const id = newOrder();
        await lifecycle.ingest(notice(id, 'pending', 40), POSTBACK);
        const held = afterReads(1, async () => {
          await conversionModel.updateOne(
            { conversion_id: id },
            { $set: { conversion_status: 'rejected' } },
          );
        });
        await expect(
          lifecycle.ingest(notice(id, 'approved', 40), {
            adapter: 'admin',
            authoritative: true,
            onlyIfStoredMatches: { conversion_status: 'pending' },
          }),
        ).resolves.toEqual({ outcome: 'precondition_failed' });
        expect(held.reads).toBe(1);
        expect(await stored(id)).toMatchObject({
          conversion_status: 'rejected',
        });
        expect(racedLogs(warn)).toEqual([]);
      });

      it('switch on: a miss caused only by another writer re-runs, and the condition, still met, lets the write land', async () => {
        setSwitch('1');
        const lifecycle = buildLifecycle(false);
        const id = newOrder();
        await lifecycle.ingest(notice(id, 'pending', 40), POSTBACK);
        const held = afterReads(1, async () => {
          await clockPastStoredUpdatedAt(id);
          await conversionModel.updateOne(
            { conversion_id: id },
            { $set: { sale_amount: 1200 } },
          );
        });
        const write = jest.spyOn(conversionModel, 'findOneAndUpdate');
        await expect(
          lifecycle.ingest(notice(id, 'approved', 40), {
            adapter: 'admin',
            authoritative: true,
            onlyIfStoredMatches: { conversion_status: 'pending' },
          }),
        ).resolves.toEqual({ outcome: 'legacy_applied' });
        expect(held.reads).toBe(1);
        // Only updatedAt moved: the first try missed, the second wrote.
        expect(write).toHaveBeenCalledTimes(2);
        expect(await stored(id)).toMatchObject({
          conversion_status: 'approved',
          sale_amount: 1000,
        });
      });
    });

    describe("with the switch unset, the legacy reads, filters and writes are main's", () => {
      /** Every conversions call the lifecycle makes, in order. */
      const record = () => {
        const calls: Array<{ method: string; args: unknown[] }> = [];
        for (const method of [
          'findOne',
          'findOneAndUpdate',
          'updateOne',
          'updateMany',
          'create',
          'insertMany',
          'replaceOne',
        ] as const) {
          const real = (
            conversionModel as unknown as Record<
              string,
              (...args: unknown[]) => unknown
            >
          )[method].bind(conversionModel);
          jest
            .spyOn(conversionModel as never, method as never)
            .mockImplementation(((...args: unknown[]) => {
              calls.push({ method, args });
              return real(...args);
            }) as never);
        }
        return calls;
      };

      it('a first insert, a status change and a repeat: one read and one write each, with the identity-only filters', async () => {
        setSwitch(undefined);
        const lifecycle = buildLifecycle(false);
        const id = newOrder();
        const calls = record();
        await lifecycle.ingest(notice(id, 'pending', 40), POSTBACK);
        await lifecycle.ingest(notice(id, 'approved', 55), PULL);
        await lifecycle.ingest(notice(id, 'approved', 55), PULL);
        const userId = new Types.ObjectId(member);
        const insertFilter = {
          conversion_id: id,
          $and: [
            { source: 'involve' },
            { provider_account: 'default' },
            { provider_conversion_id: String(id) },
            { offer_id: 10 },
            { merchant_id: 77 },
            { user_id: userId },
            { aff_sub1: `user_id:${member}` },
          ],
        };
        expect(
          calls.map(({ method, args }) => [method, args[0], args[2]]),
        ).toEqual([
          ['findOne', { conversion_id: id }, undefined],
          [
            'findOneAndUpdate',
            insertFilter,
            { upsert: true, returnDocument: 'after' },
          ],
          ['findOne', { conversion_id: id }, undefined],
          [
            'findOneAndUpdate',
            { conversion_id: id },
            { upsert: false, returnDocument: 'after' },
          ],
          ['findOne', { conversion_id: id }, undefined],
          [
            'findOneAndUpdate',
            { conversion_id: id },
            { upsert: false, returnDocument: 'after' },
          ],
        ]);
        expect(calls.map(({ args }) => args.length)).toEqual([
          1, 3, 1, 3, 1, 3,
        ]);
        expect(Object.keys(calls[1]!.args[1] as object).sort()).toEqual([
          '$set',
          '$setOnInsert',
        ]);
        expect(Object.keys(calls[3]!.args[1] as object)).toEqual(['$set']);
      });

      it('a lost first insert: the winner is read and written over, one read and one write more', async () => {
        setSwitch(undefined);
        const lifecycle = buildLifecycle(false);
        const id = newOrder();
        await lifecycle.ingest(notice(id, 'approved', 55), PULL);
        // The pending notice read no row (the read is answered as empty) and
        // then loses its insert on the unique key.
        const calls = record();
        (
          conversionModel.findOne as unknown as jest.Mock
        ).mockImplementationOnce((...args: unknown[]) => {
          calls.push({ method: 'findOne', args });
          return Promise.resolve(null);
        });
        (
          conversionModel.findOneAndUpdate as unknown as jest.Mock
        ).mockImplementationOnce((...args: unknown[]) => {
          calls.push({ method: 'findOneAndUpdate', args });
          return Promise.reject(duplicateKeyError());
        });
        await expect(
          lifecycle.ingest(notice(id, 'pending', 40), POSTBACK),
        ).resolves.toEqual({ outcome: 'legacy_applied' });
        const userId = new Types.ObjectId(member);
        const insertFilter = {
          conversion_id: id,
          $and: [
            { source: 'involve' },
            { provider_account: 'default' },
            { provider_conversion_id: String(id) },
            { offer_id: 10 },
            { merchant_id: 77 },
            { user_id: userId },
            { aff_sub1: `user_id:${member}` },
          ],
        };
        expect(
          calls.map(({ method, args }) => [method, args[0], args[2]]),
        ).toEqual([
          ['findOne', { conversion_id: id }, undefined],
          [
            'findOneAndUpdate',
            insertFilter,
            { upsert: true, returnDocument: 'after' },
          ],
          ['findOne', { conversion_id: id }, undefined],
          [
            'findOneAndUpdate',
            insertFilter,
            { upsert: false, returnDocument: 'after' },
          ],
        ]);
        expect(Object.keys(calls[3]!.args[1] as object)).toEqual(['$set']);
        expect(await stored(id)).toMatchObject({
          conversion_status: 'pending',
          payout: 40,
        });
      });
    });

    describe('the task-v2 path is untouched', () => {
      it.each([
        ['on', '1'],
        ['unset', undefined],
      ])(
        'switch %s: its compare-and-set filter is the version, with no read-state fields, and one try per notice',
        async (_label, value) => {
          setSwitch(value);
          const lifecycle = buildLifecycle(true);
          const id = newOrder();
          const realWrite = conversionModel.findOneAndUpdate.bind(
            conversionModel,
          ) as (...args: unknown[]) => PromiseLike<unknown>;
          const filters: unknown[] = [];
          jest.spyOn(conversionModel, 'findOneAndUpdate').mockImplementation(((
            ...args: unknown[]
          ) => {
            filters.push(args[0]);
            return realWrite(...args);
          }) as never);
          await expect(
            lifecycle.ingest(notice(id, 'pending', 40), POSTBACK),
          ).resolves.toMatchObject({ outcome: 'applied' });
          const first = await stored(id);
          await expect(
            lifecycle.ingest(notice(id, 'approved', 55), PULL),
          ).resolves.toMatchObject({ outcome: 'applied' });
          await expect(
            lifecycle.ingest(notice(id, 'pending', 40), POSTBACK),
          ).resolves.toMatchObject({ outcome: 'ignored_regression' });
          expect(filters).toEqual([
            {
              source: 'involve',
              provider_account: 'default',
              provider_conversion_id: String(id),
            },
            { _id: first?._id, lifecycle_transition_version: 1 },
          ]);
          expect(await stored(id)).toMatchObject({
            conversion_status: 'approved',
            payout: 55,
          });
          expect(racedLogs(warn)).toEqual([]);
        },
      );
    });
  },
);
