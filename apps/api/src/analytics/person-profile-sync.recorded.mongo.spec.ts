import path from 'node:path';

import { Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  mongoCommandLog,
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { createPostHogClient } from './create-posthog-client';
import { MongoPersonProfileSyncAdapter } from './person-profile-sync.mongo.adapter';
import { PersonProfileSyncService } from './person-profile-sync.service';

jest.mock('./create-posthog-client', () => ({
  createPostHogClient: jest.fn(),
}));

/**
 * #6466 Part 12: what the nightly person-profile sync sends and does, recorded
 * on main's service before its one `Conversion` aggregation moves behind the
 * data-access layer. The sync answers no route, so each step replays a
 * service call (`runSync`) and compares its answer, the aggregation it sends
 * (pipeline and `allowDiskUse`), what it hands PostHog and what it logs.
 *
 * PostHog is stubbed at its factory. The `$group` stage promises no order, so
 * the identify calls are kept sorted by member id; everything else is kept in
 * call order. Data is synthetic.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const mockCreatePostHogClient = createPostHogClient as jest.MockedFunction<
  typeof createPostHogClient
>;

/** 05:00 UTC on 30 Nov 2026; the 90-day window opens at 05:00 UTC on 1 Sep. */
const NOW = new Date('2026-11-30T05:00:00.000Z');
const SINCE = new Date('2026-09-01T05:00:00.000Z');
const DAY = 86_400_000;
const at = (ms: number) => new Date(SINCE.getTime() + ms);

const hex = (kind: number, n: number) =>
  `6466c${kind.toString(16)}${n.toString(16).padStart(18, '0')}`;
const id = (kind: number, n: number) => new Types.ObjectId(hex(kind, n));
const member = (n: number) => id(1, n);

/** Members, by what decides whether they are profiled. */
const M = {
  consented: member(1),
  legacyAlias: member(2),
  disabled: member(3),
  anonymized: member(4),
  revokedLatest: member(5),
  accountLinkOnly: member(6),
  accountLinkLatest: member(7),
  noUserRow: member(8),
  tieOnTime: member(9),
  noConsent: member(10),
  wrongPurpose: member(11),
  anonymizedNull: member(12),
} as const;

type Row = Record<string, unknown>;

/** A conversion; a field given as undefined is left out of the row. */
const conversion = (n: number, fields: Row): Row =>
  Object.fromEntries(
    Object.entries({
      _id: id(2, n),
      conversion_status: 'approved',
      payout: 10,
      ...fields,
    }).filter(([, value]) => value !== undefined),
  );

const consent = (
  n: number,
  userId: Types.ObjectId,
  createdAt: Date,
  granted: boolean,
  fields: Row = {},
  purposeCode = 'product_analytics',
): Row => ({
  _id: id(3, n),
  userId,
  method: 'BANNER',
  createdAt,
  purposes: [{ purposeCode, granted }],
  ...fields,
});

describeLocalMongo(
  'person-profile sync before its port move (#6466 Part 12)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let conversions: Model<unknown>;
    let failing: Model<unknown>;
    const conn = () => connection;

    const identifies: Row[] = [];
    const lifecycle: Row[] = [];

    /** What the service handed PostHog during one step. */
    const posthog: EffectSource = {
      begin() {
        identifies.length = 0;
        lifecycle.length = 0;
      },
      end() {
        const sorted = [...identifies].sort((a, b) =>
          String(a.distinctId) < String(b.distinctId) ? -1 : 1,
        );
        return {
          factory: mockCreatePostHogClient.mock.calls.map(([options]) => ({
            flushAt: (options as { flushAt?: unknown } | undefined)?.flushAt,
          })),
          identify: sorted,
          lifecycle: [...lifecycle],
        };
      },
    };

    /** Every Nest Logger line at log, warn and error, in call order. */
    const logs = (): EffectSource => {
      const spies: jest.SpyInstance[] = [];
      const lines: string[][] = [];
      return {
        begin() {
          lines.length = 0;
          for (const level of ['log', 'warn', 'error'] as const) {
            spies.push(
              jest
                .spyOn(Logger.prototype, level)
                .mockImplementation((...parts: unknown[]) => {
                  lines.push([level, ...parts.map((part) => String(part))]);
                }),
            );
          }
        },
        end() {
          for (const spy of spies.splice(0)) spy.mockRestore();
          return lines.splice(0);
        },
      };
    };

    /** The aggregation as sent, with the option the service sets on it. */
    const commands = mongoCommandLog(
      conn,
      ['conversions', 'conversions_failing', 'points', 'users', 'pdpa-consent'],
      (name, command) =>
        summarizeMongoCommand(name, command).map((row) =>
          name === 'aggregate'
            ? {
                ...(row as Row),
                allowDiskUse: command.allowDiskUse ?? null,
              }
            : row,
        ),
    );

    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/person-profile-sync'),
      { effects: { commands, posthog, logs: logs() } },
    );

    const clientStub = () => ({
      identify: jest.fn((message: Row) => {
        identifies.push(JSON.parse(JSON.stringify(message)) as Row);
      }),
      flush: jest.fn(async () => {
        lifecycle.push({ call: 'flush' });
      }),
      shutdown: jest.fn(async (ms: number) => {
        lifecycle.push({ call: 'shutdown', ms });
      }),
    });

    const service = (
      model: Model<unknown>,
      erased?: { has(distinctId: string): Promise<boolean> },
    ) =>
      // The same model, behind the port since #6466 Part 12.
      new PersonProfileSyncService(
        new MongoPersonProfileSyncAdapter(model as never),
        erased as never,
      );

    beforeAll(async () => {
      const database = `recorded_person_profile_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      conversions = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as never;
      await conversions.createCollection();
      await conversions.createIndexes();
      for (const name of ['points', 'users', 'pdpa-consent']) {
        await connection.createCollection(name);
      }
      await createFailingView(
        connection,
        conversions.collection.name,
        'conversions_failing',
      );
      failing = connection.model(
        `${Conversion.name}Failing`,
        ConversionSchema,
        'conversions_failing',
      ) as never;
    });

    beforeEach(async () => {
      mockCreatePostHogClient.mockReset();
      mockCreatePostHogClient.mockImplementation(() => clientStub() as never);
      for (const name of ['conversions', 'points', 'users', 'pdpa-consent']) {
        await connection.collection(name).deleteMany({});
      }
      await connection.collection('conversions').insertMany([
        // The consented member: two approved rows in the window, one with no
        // payout, a legacy `paid` row, a row exactly at the window's start,
        // and decoys left out by status, time and member kind.
        conversion(1, {
          user_id: M.consented,
          datetime_conversion: at(10 * DAY),
          payout: 120.5,
        }),
        conversion(2, {
          user_id: M.consented,
          datetime_conversion: at(80 * DAY),
          payout: undefined,
        }),
        conversion(3, {
          user_id: M.consented,
          datetime_conversion: at(20 * DAY),
          conversion_status: 'paid',
          payout: 30,
        }),
        conversion(4, {
          user_id: M.consented,
          datetime_conversion: SINCE,
          payout: 1,
        }),
        conversion(5, {
          user_id: M.consented,
          datetime_conversion: at(30 * DAY),
          conversion_status: 'pending',
          payout: 999,
        }),
        conversion(6, {
          user_id: M.consented,
          datetime_conversion: at(-1),
          payout: 999,
        }),
        conversion(7, {
          user_id: M.consented,
          datetime_conversion: at(40 * DAY),
          conversion_status: 'Approved',
          payout: 999,
        }),
        conversion(8, {
          user_id: String(M.consented),
          datetime_conversion: at(40 * DAY),
          payout: 999,
        }),
        conversion(9, {
          user_id: M.consented,
          datetime_conversion: '2026-10-01T05:00:00.000Z',
          payout: 999,
        }),
        conversion(10, {
          user_id: M.legacyAlias,
          datetime_conversion: at(85 * DAY),
          payout: 600,
        }),
        conversion(11, {
          user_id: M.disabled,
          datetime_conversion: at(50 * DAY),
        }),
        conversion(12, {
          user_id: M.anonymized,
          datetime_conversion: at(50 * DAY),
        }),
        conversion(13, {
          user_id: M.revokedLatest,
          datetime_conversion: at(50 * DAY),
        }),
        conversion(14, {
          user_id: M.accountLinkOnly,
          datetime_conversion: at(50 * DAY),
        }),
        conversion(15, {
          user_id: M.accountLinkLatest,
          datetime_conversion: at(50 * DAY),
          payout: 1500,
        }),
        conversion(16, {
          user_id: M.noUserRow,
          datetime_conversion: at(60 * DAY),
          payout: 5000,
        }),
        conversion(17, {
          user_id: M.tieOnTime,
          datetime_conversion: at(61 * DAY),
        }),
        conversion(18, {
          user_id: M.noConsent,
          datetime_conversion: at(61 * DAY),
        }),
        conversion(19, {
          user_id: M.wrongPurpose,
          datetime_conversion: at(61 * DAY),
        }),
        conversion(20, {
          user_id: M.anonymizedNull,
          datetime_conversion: at(62 * DAY),
        }),
      ]);
      await connection.collection('points').insertMany([
        { _id: id(4, 1), user_id: M.consented, type: 'add', point: 300 },
        { _id: id(4, 2), user_id: M.consented, type: 'add', point: 200 },
        { _id: id(4, 3), user_id: M.consented, type: 'deduct', point: 50 },
        {
          _id: id(4, 4),
          user_id: String(M.consented),
          type: 'add',
          point: 7000,
        },
        { _id: id(4, 5), user_id: M.legacyAlias, type: 'deduct', point: 10 },
        { _id: id(4, 6), user_id: M.noUserRow, type: 'add', point: 25 },
      ]);
      await connection.collection('users').insertMany([
        {
          _id: M.consented,
          country: 'TH',
          locale: 'th',
          full_name: 'Synthetic Member One',
        },
        { _id: M.legacyAlias, country: 'VN', locale: 'en' },
        { _id: M.disabled, country: 'TH', locale: 'th', disabled: true },
        {
          _id: M.anonymized,
          country: 'TH',
          anonymized_at: at(70 * DAY),
        },
        { _id: M.revokedLatest, country: 'TH', locale: 'de' },
        { _id: M.accountLinkOnly, country: 'TH' },
        { _id: M.accountLinkLatest, country: 'MY', disabled: false },
        { _id: M.tieOnTime, country: 'TH' },
        { _id: M.noConsent, country: 'TH' },
        { _id: M.wrongPurpose, country: 'TH' },
        { _id: M.anonymizedNull, country: 'TH', anonymized_at: null },
      ]);
      await connection.collection('pdpa-consent').insertMany([
        consent(1, M.consented, at(1 * DAY), true),
        consent(2, M.legacyAlias, at(1 * DAY), true, {}, 'ANALYTICS_TRACKING'),
        consent(3, M.disabled, at(1 * DAY), true),
        consent(4, M.anonymized, at(1 * DAY), true),
        consent(5, M.revokedLatest, at(1 * DAY), true),
        consent(6, M.revokedLatest, at(2 * DAY), false),
        consent(7, M.accountLinkOnly, at(1 * DAY), true, {
          method: 'ACCOUNT_LINK',
        }),
        consent(8, M.accountLinkLatest, at(1 * DAY), true),
        consent(9, M.accountLinkLatest, at(2 * DAY), false, {
          method: 'ACCOUNT_LINK',
        }),
        consent(10, M.noUserRow, at(1 * DAY), true),
        consent(11, M.tieOnTime, at(1 * DAY), false),
        consent(12, M.tieOnTime, at(1 * DAY), true),
        consent(
          13,
          M.wrongPurpose,
          at(1 * DAY),
          true,
          {},
          'marketing_analytics',
        ),
        consent(14, M.anonymizedNull, at(1 * DAY), true),
      ]);
    });

    afterEach(async () => {
      await commands.end();
    });

    afterAll(async () => {
      jest.restoreAllMocks();
      try {
        await connection?.dropDatabase();
      } finally {
        await connection?.close();
      }
      expect(replay.unreplayed()).toEqual([]);
    });

    it('01-identifies-each-consented-member-once', async () => {
      await replay(
        '01-identifies-each-consented-member-once',
        { now: NOW },
        () => service(conversions).runSync(NOW),
      );
    });

    it('02-skips-an-erased-member', async () => {
      const erased = {
        has: async (distinctId: string) => distinctId === String(M.consented),
      };
      await replay(
        '02-skips-an-erased-member',
        { now: NOW, erased: [String(M.consented)] },
        () => service(conversions, erased).runSync(NOW),
      );
    });

    it('03-no-posthog-client-sends-no-command', async () => {
      mockCreatePostHogClient.mockImplementation(() => null);
      await replay('03-no-posthog-client-sends-no-command', { now: NOW }, () =>
        service(conversions).runSync(NOW),
      );
    });

    it('04-store-failure-fails-the-run-and-shuts-the-client', async () => {
      await replay(
        '04-store-failure-fails-the-run-and-shuts-the-client',
        { now: NOW, store: 'down' },
        async () => {
          const error = await service(failing)
            .runSync(NOW)
            .then(
              () => null,
              (failure: unknown) => failure,
            );
          return {
            rejected: error !== null,
            kind: (error as { name?: unknown } | null)?.name ?? null,
            code: (error as { code?: unknown } | null)?.code ?? null,
          };
        },
      );
    });

    it('05-a-run-with-no-time-given-reads-the-clock', async () => {
      // Only the clock is faked: the driver keeps its real timers.
      jest.useFakeTimers({
        now: NOW,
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
      try {
        await replay(
          '05-a-run-with-no-time-given-reads-the-clock',
          { now: 'clock' },
          () => service(conversions).runSync(),
        );
      } finally {
        jest.useRealTimers();
      }
    });
  },
);
