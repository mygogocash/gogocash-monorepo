import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import mongoose, { type Connection, Types } from 'mongoose';

import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoTasksAdapter } from './tasks.mongo.adapter';
import { TasksService } from './tasks.service';

/**
 * The driver commands the paid-to-approved sweep sends (#6401 Part 10a), and
 * the payloads it hands to the conversion lifecycle. The recording was taken
 * on the code before the move, and the same steps run on the code behind the
 * port. Every command is kept whole, in the key order the driver sent it:
 * `$db`, `lsid`, `$clusterTime` and `txnNumber` are the only fields dropped.
 * The harness in `recorded-service-call.ts` keeps neither the options nor the
 * key order, so it cannot show that a selection or a filter survived the move.
 *
 * Each value is compared as the JSON text of the command, so a changed key
 * order fails too. Dates are written as `{ "$date": ... }`, an ObjectId as
 * `{ "$oid": ... }` (so an id sent as text is not read as an id sent as an
 * ObjectId) and a pattern as `{ "$regex": ..., "$flags": ... }` (JSON would
 * print it as `{}`). The lifecycle payloads are compared the same way, so a
 * field dropped from the row, or an id turned into text, fails the step. Only
 * `Date` is faked, so the update stamp Mongoose adds is the same on every run.
 *
 * The rows are written, and changed mid-sweep, through a second connection
 * that is not monitored, so a step's list holds only what the sweep sent. The
 * store-failure step points the journal read at a view whose every read fails
 * on the server (the test replica set has no fail points).
 *
 * `RECORD_TASKS_PART10_COMMANDS=<file>` writes the commands to that file
 * instead of comparing them, for a recording on another tree.
 */
const COMMANDS_FILE = path.join(__dirname, 'tasks-part10.commands.json');
const RECORD_TO = process.env.RECORD_TASKS_PART10_COMMANDS;
const EXPECTED: Record<string, unknown[]> = RECORD_TO
  ? {}
  : (JSON.parse(readFileSync(COMMANDS_FILE, 'utf8')) as Record<
      string,
      unknown[]
    >);
const captured: Record<string, unknown[]> = {};

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const FAILING_ROWS = 'tasks_part10_failing_rows';
const FAILING_TRANSITIONS = 'tasks_part10_failing_transitions';
const TOUCHED = new Set([
  'conversions',
  'quest_conversion_transitions',
  FAILING_TRANSITIONS,
]);
const SEEN_COMMANDS = new Set([
  'find',
  'aggregate',
  'count',
  'distinct',
  'insert',
  'update',
  'delete',
  'findAndModify',
]);
const DROPPED_FIELDS = new Set(['$db', 'lsid', '$clusterTime', 'txnNumber']);

const NOW = new Date('2026-11-15T05:00:00.000Z');
const BOUGHT = new Date('2026-10-20T05:00:00.000Z');

const oid = (n: number) =>
  new Types.ObjectId(`656100000000000000000${String(n).padStart(3, '0')}`);

type Row = Record<string, unknown>;

/** A value as JSON text: dates, ids and patterns keep their kind. */
function wireText(value: unknown): string {
  return JSON.stringify(value, function (this: unknown, key, item: unknown) {
    const raw = (this as Record<string, unknown>)[key];
    if (raw instanceof Date) return { $date: raw.toISOString() };
    if (raw instanceof Map) return Object.fromEntries(raw);
    // A pattern is `{}` in JSON, so a changed pattern would go unseen.
    if (raw instanceof RegExp) return { $regex: raw.source, $flags: raw.flags };
    if ((raw as { _bsontype?: string } | null)?._bsontype === 'ObjectId') {
      return { $oid: String(raw) };
    }
    return item;
  });
}

/** The command as it went out, minus the fields that change on every run. */
function commandText(command: Record<string, unknown>): string {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(command)) {
    if (DROPPED_FIELDS.has(key)) continue;
    kept[key] = value instanceof Map ? Object.fromEntries(value) : value;
  }
  return wireText(kept);
}

/** Only `Date` is faked: the driver's timers run as usual. */
function freezeDate(now: Date): void {
  jest.useFakeTimers({
    now,
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
}

describeLocalMongo(
  'the paid-to-approved sweep sends the commands it sent before the move (#6401)',
  () => {
    jest.setTimeout(60_000);
    let connection: Connection;
    let seed: Connection;
    const seen: string[] = [];

    beforeAll(async () => {
      const database = `tasks_part10_commands_${process.pid}_${Date.now()}`;
      const uri = localMongoDatabaseUri(baseMongoUri!, database);
      connection = await mongoose
        .createConnection(uri, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      seed = await mongoose.createConnection(uri).asPromise();
      await seed.collection(FAILING_ROWS).insertOne({ _id: 'seed' } as never);
      await createFailingView(seed, FAILING_ROWS, FAILING_TRANSITIONS);
      connection.getClient().on('commandStarted', (event) => {
        const command = event.command as Record<string, unknown>;
        const collection = command[event.commandName];
        if (
          SEEN_COMMANDS.has(event.commandName) &&
          typeof collection === 'string' &&
          TOUCHED.has(collection)
        ) {
          seen.push(commandText(command));
        }
      });
      freezeDate(NOW);
    });

    afterAll(async () => {
      jest.useRealTimers();
      if (RECORD_TO) {
        writeFileSync(RECORD_TO, `${JSON.stringify(captured, null, 2)}\n`);
      }
      await seed?.dropDatabase().catch(() => undefined);
      await seed?.close();
      await connection?.close();
    });

    beforeEach(async () => {
      for (const name of TOUCHED) {
        await seed
          .collection(name)
          .deleteMany({})
          .catch(() => undefined);
      }
      seen.length = 0;
    });

    /** One step's JSON texts, compared in the order they were made. */
    const take = (name: string, actual: string[]): void => {
      if (RECORD_TO) {
        captured[name] = actual.map((text) => JSON.parse(text) as unknown);
        return;
      }
      const expected = (EXPECTED[name] ?? []).map((c) => JSON.stringify(c));
      expect(actual).toEqual(expected);
    };

    /** The sweep over the monitored connection: the one place the move edits. */
    function build(options: {
      journal: boolean;
      onIngest?: () => Promise<void>;
      /** A collection whose every read fails, in place of the journal. */
      failingJournal?: boolean;
    }) {
      const conversionModel = connection.model(
        Conversion.name,
        ConversionSchema,
      );
      const transitionModel = options.failingJournal
        ? connection.model(
            `${QuestConversionTransition.name}Failing`,
            QuestConversionTransitionSchema,
            FAILING_TRANSITIONS,
          )
        : connection.model(
            QuestConversionTransition.name,
            QuestConversionTransitionSchema,
          );
      const ingested: string[] = [];
      const ingest = {
        upsertConversion: jest.fn(async (payload: Row, ingestOptions: Row) => {
          ingested.push(wireText([payload, ingestOptions]));
          if (options.onIngest) await options.onIngest();
          return { status: 'saved' };
        }),
      };
      const service = new TasksService(
        conversionModel as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        ingest as never,
        {} as never,
        {} as never,
        {} as never,
        new MongoTasksAdapter(
          conversionModel as never,
          transitionModel as never,
        ),
        { durableJournalRequired: async () => options.journal } as never,
      );
      return { service, ingested };
    }

    /** A conversion; a key set to undefined in `over` is left out, not stored as null. */
    const conversion = (n: number, over: Row = {}): Row => {
      const row: Row = {
        _id: oid(n),
        conversion_id: 9100 + n,
        source: 'involve',
        provider_account: 'th',
        provider_conversion_id: `p-${9100 + n}`,
        offer_id: 101,
        offer_name: 'Shop Alpha',
        user_id: oid(900 + n),
        aff_sub1: `user_id:${oid(900 + n).toHexString()}`,
        conversion_status: 'paid',
        currency: 'THB',
        sale_amount: 250,
        payout: 20,
        datetime_conversion: BOUGHT,
        createdAt: BOUGHT,
        updatedAt: BOUGHT,
        __v: 0,
        ...over,
      };
      for (const key of Object.keys(row)) {
        if (row[key] === undefined) delete row[key];
      }
      return row;
    };

    const transition = (n: number, over: Row): Row => ({
      transition_id: `t-${n}`,
      source: 'involve',
      provider_account: 'th',
      transition_version: 1,
      to_status: 'approved',
      quarantined: false,
      occurred_at: BOUGHT,
      ...over,
    });

    it("sends today's commands when no row needs the sweep", async () => {
      await seed
        .collection('conversions')
        .insertMany([
          conversion(1, { conversion_status: 'approved' }),
          conversion(2, { conversion_status: 'pending' }),
          conversion(3, { conversion_status: 'unapproved' }),
          conversion(4, { conversion_status: 'prepaid' }),
        ] as never);
      const { service, ingested } = build({ journal: true });

      await expect(service.changeConversionPaid()).resolves.toEqual({
        acknowledged: true,
        scanned: 0,
        matchedCount: 0,
        modifiedCount: 0,
        not_upserted: [],
        skipped_changed_underfoot: [],
      });
      take('sweepQuiet', seen.splice(0));
      take('sweepQuiet.ingest', ingested);
    });

    it("sends today's commands for a sweep over every kind of row", async () => {
      // Stored in this order, so a find with no sort returns them in it.
      await seed.collection('conversions').insertMany([
        // An Involve row the partner paid: the word is kept, then it is
        // re-ingested, and its latest transition is approved.
        conversion(11),
        // No source, padded upper case: the word is kept; no transition.
        conversion(12, {
          source: undefined,
          provider_account: 'vn',
          conversion_status: '  PAID  ',
        }),
        // AccessTrade never counts as paid; its approval was reversed.
        conversion(13, { source: 'accesstrade', conversion_status: 'Paid' }),
        // A spelling of approved: no word; its transition is quarantined.
        conversion(14, { conversion_status: 'Approved' }),
        // No identity: the word is kept and it is re-ingested, then reported.
        conversion(15, {
          conversion_id: undefined,
          provider_conversion_id: undefined,
        }),
        // Reversed by a postback while the sweep runs: skipped.
        conversion(16),
        // Padded lower case approved: no word; journaled.
        conversion(17, { conversion_status: ' approved ' }),
        // Not for the sweep.
        conversion(18, { conversion_status: 'approved' }),
        conversion(19, { conversion_status: 'pending' }),
      ] as never);
      await seed.collection('quest_conversion_transitions').insertMany([
        transition(1, { provider_conversion_id: 'p-9111' }),
        // Another account's journal for the same provider id is not read.
        transition(2, {
          provider_account: 'vn',
          provider_conversion_id: 'p-9111',
          transition_version: 2,
          to_status: 'rejected',
        }),
        transition(3, {
          source: 'accesstrade',
          provider_conversion_id: 'p-9113',
        }),
        transition(4, {
          source: 'accesstrade',
          provider_conversion_id: 'p-9113',
          transition_version: 2,
          to_status: 'rejected',
        }),
        transition(5, { provider_conversion_id: 'p-9114', quarantined: true }),
        transition(6, { provider_conversion_id: 'p-9117' }),
      ] as never);
      let flipped = false;
      const { service, ingested } = build({
        journal: true,
        onIngest: async () => {
          if (flipped) return;
          flipped = true;
          await seed
            .collection('conversions')
            .updateOne(
              { _id: oid(16) },
              { $set: { conversion_status: 'rejected' } },
            );
        },
      });

      await expect(service.changeConversionPaid()).resolves.toEqual({
        acknowledged: true,
        scanned: 7,
        matchedCount: 7,
        modifiedCount: 2,
        not_upserted: [oid(12), oid(13), oid(14), oid(15)].map(String),
        skipped_changed_underfoot: [String(oid(16))],
      });
      take('sweepRows', seen.splice(0));
      take('sweepRows.ingest', ingested);
    });

    it("sends today's commands up to a journal read that fails, and rejects with the store's own error", async () => {
      await seed
        .collection('conversions')
        .insertMany([conversion(31)] as never);
      const { service, ingested } = build({
        journal: true,
        failingJournal: true,
      });

      await expect(service.changeConversionPaid()).rejects.toMatchObject({
        name: 'MongoServerError',
      });
      take('sweepStoreDown', seen.splice(0));
      take('sweepStoreDown.ingest', ingested);
    });

    it('sends no command when the durable journal is off', async () => {
      await seed
        .collection('conversions')
        .insertMany([conversion(21)] as never);
      const { service, ingested } = build({ journal: false });

      await expect(service.changeConversionPaid()).rejects.toThrow(
        /durable journal is not active/,
      );
      take('sweepJournalOff', seen.splice(0));
      take('sweepJournalOff.ingest', ingested);
    });

    it('matched the captured commands', () => {
      if (RECORD_TO) return;
      expect(Object.keys(EXPECTED).sort()).toEqual([
        'sweepJournalOff',
        'sweepJournalOff.ingest',
        'sweepQuiet',
        'sweepQuiet.ingest',
        'sweepRows',
        'sweepRows.ingest',
        'sweepStoreDown',
        'sweepStoreDown.ingest',
      ]);
    });
  },
);
