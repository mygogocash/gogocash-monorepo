import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import mongoose, { type Connection, Types } from 'mongoose';

import { Offer } from 'src/offer/entities/offer.entity';
import { OfferSchema } from 'src/offer/schemas/offer.schema';
import { MongoReferralProgrammeAdapter } from 'src/point/referral-programme.mongo.adapter';
import { ReferralProgrammeService } from 'src/point/referral-programme.service';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  ReferralPayout,
  ReferralPayoutSchema,
} from 'src/point/schemas/referral-payout.schema';
import {
  ReferralProgramme,
  ReferralProgrammeSchema,
} from 'src/point/schemas/referral-programme.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import { SYNTHETIC_PAYOUT_OFFER_NAMES } from 'src/withdraw/synthetic-payout-conversion';

import {
  legacyPurchasePointKey,
  legacySpecialPointKey,
} from './legacy-reward-identity';
import {
  legacyQuestPayoutConfigChecksum,
  legacyRewardManifestHash,
  legacyRewardManifestKey,
} from './legacy-reward-manifest';
import { MongoTasksAdapter } from './tasks.mongo.adapter';
import { TasksService } from './tasks.service';

jest.mock('src/utils/helper', () => {
  const actual =
    jest.requireActual<typeof import('src/utils/helper')>('src/utils/helper');
  return {
    ...actual,
    rateCurrencyUSD: jest.fn().mockResolvedValue({ THB: 35 }),
  };
});

/**
 * The driver commands the purchase points, the pending pull and the special
 * points send (#6401 Part 10b), and what each run hands its collaborators:
 * the ledger, the partner pull, the conversion lifecycle, the member
 * notices, analytics and the logs. The recording was taken on the code
 * before the move, and the same steps run on the code behind the port.
 * Every command is kept whole, in the key order the driver sent it: `$db`,
 * `lsid`, `$clusterTime` and `txnNumber` are the only fields dropped.
 *
 * Each value is compared as JSON text, so a changed key order fails too.
 * Dates are written as `{ "$date": ... }`, an ObjectId as `{ "$oid": ... }`
 * and a pattern as `{ "$regex": ..., "$flags": ... }`. An error is written as
 * its name and code only: a server's message names the database, which
 * changes on every run. Only `Date` is faked, so every stamp is the same on
 * every run. The window of the purchase scan (30 days back from 15 Dec) holds
 * no change of daylight saving time in Los Angeles, so its bounds are the
 * same in every time zone.
 *
 * Rows are written through a second connection that is not monitored, so a
 * step's list holds only what the code under test sent. The referral
 * programme's settings are read on that second connection too. A store that
 * fails is a view over the collection: a failing view fails every read, and
 * a plain view takes reads and refuses every write (the test replica set has
 * no fail points).
 *
 * `RECORD_TASKS_PART10B_COMMANDS=<file>` writes the recording to that file
 * instead of comparing it, for a recording on another tree.
 */
const COMMANDS_FILE = path.join(__dirname, 'tasks-part10b.commands.json');
const RECORD_TO = process.env.RECORD_TASKS_PART10B_COMMANDS;
const EXPECTED: Record<string, unknown[]> = RECORD_TO
  ? {}
  : (JSON.parse(readFileSync(COMMANDS_FILE, 'utf8')) as Record<
      string,
      unknown[]
    >);
const captured: Record<string, unknown[]> = {};

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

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
const LOG_LEVELS = ['log', 'error', 'warn', 'debug', 'verbose', 'fatal'];
const CONSOLE_LEVELS = ['log', 'error', 'warn', 'info', 'debug'] as const;

const FAILING_ROWS = 'tasks_part10b_failing_rows';
const FAILING_CONVERSIONS = 'tasks_part10b_failing_conversions';
const FAILING_OFFERS = 'tasks_part10b_failing_offers';
const FAILING_QUESTS = 'tasks_part10b_failing_quests';
const READ_ONLY_CONVERSIONS = 'tasks_part10b_read_only_conversions';
const MANIFEST_BACKING = 'tasks_part10b_manifest_rows';
const QUEST_BACKING = 'tasks_part10b_quest_rows';

const NOW = new Date('2026-12-15T05:00:00.000Z');
const WINDOW_START = new Date('2026-11-15T05:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

const oid = (block: number, n: number) =>
  new Types.ObjectId(
    `65610b${String(block).padStart(2, '0')}${String(n).padStart(16, '0')}`,
  );

const INVITER = oid(1, 1);
const OPEN = oid(1, 2);
const FROZEN = oid(1, 3);
const CLOSED = oid(1, 4);
const NOBODY = oid(1, 5);
const OPEN_TOO = oid(1, 6);
const SPECIAL_A = oid(1, 7);
const SPECIAL_B = oid(1, 8);
const SPECIAL_OUT = oid(1, 9);

type Row = Record<string, unknown>;

/** A value as JSON text: dates, ids and patterns keep their kind. */
function wireText(value: unknown): string {
  return JSON.stringify(value, function (this: unknown, key, item: unknown) {
    const raw = (this as Record<string, unknown>)[key];
    if (raw instanceof Date) return { $date: raw.toISOString() };
    if (raw instanceof Map) return Object.fromEntries(raw);
    if (raw instanceof RegExp) return { $regex: raw.source, $flags: raw.flags };
    if ((raw as { _bsontype?: string } | null)?._bsontype === 'ObjectId') {
      return { $oid: String(raw) };
    }
    if (raw instanceof Error) {
      return {
        error: raw.name,
        code: (raw as { code?: unknown }).code ?? null,
      };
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

/** How a run ended: what it resolved to, or the error's name and code. */
async function outcomeOf(run: () => Promise<unknown>): Promise<string> {
  try {
    const value = await run();
    return wireText({ resolved: value ?? null });
  } catch (error) {
    const known = error as {
      name?: string;
      code?: unknown;
      message?: string;
    };
    const fromServer = known.name === 'MongoServerError';
    return wireText({
      rejected: {
        name: known.name,
        code: known.code ?? null,
        ...(fromServer ? {} : { message: known.message }),
      },
    });
  }
}

/** A purchase ready for its points, with the payout key the writer expects. */
function purchase(
  id: Types.ObjectId,
  member: Types.ObjectId | null,
  conversionId: number,
  over: Row = {},
  omit: string[] = [],
): Row {
  const base: Row = {
    _id: id,
    conversion_id: conversionId,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: `prov-${conversionId}`,
    offer_id: 101,
    merchant_id: 501,
    offer_name: 'Shop Alpha',
    ...(member
      ? { user_id: member, aff_sub1: `user_id:${member.toHexString()}` }
      : {}),
    conversion_status: 'approved',
    currency: 'THB',
    sale_amount: 250,
    payout: 20,
    datetime_conversion: new Date(NOW.getTime() - 10 * DAY),
    createdAt: new Date(NOW.getTime() - 10 * DAY),
    legacy_point_reconciliation_status: 'ready',
    legacy_point_reconciliation_version: 1,
    ...over,
  };
  for (const key of omit) delete base[key];
  return { ...base, legacy_point_payout_key: legacyPurchasePointKey(base) };
}

function closedQuest(id: Types.ObjectId, over: Row = {}): Row {
  const config: Row = {
    _id: id,
    campaign_revision: 1,
    config_revision: 1,
    reward_model: 'legacy_v1',
    timezone: 'Asia/Bangkok',
    audience: { kind: 'all', tier_ids: [] },
    reward_caps: { max_awards_per_user: null, max_referrals_per_user: null },
    tasks: [],
    start_date: new Date('2026-11-01T00:00:00.000Z'),
    end_date: new Date('2026-11-30T23:59:59.000Z'),
    status: 'close',
    reward_status: false,
    reward_distribution_mode: 'campaign_end',
    reward_distribution_delay_days: 0,
    reward_distribution_scheduled_at: null,
    rewards: [],
    facebook_page: '',
    facebook_post: '',
    line: '',
    legacy_payout_reconciliation_status: 'ready',
    legacy_payout_reconciliation_version: 1,
    ...over,
  };
  return {
    ...config,
    legacy_payout_config_checksum: legacyQuestPayoutConfigChecksum(
      config as never,
    ),
  };
}

function specialManifest(
  questId: Types.ObjectId,
  checksum: string,
  recipients: Array<{
    user: Types.ObjectId;
    amount: number;
    excluded?: boolean;
  }>,
): Row {
  const entries = recipients.map((recipient) => ({
    user_id: recipient.user.toHexString(),
    payout_key: legacySpecialPointKey(questId, recipient.user),
    amount: recipient.amount,
    ...(recipient.excluded
      ? { excluded: true, exclusion_reason: 'reviewed out' }
      : {}),
  }));
  return {
    manifest_key: legacyRewardManifestKey(questId, 'special-next-round'),
    quest_id: questId,
    reward_type: 'special-next-round',
    reconciliation_version: 1,
    status: 'ready',
    recipients: entries.map((entry) => ({
      ...entry,
      user_id: new Types.ObjectId(entry.user_id),
    })),
    quest_config_checksum: checksum,
    manifest_hash: legacyRewardManifestHash(
      questId,
      'special-next-round',
      1,
      entries,
      undefined,
      checksum,
    ),
  };
}

describeLocalMongo(
  'the purchase points, the pending pull and the special points send the commands they sent before the move (#6401 Part 10b)',
  () => {
    jest.setTimeout(60_000);
    let connection: Connection;
    let seed: Connection;
    let database: string;
    const seen: string[] = [];
    const calls: string[] = [];
    const logs: string[] = [];
    const spies: jest.SpyInstance[] = [];

    beforeAll(async () => {
      database = `tasks_part10b_commands_${process.pid}_${Date.now()}`;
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
      for (const view of [
        FAILING_CONVERSIONS,
        FAILING_OFFERS,
        FAILING_QUESTS,
      ]) {
        await createFailingView(seed, FAILING_ROWS, view);
      }
      await seed.db!.createCollection(READ_ONLY_CONVERSIONS, {
        viewOn: 'conversions',
        pipeline: [],
      });
      connection.getClient().on('commandStarted', (event) => {
        const command = event.command as Record<string, unknown>;
        if (
          SEEN_COMMANDS.has(event.commandName) &&
          typeof command[event.commandName] === 'string'
        ) {
          seen.push(commandText(command));
        }
      });
      for (const level of LOG_LEVELS) {
        for (const target of [Logger.prototype, Logger] as unknown as Array<
          Record<string, (...args: unknown[]) => unknown>
        >) {
          const spy = jest
            .spyOn(target as never, level as never)
            .mockImplementation(((...args: unknown[]) => {
              logs.push(wireText([`Logger.${level}`, ...args]));
            }) as never);
          spies.push(spy);
        }
      }
      for (const level of CONSOLE_LEVELS) {
        spies.push(
          jest.spyOn(console, level).mockImplementation((...args) => {
            logs.push(wireText([`console.${level}`, ...args]));
          }),
        );
      }
      freezeDate(NOW);
    });

    afterAll(async () => {
      jest.useRealTimers();
      for (const spy of spies) spy.mockRestore();
      if (RECORD_TO) {
        writeFileSync(RECORD_TO, `${JSON.stringify(captured, null, 2)}\n`);
      }
      await seed?.dropDatabase().catch(() => undefined);
      await seed?.close();
      await connection?.close();
    });

    beforeEach(async () => {
      for (const name of [
        'conversions',
        'offers',
        'users',
        'feerates',
        'referralpayouts',
        'referralprogrammes',
        'quests',
        'legacyrewardmanifests',
        MANIFEST_BACKING,
        QUEST_BACKING,
      ]) {
        await seed
          .collection(name)
          .deleteMany({})
          .catch(() => undefined);
      }
      seen.length = 0;
      calls.length = 0;
      logs.length = 0;
      delete process.env.INVOLVE_RECONCILIATION_ENABLED;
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

    /** A step's commands, outcome, collaborator calls and log lines. */
    const record = (name: string, outcome: string): void => {
      take(name, seen.splice(0));
      take(`${name}.outcome`, [outcome]);
      take(`${name}.calls`, calls.splice(0));
      take(`${name}.logs`, logs.splice(0));
    };

    /** The service over the monitored connection: the one place the move edits. */
    function build(
      options: {
        programme?: boolean;
        failing?: 'conversions' | 'offers' | 'quests';
        /** Conversions read through a plain view: reads pass, writes are refused. */
        readOnlyConversions?: boolean;
        onCredit?: () => Promise<void>;
      } = {},
    ) {
      const model = <T>(
        name: string,
        schema: mongoose.Schema<T>,
        viewName?: string,
      ) =>
        viewName
          ? connection.model(`${name}_${viewName}`, schema, viewName)
          : connection.model(name, schema);
      const conversionModel = model(
        Conversion.name,
        ConversionSchema,
        options.failing === 'conversions'
          ? FAILING_CONVERSIONS
          : options.readOnlyConversions
            ? READ_ONLY_CONVERSIONS
            : undefined,
      );
      const offerModel = model(
        Offer.name,
        OfferSchema,
        options.failing === 'offers' ? FAILING_OFFERS : undefined,
      );
      const questModel = model(
        Quest.name,
        QuestSchema,
        options.failing === 'quests' ? FAILING_QUESTS : undefined,
      );
      const userModel = model(User.name, UserSchema);
      const feeRateModel = model(FeeRate.name, FeeRateSchema);
      const referralPayoutModel = model(
        ReferralPayout.name,
        ReferralPayoutSchema,
      );
      const transitionModel = model(
        QuestConversionTransition.name,
        QuestConversionTransitionSchema,
      );
      const log =
        (who: string) =>
        async (...args: unknown[]): Promise<unknown> => {
          calls.push(wireText([who, ...args]));
          return undefined;
        };
      const pointService = {
        hasOtherPurchaseCredit: async (...args: unknown[]) => {
          calls.push(
            wireText(['PointService.hasOtherPurchaseCredit', ...args]),
          );
          return false;
        },
        addPointsToUser: async (...args: unknown[]) => {
          calls.push(wireText(['PointService.addPointsToUser', ...args]));
          if (options.onCredit) await options.onCredit();
          return {};
        },
      };
      const involveService = {
        getConversionAll: async (
          paging: { page: number; limit: number },
          filter: Row,
        ) => {
          calls.push(
            wireText(['InvolveService.getConversionAll', paging, filter]),
          );
          return paging.page === 1
            ? {
                data: {
                  data: [
                    { conversion_id: 9301, conversion_status: 'approved' },
                  ],
                  nextPage: true,
                },
              }
            : {
                data: {
                  data: [
                    { conversion_id: 9302, conversion_status: 'rejected' },
                  ],
                  nextPage: false,
                },
              };
        },
      };
      const conversionIngestService = {
        upsertFromAuthoritativePull: async (...args: unknown[]) => {
          calls.push(
            wireText([
              'ConversionIngestService.upsertFromAuthoritativePull',
              ...args,
            ]),
          );
          return { status: 'saved' };
        },
      };
      const notifications = {
        dispatch: async (...args: unknown[]) => {
          await log('NotificationService.dispatch')(...args);
          return { status: 'sent' };
        },
      };
      const analytics = { capture: log('AnalyticsService.capture') };
      // The settings are read on the unmonitored connection.
      const programme = options.programme
        ? new ReferralProgrammeService(
            new MongoReferralProgrammeAdapter(
              seed.model(FeeRate.name, FeeRateSchema) as never,
              seed.model(
                ReferralProgramme.name,
                ReferralProgrammeSchema,
              ) as never,
            ),
          )
        : undefined;
      return new TasksService(
        involveService as never,
        conversionIngestService as never,
        pointService as never,
        notifications as never,
        analytics as never,
        new MongoTasksAdapter(
          conversionModel as never,
          transitionModel as never,
          offerModel as never,
          questModel as never,
          userModel as never,
          feeRateModel as never,
          referralPayoutModel as never,
        ),
        { durableJournalRequired: async () => true } as never,
        programme,
      );
    }

    async function seedMembersAndFees(): Promise<void> {
      await seed.collection('feerates').insertOne({
        _id: oid(2, 1),
        system: 30,
        max_cap: 500,
        referral_bonus_percent: 15,
      } as never);
      await seed.collection('referralprogrammes').insertOne({
        _id: oid(2, 2),
        inviter_reward_percent: 12,
        inviter_max_cap: 1,
      } as never);
      await seed.collection('offers').insertMany([
        // Another shop, not in the batch: its cap is not read.
        {
          _id: oid(3, 1),
          offer_id: 999,
          source: 'involve',
          offer_name: 'Shop Omega',
          max_cap: 5,
        },
        {
          _id: oid(3, 2),
          offer_id: 101,
          merchant_id: 501,
          source: 'involve',
          offer_name: 'Shop Alpha',
          status: 'approved',
          max_cap: 500,
        },
      ] as never);
      await seed.collection('users').insertMany([
        {
          _id: INVITER,
          id_firebase: 'fb-inviter',
          username: 'inviter',
          email: 'inviter@gogocash.test',
          country: 'TH',
          market: 'TH',
        },
        {
          _id: OPEN,
          id_firebase: 'fb-open',
          username: 'openmember',
          email: 'open@gogocash.test',
          country: 'TH',
          market: 'TH',
          wallet_frozen: false,
          disabled: false,
          referred_by: INVITER.toHexString(),
          referral_bonus_eligible: true,
        },
        {
          _id: FROZEN,
          id_firebase: 'fb-frozen',
          username: 'frozenmember',
          country: 'TH',
          market: 'TH',
          wallet_frozen: true,
          disabled: false,
        },
        {
          _id: CLOSED,
          id_firebase: 'fb-closed',
          username: 'closedmember',
          country: 'TH',
          market: 'TH',
          disabled: true,
          anonymized_at: new Date('2026-10-01T00:00:00.000Z'),
        },
        {
          _id: OPEN_TOO,
          id_firebase: 'fb-open-too',
          username: 'opentoo',
          country: 'TH',
          market: 'TH',
          wallet_frozen: false,
          disabled: false,
        },
      ] as never);
    }

    describe('awardApprovedConversionPoints', () => {
      it("sends today's commands when no purchase is ready for its points", async () => {
        await seedMembersAndFees();
        await seed.collection('conversions').insertMany([
          purchase(oid(4, 1), OPEN, 8001, { conversion_status: 'rejected' }),
          purchase(oid(4, 2), OPEN, 8002, { add_point: true }),
          purchase(oid(4, 3), OPEN, 8003, { payout: 0 }),
          purchase(oid(4, 4), OPEN, 8004, {
            datetime_conversion: new Date(WINDOW_START.getTime() - DAY),
          }),
          purchase(oid(4, 5), OPEN, 8005, { datetime_conversion: NOW }),
        ] as never);
        const service = build({ programme: true });

        record(
          'pointsQuiet',
          await outcomeOf(() => service.awardApprovedConversionPoints()),
        );
      });

      it("sends today's commands for a scan over every kind of purchase", async () => {
        await seedMembersAndFees();
        await seed.collection('conversions').insertMany([
          // Not for the scan, stored first.
          purchase(oid(5, 1), OPEN, 8101, { conversion_status: 'pending' }),
          purchase(oid(5, 2), OPEN, 8102, {
            legacy_point_reconciliation_status: 'completed',
          }),
          purchase(oid(5, 3), OPEN, 8103, {
            offer_name: SYNTHETIC_PAYOUT_OFFER_NAMES[1],
          }),
          purchase(oid(5, 4), null, 8104, { aff_sub1: 'campaign:summer' }),
          // A partner purchase by a referred member, on its window's first
          // instant: frozen at 250, paid, and the inviter's bonus runs.
          purchase(oid(5, 11), OPEN, 8111, {
            datetime_conversion: WINDOW_START,
          }),
          // A frozen member: held, and the hold is logged.
          purchase(oid(5, 12), FROZEN, 8112, { legacy_point_amount: 120 }),
          // Held as closed long ago, outside the window: read, not written.
          purchase(oid(5, 13), CLOSED, 8113, {
            datetime_conversion: new Date('2026-09-01T05:00:00.000Z'),
            purchase_points_held_at: new Date('2026-09-02T05:00:00.000Z'),
            purchase_points_hold_reason: 'closed',
            legacy_point_amount: 90,
          }),
          // Only the tag names the member, and no member row exists.
          purchase(oid(5, 14), null, 8114, {
            aff_sub1: `user_id:${NOBODY.toHexString()}`,
            legacy_point_amount: 40,
          }),
          // The paid spelling, in dollars: frozen at the rate.
          purchase(oid(5, 15), OPEN_TOO, 8115, {
            conversion_status: 'paid',
            currency: 'USD',
            sale_amount: 10,
          }),
        ] as never);
        const service = build({ programme: true });

        record(
          'pointsRows',
          await outcomeOf(() => service.awardApprovedConversionPoints()),
        );
      });

      it("sends today's commands when no programme settings are wired", async () => {
        await seedMembersAndFees();
        await seed
          .collection('conversions')
          .insertMany([purchase(oid(6, 1), OPEN, 8201)] as never);
        const service = build({ programme: false });

        record(
          'pointsNoProgramme',
          await outcomeOf(() => service.awardApprovedConversionPoints()),
        );
      });

      it("sends today's commands when the offers read fails", async () => {
        await seedMembersAndFees();
        await seed
          .collection('conversions')
          .insertMany([purchase(oid(7, 1), OPEN, 8301)] as never);
        const service = build({ programme: true, failing: 'offers' });

        record(
          'pointsOffersDown',
          await outcomeOf(() => service.awardApprovedConversionPoints()),
        );
      });

      it("sends today's commands up to a purchase completion the store refuses", async () => {
        await seedMembersAndFees();
        await seed
          .collection('conversions')
          .insertMany([
            purchase(oid(11, 1), OPEN, 8401, { legacy_point_amount: 250 }),
          ] as never);
        const service = build({ programme: true, readOnlyConversions: true });

        record(
          'pointsCompletionRefused',
          await outcomeOf(() => service.awardApprovedConversionPoints()),
        );
      });

      it("sends today's commands up to a purchase read that fails", async () => {
        await seedMembersAndFees();
        const service = build({ programme: true, failing: 'conversions' });

        record(
          'pointsStoreDown',
          await outcomeOf(() => service.awardApprovedConversionPoints()),
        );
      });
    });

    describe('updateStatusConversionIsPending', () => {
      it("sends today's commands for pending rows to pull", async () => {
        await seed.collection('conversions').insertMany([
          // Not pending, not Involve, or no usable id: not read.
          {
            _id: oid(8, 1),
            conversion_id: 9305,
            source: 'involve',
            conversion_status: 'approved',
          },
          {
            _id: oid(8, 2),
            conversion_id: 9304,
            source: 'shopee',
            conversion_status: 'pending',
          },
          {
            _id: oid(8, 3),
            conversion_id: 0,
            source: 'involve',
            conversion_status: 'pending',
          },
          { _id: oid(8, 4), source: 'involve', conversion_status: 'pending' },
          // Involve, a null source and no source; one id twice.
          {
            _id: oid(8, 11),
            conversion_id: 9301,
            source: 'involve',
            conversion_status: 'pending',
          },
          {
            _id: oid(8, 12),
            conversion_id: 9302,
            source: null,
            conversion_status: 'pending',
          },
          {
            _id: oid(8, 13),
            conversion_id: 9303,
            conversion_status: 'pending',
          },
          {
            _id: oid(8, 14),
            conversion_id: 9301,
            source: 'involve',
            conversion_status: 'pending',
          },
        ] as never);
        const service = build();

        record(
          'pendingRows',
          await outcomeOf(() => service.updateStatusConversionIsPending()),
        );
      });

      it("sends today's commands when nothing is pending", async () => {
        const service = build();

        record(
          'pendingNone',
          await outcomeOf(() => service.updateStatusConversionIsPending()),
        );
      });

      it("sends today's commands up to a pending read that fails", async () => {
        const service = build({ failing: 'conversions' });

        record(
          'pendingStoreDown',
          await outcomeOf(() => service.updateStatusConversionIsPending()),
        );
      });

      it('sends no command when the partner re-read is switched off', async () => {
        process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
        const service = build();

        record(
          'pendingSwitchedOff',
          await outcomeOf(() => service.updateStatusConversionIsPending()),
        );
      });
    });

    describe('getSpacialPointNextRound', () => {
      const READY = oid(9, 1);

      /** Quests the round must not pick, stored before the one it should. */
      async function seedDecoyQuests(): Promise<void> {
        await seed.collection('quests').insertMany([
          closedQuest(oid(9, 21), { status: 'open' }),
          closedQuest(oid(9, 22), {
            legacy_payout_reconciliation_status: 'quarantined',
          }),
          closedQuest(oid(9, 23), { legacy_payout_reconciliation_version: 2 }),
          closedQuest(oid(9, 24), {
            legacy_special_point_completed_at: new Date(
              '2026-12-01T00:00:00.000Z',
            ),
          }),
          closedQuest(oid(9, 25), { quest_type: 'sponsor' }),
          closedQuest(oid(9, 26), { reward_model: 'task_v2' }),
          closedQuest(oid(9, 27), {
            reward_distribution_mode: 'after_days',
            reward_distribution_scheduled_at: new Date(NOW.getTime() + DAY),
          }),
          closedQuest(oid(9, 28), { reward_distribution_mode: 'manual' }),
        ] as never);
      }

      async function seedReadyRound(
        questOver: Row = {},
        collections = { quests: 'quests', manifests: 'legacyrewardmanifests' },
      ): Promise<Row> {
        const quest = closedQuest(READY, questOver);
        await seed.collection(collections.quests).insertOne(quest as never);
        const manifest = specialManifest(
          READY,
          String(quest.legacy_payout_config_checksum),
          [
            { user: SPECIAL_A, amount: 150 },
            { user: SPECIAL_OUT, amount: 80, excluded: true },
            { user: SPECIAL_B, amount: 60 },
          ],
        );
        await seed
          .collection(collections.manifests)
          .insertOne({ _id: oid(10, 1), ...manifest } as never);
        return manifest;
      }

      it("sends today's commands when no round is due", async () => {
        await seedDecoyQuests();
        const service = build();

        record(
          'specialNone',
          await outcomeOf(() => service.getSpacialPointNextRound()),
        );
      });

      it("sends today's commands for a round that is due", async () => {
        await seedDecoyQuests();
        await seedReadyRound();
        const service = build();

        record(
          'specialReady',
          await outcomeOf(() => service.getSpacialPointNextRound()),
        );
      });

      it("sends today's commands for a round due after its days", async () => {
        await seedReadyRound({
          reward_distribution_mode: 'after_days',
          reward_distribution_scheduled_at: NOW,
        });
        const service = build();

        record(
          'specialAfterDays',
          await outcomeOf(() => service.getSpacialPointNextRound()),
        );
      });

      it("sends today's commands for a round whose reviewed manifest has no recipients", async () => {
        const quest = closedQuest(READY);
        const checksum = String(quest.legacy_payout_config_checksum);
        const reason = 'Reviewed evidence found no recipients';
        await seed.collection('quests').insertOne(quest as never);
        await seed.collection('legacyrewardmanifests').insertOne({
          ...specialManifest(READY, checksum, []),
          no_recipient_reason: reason,
          manifest_hash: legacyRewardManifestHash(
            READY,
            'special-next-round',
            1,
            [],
            reason,
            checksum,
          ),
        } as never);
        const service = build();

        record(
          'specialNoRecipients',
          await outcomeOf(() => service.getSpacialPointNextRound()),
        );
      });

      it("sends today's commands up to a recipient whose stored id does not give its payout key", async () => {
        const quest = closedQuest(READY);
        const checksum = String(quest.legacy_payout_config_checksum);
        // The member's id is stored as upper-case text, and the key and the
        // hash were taken over that text, so the manifest checks pass. The
        // round keys the credit by the id as an ObjectId (lower case).
        const upper = SPECIAL_A.toHexString().toUpperCase();
        const entries = [
          {
            user_id: upper,
            payout_key: legacySpecialPointKey(READY, upper),
            amount: 150,
          },
        ];
        await seed.collection('quests').insertOne(quest as never);
        await seed.collection('legacyrewardmanifests').insertOne({
          ...specialManifest(READY, checksum, []),
          recipients: entries,
          manifest_hash: legacyRewardManifestHash(
            READY,
            'special-next-round',
            1,
            entries,
            undefined,
            checksum,
          ),
        } as never);
        const service = build();

        record(
          'specialIdentityMismatch',
          await outcomeOf(() => service.getSpacialPointNextRound()),
        );
      });

      it("sends today's commands up to a quest whose stored checksum is wrong", async () => {
        const quest = closedQuest(READY);
        await seed.collection('quests').insertOne({
          ...quest,
          legacy_payout_config_checksum: '0'.repeat(64),
        } as never);
        await seed
          .collection('legacyrewardmanifests')
          .insertOne(
            specialManifest(
              READY,
              String(quest.legacy_payout_config_checksum),
              [{ user: SPECIAL_A, amount: 150 }],
            ) as never,
          );
        const service = build();

        record(
          'specialChecksumMismatch',
          await outcomeOf(() => service.getSpacialPointNextRound()),
        );
      });

      it("sends today's commands when the manifest is quarantined mid-round", async () => {
        await seedReadyRound();
        let moved = false;
        const service = build({
          onCredit: async () => {
            if (moved) return;
            moved = true;
            await seed
              .collection('legacyrewardmanifests')
              .updateOne(
                { _id: oid(10, 1) },
                { $set: { status: 'quarantined' } },
              );
          },
        });

        record(
          'specialFenceLost',
          await outcomeOf(() => service.getSpacialPointNextRound()),
        );
      });

      it("sends today's commands when a second holder re-resolves the manifest mid-round", async () => {
        const manifest = await seedReadyRound();
        let moved = false;
        const service = build({
          onCredit: async () => {
            if (moved) return;
            moved = true;
            const resolved = specialManifest(
              READY,
              String(manifest.quest_config_checksum),
              [{ user: SPECIAL_B, amount: 60 }],
            );
            await seed.collection('legacyrewardmanifests').updateOne(
              { _id: oid(10, 1) },
              {
                $set: {
                  recipients: resolved.recipients,
                  manifest_hash: resolved.manifest_hash,
                },
              },
            );
          },
        });

        record(
          'specialSecondHolder',
          await outcomeOf(() => service.getSpacialPointNextRound()),
        );
      });

      it("sends today's commands up to a quest read that fails", async () => {
        const service = build({ failing: 'quests' });

        record(
          'specialStoreDown',
          await outcomeOf(() => service.getSpacialPointNextRound()),
        );
      });

      it("sends today's commands up to a manifest write the store refuses", async () => {
        await seedReadyRound(
          {},
          { quests: 'quests', manifests: MANIFEST_BACKING },
        );
        await seed
          .db!.collection('legacyrewardmanifests')
          .drop()
          .catch(() => undefined);
        await seed.db!.createCollection('legacyrewardmanifests', {
          viewOn: MANIFEST_BACKING,
          pipeline: [],
        });
        try {
          const service = build();

          record(
            'specialFenceRefused',
            await outcomeOf(() => service.getSpacialPointNextRound()),
          );
        } finally {
          await seed.db!.collection('legacyrewardmanifests').drop();
        }
      });

      it("sends today's commands up to a quest stamp the store refuses", async () => {
        await seedReadyRound(
          {},
          { quests: QUEST_BACKING, manifests: 'legacyrewardmanifests' },
        );
        await seed
          .db!.collection('quests')
          .drop()
          .catch(() => undefined);
        await seed.db!.createCollection('quests', {
          viewOn: QUEST_BACKING,
          pipeline: [],
        });
        try {
          const service = build();

          record(
            'specialStampRefused',
            await outcomeOf(() => service.getSpacialPointNextRound()),
          );
        } finally {
          await seed.db!.collection('quests').drop();
        }
      });
    });

    it('matched the captured commands', () => {
      if (RECORD_TO) return;
      const steps = [
        'pointsQuiet',
        'pointsRows',
        'pointsNoProgramme',
        'pointsOffersDown',
        'pointsCompletionRefused',
        'pointsStoreDown',
        'pendingRows',
        'pendingNone',
        'pendingStoreDown',
        'pendingSwitchedOff',
        'specialNone',
        'specialReady',
        'specialAfterDays',
        'specialNoRecipients',
        'specialIdentityMismatch',
        'specialChecksumMismatch',
        'specialFenceLost',
        'specialSecondHolder',
        'specialStoreDown',
        'specialFenceRefused',
        'specialStampRefused',
      ];
      expect(Object.keys(EXPECTED).sort()).toEqual(
        steps
          .flatMap((step) => [
            step,
            `${step}.calls`,
            `${step}.logs`,
            `${step}.outcome`,
          ])
          .sort(),
      );
    });
  },
);
