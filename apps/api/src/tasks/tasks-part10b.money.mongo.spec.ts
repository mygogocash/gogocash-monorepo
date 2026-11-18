import mongoose, { type Connection, Types } from 'mongoose';

import { Offer } from 'src/offer/entities/offer.entity';
import { OfferSchema } from 'src/offer/schemas/offer.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  ReferralPayout,
  ReferralPayoutSchema,
} from 'src/point/schemas/referral-payout.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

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
 * The money rules of #6401 Part 10b on a real replica set, run on the code
 * before the move and on the code behind the port, with only `build` edited.
 *
 * - Two callers at once give one outcome, and nothing is paid twice. A
 *   ledger stand-in holds each caller at its first credit until both callers
 *   are there, so both have read everything they will act on (the quest and
 *   its manifest, or the purchase and its member) before either writes. Then
 *   the first caller runs to its end at T1, and the second at T2, so the two
 *   callers' writes differ (their stamps) and only the guard decides which
 *   one is kept. The ledger stand-in credits each payout key once, as the
 *   real ledger's unique key does, and counts every ask.
 * - The manifest fence refuses a second holder: a re-resolution that
 *   replaces the manifest (its recipients and its hash) while a round is
 *   paying the old one. The round's completion must not mark the new
 *   manifest paid, so the new holder's round still pays its recipients.
 *
 * Only `Date` is faked. Data is synthetic.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const T1 = new Date('2026-12-15T05:00:00.000Z');
const T2 = new Date('2026-12-15T06:00:00.000Z');
const T3 = new Date('2026-12-15T07:00:00.000Z');

const oid = (block: number, n: number) =>
  new Types.ObjectId(
    `65610c${String(block).padStart(2, '0')}${String(n).padStart(16, '0')}`,
  );

type Row = Record<string, unknown>;

/** Only `Date` is faked: the driver's timers run as usual. */
function fakeDateAt(at: Date): void {
  jest.useFakeTimers({
    now: at,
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

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * The ledger both callers share: one credit per payout key, every ask
 * counted. `caller(name)` is one caller's view of it; with `hold`, that
 * caller's first credit waits until every holding caller has reached its own
 * first credit, and then until `release(name)` lets it go on.
 */
function sharedLedger(holding: string[] = []) {
  const credited = new Map<string, number>();
  const asks: Array<{ caller: string; key: string }> = [];
  const allIn = deferred();
  const released = new Map(holding.map((name) => [name, deferred()]));
  let arrived = 0;
  return {
    credited,
    asks,
    allIn: allIn.promise,
    release: (name: string) => released.get(name)!.resolve(),
    caller: (name: string, onCredit?: () => Promise<void>) => {
      let first = true;
      return {
        hasOtherPurchaseCredit: async () => false,
        addPointsToUser: async (...args: unknown[]) => {
          if (first) {
            first = false;
            if (released.has(name)) {
              arrived += 1;
              if (arrived === released.size) allIn.resolve();
              await allIn.promise;
              await released.get(name)!.promise;
            }
            if (onCredit) await onCredit();
          }
          const key = String(args[4]);
          asks.push({ caller: name, key });
          if (!credited.has(key)) credited.set(key, Number(args[1]));
          return {};
        },
      };
    },
  };
}

describeLocalMongo(
  'the purchase points and the special points keep their money guards (#6401 Part 10b)',
  () => {
    jest.setTimeout(60_000);
    let connection: Connection;

    beforeAll(async () => {
      const database = `tasks_part10b_money_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database))
        .asPromise();
      for (const [name, schema] of [
        [Conversion.name, ConversionSchema],
        [Quest.name, QuestSchema],
        [User.name, UserSchema],
      ] as const) {
        const model = connection.model(name, schema as mongoose.Schema);
        await model.createCollection();
        await model.createIndexes();
      }
    });

    afterAll(async () => {
      jest.useRealTimers();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    beforeEach(async () => {
      for (const name of [
        'conversions',
        'quests',
        'legacyrewardmanifests',
        'users',
        'offers',
        'feerates',
        'referralpayouts',
      ]) {
        await connection
          .collection(name)
          .deleteMany({})
          .catch(() => undefined);
      }
      fakeDateAt(T1);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    /** One caller's service over the real models: the one place the move edits. */
    function build(pointService: unknown): TasksService {
      const conversionModel = connection.model(
        Conversion.name,
        ConversionSchema,
      );
      const offerModel = connection.model(Offer.name, OfferSchema);
      const questModel = connection.model(Quest.name, QuestSchema);
      const userModel = connection.model(User.name, UserSchema);
      const feeRateModel = connection.model(FeeRate.name, FeeRateSchema);
      const referralPayoutModel = connection.model(
        ReferralPayout.name,
        ReferralPayoutSchema,
      );
      const transitionModel = connection.model(
        QuestConversionTransition.name,
        QuestConversionTransitionSchema,
      );
      return new TasksService(
        {} as never,
        {} as never,
        pointService as never,
        { dispatch: async () => ({ status: 'sent' }) } as never,
        { capture: async () => undefined } as never,
        new MongoTasksAdapter(
          conversionModel as never,
          transitionModel as never,
          offerModel as never,
          questModel as never,
          userModel as never,
          feeRateModel as never,
          referralPayoutModel as never,
        ),
        {} as never,
      );
    }

    const QUEST = oid(1, 1);
    const ALICE = oid(2, 1);
    const BOB = oid(2, 2);
    const CAROL = oid(2, 3);

    function closedQuest(): Row {
      const config: Row = {
        _id: QUEST,
        campaign_revision: 1,
        config_revision: 1,
        reward_model: 'legacy_v1',
        timezone: 'Asia/Bangkok',
        audience: { kind: 'all', tier_ids: [] },
        reward_caps: {
          max_awards_per_user: null,
          max_referrals_per_user: null,
        },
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
      };
      return {
        ...config,
        legacy_payout_config_checksum: legacyQuestPayoutConfigChecksum(
          config as never,
        ),
      };
    }

    function manifestFor(
      checksum: string,
      recipients: Array<[Types.ObjectId, number]>,
    ): Row {
      const entries = recipients.map(([user, amount]) => ({
        user_id: user.toHexString(),
        payout_key: legacySpecialPointKey(QUEST, user),
        amount,
      }));
      return {
        manifest_key: legacyRewardManifestKey(QUEST, 'special-next-round'),
        quest_id: QUEST,
        reward_type: 'special-next-round',
        reconciliation_version: 1,
        status: 'ready',
        recipients: entries.map((entry) => ({
          ...entry,
          user_id: new Types.ObjectId(entry.user_id),
        })),
        quest_config_checksum: checksum,
        manifest_hash: legacyRewardManifestHash(
          QUEST,
          'special-next-round',
          1,
          entries,
          undefined,
          checksum,
        ),
      };
    }

    async function seedRound(
      recipients: Array<[Types.ObjectId, number]>,
    ): Promise<string> {
      const quest = closedQuest();
      await connection.collection('quests').insertOne(quest as never);
      await connection
        .collection('legacyrewardmanifests')
        .insertOne(
          manifestFor(
            String(quest.legacy_payout_config_checksum),
            recipients,
          ) as never,
        );
      return String(quest.legacy_payout_config_checksum);
    }

    const storedQuest = () =>
      connection.collection('quests').findOne({ _id: QUEST });
    const storedManifest = () =>
      connection.collection('legacyrewardmanifests').findOne({
        manifest_key: legacyRewardManifestKey(QUEST, 'special-next-round'),
      });

    it('two special-point rounds at once give one outcome: each recipient credited once, and the first stamp kept', async () => {
      await seedRound([
        [ALICE, 150],
        [BOB, 60],
      ]);
      const ledger = sharedLedger(['first', 'second']);
      const first = build(ledger.caller('first'));
      const second = build(ledger.caller('second'));

      const firstRun = first.getSpacialPointNextRound();
      const secondRun = second.getSpacialPointNextRound();
      // Both rounds have read the quest and its manifest.
      await ledger.allIn;
      ledger.release('first');
      await expect(firstRun).resolves.toBeUndefined();
      jest.setSystemTime(T2);
      ledger.release('second');
      await expect(secondRun).resolves.toBeUndefined();

      expect([...ledger.credited.entries()].sort()).toEqual(
        [
          [legacySpecialPointKey(QUEST, ALICE), 150],
          [legacySpecialPointKey(QUEST, BOB), 60],
        ].sort(),
      );
      expect(ledger.asks).toHaveLength(4);
      expect((await storedQuest())?.legacy_special_point_completed_at).toEqual(
        T1,
      );
      // The fence takes a round run again: the manifest is completed again,
      // at the second round's time. Nothing is paid twice for it.
      expect(await storedManifest()).toMatchObject({
        status: 'completed',
        completed_at: T2,
      });

      jest.setSystemTime(T3);
      await expect(
        build(ledger.caller('third')).getSpacialPointNextRound(),
      ).resolves.toBeUndefined();
      expect(ledger.asks).toHaveLength(4);
    });

    it('the manifest fence refuses a second holder: a round still paying the replaced manifest completes nothing, and the new holder pays its own recipients', async () => {
      const checksum = await seedRound([
        [ALICE, 150],
        [BOB, 60],
      ]);
      const replacement = manifestFor(checksum, [[CAROL, 90]]);
      const ledger = sharedLedger();
      // While the first round pays, a re-resolution replaces the manifest.
      const first = build(
        ledger.caller('first', async () => {
          await connection.collection('legacyrewardmanifests').updateOne(
            { manifest_key: replacement.manifest_key },
            {
              $set: {
                recipients: replacement.recipients,
                manifest_hash: replacement.manifest_hash,
              },
            },
          );
        }),
      );

      await expect(first.getSpacialPointNextRound()).rejects.toThrow(
        'Legacy special-point manifest completion fence was lost',
      );
      expect(
        (await storedQuest())?.legacy_special_point_completed_at,
      ).toBeUndefined();
      expect(await storedManifest()).toMatchObject({
        status: 'ready',
        manifest_hash: replacement.manifest_hash,
      });
      expect((await storedManifest())?.completed_at).toBeUndefined();

      jest.setSystemTime(T2);
      await expect(
        build(ledger.caller('second')).getSpacialPointNextRound(),
      ).resolves.toBeUndefined();

      expect(ledger.asks.filter((ask) => ask.caller === 'second')).toEqual([
        { caller: 'second', key: legacySpecialPointKey(QUEST, CAROL) },
      ]);
      expect(await storedManifest()).toMatchObject({
        status: 'completed',
        completed_at: T2,
        manifest_hash: replacement.manifest_hash,
      });
      expect((await storedQuest())?.legacy_special_point_completed_at).toEqual(
        T2,
      );
    });

    it('two purchase-point runs at once give one outcome: the purchase credited once, and the first completion kept', async () => {
      const member = oid(3, 1);
      await connection.collection('users').insertOne({
        _id: member,
        id_firebase: 'fb-money-member',
        username: 'member',
        wallet_frozen: false,
        disabled: false,
      } as never);
      const identity = {
        _id: oid(4, 1),
        conversion_id: 8501,
        source: 'involve',
        provider_account: 'th',
        provider_conversion_id: 'p-8501',
      };
      await connection.collection('conversions').insertOne({
        ...identity,
        offer_id: 101,
        offer_name: 'Shop Alpha',
        user_id: member,
        aff_sub1: `user_id:${member.toHexString()}`,
        conversion_status: 'approved',
        currency: 'THB',
        sale_amount: 250,
        payout: 20,
        datetime_conversion: new Date('2026-12-01T05:00:00.000Z'),
        legacy_point_reconciliation_status: 'ready',
        legacy_point_reconciliation_version: 1,
        legacy_point_amount: 250,
        legacy_point_payout_key: legacyPurchasePointKey(identity),
      } as never);
      const ledger = sharedLedger(['first', 'second']);
      const first = build(ledger.caller('first'));
      const second = build(ledger.caller('second'));

      const firstRun = first.awardApprovedConversionPoints();
      const secondRun = second.awardApprovedConversionPoints();
      // Both runs have read the purchase and its member.
      await ledger.allIn;
      ledger.release('first');
      await expect(firstRun).resolves.toEqual({ scanned: 1, held: 0 });
      jest.setSystemTime(T2);
      ledger.release('second');
      await expect(secondRun).resolves.toEqual({ scanned: 1, held: 0 });

      expect([...ledger.credited.entries()]).toEqual([
        [legacyPurchasePointKey(identity), 250],
      ]);
      expect(ledger.asks).toHaveLength(2);
      expect(
        await connection
          .collection('conversions')
          .findOne({ _id: identity._id }),
      ).toMatchObject({
        add_point: true,
        legacy_point_reconciliation_status: 'completed',
        legacy_point_completed_at: T1,
      });

      jest.setSystemTime(T3);
      await expect(
        build(ledger.caller('third')).awardApprovedConversionPoints(),
      ).resolves.toEqual({ scanned: 0, held: 0 });
      expect(ledger.asks).toHaveLength(2);
    });
  },
);
