import {
  HttpException,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { Model, Types } from 'mongoose';
import { buildApprovedUserConversionsFilter } from 'src/withdraw/conversion-user-id.util';
import { ReferralPayout } from './schemas/referral-payout.schema';
import { PointService } from './point.service';
import {
  MongoPointLedgerReadAdapter,
  POINT_LEDGER_READ_PORT_PROVIDER,
} from './point-ledger-read.mongo.adapter';
import { POINT_STORE_PORT_PROVIDER } from './point-store.mongo.adapter';
import { User } from 'src/user/schemas/user.schema';
import { Point } from './schemas/point.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import { Quest } from './schemas/quest.schema';
import { SocialReward } from './schemas/social-reward.schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import * as helper from 'src/utils/helper';
import { questBannerImageBytes } from './quest-banner-image.fixture';
import { QuestMediaWriteService } from './quest-media-write.service';
import {
  QUEST_CONFIG_REVISION_CONFLICT,
  QUEST_TASK_STATE_INSPECTOR,
} from './quest-task.contract';
import { legacyQuestPayoutConfigChecksum } from 'src/tasks/legacy-reward-manifest';
import { MembershipTier } from 'src/admin/membership/schemas/membership-tier.schema';
import { QuestEconomicMutationPolicy } from './quest-economic-mutation-policy.service';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { computeLeaderboardSnapshotHash } from '../tasks/legacy-reward-evidence-generator';
import { matchesMongoFilter } from 'src/test-support/matches-mongo-filter';

// #1300 — mid-campaign task edits write an admin activity record. These specs
// assert quest behaviour, not the audit sink, so the sink is a no-op double.
function adminActivityStub(): AdminActivityService {
  return {
    append: jest.fn().mockResolvedValue(undefined),
    appendRequired: jest.fn().mockResolvedValue(undefined),
  } as unknown as AdminActivityService;
}
import { QuestProvisionalScoreService } from 'src/quest-provisional-score/quest-provisional-score.service';

// convertToTHB hits a live FX HTTP endpoint; mock at the module seam so the
// suite stays Fast/Repeatable and never touches the network.
jest.mock('src/utils/helper', () => ({
  convertToTHB: jest.fn(),
}));

const convertToTHB = helper.convertToTHB as jest.Mock;

/**
 * A chainable mongoose-query stub: every chaining method returns `this`,
 * and the terminal awaited value resolves to `result`. Covers .exec(),
 * .lean(), .populate(), .select(), .sort() used across PointService.
 */
function makeQuery(result: unknown) {
  const q: Record<string, jest.Mock> = {};
  for (const m of ['exec', 'lean', 'populate', 'select', 'sort']) {
    q[m] = jest.fn(() => q);
  }
  q.exec = jest.fn().mockResolvedValue(result);
  q.lean = jest.fn().mockResolvedValue(result);
  // Make the object itself awaitable (mongoose queries are thenables).
  (q as unknown as { then: unknown }).then = (
    resolve: (v: unknown) => unknown,
  ) => Promise.resolve(result).then(resolve);
  return q;
}

/**
 * Lightweight PointService construction for tests that only exercise the
 * point ledger writers. Bypasses the Nest TestingModule (unnecessary DI
 * overhead for a single-model unit test) and stubs everything except the
 * `pointModel` query methods under test, matching how `TasksService` specs
 * in this codebase construct services directly via `new`.
 */
function buildPointService(
  pointModelOverrides: Partial<{
    findOneAndUpdate: (...args: unknown[]) => unknown;
    findOne: (...args: unknown[]) => unknown;
    find: (...args: unknown[]) => unknown;
    collection: { findOne: (...args: unknown[]) => unknown };
  }> = {},
): PointService {
  const pointModelStub = {
    findOneAndUpdate: jest.fn(),
    findOne: jest.fn(),
    collection: { findOne: jest.fn() },
    ...pointModelOverrides,
  } as unknown as Model<Point>;
  const analyticsStub = {
    capture: jest.fn().mockResolvedValue(undefined),
  } as unknown as AnalyticsService;
  return new PointService(
    {} as Model<User>,
    pointModelStub,
    {} as Model<Conversion>,
    {} as Model<Offer>,
    analyticsStub,
    {} as Model<Quest>,
    {} as Model<SocialReward>,
    {} as Model<Deeplink>,
    {} as Model<MembershipTier>,
    {} as QuestMediaWriteService,
    {} as QuestEconomicMutationPolicy,
    adminActivityStub(),
    new MongoPointLedgerReadAdapter(
      {} as never,
      pointModelStub,
      {} as never,
      {} as never,
      {} as never,
    ),
    undefined,
  );
}

function reconciledLegacySocialQuest(_id: Types.ObjectId) {
  const quest = {
    _id,
    reward_model: 'legacy_v1',
    legacy_payout_reconciliation_status: 'ready',
    legacy_payout_reconciliation_version: 1,
    facebook_page: 'https://facebook.example/gogocash',
    facebook_post: 'https://facebook.example/gogocash/posts/frozen',
    line: 'https://line.example/gogocash',
    legacy_payout_config_checksum: '',
  };
  quest.legacy_payout_config_checksum = legacyQuestPayoutConfigChecksum(quest);
  return quest;
}

describe('PointService', () => {
  let service: PointService;

  let userModel: Record<string, jest.Mock>;
  let pointModel: Record<string, jest.Mock> & jest.Mock;
  let conversionModel: Record<string, jest.Mock>;
  let offerModel: Record<string, jest.Mock>;
  let brandModel: { find: jest.Mock };
  let questModel: Record<string, jest.Mock>;
  let socialRewardModel: Record<string, jest.Mock>;
  let deeplinkModel: Record<string, jest.Mock>;
  let membershipTierModel: Record<string, jest.Mock>;
  let analytics: { capture: jest.Mock };
  let questMediaWrite: { execute: jest.Mock };
  let questTaskStateInspector: { withTaskConfigEditFence: jest.Mock };
  let questProvisionalScoreEngine: {
    refreshPointDerivedProjection: jest.Mock;
  };

  // Captures documents constructed via `new this.pointModel({...})` so we can
  // assert what gets persisted by addPointsToUser.
  let constructedPointDocs: Array<{
    data: Record<string, unknown>;
    save: jest.Mock;
  }>;

  beforeEach(async () => {
    constructedPointDocs = [];

    // pointModel must be BOTH a constructor (new this.pointModel) and a holder
    // of static query methods (findOne, aggregate, find).
    const pointModelFn = jest.fn().mockImplementation((data) => {
      const doc = {
        data,
        save: jest.fn().mockResolvedValue({ _id: 'saved-point', ...data }),
      };
      constructedPointDocs.push(doc);
      return doc;
    }) as unknown as Record<string, jest.Mock> & jest.Mock;
    pointModelFn.findOne = jest.fn();
    pointModelFn.findOneAndUpdate = jest.fn();
    pointModelFn.aggregate = jest.fn();
    pointModelFn.find = jest.fn();
    pointModel = pointModelFn;

    userModel = { findOne: jest.fn(), find: jest.fn() };
    conversionModel = {
      aggregate: jest.fn(),
      find: jest.fn(),
      // getListReferral asks which invited friends have an approved,
      // non-payout conversion, and reads the bonus currency off the most
      // recent bonus. Default to 'nobody has shopped' so the tests that do
      // not care about purchases keep their old shape.
      distinct: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockReturnValue({
        sort: jest
          .fn()
          .mockReturnValue({ lean: jest.fn().mockResolvedValue(null) }),
      }),
    };
    offerModel = {
      find: jest.fn(),
      updateMany: jest.fn(),
      bulkWrite: jest.fn(),
    };
    brandModel = { find: jest.fn().mockReturnValue(makeQuery([])) };
    questModel = {
      // Default: no covering quest → leaderboard stays on the legacy path.
      findOne: jest.fn().mockReturnValue(makeQuery(null)),
      find: jest.fn(),
      findOneAndUpdate: jest.fn(),
      findByIdAndUpdate: jest.fn(),
      updateOne: jest.fn(),
      findById: jest.fn(),
    };
    socialRewardModel = {
      findOne: jest.fn(),
      findOneAndUpdate: jest.fn(),
      countDocuments: jest.fn().mockResolvedValue(0),
      find: jest.fn(),
      create: jest.fn(),
    };
    deeplinkModel = { aggregate: jest.fn().mockResolvedValue([]) };
    membershipTierModel = { find: jest.fn().mockReturnValue(makeQuery([])) };
    analytics = { capture: jest.fn().mockResolvedValue(undefined) };
    questMediaWrite = { execute: jest.fn() };
    questTaskStateInspector = {
      withTaskConfigEditFence: jest.fn(async (_questId, operation) =>
        operation(
          {
            has_outbox: false,
            has_progress: false,
            has_award: false,
          },
          undefined as never,
        ),
      ),
    };
    questProvisionalScoreEngine = {
      refreshPointDerivedProjection: jest.fn().mockResolvedValue(1),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        PointService,
        POINT_STORE_PORT_PROVIDER,
        POINT_LEDGER_READ_PORT_PROVIDER,
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getModelToken(Point.name), useValue: pointModel },
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
        { provide: getModelToken(Offer.name), useValue: offerModel },
        { provide: getModelToken(Brand.name), useValue: brandModel },
        { provide: getModelToken(Quest.name), useValue: questModel },
        {
          provide: getModelToken(SocialReward.name),
          useValue: socialRewardModel,
        },
        { provide: getModelToken(Deeplink.name), useValue: deeplinkModel },
        {
          provide: getModelToken(MembershipTier.name),
          useValue: membershipTierModel,
        },
        { provide: AnalyticsService, useValue: analytics },
        { provide: QuestMediaWriteService, useValue: questMediaWrite },
        QuestEconomicMutationPolicy,
        { provide: AdminActivityService, useValue: adminActivityStub() },
        {
          provide: getModelToken(ReferralPayout.name),
          // Read-only in this service: it only ever groups a member's own
          // payout rows to answer 'has this friend shopped, and for how much'.
          useValue: {
            find: jest
              .fn()
              .mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
          },
        },
        {
          provide: QUEST_TASK_STATE_INSPECTOR,
          useValue: questTaskStateInspector,
        },
        {
          provide: QuestProvisionalScoreService,
          useValue: questProvisionalScoreEngine,
        },
      ],
    }).compile();

    service = moduleRef.get<PointService>(PointService);
  });

  afterEach(() => jest.clearAllMocks());

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('point scaffold mutations > given request DTOs > then they do not print payloads to stdout', () => {
    const logSpy = jest
      .spyOn(console, 'log')
      .mockImplementation(() => undefined);

    try {
      service.create({ point: 10, user_id: 'user-1' } as never);
      service.update(1, { point: 20 } as never);

      expect(logSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }
  });

  describe('addPointsToUser', () => {
    const userId = new Types.ObjectId().toHexString();

    // Idempotency on money: granting points for a (user, conversion, action)
    // tuple that was already credited must NOT create a second Point doc, or
    // users would be double-paid on a retried conversion-approval webhook. The
    // method is idempotent and returns the EXISTING grant, so callers get a
    // consistent Point whether it was just created or already present (the
    // Promise<Point> contract must not resolve to undefined on the dedup path).
    it('addPointsToUser > given a matching grant already exists > then no new point is persisted, analytics is not fired, and the existing grant is returned', async () => {
      const existing = { _id: 'existing', point: 100, conversion_id: 555 };
      pointModel.findOne.mockReturnValue(makeQuery(existing));

      const result = await service.addPointsToUser(userId, 100, 555);

      expect(constructedPointDocs).toHaveLength(0);
      expect(analytics.capture).not.toHaveBeenCalled();
      expect(result).toBe(existing);
    });

    // The happy path must persist exactly the requested point amount and the
    // conversion id, and emit the points_granted analytics event.
    it('addPointsToUser > given no existing grant > then it persists the points and captures analytics', async () => {
      pointModel.findOne.mockReturnValue(makeQuery(null));

      const result = await service.addPointsToUser(userId, 250, 777);

      expect(constructedPointDocs).toHaveLength(1);
      expect(constructedPointDocs[0].data).toMatchObject({
        point: 250,
        conversion_id: 777,
        type: 'add',
        action: 'purchase',
      });
      expect(constructedPointDocs[0].save).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ point: 250, conversion_id: 777 });

      expect(analytics.capture).toHaveBeenCalledTimes(1);
      const [event, , props] = analytics.capture.mock.calls[0];
      expect(event).toBe('points_granted');
      expect(props).toMatchObject({
        points: 250,
        reason: 'purchase',
        source: 'conversion_approval',
      });
      expect(props).not.toHaveProperty('conversion_id');
    });

    // The dedup lookup and the stored doc must default the action to 'purchase'
    // when no action is supplied — otherwise the idempotency key drifts.
    it("addPointsToUser > given no action argument > then it defaults action to 'purchase' in both the dedup query and the stored doc", async () => {
      pointModel.findOne.mockReturnValue(makeQuery(null));

      await service.addPointsToUser(userId, 50, 1);

      expect(pointModel.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'purchase', type: 'add' }),
      );
      expect(constructedPointDocs[0].data).toMatchObject({
        action: 'purchase',
      });
    });

    it('addPointsToUser > given an explicit action > then the dedup query uses that action', async () => {
      pointModel.findOne.mockReturnValue(makeQuery(null));

      await service.addPointsToUser(userId, 50, 2, 'referral');

      expect(pointModel.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'referral' }),
      );
      expect(constructedPointDocs[0].data).toMatchObject({
        action: 'referral',
      });
      expect(analytics.capture).toHaveBeenCalledWith(
        'points_granted',
        expect.objectContaining({ userId, distinctId: userId }),
        expect.objectContaining({
          points: 50,
          reason: 'referral',
          source: 'conversion_approval',
        }),
      );
      expect(
        questProvisionalScoreEngine.refreshPointDerivedProjection,
      ).toHaveBeenCalledWith('saved-point');
    });

    it('addPointsToUser > a projection refresh failure never rolls back the durable Point row', async () => {
      pointModel.findOne.mockReturnValue(makeQuery(null));
      questProvisionalScoreEngine.refreshPointDerivedProjection.mockRejectedValue(
        new Error('projection unavailable'),
      );

      await expect(
        service.addPointsToUser(userId, 50, 3, 'referral'),
      ).resolves.toMatchObject({ _id: 'saved-point', point: 50 });
      expect(constructedPointDocs[0].save).toHaveBeenCalledTimes(1);
    });

    it('addPointsToUser > given an idempotency key on a fresh insert > then it emits points_granted with the real action', async () => {
      const durable = {
        _id: 'task-point',
        idempotency_key: 'quest:q1:task:t1:user:u1:epoch:0',
        point: 75,
        user_id: new Types.ObjectId(userId),
        conversion_id: 991,
        type: 'add',
        action: 'quest_task_v2',
      };
      pointModel.findOneAndUpdate.mockReturnValue(
        makeQuery({
          value: durable,
          ok: 1,
          lastErrorObject: {
            n: 1,
            updatedExisting: false,
            upserted: durable._id,
          },
          upsertedId: durable._id,
        }),
      );

      await expect(
        service.addPointsToUser(
          userId,
          75,
          991,
          'quest_task_v2',
          durable.idempotency_key,
        ),
      ).resolves.toBe(durable);

      expect(pointModel.findOneAndUpdate).toHaveBeenCalledWith(
        { idempotency_key: durable.idempotency_key },
        {
          $setOnInsert: {
            user_id: new Types.ObjectId(userId),
            point: 75,
            conversion_id: 991,
            type: 'add',
            action: 'quest_task_v2',
            idempotency_key: durable.idempotency_key,
          },
        },
        {
          upsert: true,
          returnDocument: 'after',
          setDefaultsOnInsert: true,
          includeResultMetadata: true,
        },
      );
      expect(constructedPointDocs).toHaveLength(0);
      expect(analytics.capture).toHaveBeenCalledTimes(1);
      expect(analytics.capture).toHaveBeenCalledWith(
        'points_granted',
        expect.objectContaining({
          userId,
          distinctId: userId,
          platform: 'api',
        }),
        expect.objectContaining({
          points: 75,
          reason: 'quest_task_v2',
          source: 'conversion_approval',
        }),
      );
    });

    it('addPointsToUser > given an idempotency key replay > then it returns the durable grant without emitting points_granted', async () => {
      const durable = {
        _id: 'task-point',
        idempotency_key: 'quest:q1:task:t1:user:u1:epoch:0',
        point: 75,
        user_id: new Types.ObjectId(userId),
        conversion_id: 991,
        type: 'add',
        action: 'quest_task_v2',
      };
      pointModel.findOneAndUpdate.mockReturnValue(
        makeQuery({
          value: durable,
          ok: 1,
          lastErrorObject: { n: 1, updatedExisting: true },
        }),
      );

      await expect(
        service.addPointsToUser(
          userId,
          75,
          991,
          'quest_task_v2',
          durable.idempotency_key,
        ),
      ).resolves.toBe(durable);

      expect(analytics.capture).not.toHaveBeenCalled();
    });

    it('addPointsToUser > given a blank idempotency key > then it rejects before writing', async () => {
      pointModel.findOne.mockReturnValue(makeQuery(null));
      await expect(
        service.addPointsToUser(userId, 75, 991, 'quest_task_v2', '   '),
      ).rejects.toMatchObject({ status: 400 });
      expect(pointModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('addPointsToUser > given an upsert loses a unique-key race > then it returns the winning durable grant', async () => {
      const key = 'quest:q1:task:t1:user:u1:epoch:0';
      const winner = {
        _id: 'winner',
        idempotency_key: key,
        point: 75,
        user_id: new Types.ObjectId(userId),
        conversion_id: 991,
        type: 'add',
        action: 'quest_task_v2',
      };
      pointModel.findOneAndUpdate.mockReturnValue({
        exec: jest.fn().mockRejectedValue({ code: 11000 }),
      });
      pointModel.findOne.mockReturnValue(makeQuery(winner));

      await expect(
        service.addPointsToUser(userId, 75, 991, 'quest_task_v2', key),
      ).resolves.toBe(winner);
      expect(pointModel.findOne).toHaveBeenCalledWith({ idempotency_key: key });
      expect(constructedPointDocs).toHaveLength(0);
    });

    it.each([
      ['user', { user_id: new Types.ObjectId() }],
      ['point amount', { point: 76 }],
      ['conversion', { conversion_id: 992 }],
      ['action', { action: 'referral' }],
    ])(
      'addPointsToUser > given the same idempotency key with a different %s effect > then it fails closed',
      async (_label, conflictingFields) => {
        const key = 'quest:q1:task:t1:user:u1:epoch:0';
        const existing = {
          _id: 'existing-keyed-point',
          idempotency_key: key,
          point: 75,
          user_id: new Types.ObjectId(userId),
          conversion_id: 991,
          type: 'add',
          action: 'quest_task_v2',
          ...conflictingFields,
        };
        pointModel.findOneAndUpdate.mockReturnValue(
          makeQuery({
            value: existing,
            ok: 1,
            lastErrorObject: { n: 1, updatedExisting: true },
          }),
        );

        await expect(
          service.addPointsToUser(userId, 75, 991, 'quest_task_v2', key),
        ).rejects.toMatchObject({
          status: 409,
          response: expect.objectContaining({
            code: 'POINT_IDEMPOTENCY_KEY_CONFLICT',
          }),
        });
        expect(analytics.capture).not.toHaveBeenCalled();
      },
    );

    it('addPointsToUser > given a unique-key race winner with different semantics > then it fails closed', async () => {
      const key = 'quest:q1:task:t1:user:u1:epoch:0';
      pointModel.findOneAndUpdate.mockReturnValue({
        exec: jest.fn().mockRejectedValue({ code: 11000 }),
      });
      pointModel.findOne.mockReturnValue(
        makeQuery({
          _id: 'wrong-winner',
          idempotency_key: key,
          point: 999,
          user_id: new Types.ObjectId(userId),
          conversion_id: 991,
          type: 'add',
          action: 'quest_task_v2',
        }),
      );

      await expect(
        service.addPointsToUser(userId, 75, 991, 'quest_task_v2', key),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'POINT_IDEMPOTENCY_KEY_CONFLICT',
        }),
      });
    });
  });

  describe('removePointsFromUser', () => {
    const USER = '68bf99fed9667685c1637607';

    it('given an idempotency key > writes a remove-type ledger row', async () => {
      const captured: Record<string, unknown>[] = [];
      const service = buildPointService({
        findOneAndUpdate: (_f: unknown, update: Record<string, unknown>) => {
          const doc = (update as { $setOnInsert: Record<string, unknown> })
            .$setOnInsert;
          captured.push(doc);
          return {
            exec: () =>
              Promise.resolve({
                value: doc,
                upsertedId: 'new-remove',
                lastErrorObject: { upserted: 'new-remove' },
              }),
          };
        },
      });
      await service.removePointsFromUser(
        USER,
        250,
        999,
        'purchase_reversal',
        'k1',
      );
      expect(captured[0].type).toBe('remove');
      expect(captured[0].point).toBe(250);
      expect(captured[0].idempotency_key).toBe('k1');
    });

    it('given a fresh insert > emits points_clawed_back with the real action', async () => {
      const durable = {
        _id: 'remove-1',
        user_id: new Types.ObjectId(USER),
        point: 250,
        conversion_id: 999,
        type: 'remove',
        action: 'purchase_reversal',
        idempotency_key: 'k1',
      };
      const analyticsStub = { capture: jest.fn().mockResolvedValue(undefined) };
      const service = new PointService(
        {} as Model<User>,
        {
          findOneAndUpdate: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue({
              value: durable,
              upsertedId: durable._id,
              lastErrorObject: { upserted: durable._id },
            }),
          }),
          findOne: jest.fn(),
        } as unknown as Model<Point>,
        {} as Model<Conversion>,
        {} as Model<Offer>,
        analyticsStub as unknown as AnalyticsService,
        {} as Model<Quest>,
        {} as Model<SocialReward>,
        {} as Model<Deeplink>,
        {} as Model<MembershipTier>,
        {} as QuestMediaWriteService,
        {} as QuestEconomicMutationPolicy,
        adminActivityStub(),
        new MongoPointLedgerReadAdapter(
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
        ),
        undefined,
      );

      await service.removePointsFromUser(
        USER,
        250,
        999,
        'purchase_reversal',
        'k1',
      );

      expect(analyticsStub.capture).toHaveBeenCalledTimes(1);
      expect(analyticsStub.capture).toHaveBeenCalledWith(
        'points_clawed_back',
        expect.objectContaining({
          userId: USER,
          distinctId: USER,
          platform: 'api',
        }),
        expect.objectContaining({
          points: 250,
          reason: 'purchase_reversal',
          source: 'conversion_reversal',
        }),
      );
    });

    it('given an idempotency key replay > returns the durable row without emitting points_clawed_back', async () => {
      const durable = {
        _id: 'remove-1',
        user_id: new Types.ObjectId(USER),
        point: 250,
        conversion_id: 999,
        type: 'remove',
        action: 'purchase_reversal',
        idempotency_key: 'k1',
      };
      const analyticsStub = { capture: jest.fn().mockResolvedValue(undefined) };
      const service = new PointService(
        {} as Model<User>,
        {
          findOneAndUpdate: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue({
              value: durable,
              lastErrorObject: { n: 1, updatedExisting: true },
            }),
          }),
          findOne: jest.fn(),
        } as unknown as Model<Point>,
        {} as Model<Conversion>,
        {} as Model<Offer>,
        analyticsStub as unknown as AnalyticsService,
        {} as Model<Quest>,
        {} as Model<SocialReward>,
        {} as Model<Deeplink>,
        {} as Model<MembershipTier>,
        {} as QuestMediaWriteService,
        {} as QuestEconomicMutationPolicy,
        undefined,
        new MongoPointLedgerReadAdapter(
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
        ),
      );

      await expect(
        service.removePointsFromUser(USER, 250, 999, 'purchase_reversal', 'k1'),
      ).resolves.toBe(durable);
      expect(analyticsStub.capture).not.toHaveBeenCalled();
    });

    it('given a repeated key > writes via $setOnInsert so an existing row is never overwritten', async () => {
      const updates: Record<string, unknown>[] = [];
      const service = buildPointService({
        findOneAndUpdate: (_f: unknown, update: Record<string, unknown>) => {
          updates.push(update);
          return {
            exec: () =>
              Promise.resolve({
                value: (update as { $setOnInsert: Record<string, unknown> })
                  .$setOnInsert,
                upsertedId: 'new-remove',
              }),
          };
        },
      });
      await service.removePointsFromUser(
        USER,
        250,
        999,
        'purchase_reversal',
        'k1',
      );
      // The dedup guarantee is the unique index plus $setOnInsert — assert the
      // write shape can only insert, never mutate a row that already exists.
      expect(updates[0]).toHaveProperty('$setOnInsert');
      expect(updates[0]).not.toHaveProperty('$set');
    });

    it('given a concurrent duplicate-key race > returns the winning row instead of throwing', async () => {
      const winner = {
        user_id: new Types.ObjectId(USER),
        point: 250,
        conversion_id: 999,
        type: 'remove',
        action: 'purchase_reversal',
        idempotency_key: 'k1',
      };
      const service = buildPointService({
        findOneAndUpdate: () => ({
          exec: () =>
            Promise.reject(Object.assign(new Error('dup'), { code: 11000 })),
        }),
        findOne: () => ({ exec: () => Promise.resolve(winner) }),
      });
      await expect(
        service.removePointsFromUser(USER, 250, 999, 'purchase_reversal', 'k1'),
      ).resolves.toMatchObject({ idempotency_key: 'k1', type: 'remove' });
    });

    it('given an empty idempotency key > rejects', async () => {
      const service = buildPointService({
        findOneAndUpdate: () => ({ exec: () => Promise.resolve({}) }),
      });
      await expect(
        service.removePointsFromUser(
          USER,
          250,
          999,
          'purchase_reversal',
          '   ',
        ),
      ).rejects.toThrow();
    });

    it('given a negative amount > rejects', async () => {
      const service = buildPointService({
        findOneAndUpdate: () => ({ exec: () => Promise.resolve({}) }),
      });
      await expect(
        service.removePointsFromUser(USER, -5, 999, 'purchase_reversal', 'k2'),
      ).rejects.toThrow();
    });
  });

  describe('addPointsUnderMemberLock (#9046 review)', () => {
    it.each([1.5, -1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53])(
      'given %p points > refuses with 400 before the store is touched',
      async (points) => {
        const touched = jest.fn(() => {
          throw new Error('the store must not be touched');
        });
        const service = buildPointService({
          findOneAndUpdate: touched,
          findOne: touched,
          find: touched,
          collection: { findOne: touched },
        });
        const refusal = await service
          .addPointsUnderMemberLock(
            '68bf99fed9667685c1637607',
            points,
            0,
            'ad_reward',
            'ssv:tx-1',
            { closed: false },
          )
          .catch((error: unknown) => error);
        expect(refusal).toBeInstanceOf(HttpException);
        expect((refusal as HttpException).getStatus()).toBe(
          HttpStatus.BAD_REQUEST,
        );
        expect((refusal as HttpException).message).toBe(
          'points must be a non-negative integer',
        );
        expect(touched).not.toHaveBeenCalled();
      },
    );
  });

  describe('hasOtherPurchaseCredit (#3100)', () => {
    const MEMBER = '507f1f77bcf86cd799439011';

    it('given the ledger holds a purchase credit this payout did not write > then it asks the native collection for both stored forms of the conversion id, skipping this payout key, and resolves true', async () => {
      const findOne = jest
        .fn()
        .mockResolvedValue({ _id: new Types.ObjectId() });
      const service = buildPointService({ collection: { findOne } });

      await expect(
        service.hasOtherPurchaseCredit(MEMBER, 123, 'key-1'),
      ).resolves.toBe(true);
      expect(findOne).toHaveBeenCalledWith(
        {
          user_id: new Types.ObjectId(MEMBER),
          type: 'add',
          action: { $in: ['purchase', 'purchase_balance_only'] },
          conversion_id: { $in: [123, '123', 123] },
          idempotency_key: { $ne: 'key-1' },
        },
        { projection: { _id: 1 } },
      );
    });

    it('given no such purchase credit > then it resolves false', async () => {
      const service = buildPointService({
        collection: { findOne: jest.fn().mockResolvedValue(null) },
      });

      await expect(
        service.hasOtherPurchaseCredit(MEMBER, 123, 'key-1'),
      ).resolves.toBe(false);
    });
  });

  describe('getPoint', () => {
    const id = new Types.ObjectId().toHexString();

    it('getPoint > given an unknown user > then it returns a zero balance', async () => {
      userModel.findOne.mockResolvedValue(null);

      await expect(service.getPoint(id)).resolves.toEqual({ point: 0 });
      expect(pointModel.aggregate).not.toHaveBeenCalled();
    });

    // Balance correctness: net = sum(add) - sum(remove).
    it('getPoint > given add and remove totals > then it returns added minus removed', async () => {
      userModel.findOne.mockResolvedValue({ _id: new Types.ObjectId() });
      pointModel.aggregate
        .mockResolvedValueOnce([{ totalPoints: 300 }]) // add
        .mockResolvedValueOnce([{ totalPoints: 120 }]); // remove

      await expect(service.getPoint(id)).resolves.toEqual({ point: 180 });
    });

    // A balance must never display as negative even if removals exceed adds
    // (e.g. a manual adjustment); the floor protects the wallet UI.
    it('getPoint > given removals exceed additions > then the balance floors at 0', async () => {
      userModel.findOne.mockResolvedValue({ _id: new Types.ObjectId() });
      pointModel.aggregate
        .mockResolvedValueOnce([{ totalPoints: 50 }])
        .mockResolvedValueOnce([{ totalPoints: 200 }]);

      await expect(service.getPoint(id)).resolves.toEqual({ point: 0 });
    });

    it('getPoint > given no point documents at all > then it returns a zero balance', async () => {
      userModel.findOne.mockResolvedValue({ _id: new Types.ObjectId() });
      pointModel.aggregate.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

      await expect(service.getPoint(id)).resolves.toEqual({ point: 0 });
    });
  });

  describe('getMyPointSumEveryMonth', () => {
    it('getMyPointSumEveryMonth > given a published window with no row of the member > then it answers a zero sum and an empty list', async () => {
      questModel.find.mockReturnValue(
        makeQuery([
          {
            start_date: new Date('2026-10-01T00:00:00.000Z'),
            end_date: new Date('2026-10-31T00:00:00.000Z'),
          },
        ]),
      );
      pointModel.aggregate.mockResolvedValueOnce([]);

      await expect(
        service.getMyPointSumEveryMonth(new Types.ObjectId().toHexString()),
      ).resolves.toStrictEqual({
        point: [
          {
            start: '2026-10-01',
            end: '2026-10-31',
            sumPoint: 0,
            list_of_point: [],
          },
        ],
      });
      expect(pointModel.aggregate).toHaveBeenCalledTimes(1);
    });
  });

  describe('getListReferral', () => {
    const id = new Types.ObjectId().toHexString();

    it('getListReferral > given an unknown user > then it returns an empty list without querying points', async () => {
      userModel.findOne.mockResolvedValue(null);

      await expect(service.getListReferral(id)).resolves.toEqual([]);
      expect(pointModel.find).not.toHaveBeenCalled();
    });

    it('getListReferral > given a known user > then it queries referral points for that user', async () => {
      const userObjId = new Types.ObjectId();
      userModel.findOne.mockResolvedValue({ _id: userObjId });
      const referrals = [{ _id: 'r1', referral_id: { _id: 'referee-1' } }];
      pointModel.find.mockReturnValue(makeQuery(referrals));
      userModel.find.mockReturnValue({ lean: async () => [] });

      /*
       * Every row now carries its friend's purchase summary. Zeroed here rather
       * than absent: the client renders these next to a member's money, and an
       * undefined would print as blank where a number belongs.
       */
      await expect(service.getListReferral(id)).resolves.toEqual([
        {
          ...referrals[0],
          has_shopped: false,
          bonus_conversion_count: 0,
          bonus_earned: 0,
          bonus_pending: 0,
          bonus_pending_count: 0,
          bonus_taken_back_count: 0,
          bonus_currency: '',
        },
      ]);
      expect(pointModel.find).toHaveBeenCalledWith({
        user_id: userObjId,
        action: 'referral',
      });
    });

    /*
     * Signing up pays nothing since #2352, so there is no ledger row for a
     * referred friend — `User.referred_by` is the record. Without these
     * synthetic rows a working invite would look identical to one nobody used.
     */
    it('getListReferral > given a referred friend > then reports them as joined', async () => {
      const userObjId = new Types.ObjectId();
      const refereeId = new Types.ObjectId();
      userModel.findOne.mockResolvedValue({ _id: userObjId });
      pointModel.find.mockReturnValue(makeQuery([]));
      userModel.find.mockReturnValue({
        lean: async () => [{ _id: refereeId, username: 'Ploy' }],
      });

      const rows = (await service.getListReferral(id)) as Array<
        Record<string, unknown>
      >;

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ type: 'joined', point: 0 });
      expect(rows[0].referral_id).toEqual({
        _id: refereeId.toString(),
        username: 'Ploy',
      });
      // Only id and username — a referrer has no business seeing a friend's
      // contact details.
      expect(userModel.find).toHaveBeenCalledWith(
        { referred_by: userObjId.toHexString() },
        '_id username createdAt',
      );
    });

    /*
     * The privacy boundary belongs on this side of the network.
     *
     * This endpoint used to populate `referral_id` as a WHOLE user document, so
     * a member received every field on each friend they invited — email and
     * mobile among them — and the mobile mapper masked it afterwards. A
     * client-side mask protects nobody: the data has already crossed the wire,
     * through any proxy log, and is visible to anyone reading the API directly.
     * It is also a PDPA exposure, since a friend's contact details reach another
     * member with no consent step anywhere.
     */
    it('getListReferral > populates only the fields the caller may see', async () => {
      const userObjId = new Types.ObjectId();
      userModel.findOne.mockResolvedValue({ _id: userObjId });
      const query = makeQuery([]);
      pointModel.find.mockReturnValue(query);
      userModel.find.mockReturnValue({ lean: async () => [] });

      await service.getListReferral(id);

      const populated = query.populate.mock.calls.map(
        (call) => call[0] as { path: string; select?: string },
      );
      expect(populated.length).toBeGreaterThan(0);
      for (const spec of populated) {
        // Anything not named here rides along invisibly the moment the User
        // schema grows a field.
        expect(spec.select).toBe('_id username');
      }
    });

    it('getListReferral > never hands back a contact detail', async () => {
      const userObjId = new Types.ObjectId();
      userModel.findOne.mockResolvedValue({ _id: userObjId });
      const query = makeQuery([]);
      pointModel.find.mockReturnValue(query);
      userModel.find.mockReturnValue({ lean: async () => [] });

      await service.getListReferral(id);

      const selects = query.populate.mock.calls
        .map((call) => (call[0] as { select?: string }).select ?? '')
        .join(' ');
      for (const field of ['email', 'mobile', 'phone', 'verified_phone_e164']) {
        expect(selects).not.toContain(field);
      }
    });

    it('getListReferral > given a friend already credited > then does not also list them as pending', async () => {
      const userObjId = new Types.ObjectId();
      const refereeId = new Types.ObjectId();
      userModel.findOne.mockResolvedValue({ _id: userObjId });
      pointModel.find.mockReturnValue(
        makeQuery([{ _id: 'r1', referral_id: { _id: refereeId } }]),
      );
      userModel.find.mockReturnValue({
        lean: async () => [{ _id: refereeId, username: 'Ploy' }],
      });

      const rows = (await service.getListReferral(id)) as unknown[];

      // One friend is one row, whichever state they are in.
      expect(rows).toHaveLength(1);
    });
  });

  describe('updateQuestTasks', () => {
    const questId = new Types.ObjectId().toHexString();
    const offerObjectId = new Types.ObjectId();

    /**
     * Pre-start quests must carry MIN_QUEST_TASKS_BEFORE_START enabled tasks.
     * Most tests here assert something about ONE task, so the helper tops the
     * list up with spend-target fillers — they need no Offer lookup, unlike
     * brand tasks — and appends them so the task under test keeps index 0.
     * Not referral fillers: a quest may hold only one referral task (#2819).
     */
    const fillerTasks = (count: number) =>
      Array.from({ length: Math.max(0, count) }, (_unused, index) => ({
        task_type: 'spend_target',
        spend_scope: 'any_shop_via_ggc',
        target_thb_minor: 10_000 * (index + 1),
        points: 50,
        enabled: true,
        wording_en: `Filler ${index + 1}`,
        wording_th: `ฟิลเลอร์ ${index + 1}`,
        notes: '',
      }));

    /** config() topped up to the pre-start minimum, task under test first. */
    const configMin = (tasks: Array<Record<string, unknown>>, revision = 0) =>
      config([...tasks, ...fillerTasks(5 - tasks.length)], revision);

    // Both carry a per-inviter referral cap: a quest with a referral task
    // cannot be saved without one (#2819), and most tests here use one.
    const config = (tasks: Array<Record<string, unknown>>, revision = 0) =>
      ({
        reward_model: 'task_v2',
        expected_config_revision: revision,
        timezone: 'Asia/Bangkok',
        audience: { kind: 'all' },
        reward_caps: {
          max_awards_per_user: 1,
          max_referrals_per_user: 20,
        },
        tasks,
      }) as any;

    const futureQuest = (overrides: Record<string, unknown> = {}) => ({
      _id: new Types.ObjectId(questId),
      reward_model: 'task_v2',
      config_revision: 0,
      start_date: new Date('2099-06-01T00:00:00.000Z'),
      end_date: new Date('2099-06-30T00:00:00.000Z'),
      timezone: 'Asia/Bangkok',
      audience: { kind: 'all' },
      reward_caps: {
        max_awards_per_user: 1,
        max_referrals_per_user: 20,
      },
      tasks: [],
      ...overrides,
    });

    const referralTask = (overrides: Record<string, unknown> = {}) => ({
      task_type: 'friend_referral',
      completion_rule: 'account_created',
      points: 50,
      enabled: true,
      wording_en: 'Invite a friend',
      wording_th: 'ชวนเพื่อน',
      notes: '',
      ...overrides,
    });

    /**
     * The "at least 5 tasks" rule lived only in the browser. The server
     * accepted an empty list, so a quest could go live with nothing to do —
     * exactly what happened to GGQ September 2026, which started earning with
     * zero stored tasks while the app filled the screen from the fallback and
     * nothing looked wrong to anyone.
     *
     * One is the floor, not five: a single-brand promotion is a legitimate
     * quest. Zero never is.
     */
    it('updateQuestTasks > given a not-yet-started quest with no tasks > then it refuses', async () => {
      questModel.findById.mockReturnValue(makeQuery(futureQuest()));

      await expect(
        service.updateQuestTasks(questId, {
          // Caps differ from the stored quest so this is a real change that
          // reaches the write path — the refusal is about emptying the task
          // list, not about a save that changes nothing.
          ...config([]),
          reward_caps: {
            max_awards_per_user: 2,
            max_referrals_per_user: 20,
          },
        } as never),
      ).rejects.toMatchObject({
        status: 400,
        response: expect.objectContaining({
          message:
            'A quest needs at least 5 tasks before it starts — you have 0.',
        }),
      });
    });

    /**
     * The other half of the sponsor scoring rule (founder call 2026-09-02).
     *
     * Creating a sponsor quest stamps it task_v2, but the reward model is
     * settled again on every task-config save — the admin computes it from the
     * task list and can arrive at legacy_v1. Letting that through would quietly
     * take a live sponsor quest's leaderboard away, because legacy points carry
     * no quest and cannot be told apart from the monthly campaign's.
     */
    it('updateQuestTasks > given a sponsor quest saved as legacy_v1 > then it is refused', async () => {
      questModel.findById.mockReturnValue(
        makeQuery(
          futureQuest({ quest_type: 'sponsor', reward_model: 'task_v2' }),
        ),
      );

      await expect(
        service.updateQuestTasks(questId, {
          ...configMin([referralTask()]),
          reward_model: 'legacy_v1',
        } as never),
      ).rejects.toMatchObject({
        status: 400,
        response: expect.objectContaining({
          code: 'QUEST_SPONSOR_REQUIRES_TASK_V2',
        }),
      });
    });

    it('updateQuestTasks > given a GGQ saved as legacy_v1 > then it is still allowed', async () => {
      // The rule is about quests that can overlap. GGQ never overlaps another
      // GGQ, and every historical quest is legacy_v1 — forcing them would
      // strand the whole existing catalogue.
      questModel.findById.mockReturnValue(
        makeQuery(futureQuest({ reward_model: 'legacy_v1' })),
      );

      const rejection = await service
        .updateQuestTasks(questId, {
          ...configMin([referralTask()]),
          reward_model: 'legacy_v1',
        } as never)
        .then(() => null)
        .catch((error: unknown) => error);

      expect(
        (rejection as { response?: { code?: string } } | null)?.response?.code,
      ).not.toBe('QUEST_SPONSOR_REQUIRES_TASK_V2');
    });

    /**
     * A running quest keeps only the "do not empty it underneath the entrants"
     * floor. Five is an editorial standard for what a campaign launches with,
     * not a rule people already competing should be held to — and applying it
     * here would strand every historical quest holding fewer, six of the eight
     * that exist, with no way to fix even a typo.
     */
    it('updateQuestTasks > given a running quest > then one task is enough', async () => {
      questModel.findById.mockReturnValue(
        makeQuery(
          futureQuest({
            start_date: new Date('2020-01-01T00:00:00.000Z'),
            end_date: new Date('2099-12-31T00:00:00.000Z'),
          }),
        ),
      );

      const rejection = await service
        .updateQuestTasks(questId, config([referralTask()]))
        .then(() => null)
        .catch((error: unknown) => error);

      const message = (rejection as { response?: { message?: string } } | null)
        ?.response?.message;
      expect(String(message ?? '')).not.toContain('tasks before it starts');
    });

    it('updateQuestTasks > given a running quest > then it cannot be emptied', async () => {
      questModel.findById.mockReturnValue(
        makeQuery(
          futureQuest({
            start_date: new Date('2020-01-01T00:00:00.000Z'),
            end_date: new Date('2099-12-31T00:00:00.000Z'),
            // Caps and audience match the payload so this is a TASK-ONLY
            // edit. Changing them as well would trip the economics freeze
            // first and never reach the rule under test.
            tasks: [
              {
                task_key: 'task_existing_referral',
                task_type: 'friend_referral',
                completion_rule: 'account_created',
                points: 50,
                enabled: true,
                sort_order: 0,
                wording_en: 'Invite a friend',
                wording_th: 'ชวนเพื่อน',
              },
            ],
          }),
        ),
      );

      await expect(
        service.updateQuestTasks(questId, config([])),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          message: 'A running quest must keep at least one task.',
        }),
      });
    });

    /**
     * Owner decision D1 (#2819): referral points come from one task, capped
     * per inviter. Two enabled referral tasks would pay every friend twice
     * (the once-per-pair fence is quest-scoped and keyed without the task),
     * and a referral task without `max_referrals_per_user` pays without limit
     * on a board that awards prizes. Both are refused on any economic save of a
     * quest that has not started, so neither shape can be stored for a new
     * quest. Quests stored before the guards: see the C4 block below.
     */
    describe('friend_referral guards (#2819)', () => {
      it('updateQuestTasks > given two enabled referral tasks > then it refuses and writes nothing', async () => {
        questModel.findById.mockReturnValue(makeQuery(futureQuest()));

        await expect(
          service.updateQuestTasks(
            questId,
            configMin([
              referralTask(),
              referralTask({
                completion_rule: 'first_earning_conversion',
                wording_en: 'Invite a friend who shops',
              }),
            ]),
          ),
        ).rejects.toMatchObject({
          status: 400,
          response: expect.objectContaining({
            code: 'QUEST_REFERRAL_TASK_DUPLICATE',
          }),
        });
        expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
      });

      it('updateQuestTasks > given one enabled and one disabled referral task > then the save goes ahead', async () => {
        const quest = futureQuest();
        questModel.findById.mockReturnValue(makeQuery(quest));
        questModel.findOneAndUpdate.mockReturnValue(makeQuery(quest));

        await service.updateQuestTasks(
          questId,
          config([
            referralTask(),
            referralTask({ enabled: false, wording_en: 'Old referral' }),
            ...fillerTasks(4),
          ]),
        );

        expect(questModel.findOneAndUpdate).toHaveBeenCalled();
      });

      it.each([
        ['no cap', null],
        ['an absent cap', undefined],
      ])(
        'updateQuestTasks > given an enabled referral task and %s > then it refuses and writes nothing',
        async (_label, cap) => {
          questModel.findById.mockReturnValue(makeQuery(futureQuest()));

          await expect(
            service.updateQuestTasks(questId, {
              ...configMin([referralTask()]),
              reward_caps: {
                max_awards_per_user: 1,
                ...(cap === undefined ? {} : { max_referrals_per_user: cap }),
              },
            } as never),
          ).rejects.toMatchObject({
            status: 400,
            response: expect.objectContaining({
              code: 'QUEST_REFERRAL_CAP_REQUIRED',
            }),
          });
          expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
        },
      );

      it('updateQuestTasks > given a referral task with a positive cap > then the save goes ahead', async () => {
        const quest = futureQuest();
        questModel.findById.mockReturnValue(makeQuery(quest));
        questModel.findOneAndUpdate.mockReturnValue(makeQuery(quest));

        await service.updateQuestTasks(questId, {
          ...configMin([referralTask()]),
          reward_caps: { max_awards_per_user: null, max_referrals_per_user: 3 },
        } as never);

        const [, update] = questModel.findOneAndUpdate.mock.calls[0];
        expect(update.$set.reward_caps.max_referrals_per_user).toBe(3);
      });

      it('updateQuestTasks > given no referral task > then no referral cap is demanded', async () => {
        const quest = futureQuest();
        questModel.findById.mockReturnValue(makeQuery(quest));
        questModel.findOneAndUpdate.mockReturnValue(makeQuery(quest));

        await service.updateQuestTasks(questId, {
          ...configMin([]),
          reward_caps: { max_awards_per_user: 1, max_referrals_per_user: null },
        } as never);

        expect(questModel.findOneAndUpdate).toHaveBeenCalled();
      });

      it('updateQuestTasks > given only a disabled referral task > then no referral cap is demanded', async () => {
        // Switching the task off is the kill switch on a running quest, whose
        // caps are frozen; it must never need a cap it cannot set.
        const quest = futureQuest();
        questModel.findById.mockReturnValue(makeQuery(quest));
        questModel.findOneAndUpdate.mockReturnValue(makeQuery(quest));

        await service.updateQuestTasks(questId, {
          ...config([referralTask({ enabled: false }), ...fillerTasks(5)]),
          reward_caps: { max_awards_per_user: 1, max_referrals_per_user: null },
        } as never);

        expect(questModel.findOneAndUpdate).toHaveBeenCalled();
      });
    });

    /**
     * #2819 review C4: the two referral guards judge what a save CHANGES, not
     * the shape a quest already has. A quest stored before the guards existed
     * may hold an uncapped or doubled referral task. Once it runs, its cap is
     * frozen, so refusing every save on it would lock the operator out of the
     * edits a running quest is still allowed (wording, repricing another task)
     * with no way to comply. A wording-only save is never refused by them.
     *
     * What stays refused is a referral term the save itself adds or changes
     * without a cap — and, before start, any economic save, because the cap
     * can still be set then.
     */
    describe('friend_referral guards on quests stored before them (#2819 C4)', () => {
      const RUNNING = {
        start_date: new Date('2020-01-01T00:00:00.000Z'),
        end_date: new Date('2099-01-01T00:00:00.000Z'),
      };
      const ENDED = {
        start_date: new Date('2020-01-01T00:00:00.000Z'),
        end_date: new Date('2020-12-31T00:00:00.000Z'),
      };
      const NO_CAP = { max_awards_per_user: 1, max_referrals_per_user: null };
      const CAPPED = { max_awards_per_user: 1, max_referrals_per_user: 20 };

      /** Stored tasks as a save would have written them: keyed and ordered. */
      const storedTasks = (referrals: Array<Record<string, unknown>>) =>
        [...referrals, ...fillerTasks(5 - referrals.length)].map(
          (task, index) => ({
            ...task,
            task_key: `task_stored_${index}_abcdefgh`,
            sort_order: index,
            wording: task.wording_en,
          }),
        );

      const storedQuest = (
        tasks: Array<Record<string, unknown>>,
        overrides: Record<string, unknown> = {},
      ) => futureQuest({ reward_caps: NO_CAP, tasks, ...overrides });

      /** The admin resends the whole list and the caps on every save. */
      const save = (
        tasks: Array<Record<string, unknown>>,
        caps: Record<string, unknown> = NO_CAP,
      ) =>
        service.updateQuestTasks(questId, {
          ...config(tasks),
          reward_caps: caps,
        } as never);

      const renamed = (tasks: Array<Record<string, unknown>>) =>
        tasks.map((task, index) =>
          index === 0 ? { ...task, wording_en: 'Invite a close friend' } : task,
        );

      it.each([
        ['a running', RUNNING],
        ['an ended', ENDED],
        ['a not-yet-started', {}],
      ])(
        'updateQuestTasks > given %s quest with an uncapped referral task > when only the wording changes > then the save goes ahead',
        async (_label, window) => {
          const tasks = storedTasks([referralTask()]);
          const quest = storedQuest(tasks, window);
          questModel.findById.mockReturnValue(makeQuery(quest));
          questModel.findOneAndUpdate.mockReturnValue(makeQuery(quest));

          await save(renamed(tasks));

          expect(questModel.findOneAndUpdate).toHaveBeenCalled();
        },
      );

      it('updateQuestTasks > given a running quest with an uncapped referral task > when another task is repriced > then the save goes ahead', async () => {
        const tasks = storedTasks([referralTask()]);
        const quest = storedQuest(tasks, RUNNING);
        questModel.findById.mockReturnValue(makeQuery(quest));
        questModel.findOneAndUpdate.mockReturnValue(makeQuery(quest));

        await save(
          tasks.map((task, index) =>
            index === 1 ? { ...task, points: 75 } : task,
          ),
        );

        expect(questModel.findOneAndUpdate).toHaveBeenCalled();
      });

      it('updateQuestTasks > given a running quest with an uncapped referral task > when the referral task is repriced > then it still demands a cap', async () => {
        const tasks = storedTasks([referralTask()]);
        questModel.findById.mockReturnValue(
          makeQuery(storedQuest(tasks, RUNNING)),
        );

        await expect(
          save(
            tasks.map((task, index) =>
              index === 0 ? { ...task, points: 80 } : task,
            ),
          ),
        ).rejects.toMatchObject({
          status: 400,
          response: expect.objectContaining({
            code: 'QUEST_REFERRAL_CAP_REQUIRED',
          }),
        });
        expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
      });

      it('updateQuestTasks > given a running quest with an uncapped referral task switched off > when it is switched back on > then it demands a cap', async () => {
        const tasks = storedTasks([referralTask({ enabled: false })]);
        questModel.findById.mockReturnValue(
          makeQuery(storedQuest(tasks, RUNNING)),
        );

        await expect(
          save(
            tasks.map((task, index) =>
              index === 0 ? { ...task, enabled: true } : task,
            ),
          ),
        ).rejects.toMatchObject({
          status: 400,
          response: expect.objectContaining({
            code: 'QUEST_REFERRAL_CAP_REQUIRED',
          }),
        });
        expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
      });

      it('updateQuestTasks > given a running quest > when a second enabled referral task is added > then it refuses the duplicate', async () => {
        const tasks = storedTasks([referralTask()]);
        questModel.findById.mockReturnValue(
          makeQuery(storedQuest(tasks, { ...RUNNING, reward_caps: CAPPED })),
        );

        await expect(
          save(
            [
              ...tasks,
              referralTask({
                completion_rule: 'first_earning_conversion',
                wording_en: 'Invite a friend who shops',
              }),
            ],
            CAPPED,
          ),
        ).rejects.toMatchObject({
          status: 400,
          response: expect.objectContaining({
            code: 'QUEST_REFERRAL_TASK_DUPLICATE',
          }),
        });
        expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
      });

      it('updateQuestTasks > given a running quest already holding two referral tasks > when only the wording changes > then the save goes ahead', async () => {
        const tasks = storedTasks([
          referralTask(),
          referralTask({
            completion_rule: 'first_earning_conversion',
            wording_en: 'Invite a friend who shops',
          }),
        ]);
        const quest = storedQuest(tasks, { ...RUNNING, reward_caps: CAPPED });
        questModel.findById.mockReturnValue(makeQuery(quest));
        questModel.findOneAndUpdate.mockReturnValue(makeQuery(quest));

        await save(renamed(tasks), CAPPED);

        expect(questModel.findOneAndUpdate).toHaveBeenCalled();
      });

      it('updateQuestTasks > given a running quest holding two uncapped referral tasks > when one is switched off > then the save goes ahead', async () => {
        // Taking a referral task away only ever pays less. It adds no term
        // that needs a cap, so it must not wait for one the quest cannot set.
        const tasks = storedTasks([
          referralTask(),
          referralTask({
            completion_rule: 'first_earning_conversion',
            wording_en: 'Invite a friend who shops',
          }),
        ]);
        const quest = storedQuest(tasks, RUNNING);
        questModel.findById.mockReturnValue(makeQuery(quest));
        questModel.findOneAndUpdate.mockReturnValue(makeQuery(quest));

        await save(
          tasks.map((task, index) =>
            index === 1 ? { ...task, enabled: false } : task,
          ),
        );

        expect(questModel.findOneAndUpdate).toHaveBeenCalled();
      });

      it('updateQuestTasks > given an ended quest with an uncapped referral task > when the referral task is repriced > then the settlement freeze answers, not the cap', async () => {
        const tasks = storedTasks([referralTask()]);
        questModel.findById.mockReturnValue(
          makeQuery(storedQuest(tasks, ENDED)),
        );

        await expect(
          save(
            tasks.map((task, index) =>
              index === 0 ? { ...task, points: 80 } : task,
            ),
          ),
        ).rejects.toMatchObject({
          status: 409,
          response: expect.objectContaining({
            code: 'QUEST_TASK_CONFIG_FROZEN',
          }),
        });
        expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
      });

      it('updateQuestTasks > given a not-yet-started quest with an uncapped referral task > when another task is repriced > then it demands the cap it can still set', async () => {
        const tasks = storedTasks([referralTask()]);
        questModel.findById.mockReturnValue(makeQuery(storedQuest(tasks)));

        await expect(
          save(
            tasks.map((task, index) =>
              index === 1 ? { ...task, points: 75 } : task,
            ),
          ),
        ).rejects.toMatchObject({
          status: 400,
          response: expect.objectContaining({
            code: 'QUEST_REFERRAL_CAP_REQUIRED',
          }),
        });
        expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
      });
    });

    /**
     * Switching a BACKUP brand off is the operator saying "this brand is not
     * part of my quest". It has to survive the save, because the catalogue and
     * the scorer both read it back — a list dropped here leaves the brand
     * showing on the customer's screen and paying into their score after the
     * operator removed it.
     */
    it('updateQuestTasks > given a backup brand switched off > then the list is saved', async () => {
      const hidden = '68e360b9d1a55e0e7f455bb9';
      const storedBrandTask = {
        task_key: 'task_existing_brand',
        task_type: 'brand_purchase',
        offer: offerObjectId,
        offer_id: 101,
        merchant_id: 1001,
        points: 50,
        extra_point: 50,
        enabled: true,
        sort_order: 0,
        wording_en: 'Buy something',
        wording_th: 'ซื้อของ',
      };
      questModel.findById.mockReturnValue(
        makeQuery(
          futureQuest({
            reward_model: 'legacy_v1',
            start_date: new Date('2020-01-01T00:00:00.000Z'),
            end_date: new Date('2099-12-31T00:00:00.000Z'),
            reward_caps: {
              max_awards_per_user: null,
              max_referrals_per_user: null,
            },
            tasks: [storedBrandTask],
          }),
        ),
      );
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: offerObjectId,
            offer_id: 101,
            merchant_id: 1001,
            extra_point: 50,
            status: 'approved',
            disabled: false,
          },
        ]),
      );
      questModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: new Types.ObjectId(questId), tasks: [] }),
      );

      await service.updateQuestTasks(questId, {
        ...config([
          {
            task_key: 'task_existing_brand',
            task_type: 'brand_purchase',
            offer: offerObjectId.toHexString(),
            points: 50,
            enabled: true,
            sort_order: 0,
            wording_en: 'Buy something',
            wording_th: 'ซื้อของ',
            notes: '',
          },
        ]),
        reward_model: 'legacy_v1',
        reward_caps: {
          max_awards_per_user: null,
          max_referrals_per_user: null,
        },
        hidden_backup_offer_ids: [hidden],
      } as never);

      const writes = questModel.findOneAndUpdate.mock.calls;
      const write = writes[writes.length - 1];
      expect(write?.[1]?.$set).toEqual(
        expect.objectContaining({ hidden_backup_offer_ids: [hidden] }),
      );
    });

    /**
     * #3118: a brand the partner forbids cashback on is not live, so a save
     * cannot add it, the same as a brand switched off. The offer lookup honours
     * only the cashback clause it is sent.
     */
    const saveNewBrandTask = (cashbackAllowed: unknown) => {
      questModel.findById.mockReturnValue(
        makeQuery(
          futureQuest({
            reward_model: 'legacy_v1',
            start_date: new Date('2020-01-01T00:00:00.000Z'),
            end_date: new Date('2099-12-31T00:00:00.000Z'),
            reward_caps: {
              max_awards_per_user: null,
              max_referrals_per_user: null,
            },
            tasks: [],
          }),
        ),
      );
      const row = {
        _id: offerObjectId,
        offer_id: 101,
        merchant_id: 1001,
        extra_point: 50,
        status: 'approved',
        disabled: false,
        cashback_allowed: cashbackAllowed,
      };
      offerModel.find.mockImplementation((filter: Record<string, any>) =>
        makeQuery(
          'cashback_allowed' in filter &&
            !matchesMongoFilter(
              { cashback_allowed: filter.cashback_allowed },
              row,
            )
            ? []
            : [row],
        ),
      );
      questModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: new Types.ObjectId(questId), tasks: [] }),
      );

      return service.updateQuestTasks(questId, {
        ...config([
          {
            task_type: 'brand_purchase',
            offer: offerObjectId.toHexString(),
            points: 50,
            enabled: true,
            sort_order: 0,
            wording_en: 'Buy from this brand',
            wording_th: 'ซื้อจากแบรนด์นี้',
            notes: '',
          },
        ]),
        reward_model: 'legacy_v1',
        reward_caps: {
          max_awards_per_user: null,
          max_referrals_per_user: null,
        },
      } as never);
    };

    it('rejects a new brand task for a programme the partner forbids cashback on (#3118)', async () => {
      const error = await saveNewBrandTask(false).catch(
        (caught: unknown) => caught,
      );

      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(400);
      expect((error as HttpException).message).toBe(
        "This brand can't be used in a quest right now. Remove it.",
      );
    });

    it('saves a new brand task while the partner has not answered cashback (#3118)', async () => {
      await saveNewBrandTask(null);

      expect(questModel.findOneAndUpdate).toHaveBeenCalled();
    });

    it('rejects an enabled positive-point brand task while GoGoPass is enabled', async () => {
      const previous = process.env.REVENUECAT_ENTITLEMENTS_ENABLED;
      process.env.REVENUECAT_ENTITLEMENTS_ENABLED = '  YES  ';
      questModel.findById.mockReturnValue(makeQuery(futureQuest()));
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: offerObjectId,
            offer_id: 101,
            merchant_id: 1001,
            status: 'approved',
            disabled: false,
          },
        ]),
      );

      try {
        await expect(
          service.updateQuestTasks(
            questId,
            config([
              {
                task_type: 'brand_purchase',
                offer: offerObjectId.toHexString(),
                points: 50,
                enabled: true,
                wording_en: 'Buy from this brand',
              },
            ]),
          ),
        ).rejects.toMatchObject({
          status: 400,
          response: expect.objectContaining({
            code: 'GOGOPASS_QUEST_INCOMPATIBLE',
            reason: 'brand_purchase',
          }),
        });
      } finally {
        if (previous === undefined) {
          delete process.env.REVENUECAT_ENTITLEMENTS_ENABLED;
        } else {
          process.env.REVENUECAT_ENTITLEMENTS_ENABLED = previous;
        }
      }
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it.each(['live', 'frozen'])(
      'rejects a task update while provisional scoring is %s and GoGoPass is enabled',
      async (state) => {
        const previous = process.env.REVENUECAT_ENTITLEMENTS_ENABLED;
        process.env.REVENUECAT_ENTITLEMENTS_ENABLED = '1';
        questModel.findById.mockReturnValue(
          makeQuery(
            futureQuest({
              provisional_scoring: {
                policy: 'tracked_pending_v1',
                state,
              },
            }),
          ),
        );

        try {
          await expect(
            service.updateQuestTasks(questId, config([referralTask()])),
          ).rejects.toMatchObject({
            status: 400,
            response: expect.objectContaining({
              code: 'GOGOPASS_QUEST_INCOMPATIBLE',
              reason: 'provisional_scoring',
            }),
          });
        } finally {
          if (previous === undefined) {
            delete process.env.REVENUECAT_ENTITLEMENTS_ENABLED;
          } else {
            process.env.REVENUECAT_ENTITLEMENTS_ENABLED = previous;
          }
        }
        expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it.each([
      referralTask(),
      {
        task_type: 'spend_target',
        spend_scope: 'any_shop_via_ggc',
        target_thb_minor: 100_000,
        points: 50,
        enabled: true,
        wording_en: 'Spend THB 1,000',
        wording_th: 'ใช้จ่าย 1,000 บาท',
        notes: '',
      },
    ])(
      'rejects non-brand task type $task_type under legacy_v1',
      async (task) => {
        questModel.findById.mockReturnValue(
          makeQuery(futureQuest({ reward_model: 'legacy_v1' })),
        );

        await expect(
          service.updateQuestTasks(questId, {
            ...config([task]),
            reward_model: 'legacy_v1',
          }),
        ).rejects.toMatchObject({
          status: 400,
          response: expect.stringContaining('legacy_v1'),
        });
        expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it('rejects a membership audience under legacy_v1 with an actionable version error', async () => {
      const tierId = new Types.ObjectId();
      questModel.findById.mockReturnValue(
        makeQuery(
          futureQuest({
            reward_model: 'legacy_v1',
            audience: { kind: 'all' },
            reward_caps: {
              max_awards_per_user: null,
              max_referrals_per_user: null,
            },
          }),
        ),
      );

      await expect(
        service.updateQuestTasks(questId, {
          ...config([]),
          reward_model: 'legacy_v1',
          audience: {
            kind: 'membership_tiers',
            tier_ids: [tierId.toHexString()],
          },
          reward_caps: {
            max_awards_per_user: null,
            max_referrals_per_user: null,
          },
        }),
      ).rejects.toMatchObject({
        status: 400,
        response: expect.objectContaining({
          code: 'QUEST_LEGACY_ADVANCED_CONFIG_UNSUPPORTED',
          message: expect.stringContaining('task_v2'),
        }),
      });
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it.each(['max_awards_per_user', 'max_referrals_per_user'] as const)(
      'rejects non-null %s under legacy_v1 instead of silently upgrading',
      async (field) => {
        questModel.findById.mockReturnValue(
          makeQuery(
            futureQuest({
              reward_model: 'legacy_v1',
              audience: { kind: 'all' },
              reward_caps: {
                max_awards_per_user: null,
                max_referrals_per_user: null,
              },
            }),
          ),
        );

        await expect(
          service.updateQuestTasks(questId, {
            ...config([]),
            reward_model: 'legacy_v1',
            audience: { kind: 'all' },
            reward_caps: {
              max_awards_per_user: null,
              max_referrals_per_user: null,
              [field]: 1,
            },
          }),
        ).rejects.toMatchObject({
          status: 400,
          response: expect.objectContaining({
            code: 'QUEST_LEGACY_ADVANCED_CONFIG_UNSUPPORTED',
            message: expect.stringContaining('task_v2'),
          }),
        });
        expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it('keeps the default all-audience/null-cap legacy_v1 contract compatible', async () => {
      const legacyQuest = futureQuest({
        reward_model: 'legacy_v1',
        audience: { kind: 'all' },
        reward_caps: {
          max_awards_per_user: null,
          max_referrals_per_user: null,
        },
      });
      questModel.findById.mockReturnValue(makeQuery(legacyQuest));

      await expect(
        service.updateQuestTasks(questId, {
          ...config([]),
          reward_model: 'legacy_v1',
          audience: { kind: 'all' },
          reward_caps: {
            max_awards_per_user: null,
            max_referrals_per_user: null,
          },
        }),
      ).resolves.toMatchObject({ reward_model: 'legacy_v1' });
    });

    it('rejects legacy task or eligibility economics changes after manifest resolution starts', async () => {
      questModel.findById.mockReturnValue(
        makeQuery(
          futureQuest({
            reward_model: 'legacy_v1',
            legacy_payout_resolution_started_at: new Date(
              '2026-07-01T00:00:00.000Z',
            ),
          }),
        ),
      );

      await expect(
        service.updateQuestTasks(questId, {
          ...config([]),
          reward_model: 'legacy_v1',
          reward_caps: {
            max_awards_per_user: 2,
            max_referrals_per_user: null,
          },
        }),
      ).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining('frozen'),
      });
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('allows legacy task wording changes after economics freeze', async () => {
      const taskKey = 'task_legacy_wording_1234';
      const existingTask = {
        task_key: taskKey,
        task_type: 'brand_purchase' as const,
        offer: offerObjectId,
        offer_id: 101,
        merchant_id: 1001,
        points: 50,
        extra_point: 50,
        sort_order: 0,
        enabled: true,
        wording: 'Buy now',
        wording_en: 'Buy now',
        wording_th: 'ซื้อเลย',
        notes: '',
      };
      const quest = futureQuest({
        reward_model: 'legacy_v1',
        start_date: new Date('2020-01-01T00:00:00.000Z'),
        reward_caps: {
          max_awards_per_user: null,
          max_referrals_per_user: null,
        },
        legacy_payout_resolution_started_at: new Date(
          '2026-07-01T00:00:00.000Z',
        ),
        tasks: [existingTask],
      });
      questModel.findById.mockReturnValue(makeQuery(quest));
      questModel.findOneAndUpdate.mockReturnValue(
        makeQuery({
          ...quest,
          tasks: [
            {
              ...existingTask,
              wording: 'Buy from this brand',
              wording_en: 'Buy from this brand',
            },
          ],
        }),
      );

      await expect(
        service.updateQuestTasks(questId, {
          reward_model: 'legacy_v1',
          expected_config_revision: 0,
          timezone: 'Asia/Bangkok',
          audience: { kind: 'all' },
          reward_caps: {
            max_awards_per_user: null,
            max_referrals_per_user: null,
          },
          tasks: [
            {
              ...existingTask,
              offer: offerObjectId.toHexString(),
              wording: 'Buy from this brand',
              wording_en: 'Buy from this brand',
            },
          ],
        }),
      ).resolves.toMatchObject({
        tasks: [
          expect.objectContaining({
            wording_en: 'Buy from this brand',
          }),
        ],
      });
      expect(questModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.not.objectContaining({ start_date: expect.anything() }),
        expect.any(Object),
        expect.any(Object),
      );
    });

    it('rejects a task with no customer-visible wording', async () => {
      questModel.findById.mockReturnValue(makeQuery(futureQuest()));

      await expect(
        service.updateQuestTasks(
          questId,
          config([
            referralTask({
              wording: '',
              wording_en: '',
              wording_th: '',
            }),
          ]),
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: expect.stringContaining('wording'),
      });
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('resolves brand provider identifiers from Offer and assigns a server task key', async () => {
      const quest = futureQuest();
      questModel.findById.mockReturnValue(makeQuery(quest));
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: offerObjectId,
            offer_id: 101,
            merchant_id: 1001,
            status: 'approved',
            disabled: false,
          },
        ]),
      );
      questModel.findOneAndUpdate.mockReturnValue(
        makeQuery({
          ...quest,
          config_revision: 1,
          revision_request_key: 'private-task-command',
          revision_payload_hash: 'a'.repeat(64),
          banner_assets: { banner_en: { owner_key: 'private-owner' } },
        }),
      );

      const result = await service.updateQuestTasks(
        questId,
        configMin([
          {
            task_type: 'brand_purchase',
            offer: offerObjectId.toHexString(),
            points: 50,
            enabled: true,
            wording_en: ' Make an order ',
          },
        ]),
      );
      expect(result).not.toHaveProperty('revision_request_key');
      expect(result).not.toHaveProperty('revision_payload_hash');
      expect(result).not.toHaveProperty('banner_assets');

      const [filter, update] = questModel.findOneAndUpdate.mock.calls[0];
      expect(filter).toEqual(
        expect.objectContaining({
          _id: new Types.ObjectId(questId),
          config_revision: 0,
          start_date: { $gt: expect.any(Date) },
          $or: [
            { task_v2_state_frozen_at: { $exists: false } },
            { task_v2_state_frozen_at: null },
          ],
        }),
      );
      expect(update.$set.tasks[0]).toEqual(
        expect.objectContaining({
          task_key: expect.stringMatching(/^task_[A-Za-z0-9_-]{12,80}$/),
          task_type: 'brand_purchase',
          offer: offerObjectId,
          offer_id: 101,
          merchant_id: 1001,
          points: 50,
          extra_point: 50,
          sort_order: 0,
          wording: 'Make an order',
          wording_en: 'Make an order',
        }),
      );
      expect(update.$inc).toEqual({ config_revision: 1 });
      expect(
        questTaskStateInspector.withTaskConfigEditFence,
      ).toHaveBeenCalledWith(questId, expect.any(Function));
    });

    it('preserves an existing server task key across a wording-only save', async () => {
      const taskKey = 'task_existing_key_1234';
      const existingTask = {
        ...referralTask(),
        task_key: taskKey,
        sort_order: 0,
        wording: 'Invite a friend',
      };
      const quest = futureQuest({ tasks: [existingTask] });
      questModel.findById.mockReturnValue(makeQuery(quest));
      questModel.findOneAndUpdate.mockReturnValue(makeQuery(quest));

      await service.updateQuestTasks(
        questId,
        configMin([
          referralTask({ task_key: taskKey, wording_en: 'Invite one friend' }),
        ]),
      );

      const [, update] = questModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set.tasks[0].task_key).toBe(taskKey);
    });

    it('requires a revision to remain draft in the task-economic CAS', async () => {
      const quest = futureQuest({
        revision_of: new Types.ObjectId(),
        publication_status: 'draft',
      });
      questModel.findById.mockReturnValue(makeQuery(quest));
      questModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ ...quest, config_revision: 1 }),
      );

      await service.updateQuestTasks(
        questId,
        configMin([referralTask({ wording: 'Invite a friend' })]),
      );

      expect(questModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          publication_status: 'draft',
          start_date: { $gt: expect.any(Date) },
        }),
        expect.any(Object),
        expect.any(Object),
      );
    });

    it('allows a frozen wording-only edit when the unchanged brand offer is now inactive', async () => {
      const taskKey = 'task_frozen_brand_1234';
      const existingTask = {
        task_key: taskKey,
        task_type: 'brand_purchase',
        offer: offerObjectId,
        offer_id: 101,
        merchant_id: 1001,
        points: 50,
        extra_point: 50,
        sort_order: 0,
        enabled: true,
        wording: 'Buy now',
        wording_en: 'Buy now',
        wording_th: 'ซื้อเลย',
        notes: '',
      };
      const quest = futureQuest({
        start_date: new Date('2020-01-01T00:00:00.000Z'),
        task_v2_state_frozen_at: new Date('2026-01-01T00:00:00.000Z'),
        tasks: [existingTask],
      });
      questModel.findById.mockReturnValue(makeQuery(quest));
      questModel.findOneAndUpdate.mockReturnValue(makeQuery(quest));

      await service.updateQuestTasks(
        questId,
        config([
          {
            ...existingTask,
            offer: offerObjectId.toHexString(),
            wording: 'Buy from this brand',
            wording_en: 'Buy from this brand',
            notes: 'Copy-only review',
          },
        ]),
      );

      expect(offerModel.find).not.toHaveBeenCalled();
      expect(questModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: new Types.ObjectId(questId), config_revision: 0 },
        expect.objectContaining({
          $set: expect.objectContaining({
            tasks: [
              expect.objectContaining({
                task_key: taskKey,
                offer: offerObjectId,
                offer_id: 101,
                merchant_id: 1001,
                wording_en: 'Buy from this brand',
              }),
            ],
          }),
        }),
        { returnDocument: 'after' },
      );
    });

    it('revalidates and rejects a changed brand offer on a frozen quest', async () => {
      const taskKey = 'task_frozen_brand_1234';
      const replacementOfferId = new Types.ObjectId();
      const existingTask = {
        task_key: taskKey,
        task_type: 'brand_purchase',
        offer: offerObjectId,
        offer_id: 101,
        merchant_id: 1001,
        points: 50,
        extra_point: 50,
        sort_order: 0,
        enabled: true,
        wording: 'Buy now',
        wording_en: 'Buy now',
        wording_th: 'ซื้อเลย',
        notes: '',
      };
      const quest = futureQuest({
        start_date: new Date('2020-01-01T00:00:00.000Z'),
        task_v2_state_frozen_at: new Date('2026-01-01T00:00:00.000Z'),
        tasks: [existingTask],
      });
      questModel.findById.mockReturnValue(makeQuery(quest));
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: replacementOfferId,
            offer_id: 202,
            merchant_id: 2002,
            status: 'approved',
            disabled: false,
          },
        ]),
      );

      await expect(
        service.updateQuestTasks(
          questId,
          config([
            {
              ...existingTask,
              offer: replacementOfferId.toHexString(),
            },
          ]),
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'QUEST_TASK_CONFIG_FROZEN',
        }),
      });
      expect(offerModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: { $in: [replacementOfferId] },
          status: { $nin: ['pending_review', 'rejected'] },
          disabled: { $ne: true },
        }),
      );
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('returns a semantic task no-op before the inspector or revision write', async () => {
      const taskKey = 'task_existing_key_1234';
      const existingTask = {
        ...referralTask(),
        task_key: taskKey,
        sort_order: 0,
        wording: 'Invite a friend',
      };
      const quest = futureQuest({
        tasks: [existingTask],
        revision_request_key: 'private-task-command',
        banner_assets: { banner_en: { owner_key: 'private-owner' } },
      });
      questModel.findById.mockReturnValue(makeQuery(quest));

      const result = await service.updateQuestTasks(
        questId,
        config([referralTask({ task_key: taskKey })]),
      );
      expect(result).toEqual(expect.objectContaining({ config_revision: 0 }));
      expect(result).not.toHaveProperty('revision_request_key');
      expect(result).not.toHaveProperty('banner_assets');
      expect(
        questTaskStateInspector.withTaskConfigEditFence,
      ).not.toHaveBeenCalled();
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(offerModel.bulkWrite).not.toHaveBeenCalled();
    });

    it('returns an unchanged task-v2 config without an inspector or revision write', async () => {
      const taskKey = 'task_existing_key_1234';
      const existingTask = {
        ...referralTask(),
        task_key: taskKey,
        sort_order: 0,
        wording: 'Invite a friend',
      };
      const quest = futureQuest({ tasks: [existingTask] });
      questModel.findById.mockReturnValue(makeQuery(quest));

      await expect(
        service.updateQuestTasks(
          questId,
          config([referralTask({ task_key: taskKey })]),
        ),
      ).resolves.toEqual(
        expect.objectContaining({ _id: quest._id, config_revision: 0 }),
      );

      expect(
        questTaskStateInspector.withTaskConfigEditFence,
      ).not.toHaveBeenCalled();
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('assigns a fresh task key when pre-start task economics change', async () => {
      const taskKey = 'task_existing_key_1234';
      const existingTask = {
        ...referralTask(),
        task_key: taskKey,
        sort_order: 0,
        wording: 'Invite a friend',
      };
      const quest = futureQuest({ tasks: [existingTask] });
      questModel.findById.mockReturnValue(makeQuery(quest));
      questModel.findOneAndUpdate.mockReturnValue(makeQuery(quest));

      await service.updateQuestTasks(
        questId,
        configMin([referralTask({ task_key: taskKey, points: 75 })]),
      );

      const [, update] = questModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set.tasks[0].task_key).toMatch(/^task_/);
      expect(update.$set.tasks[0].task_key).not.toBe(taskKey);
    });

    it('assigns fresh task keys when global audience or cap eligibility changes', async () => {
      const tierId = new Types.ObjectId();
      const taskKey = 'task_existing_key_1234';
      const existingTask = {
        ...referralTask(),
        task_key: taskKey,
        sort_order: 0,
        wording: 'Invite a friend',
      };
      const quest = futureQuest({ tasks: [existingTask] });
      questModel.findById.mockReturnValue(makeQuery(quest));
      questModel.findOneAndUpdate.mockReturnValue(makeQuery(quest));
      membershipTierModel.find.mockReturnValue(
        makeQuery([{ _id: tierId, is_active: true }]),
      );

      const payload = configMin([
        referralTask({ task_key: taskKey }),
      ]) as unknown as Record<string, unknown>;
      await service.updateQuestTasks(questId, {
        ...payload,
        audience: {
          kind: 'membership_tiers',
          tier_ids: [tierId.toHexString()],
        },
        reward_caps: {
          max_awards_per_user: 2,
          max_referrals_per_user: 3,
        },
      } as never);

      const [, update] = questModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set.tasks[0].task_key).not.toBe(taskKey);
    });

    it('normalizes, deduplicates, and sorts active membership tier ids inside the fenced transaction', async () => {
      const firstTierId = new Types.ObjectId('6942b79d7b9f8214ada6eed5');
      const secondTierId = new Types.ObjectId('5942b79d7b9f8214ada6eed5');
      const transactionSession = { id: 'task-config-session' };
      const quest = futureQuest();
      questModel.findById.mockReturnValue(makeQuery(quest));
      questModel.findOneAndUpdate.mockReturnValue(makeQuery(quest));
      membershipTierModel.find.mockReturnValue(
        makeQuery([{ _id: firstTierId }, { _id: secondTierId }]),
      );
      questTaskStateInspector.withTaskConfigEditFence.mockImplementationOnce(
        async (_id, operation) =>
          operation(
            { has_outbox: false, has_progress: false, has_award: false },
            transactionSession,
          ),
      );

      await service.updateQuestTasks(questId, {
        // A task is present because a quest may no longer be saved empty; this
        // test is about tier normalisation, not about the task list.
        ...configMin([referralTask()]),
        audience: {
          kind: 'membership_tiers',
          tier_ids: [
            firstTierId.toHexString().toUpperCase(),
            secondTierId.toHexString(),
            firstTierId.toHexString(),
          ],
        },
      });

      expect(membershipTierModel.find).toHaveBeenCalledWith(
        {
          _id: { $in: [secondTierId, firstTierId] },
          is_active: true,
        },
        { _id: 1 },
        { session: transactionSession },
      );
      expect(
        questModel.findOneAndUpdate.mock.calls[0][1].$set.audience,
      ).toEqual({
        kind: 'membership_tiers',
        tier_ids: [secondTierId.toHexString(), firstTierId.toHexString()],
      });
    });

    it('rejects a non-canonical membership tier id before entering the config fence', async () => {
      questModel.findById.mockReturnValue(makeQuery(futureQuest()));

      await expect(
        service.updateQuestTasks(questId, {
          ...config([]),
          audience: { kind: 'membership_tiers', tier_ids: ['gogopass'] },
        }),
      ).rejects.toMatchObject({
        status: 400,
        response: expect.objectContaining({
          code: 'QUEST_MEMBERSHIP_TIER_ID_INVALID',
        }),
      });
      expect(
        questTaskStateInspector.withTaskConfigEditFence,
      ).not.toHaveBeenCalled();
      expect(membershipTierModel.find).not.toHaveBeenCalled();
    });

    it.each(['missing', 'inactive'])(
      'rejects a newly selected %s membership tier before the quest write',
      async () => {
        const tierId = new Types.ObjectId();
        questModel.findById.mockReturnValue(makeQuery(futureQuest()));
        membershipTierModel.find.mockReturnValue(makeQuery([]));

        await expect(
          service.updateQuestTasks(questId, {
            ...config([]),
            audience: {
              kind: 'membership_tiers',
              tier_ids: [tierId.toHexString()],
            },
          }),
        ).rejects.toMatchObject({
          status: 400,
          response: expect.objectContaining({
            code: 'QUEST_MEMBERSHIP_TIERS_UNAVAILABLE',
            tier_ids: [tierId.toHexString()],
          }),
        });
        expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it('revalidates an unchanged selected tier when new task economics are saved', async () => {
      const tierId = new Types.ObjectId();
      const taskKey = 'task_membership_economics_1234';
      const existingTask = {
        ...referralTask(),
        task_key: taskKey,
        sort_order: 0,
        wording: 'Invite a friend',
      };
      const quest = futureQuest({
        audience: {
          kind: 'membership_tiers',
          tier_ids: [tierId.toHexString()],
        },
        tasks: [existingTask],
      });
      questModel.findById.mockReturnValue(makeQuery(quest));
      membershipTierModel.find.mockReturnValue(makeQuery([]));

      await expect(
        service.updateQuestTasks(questId, {
          ...config([referralTask({ task_key: taskKey, points: 75 })]),
          audience: {
            kind: 'membership_tiers',
            tier_ids: [tierId.toHexString()],
          },
        }),
      ).rejects.toMatchObject({
        status: 400,
        response: expect.objectContaining({
          code: 'QUEST_MEMBERSHIP_TIERS_UNAVAILABLE',
        }),
      });
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('allows a frozen wording-only edit when its unchanged selected tier is now unavailable', async () => {
      const tierId = new Types.ObjectId();
      const taskKey = 'task_frozen_membership_1234';
      const existingTask = {
        ...referralTask(),
        task_key: taskKey,
        sort_order: 0,
        wording: 'Invite a friend',
      };
      const quest = futureQuest({
        audience: {
          kind: 'membership_tiers',
          tier_ids: [tierId.toHexString()],
        },
        start_date: new Date('2020-01-01T00:00:00.000Z'),
        task_v2_state_frozen_at: new Date('2026-01-01T00:00:00.000Z'),
        tasks: [existingTask],
      });
      questModel.findById.mockReturnValue(makeQuery(quest));
      questModel.findOneAndUpdate.mockReturnValue(makeQuery(quest));

      await service.updateQuestTasks(questId, {
        ...config([
          referralTask({
            task_key: taskKey,
            wording_en: 'Invite one eligible friend',
          }),
        ]),
        audience: {
          kind: 'membership_tiers',
          tier_ids: [tierId.toHexString()],
        },
      });

      expect(membershipTierModel.find).not.toHaveBeenCalled();
      expect(questModel.findOneAndUpdate).toHaveBeenCalled();
    });

    it('rejects a client task key that does not belong to the quest', async () => {
      questModel.findById.mockReturnValue(makeQuery(futureQuest()));

      await expect(
        service.updateQuestTasks(
          questId,
          config([referralTask({ task_key: 'task_forged_key_12345' })]),
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: expect.stringContaining('task_key'),
      });
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    /**
     * Expectation changed deliberately: this used to assert that a STARTED
     * quest refused task edits, which is exactly the freeze operators hit when
     * trying to reprice a brand mid-campaign. Task economics now move while a
     * campaign runs; the fence that remains is settlement.
     */
    it('allows economic edits while the earning window is still open', async () => {
      const taskKey = 'task_existing_key_1234';
      const quest = futureQuest({
        start_date: new Date('2020-01-01T00:00:00.000Z'),
        end_date: new Date('2099-01-01T00:00:00.000Z'),
        tasks: [
          {
            ...referralTask(),
            task_key: taskKey,
            sort_order: 0,
            wording: 'Invite a friend',
          },
        ],
      });
      questModel.findById.mockReturnValue(makeQuery(quest));

      // The write itself may still fail on the mocked revision CAS; what this
      // pins is that the freeze no longer blocks it from being attempted.
      await service
        .updateQuestTasks(
          questId,
          config([referralTask({ task_key: taskKey, points: 75 })]),
        )
        .catch(() => undefined);

      expect(questModel.findOneAndUpdate).toHaveBeenCalled();
    });

    /**
     * Live editing is scoped to the task list. audience, reward_caps,
     * reward_model and timezone ride in the same payload, and the admin UI
     * keeps them on the strict flag — but a direct API call bypasses the UI, so
     * the refusal has to live here. Raising a cap mid-campaign would
     * retroactively change how much anyone could have earned.
     */
    it('given a running campaign > then a task-only edit is accepted but a reward-cap change is refused', async () => {
      const taskKey = 'task_existing_key_1234';
      const runningQuest = () =>
        futureQuest({
          start_date: new Date('2020-01-01T00:00:00.000Z'),
          end_date: new Date('2099-01-01T00:00:00.000Z'),
          audience: { kind: 'all' },
          reward_caps: { max_awards_per_user: 1, max_referrals_per_user: 20 },
          tasks: [
            {
              ...referralTask(),
              task_key: taskKey,
              sort_order: 0,
              wording: 'Invite a friend',
            },
          ],
        });

      questModel.findById.mockReturnValue(makeQuery(runningQuest()));
      await service
        .updateQuestTasks(
          questId,
          config([referralTask({ task_key: taskKey, points: 75 })]),
        )
        .catch(() => undefined);
      expect(questModel.findOneAndUpdate).toHaveBeenCalled();

      questModel.findOneAndUpdate.mockClear();
      questModel.findById.mockReturnValue(makeQuery(runningQuest()));
      await expect(
        service.updateQuestTasks(questId, {
          ...config([referralTask({ task_key: taskKey })]),
          reward_caps: {
            max_awards_per_user: 99,
            max_referrals_per_user: 20,
          },
        } as never),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({ code: 'QUEST_TASK_CONFIG_FROZEN' }),
      });
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();

      /*
       * The per-inviter referral cap (#2819) is frozen at start by the same
       * rule, unchanged: it is the ceiling entrants joined under, so neither
       * raising nor lowering it once the quest runs is allowed.
       */
      for (const cap of [21, 19]) {
        questModel.findById.mockReturnValue(makeQuery(runningQuest()));
        await expect(
          service.updateQuestTasks(questId, {
            ...config([referralTask({ task_key: taskKey })]),
            reward_caps: {
              max_awards_per_user: 1,
              max_referrals_per_user: cap,
            },
          } as never),
        ).rejects.toMatchObject({
          status: 409,
          response: expect.objectContaining({
            code: 'QUEST_TASK_CONFIG_FROZEN',
          }),
        });
      }
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('rejects economic edits once the earning window has closed with a stable 409 code', async () => {
      const taskKey = 'task_existing_key_1234';
      const quest = futureQuest({
        start_date: new Date('2020-01-01T00:00:00.000Z'),
        end_date: new Date('2020-12-31T00:00:00.000Z'),
        tasks: [
          {
            ...referralTask(),
            task_key: taskKey,
            sort_order: 0,
            wording: 'Invite a friend',
          },
        ],
      });
      questModel.findById.mockReturnValue(makeQuery(quest));

      await expect(
        service.updateQuestTasks(
          questId,
          config([referralTask({ task_key: taskKey, points: 75 })]),
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({ code: 'QUEST_TASK_CONFIG_FROZEN' }),
      });
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it.each(['has_outbox', 'has_progress', 'has_award'] as const)(
      'rejects economic edits when the inspector reports %s',
      async (effect) => {
        const taskKey = 'task_existing_key_1234';
        const quest = futureQuest({
          tasks: [
            {
              ...referralTask(),
              task_key: taskKey,
              sort_order: 0,
              wording: 'Invite a friend',
            },
          ],
        });
        questModel.findById.mockReturnValue(makeQuery(quest));
        questTaskStateInspector.withTaskConfigEditFence.mockImplementationOnce(
          async (_id, operation) =>
            operation({
              has_outbox: effect === 'has_outbox',
              has_progress: effect === 'has_progress',
              has_award: effect === 'has_award',
            }),
        );

        await expect(
          service.updateQuestTasks(
            questId,
            config([referralTask({ task_key: taskKey, points: 75 })]),
          ),
        ).rejects.toMatchObject({
          status: 409,
          response: expect.objectContaining({
            code: 'QUEST_TASK_CONFIG_FROZEN',
          }),
        });
      },
    );

    it('allows wording and notes edits after start and does not require the no-effect filter', async () => {
      const taskKey = 'task_existing_key_1234';
      const existingTask = {
        ...referralTask(),
        task_key: taskKey,
        sort_order: 0,
        wording: 'Invite a friend',
      };
      const quest = futureQuest({
        start_date: new Date('2020-01-01T00:00:00.000Z'),
        end_date: new Date('2099-01-01T00:00:00.000Z'),
        task_v2_state_frozen_at: new Date('2026-01-01T00:00:00.000Z'),
        tasks: [existingTask],
      });
      questModel.findById.mockReturnValue(makeQuery(quest));
      questModel.findOneAndUpdate.mockReturnValue(makeQuery(quest));

      await service.updateQuestTasks(
        questId,
        config([
          referralTask({
            task_key: taskKey,
            wording_en: 'Invite one friend',
            notes: 'Copy reviewed',
          }),
        ]),
      );

      const [filter, update] = questModel.findOneAndUpdate.mock.calls[0];
      expect(filter).toEqual({
        _id: new Types.ObjectId(questId),
        config_revision: 0,
      });
      expect(update.$set.tasks[0]).toEqual(
        expect.objectContaining({
          task_key: taskKey,
          points: 50,
          wording_en: 'Invite one friend',
          notes: 'Copy reviewed',
        }),
      );
    });

    it('fails closed for task_v2 when the state inspector is unavailable', async () => {
      questModel.findById.mockReturnValue(makeQuery(futureQuest()));
      (
        service as unknown as { questTaskStateInspector?: unknown }
      ).questTaskStateInspector = undefined;

      await expect(
        service.updateQuestTasks(questId, config([referralTask()])),
      ).rejects.toMatchObject({
        status: 503,
        response: expect.objectContaining({
          code: 'QUEST_TASK_STATE_INSPECTOR_UNAVAILABLE',
        }),
      });
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it.each(['feature_disabled', 'unsupported_mongo_topology'])(
      'does not mutate task-v2 config when the engine reports %s',
      async (reason) => {
        questModel.findById.mockReturnValue(makeQuery(futureQuest()));
        questTaskStateInspector.withTaskConfigEditFence.mockRejectedValueOnce(
          new HttpException(
            {
              code: 'QUEST_TASK_V2_UNAVAILABLE',
              message: `Task-v2 unavailable: ${reason}`,
            },
            503,
          ),
        );

        await expect(
          service.updateQuestTasks(questId, config([referralTask()])),
        ).rejects.toMatchObject({
          status: 503,
          response: expect.objectContaining({
            code: 'QUEST_TASK_V2_UNAVAILABLE',
          }),
        });
        expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(offerModel.bulkWrite).not.toHaveBeenCalled();
      },
    );

    it('returns a stable revision conflict before writing stale state', async () => {
      questModel.findById.mockReturnValue(
        makeQuery(futureQuest({ config_revision: 3 })),
      );

      await expect(
        service.updateQuestTasks(questId, config([referralTask()], 2)),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'QUEST_CONFIG_REVISION_CONFLICT',
        }),
      });
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });

  describe('quest task read and projection isolation', () => {
    const questId = new Types.ObjectId().toHexString();
    const offerObjectId = new Types.ObjectId();

    it('includes a future quest in GET admin-get-quest (no date filter) (#4246)', async () => {
      const futureStart = new Date('2099-06-01T00:00:00.000Z');
      questModel.find.mockReturnValue(
        makeQuery([
          {
            _id: questId,
            name: 'Future month',
            start_date: futureStart,
            end_date: new Date('2099-07-01T00:00:00.000Z'),
            tasks: [],
          },
        ]),
      );

      const quests = await service.getQuestAdmin();
      expect(quests).toHaveLength(1);
      expect(quests[0]).toEqual(
        expect.objectContaining({
          _id: expect.anything(),
          start_date: futureStart,
        }),
      );
      expect(new Date(quests[0].start_date).getTime()).toBeGreaterThan(
        Date.now(),
      );
    });

    it('getQuestLiveScoring > given no provisional score module > then 503 with score-status words (#4246)', async () => {
      await expect(service.getQuestLiveScoring(questId)).rejects.toMatchObject({
        status: 503,
        message: 'Quest provisional score status is unavailable',
      });
    });

    it('maps a missing-model legacy offer task to canonical brand_purchase on read', async () => {
      questModel.find.mockReturnValue(
        makeQuery([
          {
            _id: questId,
            start_date: new Date('2099-01-01T00:00:00.000Z'),
            end_date: new Date('2099-02-01T00:00:00.000Z'),
            tasks: [
              {
                offer: offerObjectId,
                offer_id: 101,
                merchant_id: 1001,
                extra_point: 50,
                sort_order: 4,
                enabled: true,
                wording: 'Legacy',
              },
            ],
          },
        ]),
      );

      const [quest] = await service.getQuestAdmin();

      expect(quest).toEqual(
        expect.objectContaining({
          reward_model: 'legacy_v1',
          config_revision: 0,
          timezone: 'Asia/Bangkok',
          tasks: [
            expect.objectContaining({
              task_key: expect.stringMatching(/^task_/),
              task_type: 'brand_purchase',
              points: 50,
              extra_point: 50,
              sort_order: 4,
              wording: 'Legacy',
            }),
          ],
        }),
      );
    });

    it('removes revision command secrets and actor identifiers from admin quest reads', async () => {
      questModel.find.mockReturnValue(
        makeQuery([
          {
            _id: questId,
            start_date: new Date('2099-01-01T00:00:00.000Z'),
            end_date: new Date('2099-02-01T00:00:00.000Z'),
            revision_reason: 'Visible operator context',
            revision_request_key: 'private-revision-command',
            revision_payload_hash: 'a'.repeat(64),
            publish_request_key: 'private-publish-command',
            publish_payload_hash: 'b'.repeat(64),
            revision_created_by: 'private-creator-id',
            published_by: 'private-publisher-id',
            banner_assets: {
              banner_en: {
                url: 'https://cdn.example/banner.png',
                owner_key: 'private-owner',
                object_key: 'private/object.png',
              },
            },
            media_command_key: 'private-media-command',
            media_attempt_token: 'private-media-attempt',
            qa_marker: 'private-qa-marker',
            legacy_payout_config_checksum: 'c'.repeat(64),
            legacy_payout_resolution_command_key: 'private-payout-command',
            legacy_payout_resolution_plan_checksum: 'd'.repeat(64),
            tasks: [],
          },
        ]),
      );

      const [quest] = await service.getQuestAdmin();

      expect(quest).toEqual(
        expect.objectContaining({
          revision_reason: 'Visible operator context',
        }),
      );
      expect(quest).not.toHaveProperty('revision_request_key');
      expect(quest).not.toHaveProperty('revision_payload_hash');
      expect(quest).not.toHaveProperty('publish_request_key');
      expect(quest).not.toHaveProperty('publish_payload_hash');
      expect(quest).not.toHaveProperty('revision_created_by');
      expect(quest).not.toHaveProperty('published_by');
      expect(quest).not.toHaveProperty('banner_assets');
      expect(quest).not.toHaveProperty('media_command_key');
      expect(quest).not.toHaveProperty('media_attempt_token');
      expect(quest).not.toHaveProperty('qa_marker');
      expect(quest).not.toHaveProperty('legacy_payout_config_checksum');
      expect(quest).not.toHaveProperty('legacy_payout_resolution_command_key');
      expect(quest).not.toHaveProperty(
        'legacy_payout_resolution_plan_checksum',
      );
    });

    it('does not fall back to global offer bonuses for task_v2 referral-only quests', async () => {
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'task_v2',
          tasks: [
            {
              task_key: 'task_referral_key_1234',
              task_type: 'friend_referral',
              completion_rule: 'account_created',
              points: 50,
              enabled: true,
            },
          ],
        }),
      );
      offerModel.find.mockReturnValue(
        makeQuery([{ merchant_id: 9999, extra_point: 999 }]),
      );

      await expect(
        (
          service as unknown as {
            getQuestExtraPointTasksForRange: (
              start: string,
              end: string,
            ) => Promise<unknown[]>;
          }
        ).getQuestExtraPointTasksForRange('2026-07-01', '2026-07-31'),
      ).resolves.toEqual([]);
      // Bangkok day bounds rather than UTC midnight — see
      // quest-range-containment.ts. Quest.timezone is pinned to 'Asia/Bangkok'
      // (UTC+7), so 1 Jul closes at 16:59:59.999Z and 31 Jul opens at
      // 2026-07-30T17:00:00.000Z. Parsing these as UTC missed a quest stored at
      // Bangkok-local midnight by seven hours.
      // Pinned to GGQ: this lookup feeds the public leaderboard and the frozen
      // payout manifest, and both take the newest quest covering the range. A
      // sponsor quest may cover the same dates and would usually be newer.
      expect(questModel.findOne).toHaveBeenCalledWith({
        quest_type: { $in: ['ggq', null] },
        publication_status: { $ne: 'draft' },
        start_date: { $lte: new Date('2026-07-01T16:59:59.999Z') },
        end_date: { $gte: new Date('2026-07-30T17:00:00.000Z') },
      });
      expect(offerModel.find).not.toHaveBeenCalled();
    });

    // This list feeds getQuestRankListOfPoint, which feeds frozen payout
    // manifests. The first case is the production state today (7 quests, all
    // with zero stored tasks, verified 2026-08-01) and must not move.
    const extraPointTasksForRange = () =>
      (
        service as unknown as {
          getQuestExtraPointTasksForRange: (
            start: string,
            end: string,
          ) => Promise<unknown[]>;
        }
      ).getQuestExtraPointTasksForRange('2026-07-01', '2026-07-31');

    /**
     * The same suppression list the customer catalogue reads. This list feeds
     * frozen payout manifests, so a brand hidden on screen but still priced
     * here would pay real money for a row nobody was shown.
     */
    it('given a hidden backup brand > then it is not priced', async () => {
      const hidden = '68e360b9d1a55e0e7f455bb9';
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'legacy_v1',
          tasks: [],
          hidden_backup_offer_ids: [hidden],
        }),
      );
      offerModel.find.mockImplementation((filter: Record<string, any>) => {
        const excluded = new Set(
          (filter?._id?.$nin ?? []).map((id: unknown) => String(id)),
        );
        return makeQuery(
          [
            { _id: hidden, merchant_id: 1, extra_point: 50 },
            {
              _id: '68e360b9d1a55e0e7f455bba',
              merchant_id: 2,
              extra_point: 50,
            },
          ]
            .filter((row) => !excluded.has(String(row._id)))
            .map(({ merchant_id, extra_point }) => ({
              merchant_id,
              extra_point,
            })),
        );
      });

      await expect(extraPointTasksForRange()).resolves.toEqual([
        { merchant_id: 2, extra_point: 50 },
      ]);
    });

    it('given a brand the partner forbids cashback on > then it is not priced (#3118)', async () => {
      questModel.findOne.mockReturnValue(
        makeQuery({ _id: questId, reward_model: 'legacy_v1', tasks: [] }),
      );
      const rows = [
        { merchant_id: 1, extra_point: 50, cashback_allowed: false },
        { merchant_id: 2, extra_point: 50 },
        { merchant_id: 3, extra_point: 50, cashback_allowed: null },
      ];
      // Honours only the cashback clause the lookup sends, then projects the
      // two fields the service selects.
      offerModel.find.mockImplementation((filter: Record<string, any>) =>
        makeQuery(
          rows
            .filter(
              (row) =>
                !('cashback_allowed' in filter) ||
                matchesMongoFilter(
                  { cashback_allowed: filter.cashback_allowed },
                  row,
                ),
            )
            .map(({ merchant_id, extra_point }) => ({
              merchant_id,
              extra_point,
            })),
        ),
      );

      await expect(extraPointTasksForRange()).resolves.toEqual([
        { merchant_id: 2, extra_point: 50 },
        { merchant_id: 3, extra_point: 50 },
      ]);
    });

    it('given a legacy quest storing no tasks > then the live offer catalogue passes through unchanged', async () => {
      questModel.findOne.mockReturnValue(
        makeQuery({ _id: questId, reward_model: 'legacy_v1', tasks: [] }),
      );
      offerModel.find.mockReturnValue(
        makeQuery([
          { merchant_id: 1, extra_point: 50 },
          { merchant_id: 2, extra_point: 50 },
        ]),
      );

      await expect(extraPointTasksForRange()).resolves.toEqual([
        { merchant_id: 1, extra_point: 50 },
        { merchant_id: 2, extra_point: 50 },
      ]);
    });

    describe('copying task points onto brands while a quest runs', () => {
      const mirror = (quest: Record<string, unknown>, tasks: unknown[]) =>
        (
          service as unknown as {
            mirrorActiveQuestExtraPoints: (
              quest: Record<string, unknown>,
              tasks: unknown[],
            ) => Promise<void>;
          }
        ).mirrorActiveQuestExtraPoints(quest, tasks);
      const shopee = new Types.ObjectId();
      const central = new Types.ObjectId();
      const runningQuest = (start: string, end: string) => ({
        start_date: new Date(start),
        end_date: new Date(end),
        tasks: [{ task_type: 'brand_purchase', enabled: true, offer: central }],
      });
      const nextTasks = [
        {
          task_type: 'brand_purchase',
          enabled: true,
          offer: shopee,
          extra_point: 200,
        },
      ];

      afterEach(() => jest.useRealTimers());

      it('given the January 2027 quest running > then no brand is written', async () => {
        jest.useFakeTimers({ now: new Date('2027-01-15T05:00:00.000Z') });
        offerModel.updateMany = jest.fn().mockResolvedValue({});
        offerModel.bulkWrite = jest.fn().mockResolvedValue({});

        await mirror(
          runningQuest('2026-12-31T17:00:00.000Z', '2027-01-31T16:59:59.999Z'),
          nextTasks,
        );

        expect(offerModel.updateMany).not.toHaveBeenCalled();
        expect(offerModel.bulkWrite).not.toHaveBeenCalled();
      });

      it('given the December 2026 quest running > then brands are still written as before', async () => {
        jest.useFakeTimers({ now: new Date('2026-12-15T05:00:00.000Z') });
        offerModel.updateMany = jest.fn().mockResolvedValue({});
        offerModel.bulkWrite = jest.fn().mockResolvedValue({});

        await mirror(
          runningQuest('2026-11-30T17:00:00.000Z', '2026-12-31T16:59:59.999Z'),
          nextTasks,
        );

        expect(offerModel.updateMany).toHaveBeenCalledWith(
          { _id: { $in: [central] } },
          { $set: { extra_point: 1 } },
          {},
        );
        expect(offerModel.bulkWrite).toHaveBeenCalled();
      });
    });

    // Product rule, 6 Dec 2026: from the January 2027 GGQ only that month's
    // task brands give extra points. A brand's own extra_point never pays.
    describe('given a quest starting on or after 1 Jan 2027 Bangkok', () => {
      const januaryStart = new Date('2026-12-31T17:00:00.000Z');

      it('given task brands and other brands with their own extra points > then only the task brands are priced', async () => {
        questModel.findOne.mockReturnValue(
          makeQuery({
            _id: questId,
            reward_model: 'legacy_v1',
            start_date: januaryStart,
            tasks: [
              {
                task_type: 'brand_purchase',
                merchant_id: 1,
                points: 200,
                enabled: true,
              },
            ],
          }),
        );
        offerModel.find.mockReturnValue(
          makeQuery([
            { merchant_id: 1, extra_point: 50 },
            { merchant_id: 2, extra_point: 150 },
          ]),
        );

        await expect(extraPointTasksForRange()).resolves.toEqual([
          { merchant_id: 1, extra_point: 200 },
        ]);
        expect(offerModel.find).not.toHaveBeenCalled();
      });

      it('given two task brands with the same merchant > then that merchant is priced once, at its higher points', async () => {
        questModel.findOne.mockReturnValue(
          makeQuery({
            _id: questId,
            reward_model: 'legacy_v1',
            start_date: januaryStart,
            tasks: [
              {
                task_type: 'brand_purchase',
                merchant_id: 10,
                points: 100,
                enabled: true,
                sort_order: 0,
              },
              {
                task_type: 'brand_purchase',
                merchant_id: 10,
                points: 200,
                enabled: true,
                sort_order: 1,
              },
            ],
          }),
        );

        await expect(extraPointTasksForRange()).resolves.toEqual([
          { merchant_id: 10, extra_point: 200 },
        ]);
      });

      it('given no task brands > then no brand is priced', async () => {
        questModel.findOne.mockReturnValue(
          makeQuery({
            _id: questId,
            reward_model: 'legacy_v1',
            start_date: januaryStart,
            tasks: [],
          }),
        );
        offerModel.find.mockReturnValue(
          makeQuery([{ merchant_id: 2, extra_point: 150 }]),
        );

        await expect(extraPointTasksForRange()).resolves.toEqual([]);
      });

      it('given a quest starting one millisecond before > then other brands still pay as before', async () => {
        questModel.findOne.mockReturnValue(
          makeQuery({
            _id: questId,
            reward_model: 'legacy_v1',
            start_date: new Date(januaryStart.getTime() - 1),
            tasks: [],
          }),
        );
        offerModel.find.mockReturnValue(
          makeQuery([{ merchant_id: 2, extra_point: 150 }]),
        );

        await expect(extraPointTasksForRange()).resolves.toEqual([
          { merchant_id: 2, extra_point: 150 },
        ]);
      });
    });

    // Review round 1: a missed covering quest, or the gap between two GGQs,
    // has no quest start to read, so the range start decides instead. A 2027
    // range must never fall back to every brand's own extra_point.
    describe('given no quest covers the range', () => {
      const forRange = (start: string, end: string) =>
        (
          service as unknown as {
            getQuestExtraPointTasksForRange: (
              start: string,
              end: string,
            ) => Promise<unknown[]>;
          }
        ).getQuestExtraPointTasksForRange(start, end);

      beforeEach(() => {
        questModel.findOne.mockReturnValue(makeQuery(null));
        offerModel.find.mockReturnValue(
          makeQuery([{ merchant_id: 2, extra_point: 150 }]),
        );
      });

      it('given a range starting 1 Jan 2027 > then no brand is priced and no brand number is read', async () => {
        await expect(forRange('2027-01-01', '2027-01-31')).resolves.toEqual([]);
        expect(offerModel.find).not.toHaveBeenCalled();
      });

      it('given a range starting 31 Dec 2026 > then brands with their own extra points still pay as before', async () => {
        await expect(forRange('2026-12-31', '2027-01-31')).resolves.toEqual([
          { merchant_id: 2, extra_point: 150 },
        ]);
      });
    });

    it('given a legacy quest with partial task coverage > then the task prices its merchant and uncovered offer merchants still pay', async () => {
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'legacy_v1',
          tasks: [
            {
              task_type: 'brand_purchase',
              merchant_id: 1,
              points: 70,
              sort_order: 1,
              enabled: true,
            },
          ],
        }),
      );
      offerModel.find.mockReturnValue(
        makeQuery([
          { merchant_id: 1, extra_point: 50 },
          { merchant_id: 2, extra_point: 50 },
        ]),
      );

      // The old all-or-nothing rule dropped merchant 2 entirely here.
      await expect(extraPointTasksForRange()).resolves.toEqual([
        { merchant_id: 1, extra_point: 70 },
        { merchant_id: 2, extra_point: 50 },
      ]);
    });

    it('includes only brand_purchase tasks in deeplink summaries', async () => {
      questModel.findById.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'task_v2',
          tasks: [
            {
              task_key: 'task_referral_key_1234',
              task_type: 'friend_referral',
              completion_rule: 'account_created',
              points: 50,
              enabled: true,
            },
            {
              task_key: 'task_brand_key_1234567',
              task_type: 'brand_purchase',
              offer: {
                _id: offerObjectId,
                offer_name_display: 'Brand',
                tracking_link: 'https://shop.example',
              },
              offer_id: 101,
              merchant_id: 1001,
              points: 75,
              extra_point: 75,
              sort_order: 1,
              enabled: true,
            },
          ],
        }),
      );
      deeplinkModel.aggregate.mockResolvedValue([]);

      const result = await service.getQuestTaskDeeplinkSummary(questId);

      expect(deeplinkModel.aggregate.mock.calls[0][0][0].$match).toEqual({
        $or: [{ offer_id: 101, merchant_id: 1001 }],
      });
      expect(result.data).toHaveLength(1);
      expect(result.data[0]).toEqual(
        expect.objectContaining({
          offer_id: 101,
          merchant_id: 1001,
          extra_point: 75,
        }),
      );
    });
  });

  describe('updateQuestRewards', () => {
    /**
     * A prize that is already saved is fixed once the quest runs (2 Sep 2026).
     * The previous rule let it move behind a confirmation, which asks whether
     * the operator meant to break the promise rather than stopping them — and
     * the member whose prize changed never saw the dialog.
     */
    it('given a running quest > then an existing prize cannot be repriced', async () => {
      const questId = new Types.ObjectId();
      const running = {
        _id: questId,
        config_revision: 0,
        reward_model: 'legacy_v1',
        start_date: new Date(Date.now() - 86_400_000),
        end_date: new Date(Date.now() + 86_400_000),
        rewards: [
          { rank: 1, reward: 3000, currency: 'THB' },
          { rank: 2, reward: 2000, currency: 'THB' },
        ],
      };
      questModel.findById.mockReturnValue(makeQuery(running));

      await expect(
        service.updateQuestRewards(String(questId), {
          expected_config_revision: 0,
          rewards: [
            { rank: 1, reward: 3000, currency: 'THB' },
            { rank: 2, reward: 500, currency: 'THB' },
          ],
          reward_distribution_mode: 'campaign_end',
          reward_distribution_delay_days: 0,
          acknowledge_live_reward_change: true,
        } as never),
      ).rejects.toThrow(/rank 2 cannot be changed/i);
    });

    it('given a running quest > then adding a prize is still allowed', async () => {
      // Sponsor money arriving mid-quest is a real reason to extend the table,
      // and a new rank takes nothing from anyone already competing.
      const questId = new Types.ObjectId();
      const running = {
        _id: questId,
        config_revision: 0,
        reward_model: 'legacy_v1',
        start_date: new Date(Date.now() - 86_400_000),
        end_date: new Date(Date.now() + 86_400_000),
        rewards: [{ rank: 1, reward: 3000, currency: 'THB' }],
      };
      questModel.findById.mockReturnValue(makeQuery(running));
      questModel.findOneAndUpdate.mockReturnValue(
        makeQuery({
          ...running,
          rewards: [
            { rank: 1, reward: 3000, currency: 'THB' },
            { rank: 2, reward: 1000, currency: 'THB' },
          ],
        }),
      );

      await expect(
        service.updateQuestRewards(String(questId), {
          expected_config_revision: 0,
          rewards: [
            { rank: 1, reward: 3000, currency: 'THB' },
            { rank: 2, reward: 1000, currency: 'THB' },
          ],
          reward_distribution_mode: 'campaign_end',
          reward_distribution_delay_days: 0,
          acknowledge_live_reward_change: true,
        } as never),
      ).resolves.toBeDefined();
    });

    it('given a quest that has not started > then prizes stay fully editable', async () => {
      // The lock exists because entrants are competing. Before launch nobody is.
      const questId = new Types.ObjectId();
      const scheduled = {
        _id: questId,
        config_revision: 0,
        reward_model: 'legacy_v1',
        start_date: new Date(Date.now() + 86_400_000),
        end_date: new Date(Date.now() + 172_800_000),
        rewards: [{ rank: 1, reward: 3000, currency: 'THB' }],
      };
      questModel.findById.mockReturnValue(makeQuery(scheduled));
      questModel.findOneAndUpdate.mockReturnValue(
        makeQuery({
          ...scheduled,
          rewards: [{ rank: 1, reward: 9999, currency: 'THB' }],
        }),
      );

      await expect(
        service.updateQuestRewards(String(questId), {
          expected_config_revision: 0,
          rewards: [{ rank: 1, reward: 9999, currency: 'THB' }],
          reward_distribution_mode: 'campaign_end',
          reward_distribution_delay_days: 0,
        } as never),
      ).resolves.toBeDefined();
    });

    const questId = new Types.ObjectId().toHexString();

    /**
     * A quest with no prizes still runs and still counts points, so members
     * compete for nothing. The admin form already shows "needs at least 1
     * funded prize tier", but that rule lived only in the browser — the server
     * accepted an empty list, which is how a live quest can end up with a
     * leaderboard and nothing to win.
     */
    it('updateQuestRewards > given no prizes > then it refuses before writing', async () => {
      await expect(
        service.updateQuestRewards(questId, {
          expected_config_revision: 0,
          rewards: [],
        }),
      ).rejects.toMatchObject({
        status: 400,
        response: expect.objectContaining({
          message:
            'A quest needs at least one prize. Add a prize before saving.',
        }),
      });

      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    /**
     * Places lowered from 1000 to 100 (operator decision, 1 Sep 2026). A
     * thousand prize places was never reachable in a real campaign and made
     * a mistyped place look plausible.
     */
    it('updateQuestRewards > given a prize place above 100 > then it refuses', async () => {
      await expect(
        service.updateQuestRewards(questId, {
          expected_config_revision: 0,
          rewards: [{ rank: 101, reward: 1000, currency: 'THB' }],
        }),
      ).rejects.toMatchObject({
        response: 'Prize place must be between 1 and 100.',
      });

      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('updateQuestRewards > given place 100 > then the place itself is accepted', async () => {
      // The boundary is inclusive; only 101 is out.
      await expect(
        service.updateQuestRewards(questId, {
          expected_config_revision: 0,
          rewards: [{ rank: 100, reward: 1000, currency: 'THB' }],
        }),
      ).rejects.not.toMatchObject({
        response: 'Prize place must be between 1 and 100.',
      });
    });

    it('updateQuestRewards > given duplicate ranks > then it rejects before writing', async () => {
      await expect(
        service.updateQuestRewards(questId, {
          expected_config_revision: 0,
          rewards: [
            { rank: 1, reward: 1200, currency: 'THB' },
            { rank: 1, reward: 800, currency: 'THB' },
          ],
        }),
      ).rejects.toThrow(HttpException);

      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('updateQuestRewards > given valid rewards > then it stores them sorted by rank', async () => {
      const endDate = new Date('2026-06-30T00:00:00.000Z');
      questModel.findById.mockReturnValue(
        makeQuery({
          _id: questId,
          start_date: new Date('2099-06-01T00:00:00.000Z'),
          end_date: endDate,
        }),
      );
      questModel.findOneAndUpdate.mockReturnValue(
        makeQuery({
          _id: questId,
          revision_request_key: 'private-reward-command',
          publish_payload_hash: 'b'.repeat(64),
          banner_assets: { banner_en: { owner_key: 'private-owner' } },
          rewards: [
            { rank: 1, reward: 1200, currency: 'THB' },
            { rank: 2, reward: 800, currency: 'THB' },
          ],
        }),
      );

      const result = await service.updateQuestRewards(questId, {
        expected_config_revision: 0,
        rewards: [
          { rank: 2, reward: 800, currency: 'THB' },
          { rank: 1, reward: 1200, currency: 'THB' },
        ],
      });
      expect(result).not.toHaveProperty('revision_request_key');
      expect(result).not.toHaveProperty('publish_payload_hash');
      expect(result).not.toHaveProperty('banner_assets');

      expect(questModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: new Types.ObjectId(questId),
          start_date: { $gt: expect.any(Date) },
          $or: [
            { config_revision: 0 },
            { config_revision: { $exists: false } },
          ],
        },
        {
          $set: {
            rewards: [
              { rank: 1, reward: 1200, currency: 'THB' },
              { rank: 2, reward: 800, currency: 'THB' },
            ],
            reward_distribution_mode: 'campaign_end',
            reward_distribution_delay_days: 0,
            reward_distribution_scheduled_at: endDate,
          },
          $inc: { config_revision: 1 },
        },
        { returnDocument: 'after' },
      );
    });

    it('updateQuestRewards > given delayed automatic distribution > then it stores the scheduled payout date', async () => {
      questModel.findById.mockReturnValue(
        makeQuery({
          _id: questId,
          start_date: new Date('2099-06-01T00:00:00.000Z'),
          end_date: new Date('2026-06-30T00:00:00.000Z'),
        }),
      );
      questModel.findOneAndUpdate.mockReturnValue(makeQuery({ _id: questId }));

      await service.updateQuestRewards(questId, {
        expected_config_revision: 0,
        reward_distribution_mode: 'after_days',
        reward_distribution_delay_days: 7,
        rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
      });

      expect(questModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: new Types.ObjectId(questId),
          start_date: { $gt: expect.any(Date) },
          $or: [
            { config_revision: 0 },
            { config_revision: { $exists: false } },
          ],
        },
        {
          $set: {
            rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
            reward_distribution_mode: 'after_days',
            reward_distribution_delay_days: 7,
            reward_distribution_scheduled_at: new Date(
              '2026-07-07T00:00:00.000Z',
            ),
          },
          $inc: { config_revision: 1 },
        },
        { returnDocument: 'after' },
      );
    });

    it('requires a revision to remain draft in the reward-economic CAS', async () => {
      const sourceId = new Types.ObjectId();
      questModel.findById.mockReturnValue(
        makeQuery({
          _id: questId,
          revision_of: sourceId,
          publication_status: 'draft',
          config_revision: 2,
          reward_model: 'legacy_v1',
          start_date: new Date('2099-06-01T00:00:00.000Z'),
          end_date: new Date('2099-06-30T00:00:00.000Z'),
          rewards: [],
        }),
      );
      questModel.findOneAndUpdate.mockReturnValue(makeQuery({ _id: questId }));

      await service.updateQuestRewards(questId, {
        expected_config_revision: 2,
        rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
      });

      expect(questModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          publication_status: 'draft',
          start_date: { $gt: expect.any(Date) },
        }),
        expect.any(Object),
        expect.any(Object),
      );
    });

    it('updateQuestRewards > given after-days distribution with zero delay > then it rejects before writing', async () => {
      questModel.findById.mockReturnValue(
        makeQuery({
          _id: questId,
          end_date: new Date('2026-06-30T00:00:00.000Z'),
        }),
      );

      await expect(
        service.updateQuestRewards(questId, {
          expected_config_revision: 0,
          reward_distribution_mode: 'after_days',
          reward_distribution_delay_days: 0,
          rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
        }),
      ).rejects.toThrow(HttpException);

      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('fences task-v2 reward economics and increments the shared config revision', async () => {
      const endDate = new Date('2099-06-30T00:00:00.000Z');
      questModel.findById.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'task_v2',
          config_revision: 4,
          start_date: new Date('2099-06-01T00:00:00.000Z'),
          end_date: endDate,
          rewards: [],
          reward_distribution_mode: 'campaign_end',
          reward_distribution_delay_days: 0,
          reward_distribution_scheduled_at: endDate,
        }),
      );
      questModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: questId, config_revision: 5 }),
      );

      await service.updateQuestRewards(questId, {
        expected_config_revision: 4,
        rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
        reward_distribution_mode: 'campaign_end',
        reward_distribution_delay_days: 0,
      });

      expect(
        questTaskStateInspector.withTaskConfigEditFence,
      ).toHaveBeenCalledWith(questId, expect.any(Function), {
        start_at: new Date('2099-06-01T00:00:00.000Z'),
        end_at: endDate,
      });
      expect(questModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: new Types.ObjectId(questId),
          config_revision: 4,
          start_date: { $gt: expect.any(Date) },
          $or: [
            { task_v2_state_frozen_at: { $exists: false } },
            { task_v2_state_frozen_at: null },
          ],
        }),
        {
          $set: expect.objectContaining({
            rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
          }),
          $inc: { config_revision: 1 },
        },
        { returnDocument: 'after' },
      );
    });

    it('returns an unchanged task-v2 reward config without a fence or revision write', async () => {
      const endDate = new Date('2099-06-30T00:00:00.000Z');
      const quest = {
        _id: questId,
        reward_model: 'task_v2',
        config_revision: 4,
        start_date: new Date('2099-06-01T00:00:00.000Z'),
        end_date: endDate,
        rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
        reward_distribution_mode: 'campaign_end',
        reward_distribution_delay_days: 0,
        reward_distribution_scheduled_at: endDate,
        revision_request_key: 'private-reward-command',
        banner_assets: { banner_en: { owner_key: 'private-owner' } },
      };
      questModel.findById.mockReturnValue(makeQuery(quest));

      const result = await service.updateQuestRewards(questId, {
        expected_config_revision: 4,
        rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
        reward_distribution_mode: 'campaign_end',
        reward_distribution_delay_days: 0,
      });
      expect(result).toEqual(
        expect.objectContaining({ _id: questId, config_revision: 4 }),
      );
      expect(result).not.toHaveProperty('revision_request_key');
      expect(result).not.toHaveProperty('banner_assets');

      expect(
        questTaskStateInspector.withTaskConfigEditFence,
      ).not.toHaveBeenCalled();
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('rejects a legacy reward edit after immutable manifest resolution begins', async () => {
      const endDate = new Date('2099-06-30T00:00:00.000Z');
      questModel.findById.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'legacy_v1',
          config_revision: 4,
          start_date: new Date('2099-06-01T00:00:00.000Z'),
          end_date: endDate,
          rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
          reward_distribution_mode: 'campaign_end',
          reward_distribution_delay_days: 0,
          reward_distribution_scheduled_at: endDate,
          legacy_payout_resolution_started_at: new Date(
            '2026-07-17T00:00:00.000Z',
          ),
        }),
      );

      await expect(
        service.updateQuestRewards(questId, {
          expected_config_revision: 4,
          rewards: [{ rank: 1, reward: 9999, currency: 'THB' }],
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('rejects reward economics after a legacy quest starts', async () => {
      const endDate = new Date('2099-06-30T00:00:00.000Z');
      questModel.findById.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'legacy_v1',
          config_revision: 4,
          start_date: new Date('2020-06-01T00:00:00.000Z'),
          end_date: endDate,
          rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
          reward_distribution_mode: 'campaign_end',
          reward_distribution_delay_days: 0,
          reward_distribution_scheduled_at: endDate,
        }),
      );

      // Refused outright since 2 Sep 2026. This used to be a confirmation
      // prompt, which asked whether the operator MEANT to reprice a prize
      // people were already competing for rather than stopping them.
      await expect(
        service.updateQuestRewards(questId, {
          expected_config_revision: 4,
          rewards: [{ rank: 1, reward: 9999, currency: 'THB' }],
        }),
      ).rejects.toMatchObject({
        status: 400,
        response: expect.objectContaining({
          message: expect.stringMatching(/rank 1 cannot be changed/i),
        }),
      });
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given an acknowledged ADDED prize on a running legacy quest > then the write is attempted', async () => {
      const endDate = new Date('2099-06-30T00:00:00.000Z');
      questModel.findById.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'legacy_v1',
          config_revision: 4,
          start_date: new Date('2020-06-01T00:00:00.000Z'),
          end_date: endDate,
          rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
          reward_distribution_mode: 'campaign_end',
          reward_distribution_delay_days: 0,
          reward_distribution_scheduled_at: endDate,
        }),
      );

      // Rank 1 is left exactly as saved; rank 2 is new. Adding takes nothing
      // from anyone already competing, so it is the one live change allowed —
      // and it still carries the acknowledgement.
      await service
        .updateQuestRewards(questId, {
          expected_config_revision: 4,
          rewards: [
            { rank: 1, reward: 1200, currency: 'THB' },
            { rank: 2, reward: 500, currency: 'THB' },
          ],
          acknowledge_live_reward_change: true,
        })
        .catch(() => undefined);

      expect(questModel.findOneAndUpdate).toHaveBeenCalled();
    });

    it('given a closed window > then acknowledgement does not unlock reward changes', async () => {
      questModel.findById.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'legacy_v1',
          config_revision: 4,
          start_date: new Date('2020-06-01T00:00:00.000Z'),
          end_date: new Date('2020-06-30T00:00:00.000Z'),
          rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
          reward_distribution_mode: 'campaign_end',
          reward_distribution_delay_days: 0,
        }),
      );

      // An ADD, so the prize lock is satisfied and the settlement fence is
      // what has to refuse it. Changing rank 1 would be caught earlier and
      // would no longer prove anything about the closed window.
      await expect(
        service.updateQuestRewards(questId, {
          expected_config_revision: 4,
          rewards: [
            { rank: 1, reward: 1200, currency: 'THB' },
            { rank: 2, reward: 500, currency: 'THB' },
          ],
          acknowledge_live_reward_change: true,
        }),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          freeze_reason: 'QUEST_ECONOMICS_WINDOW_CLOSED',
        }),
      });
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it.each(['has_outbox', 'has_progress', 'has_award'] as const)(
      'rejects task-v2 reward changes when the inspector reports %s',
      async (effect) => {
        const endDate = new Date('2099-06-30T00:00:00.000Z');
        questModel.findById.mockReturnValue(
          makeQuery({
            _id: questId,
            reward_model: 'task_v2',
            config_revision: 2,
            start_date: new Date('2099-06-01T00:00:00.000Z'),
            end_date: endDate,
            rewards: [],
            reward_distribution_mode: 'campaign_end',
            reward_distribution_delay_days: 0,
            reward_distribution_scheduled_at: endDate,
          }),
        );
        questTaskStateInspector.withTaskConfigEditFence.mockImplementationOnce(
          async (_id, operation) =>
            operation({
              has_outbox: effect === 'has_outbox',
              has_progress: effect === 'has_progress',
              has_award: effect === 'has_award',
            }),
        );

        await expect(
          service.updateQuestRewards(questId, {
            expected_config_revision: 2,
            rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
          }),
        ).rejects.toMatchObject({
          status: 409,
          response: expect.objectContaining({
            code: 'QUEST_TASK_CONFIG_FROZEN',
          }),
        });
        expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );
  });

  describe('getQuestAdminLeaderboard', () => {
    const questId = new Types.ObjectId().toHexString();

    beforeEach(() => {
      conversionModel.find.mockReturnValue(makeQuery([]));
    });

    it('getQuestAdminLeaderboard > given quest rewards > then rows include rank, points, and reward', async () => {
      questModel.findById.mockReturnValue(
        makeQuery({
          _id: questId,
          start_date: new Date('2026-06-01T00:00:00.000Z'),
          end_date: new Date('2026-06-30T00:00:00.000Z'),
          rewards: [
            { rank: 1, reward: 1200, currency: 'THB' },
            { rank: 2, reward: 800, currency: 'THB' },
          ],
        }),
      );
      jest.spyOn(service, 'getQuestRankListOfPoint').mockResolvedValue([
        {
          user_id: new Types.ObjectId('000000000000000000000001'),
          username: 'winner',
          email: 'winner@gogocash.co',
          point: 500,
        },
        {
          user_id: new Types.ObjectId('000000000000000000000002'),
          username: 'runner',
          email: 'runner@gogocash.co',
          point: 300,
        },
        {
          user_id: new Types.ObjectId('000000000000000000000003'),
          username: 'third',
          email: 'third@gogocash.co',
          point: 100,
        },
      ] as never);

      const result = await service.getQuestAdminLeaderboard(questId);

      expect(service.getQuestRankListOfPoint).toHaveBeenCalledWith(
        '2026-06-01',
        '2026-06-30',
      );
      expect(result.data).toEqual([
        expect.objectContaining({
          rank: 1,
          username: 'winner',
          point: 500,
          reward: 1200,
          currency: 'THB',
        }),
        expect.objectContaining({
          rank: 2,
          username: 'runner',
          point: 300,
          reward: 800,
          currency: 'THB',
        }),
        expect.objectContaining({
          rank: 3,
          username: 'third',
          point: 100,
          reward: 0,
          currency: 'THB',
        }),
      ]);
    });

    it('getQuestAdminLeaderboard > given an approved quest reward conversion > then that rank is marked paid', async () => {
      const winnerId = new Types.ObjectId('000000000000000000000001');
      const conversionId = new Types.ObjectId();
      questModel.findById.mockReturnValue(
        makeQuery({
          _id: questId,
          start_date: new Date('2026-08-01T00:00:00.000Z'),
          end_date: new Date('2026-08-31T00:00:00.000Z'),
          rewards: [
            { rank: 1, reward: 1200, currency: 'THB' },
            { rank: 2, reward: 800, currency: 'THB' },
          ],
        }),
      );
      jest.spyOn(service, 'getQuestRankListOfPoint').mockResolvedValue([
        {
          user_id: winnerId,
          username: 'winner',
          email: 'winner@gogocash.co',
          point: 52224,
        },
        {
          user_id: new Types.ObjectId('000000000000000000000002'),
          username: 'runner',
          email: 'runner@gogocash.co',
          point: 43484,
        },
      ] as never);
      conversionModel.find.mockReturnValue(
        makeQuery([
          {
            _id: conversionId,
            conversion_id: -4815162342,
            user_id: winnerId,
            payout: 1200,
            currency: 'THB',
            adv_sub3: questId,
            adv_sub5: '1',
            offer_name: 'reward_conversion_quest',
            conversion_status: 'approved',
            quest_synthetic_reward: true,
          },
        ]),
      );

      const result = await service.getQuestAdminLeaderboard(questId);

      expect(result.data[0]).toEqual(
        expect.objectContaining({
          rank: 1,
          payout_status: 'paid',
          payout_conversion_id: String(conversionId),
          payout_conversion_number: -4815162342,
        }),
      );
      expect(result.data[1]).toEqual(
        expect.objectContaining({
          rank: 2,
          payout_status: 'unpaid',
          payout_conversion_id: null,
        }),
      );
    });

    it('getQuestAdminLeaderboard > given stored status scheduled on a live window > then payload status is open', async () => {
      jest.useFakeTimers({ now: new Date('2026-09-04T12:00:00.000Z') });
      questModel.findById.mockReturnValue(
        makeQuery({
          _id: questId,
          status: 'scheduled',
          start_date: new Date('2026-08-31T18:09:00.000Z'),
          end_date: new Date('2026-09-30T16:59:00.000Z'),
          rewards: [{ rank: 1, reward: 3000, currency: 'THB' }],
        }),
      );
      jest.spyOn(service, 'getQuestRankListOfPoint').mockResolvedValue([]);

      try {
        const result = await service.getQuestAdminLeaderboard(questId);
        expect(result.quest.status).toBe('open');
      } finally {
        jest.useRealTimers();
      }
    });

    it('getQuestAdminLeaderboard > given Bangkok-inset quest dates > then it ranks that Bangkok calendar month', async () => {
      questModel.findById.mockReturnValue(
        makeQuery({
          _id: questId,
          start_date: new Date('2026-07-31T17:01:00.000Z'),
          end_date: new Date('2026-08-31T16:59:00.000Z'),
          rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
        }),
      );
      const rankSpy = jest
        .spyOn(service, 'getQuestRankListOfPoint')
        .mockResolvedValue([] as never);

      await service.getQuestAdminLeaderboard(questId);

      expect(rankSpy).toHaveBeenCalledWith('2026-08-01', '2026-08-31');
    });

    it('getQuestAdminLeaderboard > given empty selected range in local mode > then it returns the latest available leaderboard with source dates', async () => {
      questModel.findById.mockReturnValue(
        makeQuery({
          _id: questId,
          start_date: new Date('2026-07-01T00:00:00.000Z'),
          end_date: new Date('2026-07-30T00:00:00.000Z'),
          rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
        }),
      );
      const rankSpy = jest
        .spyOn(service, 'getQuestRankListOfPoint')
        .mockResolvedValueOnce([] as never)
        .mockResolvedValueOnce([
          {
            user_id: new Types.ObjectId('000000000000000000000001'),
            username: 'winner',
            email: 'winner@gogocash.co',
            point: 450,
            extra_point_received: 50,
          },
        ] as never);
      pointModel.aggregate.mockResolvedValue([
        { latestConversionDate: new Date('2026-06-17T00:00:00.000Z') },
      ]);

      const result = await service.getQuestAdminLeaderboard(questId);

      expect(rankSpy).toHaveBeenNthCalledWith(1, '2026-07-01', '2026-07-30');
      expect(rankSpy).toHaveBeenNthCalledWith(2, '2026-06-01', '2026-06-30');
      expect(pointModel.aggregate).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({
        data_source: 'latest_available',
        empty_range_start_date: '2026-07-01',
        empty_range_end_date: '2026-07-30',
        source_start_date: '2026-06-01',
        source_end_date: '2026-06-30',
      });
      expect(result.data).toEqual([
        expect.objectContaining({
          rank: 1,
          username: 'winner',
          point: 450,
          reward: 1200,
          currency: 'THB',
        }),
      ]);
    });
  });

  describe('getMyQuestRankList', () => {
    const userId = new Types.ObjectId().toHexString();

    // Auth boundary: ranking is a per-user view; an unknown user must be
    // rejected rather than silently returning someone else's rank.
    it('getMyQuestRankList > given an unknown user > then it throws UnauthorizedException', async () => {
      userModel.findOne.mockResolvedValue(null);

      await expect(
        service.getMyQuestRankList(userId, '2026-01-01', '2026-01-31'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('getMyQuestRankList > given the user sits second on the leaderboard > then it returns a 1-based rank', async () => {
      const otherUserId = new Types.ObjectId().toHexString();
      // getQuestRankList constructs `new Types.ObjectId(user_id)`, so every
      // leaderboard user_id must be a valid 24-char hex string.
      conversionModel.aggregate.mockResolvedValue([
        { user_id: otherUserId },
        { user_id: userId },
      ]);
      // userModel.findOne is reused inside getQuestRankList's per-row map.
      userModel.findOne
        .mockResolvedValueOnce({ _id: new Types.ObjectId() }) // auth check
        .mockResolvedValue({ username: 'u', email: 'e' }); // row lookups
      conversionModel.find.mockReturnValue(makeQuery([])); // no conversions => point 0

      const result = await service.getMyQuestRankList(
        userId,
        '2026-01-01',
        '2026-01-31',
      );

      expect(result.user_id).toBe(userId);
      expect(result.rank).toBe(2);
    });
  });

  describe('getQuestRankList currency conversion', () => {
    // P1-COLLSCAN: user-scoped leaderboard queries must not use aff_sub1 $regex.
    it('getQuestRankList > given a user id > then aggregate $match uses indexed scope filter (no $regex)', async () => {
      const scopedUserId = new Types.ObjectId().toHexString();
      conversionModel.aggregate.mockResolvedValue([]);
      userModel.findOne.mockResolvedValue({ username: 'u', email: 'e' });
      conversionModel.find.mockReturnValue(makeQuery([]));

      await service.getQuestRankList('2026-01-01', '2026-01-31', scopedUserId);

      const matchStage = conversionModel.aggregate.mock.calls[0][0][0].$match;
      expect(matchStage).toEqual(
        expect.objectContaining(
          buildApprovedUserConversionsFilter(scopedUserId),
        ),
      );
      expect(JSON.stringify(matchStage)).not.toContain('$regex');
    });

    it('getQuestRankList > given no user id > then aggregate $match scopes by indexed user_id (no $regex)', async () => {
      conversionModel.aggregate.mockResolvedValue([]);
      userModel.findOne.mockResolvedValue({ username: 'u', email: 'e' });
      conversionModel.find.mockReturnValue(makeQuery([]));

      await service.getQuestRankList('2026-01-01', '2026-01-31');

      const matchStage = conversionModel.aggregate.mock.calls[0][0][0].$match;
      expect(matchStage).toEqual(
        expect.objectContaining({
          // Both stored spellings — legacy rows carry `paid`, which means the
          // same as `approved`, and quest rank must agree with the balance.
          user_id: { $exists: true, $ne: null },
        }),
      );
      // Both stored spellings, case-insensitively — quest rank must agree with
      // the withdrawable balance, which uses the same matcher.
      const statusPatterns = matchStage.conversion_status.$in as string[];
      for (const included of ['approved', 'paid']) {
        expect(statusPatterns.includes(included)).toBe(true);
      }
      for (const excluded of ['pending', 'rejected', 'quarantined']) {
        expect(statusPatterns.includes(excluded)).toBe(false);
      }
      // P1-COLLSCAN: the USER scope must never use $regex (that forced a
      // collection scan on every balance check). Status patterns are RegExp
      // objects, which JSON.stringify elides — this still guards the scope.
      expect(JSON.stringify(matchStage)).not.toContain('$regex');
    });

    // Cross-currency leaderboards: USD sales must be normalized to THB via the
    // FX helper before they enter the point total, or USD buyers would be
    // ranked on raw foreign-currency amounts.
    it('getQuestRankList > given a USD conversion > then sale_amount is converted to THB for the point total', async () => {
      conversionModel.aggregate.mockResolvedValue([
        { user_id: new Types.ObjectId().toHexString() },
      ]);
      userModel.findOne.mockResolvedValue({ username: 'usd-user', email: 'e' });
      conversionModel.find.mockReturnValue(
        makeQuery([{ currency: 'USD', sale_amount: 10 }]),
      );
      convertToTHB.mockResolvedValue({ amount: 350, exchangeRate: 35 });

      const result = (await service.getQuestRankList(
        '2026-01-01',
        '2026-01-31',
      )) as unknown as Array<{
        point: number;
        conversion: Array<{ currency: string }>;
      }>;

      expect(convertToTHB).toHaveBeenCalledWith('USD', 10);
      expect(result[0].point).toBe(350);
      expect(result[0].conversion[0].currency).toBe('THB');
    });

    it('getQuestRankList > given mixed THB rows > then THB amounts pass through at rate 1 and the list is sorted descending', async () => {
      conversionModel.aggregate.mockResolvedValue([
        { user_id: new Types.ObjectId().toHexString() },
        { user_id: new Types.ObjectId().toHexString() },
      ]);
      userModel.findOne.mockResolvedValue({ username: 'n', email: 'e' });
      conversionModel.find
        .mockReturnValueOnce(makeQuery([{ currency: 'THB', sale_amount: 100 }]))
        .mockReturnValueOnce(
          makeQuery([{ currency: 'THB', sale_amount: 900 }]),
        );

      const result = (await service.getQuestRankList(
        '2026-01-01',
        '2026-01-31',
      )) as unknown as Array<{ point: number }>;

      expect(convertToTHB).not.toHaveBeenCalled();
      expect(result[0].point).toBe(900); // sorted desc: highest first
      expect(result[1].point).toBe(100);
    });
  });

  describe('getQuestRankListOfPoint reward-model L1', () => {
    const questId = new Types.ObjectId().toHexString();
    const startDate = '2026-07-01';
    const endDate = '2026-07-31';

    it('task_v2 > given covering quest > then ranks from ledger prefix pipeline (not conversion lookup)', async () => {
      const winnerId = new Types.ObjectId();
      const runnerId = new Types.ObjectId();
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'task_v2',
          start_date: new Date('2026-07-01T00:00:00.000Z'),
          end_date: new Date('2026-07-31T00:00:00.000Z'),
        }),
      );
      pointModel.aggregate.mockResolvedValue([
        {
          _id: winnerId,
          user_id: winnerId,
          username: 'winner',
          email: 'winner@example.com',
          point: 150,
          conversion: [],
          unique_merchants: [],
          extra_point_received: 0,
          extra_point_referral: 0,
          point_social_reward: 0,
          bonus_over_300_received: 0,
        },
        {
          _id: runnerId,
          user_id: runnerId,
          username: 'runner',
          email: 'runner@example.com',
          point: 75,
          conversion: [],
          unique_merchants: [],
          extra_point_received: 0,
          extra_point_referral: 0,
          point_social_reward: 0,
          bonus_over_300_received: 0,
        },
      ]);

      const rows = await service.getQuestRankListOfPoint(startDate, endDate);

      expect(pointModel.aggregate).toHaveBeenCalledTimes(1);
      const [pipeline] = pointModel.aggregate.mock.calls[0];
      expect(JSON.stringify(pipeline[0])).toContain(`quest:${questId}:task:`);
      expect(JSON.stringify(pipeline)).toContain('$multiply');
      expect(JSON.stringify(pipeline)).not.toContain('conversions');
      expect(rows.map((row: { point: number }) => row.point)).toEqual([
        150, 75,
      ]);
    });

    it('task_v2 > given remove nets award to zero > then pipeline drops non-positive nets', async () => {
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'task_v2',
        }),
      );
      pointModel.aggregate.mockResolvedValue([]);

      const rows = await service.getQuestRankListOfPoint(startDate, endDate);

      expect(rows).toEqual([]);
      const [pipeline] = pointModel.aggregate.mock.calls[0];
      expect(pipeline).toEqual(
        expect.arrayContaining([{ $match: { point: { $gt: 0 } } }]),
      );
    });

    it('legacy_v1 > given covering quest > then keeps conversion aggregation path byte-compatible', async () => {
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'legacy_v1',
          start_date: new Date('2026-07-01T00:00:00.000Z'),
          end_date: new Date('2026-07-31T00:00:00.000Z'),
          tasks: [],
        }),
      );
      jest
        .spyOn(
          service as unknown as {
            getQuestExtraPointTasksForRange: () => Promise<unknown[]>;
          },
          'getQuestExtraPointTasksForRange',
        )
        .mockResolvedValue([]);
      const userObjectId = new Types.ObjectId();
      pointModel.aggregate
        .mockResolvedValueOnce([]) // referral sidecar
        .mockResolvedValueOnce([
          {
            _id: userObjectId,
            user_id: userObjectId,
            username: 'legacy-leader',
            email: 'legacy@example.com',
            point: 200,
            unique_merchants: [],
            conversion: [],
            extra_point_received: 0,
            bonus_over_300_received: 0,
          },
        ])
        .mockResolvedValueOnce([]); // social sidecar

      const rows = await service.getQuestRankListOfPoint(startDate, endDate);

      expect(pointModel.aggregate).toHaveBeenCalledTimes(3);
      const pointsListPipeline = pointModel.aggregate.mock.calls[1][0];
      expect(JSON.stringify(pointsListPipeline)).toContain('conversions');
      expect(JSON.stringify(pointsListPipeline)).not.toContain(
        `quest:${questId}:task:`,
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].point).toBe(200);
    });

    it('#3100 slice 3 > legacy_v1 > then the monthly aggregation leaves out balance-only purchase credits, so they move no month', async () => {
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'legacy_v1',
          start_date: new Date('2026-07-01T00:00:00.000Z'),
          end_date: new Date('2026-07-31T00:00:00.000Z'),
          tasks: [],
        }),
      );
      jest
        .spyOn(
          service as unknown as {
            getQuestExtraPointTasksForRange: () => Promise<unknown[]>;
          },
          'getQuestExtraPointTasksForRange',
        )
        .mockResolvedValue([]);
      pointModel.aggregate
        .mockResolvedValueOnce([]) // referral sidecar
        .mockResolvedValueOnce([]) // purchase points
        .mockResolvedValueOnce([]); // social sidecar

      await service.getQuestRankListOfPoint(startDate, endDate);

      expect(pointModel.aggregate.mock.calls[1][0][0]).toEqual({
        $match: {
          type: 'add',
          conversion_id: { $ne: null },
          action: { $ne: 'purchase_balance_only' },
        },
      });
    });

    it('#3100 slice 3 > legacy_v1 > given one member > then the member aggregation leaves them out too', async () => {
      const member = new Types.ObjectId().toHexString();
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'legacy_v1',
          start_date: new Date('2026-07-01T00:00:00.000Z'),
          end_date: new Date('2026-07-31T00:00:00.000Z'),
          tasks: [],
        }),
      );
      jest
        .spyOn(
          service as unknown as {
            getQuestExtraPointTasksForRange: () => Promise<unknown[]>;
          },
          'getQuestExtraPointTasksForRange',
        )
        .mockResolvedValue([]);
      pointModel.aggregate
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);

      await service.getQuestRankListOfPoint(startDate, endDate, member);

      expect(pointModel.aggregate.mock.calls[1][0][0]).toEqual({
        $match: {
          user_id: new Types.ObjectId(member),
          type: 'add',
          conversion_id: { $ne: null },
          action: { $ne: 'purchase_balance_only' },
        },
      });
    });

    it('legacy_v1 > given equal points returned in different Mongo orders > then user-id tie ordering and the frozen snapshot checksum stay identical', async () => {
      const lowerUserId = new Types.ObjectId('000000000000000000000002');
      const higherUserId = new Types.ObjectId('000000000000000000000003');
      const row = (userId: Types.ObjectId) => ({
        _id: userId,
        user_id: userId,
        username: `user-${userId.toHexString()}`,
        email: `${userId.toHexString()}@example.com`,
        point: 400,
        unique_merchants: [],
        conversion: [],
        extra_point_received: 0,
        bonus_over_300_received: 0,
      });

      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'legacy_v1',
          start_date: new Date('2026-07-01T00:00:00.000Z'),
          end_date: new Date('2026-07-31T00:00:00.000Z'),
          tasks: [],
        }),
      );
      jest
        .spyOn(
          service as unknown as {
            getQuestExtraPointTasksForRange: () => Promise<unknown[]>;
          },
          'getQuestExtraPointTasksForRange',
        )
        .mockResolvedValue([]);
      pointModel.aggregate
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([row(higherUserId), row(lowerUserId)])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([row(lowerUserId), row(higherUserId)])
        .mockResolvedValueOnce([]);

      const first = await service.getQuestRankListOfPoint(startDate, endDate);
      const second = await service.getQuestRankListOfPoint(startDate, endDate);
      const identity = (entry: { user_id: unknown; point: number }) => ({
        user_id: String(entry.user_id),
        point: Number(entry.point),
      });

      expect(first.map((entry) => String(entry.user_id))).toEqual([
        lowerUserId.toHexString(),
        higherUserId.toHexString(),
      ]);
      expect(second.map((entry) => String(entry.user_id))).toEqual(
        first.map((entry) => String(entry.user_id)),
      );
      const firstHash = computeLeaderboardSnapshotHash(first.map(identity));
      const secondHash = computeLeaderboardSnapshotHash(second.map(identity));
      expect(firstHash).toBe(secondHash);
      expect(firstHash).toBe(
        '180e74728db3b40ee20a803d26bfa7da5ab0bfcc0ad3c3ab91aa751ee75483cb',
      );
    });

    it('legacy_v1 > given referral and social points but no purchase points > then lists the member once with both totals', async () => {
      const memberId = new Types.ObjectId();
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'legacy_v1',
          start_date: new Date('2026-07-01T00:00:00.000Z'),
          end_date: new Date('2026-07-31T00:00:00.000Z'),
          tasks: [],
        }),
      );
      jest
        .spyOn(
          service as unknown as {
            getQuestExtraPointTasksForRange: () => Promise<unknown[]>;
          },
          'getQuestExtraPointTasksForRange',
        )
        .mockResolvedValue([]);
      pointModel.aggregate
        .mockResolvedValueOnce([
          {
            _id: memberId,
            totalExtraPoints: 30,
            user: { username: 'referrer', email: 'referrer@example.com' },
          },
        ])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            _id: memberId,
            user_id: memberId,
            username: 'referrer',
            email: 'referrer@example.com',
            totalAddPointSocial: 20,
          },
        ]);

      const rows = await service.getQuestRankListOfPoint(startDate, endDate);

      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual(
        expect.objectContaining({
          user_id: memberId,
          point: 50,
          extra_point_referral: 30,
          point_social_reward: 20,
        }),
      );
    });

    it('getPublicQuestLeaderboard > given task_v2 covering quest > then strips PII from ledger ranks', async () => {
      const userObjectId = new Types.ObjectId();
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'task_v2',
        }),
      );
      pointModel.aggregate.mockResolvedValue([
        {
          _id: userObjectId,
          user_id: userObjectId,
          username: 'v2-leader',
          email: 'secret@example.com',
          point: 90,
          conversion: [],
          unique_merchants: [],
          extra_point_received: 0,
          extra_point_referral: 0,
          point_social_reward: 0,
          bonus_over_300_received: 0,
        },
      ]);

      const result = (await service.getPublicQuestLeaderboard(
        startDate,
        endDate,
      )) as Array<Record<string, unknown>>;

      expect(result).toEqual([
        expect.objectContaining({
          username: 'v2-...der',
          point: 90,
        }),
      ]);
      expect(result[0]).not.toHaveProperty('email');
      // The route is unauthenticated: the full display name never leaves the
      // server, only the masked form the customer app shows.
      expect(JSON.stringify(result)).not.toContain('v2-leader');
    });

    it('getQuestAdminLeaderboard > given task_v2 quest > then uses quest ledger and skips latest_available fallback', async () => {
      const previousEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'development';
      questModel.findById.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'task_v2',
          start_date: new Date('2026-07-01T00:00:00.000Z'),
          end_date: new Date('2026-07-31T00:00:00.000Z'),
          status: 'open',
          reward_status: false,
          rewards: [{ rank: 1, reward: 500, currency: 'THB' }],
        }),
      );
      pointModel.aggregate.mockResolvedValue([]);

      try {
        const result = await service.getQuestAdminLeaderboard(questId);
        expect(result.data_source).toBe('quest_range');
        expect(result.data).toEqual([]);
        // One ledger aggregate only — no conversion "latest available" probe.
        expect(pointModel.aggregate).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(pointModel.aggregate.mock.calls[0][0])).toContain(
          `quest:${questId}:task:`,
        );
      } finally {
        process.env.NODE_ENV = previousEnv;
      }
    });
  });

  // prod-readiness F1: getPublicQuestLeaderboard feeds the PUBLIC `check-points`
  // route, so its rows must never carry PII (email) or per-user merchant
  // purchase history (unique_merchants / conversion), while still exposing the
  // leaderboard/rank fields the customer mappers read.
  /**
   * Leaderboards addressed by quest id rather than by date range.
   *
   * The range-addressed reads are pinned to GGQ on purpose - a sponsor quest
   * covering the same dates is usually newer, so an unpinned lookup would hand
   * the monthly campaign's board to a sponsor. Once more than one quest can be
   * live at a time the customer has to be able to ask for a NAMED quest, which
   * is what these do.
   */
  describe('quest leaderboards addressed by quest id', () => {
    const questId = new Types.ObjectId().toHexString();

    it('given a task_v2 quest id > then it ranks that quest own ledger and strips PII', async () => {
      const leaderId = new Types.ObjectId();
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'task_v2',
          start_date: new Date('2026-09-01T00:00:00.000Z'),
          end_date: new Date('2026-09-12T00:00:00.000Z'),
        }),
      );
      pointModel.aggregate.mockResolvedValue([
        {
          _id: leaderId,
          user_id: leaderId,
          username: 'sponsor-leader',
          email: 'secret@example.com',
          point: 42,
        },
      ]);

      const rows = (await service.getQuestLeaderboardForQuest(
        questId,
      )) as Array<Record<string, unknown>>;

      expect(rows).toEqual([
        expect.objectContaining({ username: 'sponso...leader', point: 42 }),
      ]);
      expect(rows[0]).not.toHaveProperty('email');
      expect(JSON.stringify(rows)).not.toContain('sponsor-leader');
      expect(JSON.stringify(rows)).not.toContain(leaderId.toHexString());
      // The ledger prefix carries the quest id, which is what makes this board
      // that quest's own rather than everyone's points over the same dates.
      const calls = pointModel.aggregate.mock.calls as any[][];
      const pipeline = calls[calls.length - 1]?.[0] as Array<
        Record<string, any>
      >;
      expect(JSON.stringify(pipeline)).toContain('quest:' + questId + ':task:');
    });

    it('given a ranked member with no username > then the row carries a masked GoGo- handle, not a blank name', async () => {
      const memberId = new Types.ObjectId();
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'task_v2',
          start_date: new Date('2026-09-01T00:00:00.000Z'),
          end_date: new Date('2026-09-12T00:00:00.000Z'),
        }),
      );
      pointModel.aggregate.mockResolvedValue([
        { _id: memberId, user_id: memberId, username: '', point: 306277 },
      ]);

      const rows = (await service.getQuestLeaderboardForQuest(
        questId,
      )) as Array<Record<string, unknown>>;

      expect(rows[0].username).toMatch(/^GoG\.\.\.[0-9a-f]{3}$/);
      expect(JSON.stringify(rows)).not.toContain(memberId.toHexString());
    });

    it('given an id that is not a live quest > then it is not found', async () => {
      questModel.findOne.mockReturnValue(makeQuery(null));

      await expect(
        service.getQuestLeaderboardForQuest(questId),
      ).rejects.toThrow(/not found/i);
    });

    it('given an id that is not an object id > then it is rejected before any query', async () => {
      await expect(
        service.getQuestLeaderboardForQuest('not-an-id'),
      ).rejects.toThrow(/invalid quest id/i);
    });

    it('given the reserved path segment leaderboard > then it is rejected as an invalid quest id', async () => {
      questModel.findOne.mockClear();
      await expect(
        service.getQuestLeaderboardForQuest('leaderboard'),
      ).rejects.toThrow(/invalid quest id/i);
      expect(questModel.findOne).not.toHaveBeenCalled();
    });

    it('given a signed-in customer > then the bundle carries that quest board and their place in it', async () => {
      const meId = new Types.ObjectId();
      const leaderId = new Types.ObjectId();
      userModel.findOne.mockResolvedValue({ _id: meId });
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: questId,
          reward_model: 'task_v2',
          start_date: new Date('2026-09-01T00:00:00.000Z'),
          end_date: new Date('2026-09-12T00:00:00.000Z'),
        }),
      );
      pointModel.aggregate.mockResolvedValue([
        { _id: leaderId, user_id: leaderId, username: 'leader', point: 90 },
        { _id: meId, user_id: meId, username: 'me', point: 40 },
      ]);

      const bundle = (await service.getQuestLiveRankBundleForQuest(
        meId.toHexString(),
        questId,
      )) as { leaderboard: unknown[]; my_rank: { rank: number } };

      expect(bundle.leaderboard).toHaveLength(2);
      expect(bundle.my_rank.rank).toBe(2);
      // The place is found on the server; the board itself names nobody.
      expect(JSON.stringify(bundle)).not.toContain(leaderId.toHexString());
      expect(JSON.stringify(bundle)).not.toContain(meId.toHexString());
    });

    it('given a legacy_v1 sponsor quest > then it refuses rather than serving the monthly board under a sponsor name', async () => {
      // legacy_v1 Point rows carry a user, an amount and a time, and no quest.
      // Two quests over the same dates share one pool of points by
      // construction, so there is no honest per-quest answer to give here.
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: questId,
          quest_type: 'sponsor',
          start_date: new Date('2026-09-01T00:00:00.000Z'),
          end_date: new Date('2026-09-12T00:00:00.000Z'),
        }),
      );

      await expect(
        service.getQuestLeaderboardForQuest(questId),
      ).rejects.toThrow(/task_v2/);
    });

    it('given a customer who has not scored > then their rank is zero rather than absent', async () => {
      const meId = new Types.ObjectId();
      userModel.findOne.mockResolvedValue({ _id: meId });
      questModel.findOne.mockReturnValue(
        makeQuery({ _id: questId, reward_model: 'task_v2' }),
      );
      pointModel.aggregate.mockResolvedValue([]);

      const bundle = (await service.getQuestLiveRankBundleForQuest(
        meId.toHexString(),
        questId,
      )) as { my_rank: { rank: number } };

      expect(bundle.my_rank.rank).toBe(0);
    });
  });

  describe('getPublicQuestLeaderboard PII stripping', () => {
    it('given a row with email/unique_merchants/conversion > then only non-PII leaderboard fields are returned', async () => {
      const userObjectId = new Types.ObjectId();
      jest
        .spyOn(
          service as unknown as {
            getQuestExtraPointTasksForRange: () => Promise<unknown[]>;
          },
          'getQuestExtraPointTasksForRange',
        )
        .mockResolvedValue([]);
      pointModel.aggregate
        .mockResolvedValueOnce([]) // extraPointReference (referral)
        .mockResolvedValueOnce([
          {
            _id: userObjectId,
            user_id: userObjectId,
            username: 'leader',
            email: 'secret@example.com',
            unique_merchants: ['merchant-a', 'merchant-b'],
            point: 420,
            conversion: [{ merchant_id: 'merchant-a', saleAmount: 420 }],
            extra_point_received: 10,
            bonus_over_300_received: 50,
          },
        ]) // pointsList
        .mockResolvedValueOnce([]); // addPointSocial

      const result = (await service.getPublicQuestLeaderboard(
        '2026-01-01',
        '2026-01-31',
      )) as Array<Record<string, unknown>>;

      expect(result).toHaveLength(1);
      const row = result[0];
      // PII / behavioral data must be gone.
      expect(row).not.toHaveProperty('email');
      expect(row).not.toHaveProperty('unique_merchants');
      expect(row).not.toHaveProperty('conversion');
      // Leaderboard/rank fields the customer mappers need must survive.
      // Masked as the customer app shows it; the full name stays server-side.
      expect(row.username).toBe('lea...der');
      expect(row.point).toBe(420);
      expect(row.extra_point_received).toBe(10);
      expect(row.bonus_over_300_received).toBe(50);
      // No member ObjectId. GET /user/referrer/:code turns one into the
      // unmasked username and avatar, which would undo the masking above.
      expect(row).not.toHaveProperty('user_id');
      expect(row._id).toBe('rank-1');
      expect(JSON.stringify(result)).not.toContain(userObjectId.toHexString());
    });

    it('given several ranked rows > then each carries a distinct rank key in board order', async () => {
      const ids = [new Types.ObjectId(), new Types.ObjectId()];
      jest.spyOn(service, 'getQuestRankListOfPoint').mockResolvedValue([
        { _id: ids[0], user_id: ids[0], username: 'first', point: 9 },
        { _id: ids[1], user_id: ids[1], username: 'second', point: 3 },
      ] as never);

      const result = (await service.getPublicQuestLeaderboard(
        '2026-03-01',
        '2026-03-31',
      )) as Array<Record<string, unknown>>;

      expect(result.map((row) => row._id)).toEqual(['rank-1', 'rank-2']);
      for (const id of ids) {
        expect(JSON.stringify(result)).not.toContain(id.toHexString());
      }
    });
  });

  // The customer quest-history period picker (/quest/history "How shoppers rank") queries these
  // two routes per selected period. The non-prod `latest_available` fallback is deliberately
  // scoped to getQuestAdminLeaderboard, which LABELS the substitution (data_source +
  // empty_range_*). These guards pin that it never leaks into the customer surfaces: an empty
  // selected window must answer empty, never another round's rows presented as the chosen period.
  describe('customer quest windows are period-exact (no latest-available fallback)', () => {
    const emptyWindowAggregates = () => {
      jest
        .spyOn(
          service as unknown as {
            getQuestExtraPointTasksForRange: () => Promise<unknown[]>;
          },
          'getQuestExtraPointTasksForRange',
        )
        .mockResolvedValue([]);
      pointModel.aggregate
        .mockResolvedValueOnce([]) // extraPointReference (referral)
        .mockResolvedValueOnce([]) // pointsList
        .mockResolvedValueOnce([]); // addPointSocial
    };

    it('getPublicQuestLeaderboard > given a non-prod env and an empty selected window > then it returns empty for exactly that window', async () => {
      const previousEnv = process.env.NODE_ENV;
      // NODE_ENV !== 'production' is precisely when shouldUseLatestAvailableLeaderboardFallback()
      // is armed — the condition under which the bug was suspected.
      process.env.NODE_ENV = 'development';
      emptyWindowAggregates();

      try {
        await expect(
          service.getPublicQuestLeaderboard('2026-02-01', '2026-02-28'),
        ).resolves.toEqual([]);
      } finally {
        process.env.NODE_ENV = previousEnv;
      }

      // Only the three window-scoped aggregates ran: no extra probe for a "latest available" round.
      expect(pointModel.aggregate).toHaveBeenCalledTimes(3);
      for (const [pipeline] of pointModel.aggregate.mock.calls) {
        expect(JSON.stringify(pipeline)).not.toContain('latestConversionDate');
      }
    });

    it('getMyQuestRankListOfPoint > given an empty selected window > then the user is unranked for that window, not ranked from another one', async () => {
      const userId = new Types.ObjectId().toHexString();
      userModel.findOne.mockResolvedValue({ _id: new Types.ObjectId(userId) });
      const rankSpy = jest
        .spyOn(service, 'getQuestRankListOfPoint')
        .mockResolvedValue([] as never);

      const result = await service.getMyQuestRankListOfPoint(
        userId,
        '2026-02-01',
        '2026-02-28',
      );

      expect(rankSpy).toHaveBeenCalledTimes(1);
      expect(rankSpy).toHaveBeenCalledWith('2026-02-01', '2026-02-28');
      // rank 0 => unranked; the client maps that to honest zeros rather than a placement.
      expect(result.rank).toBe(0);
      expect(result.point).toBeUndefined();
    });

    it('getQuestLiveRankBundle > returns one PII-stripped leaderboard snapshot plus the authenticated rank', async () => {
      const userId = new Types.ObjectId().toHexString();
      userModel.findOne.mockResolvedValue({ _id: new Types.ObjectId(userId) });
      const otherUserId = new Types.ObjectId().toHexString();
      const rows = [
        {
          _id: new Types.ObjectId(otherUserId),
          user_id: new Types.ObjectId(otherUserId),
          username: 'first',
          email: 'private@example.com',
          point: 900,
          conversion: [{ sale_amount: 900 }],
        },
        {
          _id: new Types.ObjectId(userId),
          user_id: new Types.ObjectId(userId),
          username: 'me',
          email: 'me@example.com',
          point: 400,
          extra_point_referral: 30,
          conversion: [{ sale_amount: 370 }],
        },
      ];
      const rankSpy = jest
        .spyOn(service, 'getQuestRankListOfPoint')
        .mockResolvedValue(rows as never);

      const result = await service.getQuestLiveRankBundle(
        userId,
        '2026-07-01',
        '2026-07-31',
      );

      expect(rankSpy).toHaveBeenCalledTimes(1);
      expect(result.my_rank).toMatchObject({
        point: 400,
        rank: 2,
      });
      expect(result.leaderboard).toHaveLength(2);
      expect(JSON.stringify(result)).not.toContain(otherUserId);
      expect(JSON.stringify(result)).not.toContain(userId);
      expect(JSON.stringify(result)).not.toContain('private@example.com');
      expect(JSON.stringify(result)).not.toContain('me@example.com');
      expect(JSON.stringify(result)).not.toContain('sale_amount');
      expect(JSON.stringify(result)).not.toContain('conversion');
    });
  });

  // The app polls the dated routes every 30 s per open screen, and a covering
  // quest miss sends each poll through the whole-ledger legacy aggregation.
  // The three customer reads therefore share one briefly reused board per
  // range. Admin and payout callers keep calling getQuestRankListOfPoint
  // directly and must always get a fresh computation.
  describe('customer range boards are reused for 30 s', () => {
    const START = '2026-10-01';
    const END = '2026-10-31';
    let userId: string;
    let rows: Array<Record<string, unknown>>;

    beforeEach(() => {
      userId = new Types.ObjectId().toHexString();
      userModel.findOne.mockResolvedValue({ _id: new Types.ObjectId(userId) });
      rows = [
        {
          _id: new Types.ObjectId(userId),
          user_id: new Types.ObjectId(userId),
          username: 'me',
          email: 'me@example.com',
          point: 120,
        },
      ];
    });

    afterEach(() => jest.restoreAllMocks());

    it('given the three customer reads of one range > then the board is computed once', async () => {
      const rankSpy = jest
        .spyOn(service, 'getQuestRankListOfPoint')
        .mockResolvedValue(rows as never);

      const board = await service.getPublicQuestLeaderboard(START, END);
      const bundle = await service.getQuestLiveRankBundle(userId, START, END);
      const mine = await service.getMyQuestRankListOfPoint(userId, START, END);

      expect(rankSpy).toHaveBeenCalledTimes(1);
      expect(rankSpy).toHaveBeenCalledWith(START, END);
      expect(board).toHaveLength(1);
      expect(bundle.my_rank).toMatchObject({ rank: 1, point: 120 });
      expect(mine).toMatchObject({ rank: 1, point: 120 });
    });

    it('given concurrent reads while the board is computing > then they share one in-flight computation', async () => {
      let resolveBoard!: (value: unknown) => void;
      const rankSpy = jest
        .spyOn(service, 'getQuestRankListOfPoint')
        .mockReturnValue(
          new Promise((resolve) => {
            resolveBoard = resolve;
          }) as never,
        );

      const reads = Promise.all([
        service.getPublicQuestLeaderboard(START, END),
        service.getPublicQuestLeaderboard(START, END),
        service.getQuestLiveRankBundle(userId, START, END),
        service.getMyQuestRankListOfPoint(userId, START, END),
      ]);
      // Let the user lookups ahead of the board read settle.
      await new Promise((resolve) => setImmediate(resolve));
      expect(rankSpy).toHaveBeenCalledTimes(1);

      resolveBoard(rows);
      const [first, second, bundle, mine] = await reads;
      expect(rankSpy).toHaveBeenCalledTimes(1);
      expect(first).toEqual(second);
      expect(bundle.leaderboard).toEqual(first);
      expect(mine).toMatchObject({ rank: 1, point: 120 });
    });

    it('given 30 s have passed since the board resolved > then the next read recomputes it', async () => {
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
      const rankSpy = jest
        .spyOn(service, 'getQuestRankListOfPoint')
        .mockResolvedValue(rows as never);

      await service.getPublicQuestLeaderboard(START, END);
      nowSpy.mockReturnValue(1_000_000 + 29_999);
      await service.getPublicQuestLeaderboard(START, END);
      expect(rankSpy).toHaveBeenCalledTimes(1);

      nowSpy.mockReturnValue(1_000_000 + 30_000);
      await service.getPublicQuestLeaderboard(START, END);
      expect(rankSpy).toHaveBeenCalledTimes(2);
    });

    it('given two different ranges > then each range gets its own board', async () => {
      const rankSpy = jest
        .spyOn(service, 'getQuestRankListOfPoint')
        .mockResolvedValue(rows as never);

      await service.getPublicQuestLeaderboard(START, END);
      await service.getPublicQuestLeaderboard('2026-09-30', END);

      expect(rankSpy).toHaveBeenCalledTimes(2);
      expect(rankSpy).toHaveBeenNthCalledWith(1, START, END);
      expect(rankSpy).toHaveBeenNthCalledWith(2, '2026-09-30', END);
    });

    it('given the computation fails > then the failure is not reused and the next read retries', async () => {
      const rankSpy = jest
        .spyOn(service, 'getQuestRankListOfPoint')
        .mockRejectedValueOnce(new Error('mongo timeout'))
        .mockResolvedValueOnce(rows as never);

      await expect(
        service.getPublicQuestLeaderboard(START, END),
      ).rejects.toThrow('mongo timeout');
      await expect(
        service.getPublicQuestLeaderboard(START, END),
      ).resolves.toHaveLength(1);
      expect(rankSpy).toHaveBeenCalledTimes(2);
    });

    it('given more distinct ranges than the cache holds > then the oldest range is evicted', async () => {
      // The public route takes arbitrary path params, so the cache is bounded.
      const rankSpy = jest
        .spyOn(service, 'getQuestRankListOfPoint')
        .mockResolvedValue(rows as never);

      for (let day = 1; day <= 17; day += 1) {
        await service.getPublicQuestLeaderboard(
          `2026-10-${String(day).padStart(2, '0')}`,
          END,
        );
      }
      expect(rankSpy).toHaveBeenCalledTimes(17);

      // The newest range is still cached, the first one was evicted.
      await service.getPublicQuestLeaderboard('2026-10-17', END);
      expect(rankSpy).toHaveBeenCalledTimes(17);
      await service.getPublicQuestLeaderboard('2026-10-01', END);
      expect(rankSpy).toHaveBeenCalledTimes(18);
    });

    it('given a range that is still being read > then new ranges evict the least recently read one instead', async () => {
      const rankSpy = jest
        .spyOn(service, 'getQuestRankListOfPoint')
        .mockResolvedValue(rows as never);

      await service.getPublicQuestLeaderboard(START, END);
      for (let day = 2; day <= 17; day += 1) {
        await service.getPublicQuestLeaderboard(
          `2026-10-${String(day).padStart(2, '0')}`,
          END,
        );
        // The live board keeps being polled while other ranges arrive.
        await service.getPublicQuestLeaderboard(START, END);
      }
      expect(rankSpy).toHaveBeenCalledTimes(17);

      await service.getPublicQuestLeaderboard(START, END);
      expect(rankSpy).toHaveBeenCalledTimes(17);
    });

    it('given a computation stuck past the 30 s window > then the next read starts a fresh one', async () => {
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
      const rankSpy = jest
        .spyOn(service, 'getQuestRankListOfPoint')
        .mockReturnValueOnce(new Promise(() => undefined) as never)
        .mockResolvedValueOnce(rows as never);

      void service.getPublicQuestLeaderboard(START, END);
      await new Promise((resolve) => setImmediate(resolve));
      nowSpy.mockReturnValue(1_000_000 + 29_999);
      void service.getPublicQuestLeaderboard(START, END);
      expect(rankSpy).toHaveBeenCalledTimes(1);

      nowSpy.mockReturnValue(1_000_000 + 30_000);
      await expect(
        service.getPublicQuestLeaderboard(START, END),
      ).resolves.toHaveLength(1);
      expect(rankSpy).toHaveBeenCalledTimes(2);
    });

    it('given a direct (admin or payout) call > then the aggregation is never served from the cache', async () => {
      jest
        .spyOn(
          service as unknown as {
            getQuestExtraPointTasksForRange: () => Promise<unknown[]>;
          },
          'getQuestExtraPointTasksForRange',
        )
        .mockResolvedValue([]);
      pointModel.aggregate.mockResolvedValue([]);

      await service.getPublicQuestLeaderboard(START, END);
      await service.getQuestRankListOfPoint(START, END);
      await service.getQuestRankListOfPoint(START, END);

      // Three aggregates per computation: referral, points, social.
      expect(pointModel.aggregate).toHaveBeenCalledTimes(9);
    });
  });

  // The dated customer reads aggregate every member's points over whatever
  // window the URL names. The public check-points route needs no sign-in, so
  // the window is held to whole days and a bounded span: the shapes the app
  // sends (quest rounds and calendar months), not hour-by-hour or
  // all-of-history sweeps. The authenticated live-rank bundle returns the same
  // board, so it takes the same bound.
  describe('customer range windows are whole days within a bounded span', () => {
    const statusOf = async (read: Promise<unknown>) => {
      const error = await read.then(
        () => null,
        (caught: unknown) => caught,
      );
      return error instanceof HttpException ? error.getStatus() : error;
    };

    afterEach(() => jest.restoreAllMocks());

    it('getPublicQuestLeaderboard > given an ISO timestamp > then it is refused with 400 before any aggregation', async () => {
      const rankSpy = jest
        .spyOn(service, 'getQuestRankListOfPoint')
        .mockResolvedValue([] as never);

      await expect(
        statusOf(
          service.getPublicQuestLeaderboard(
            '2026-03-02T10:00:00Z',
            '2026-03-02T11:00:00Z',
          ),
        ),
      ).resolves.toBe(400);
      expect(rankSpy).not.toHaveBeenCalled();
    });

    it('getPublicQuestLeaderboard > given a multi-year window > then it is refused with 400 before any aggregation', async () => {
      const rankSpy = jest
        .spyOn(service, 'getQuestRankListOfPoint')
        .mockResolvedValue([] as never);

      await expect(
        statusOf(service.getPublicQuestLeaderboard('2020-01-01', '2026-12-31')),
      ).resolves.toBe(400);
      expect(rankSpy).not.toHaveBeenCalled();
    });

    it('getQuestLiveRankBundle > given a multi-year window > then it is refused with 400 too', async () => {
      const userId = new Types.ObjectId().toHexString();
      userModel.findOne.mockResolvedValue({ _id: new Types.ObjectId(userId) });
      const rankSpy = jest
        .spyOn(service, 'getQuestRankListOfPoint')
        .mockResolvedValue([] as never);

      await expect(
        statusOf(
          service.getQuestLiveRankBundle(userId, '2020-01-01', '2026-12-31'),
        ),
      ).resolves.toBe(400);
      expect(rankSpy).not.toHaveBeenCalled();
    });

    it('getPublicQuestLeaderboard > given a calendar month > then it is served', async () => {
      const rankSpy = jest
        .spyOn(service, 'getQuestRankListOfPoint')
        .mockResolvedValue([] as never);

      await expect(
        service.getPublicQuestLeaderboard('2026-05-01', '2026-05-31'),
      ).resolves.toEqual([]);
      expect(rankSpy).toHaveBeenCalledWith('2026-05-01', '2026-05-31');
    });
  });

  describe('questSocial', () => {
    const userId = new Types.ObjectId().toHexString();

    it('questSocial > given no open quest > then it throws HttpException 400', async () => {
      questModel.findOne.mockReturnValue(makeQuery(null));

      await expect(
        service.questSocial(userId, 'facebook', 'follow'),
      ).rejects.toBeInstanceOf(HttpException);
      expect(socialRewardModel.create).not.toHaveBeenCalled();
    });

    // Idempotency: re-submitting the same social action must return the
    // existing reward record rather than minting a duplicate claim.
    it('questSocial > given an existing reward for the action > then it returns it without creating another', async () => {
      questModel.findOne.mockReturnValue(
        makeQuery(reconciledLegacySocialQuest(new Types.ObjectId())),
      );
      const existing = { _id: 'sr-1', reward_status: false };
      socialRewardModel.findOneAndUpdate.mockResolvedValue(existing);

      const result = await service.questSocial(userId, 'facebook', 'follow');

      expect(result).toMatchObject(existing);
      expect(socialRewardModel.create).not.toHaveBeenCalled();
    });

    it('questSocial > given no existing reward > then it creates a new unclaimed reward', async () => {
      questModel.findOne.mockReturnValue(
        makeQuery(reconciledLegacySocialQuest(new Types.ObjectId())),
      );
      socialRewardModel.findOneAndUpdate.mockResolvedValue({
        toObject: () => ({ _id: 'new-sr', reward_status: false }),
      });

      const result = await service.questSocial(userId, 'facebook', 'follow');

      expect(socialRewardModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(socialRewardModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ legacy_payout_key: expect.any(String) }),
        {
          $setOnInsert: expect.objectContaining({
            reward_status: false,
            action: 'follow',
          }),
        },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
      );
      expect(result).toMatchObject({ reward_status: false });
    });
  });

  describe('updateQuestSocial', () => {
    const userId = new Types.ObjectId().toHexString();
    const rewardId = new Types.ObjectId().toHexString();

    it('updateQuestSocial > given the reward is not found > then it throws HttpException 404', async () => {
      socialRewardModel.findOne.mockResolvedValue(null);

      await expect(
        service.updateQuestSocial(userId, rewardId),
      ).rejects.toBeInstanceOf(HttpException);
    });

    // Claiming a social reward must credit the fixed 50-point bonus AND flip
    // reward_status so it can't be claimed twice.
    it('updateQuestSocial > given an unclaimed reward > then it grants 50 points and marks it claimed', async () => {
      const saved = { _id: 'sr', reward_status: true };
      const reward = {
        _id: new Types.ObjectId(),
        quest_id: new Types.ObjectId(),
        type: 'facebook',
        action: 'follow',
        reward_status: false,
        legacy_payout_key: '',
      };
      reward.legacy_payout_key = `legacy:quest:${reward.quest_id}:social:facebook:follow:user:${userId}`;
      socialRewardModel.findOne.mockResolvedValue(reward);
      questModel.findOne.mockReturnValue(
        makeQuery(reconciledLegacySocialQuest(reward.quest_id)),
      );
      const durablePoint = {
        _id: 'point',
        user_id: new Types.ObjectId(userId),
        point: 50,
        conversion_id: 0,
        type: 'add',
        action: `reward_quest_social:facebook:follow:${reward._id}`,
        idempotency_key: `legacy:quest:${reward.quest_id}:social:facebook:follow:user:${userId}`,
      };
      pointModel.findOneAndUpdate.mockReturnValue(
        makeQuery({
          value: durablePoint,
          ok: 1,
          lastErrorObject: {
            n: 1,
            updatedExisting: false,
            upserted: durablePoint._id,
          },
          upsertedId: durablePoint._id,
        }),
      );
      socialRewardModel.findOneAndUpdate.mockResolvedValue(saved);

      const result = await service.updateQuestSocial(userId, rewardId);

      expect(pointModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(socialRewardModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(result).toBe(saved);
    });
  });

  describe('getQuestSocial', () => {
    const userId = new Types.ObjectId().toHexString();

    it('getQuestSocial > given no open quest > then it throws HttpException', async () => {
      questModel.findOne.mockReturnValue(makeQuery(null));

      await expect(service.getQuestSocial(userId)).rejects.toBeInstanceOf(
        HttpException,
      );
    });

    it('getQuestSocial > given an open quest > then it returns the quest with the user social rewards', async () => {
      const quest = {
        _id: 'q1',
        status: 'open',
        revision_reason: 'Private reason',
        revision_created_by: 'admin-private',
      };
      const rewards = [{ _id: 'sr1' }];
      questModel.findOne.mockReturnValue(makeQuery(quest));
      socialRewardModel.find.mockReturnValue(makeQuery(rewards));

      await expect(service.getQuestSocial(userId)).resolves.toEqual({
        quest: { _id: 'q1', status: 'open' },
        socialRewards: rewards,
      });
    });
  });

  describe('closeQuest', () => {
    it('updates exactly one non-draft quest with a campaign revision CAS', async () => {
      const questId = new Types.ObjectId();
      questModel.findById.mockReturnValue(
        makeQuery({
          _id: questId,
          status: 'open',
          publication_status: 'published',
        }),
      );
      questModel.findOneAndUpdate.mockReturnValue(
        makeQuery({
          _id: questId,
          campaign_revision: 4,
          config_revision: 2,
          publication_status: 'published',
          start_date: new Date('2026-07-01T00:00:00.000Z'),
          end_date: new Date('2099-07-31T23:59:59.999Z'),
          status: 'close',
          tasks: [],
        }),
      );

      await expect(
        service.closeQuest({
          quest_id: questId.toHexString(),
          expected_campaign_revision: 3,
          status: 'close',
        }),
      ).resolves.toEqual(expect.objectContaining({ status: 'close' }));

      expect(questModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: questId,
          campaign_revision: 3,
          publication_status: { $ne: 'draft' },
          status: { $ne: 'close' },
        },
        {
          $set: { status: 'close' },
          $inc: { campaign_revision: 1 },
        },
        { returnDocument: 'after' },
      );
      expect(questModel.updateOne).not.toHaveBeenCalled();
    });

    it('fails closed when the quest is stale, missing, or still a draft', async () => {
      const questId = new Types.ObjectId();
      questModel.findById.mockReturnValue(
        makeQuery({
          _id: questId,
          status: 'open',
          publication_status: 'draft',
        }),
      );
      questModel.findOneAndUpdate.mockReturnValue(makeQuery(null));

      await expect(
        service.closeQuest({
          quest_id: questId.toHexString(),
          expected_campaign_revision: 0,
          status: 'close',
        }),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: QUEST_CONFIG_REVISION_CONFLICT,
        }),
      });
      expect(questModel.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('getQuestOpen', () => {
    it('getQuestOpen > then a published scheduled revision becomes active by date', async () => {
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: 'q1',
          start_date: new Date('2026-01-01'),
          end_date: new Date('2099-01-01'),
          status: 'scheduled',
          publication_status: 'published',
          revision_reason: 'Private launch rationale',
          revision_created_by: 'admin-private',
          revision_payload_hash: 'b'.repeat(64),
          banner_assets: {
            banner_en: {
              url: 'https://cdn.example.com/banner.png',
              owner_key: 'private-owner',
              owner_attempt_token: 'private-attempt',
              bucket: 'private-bucket',
              object_key: 'private/object.png',
              sha256: 'c'.repeat(64),
              original_name: 'private.png',
            },
          },
        }),
      );

      const result = await service.getQuestOpen();

      expect(questModel.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          publication_status: { $ne: 'draft' },
          status: { $ne: 'close' },
          $and: expect.arrayContaining([
            expect.objectContaining({ $or: expect.any(Array) }),
            expect.objectContaining({ $or: expect.any(Array) }),
          ]),
        }),
      );
      expect(result).not.toHaveProperty('revision_reason');
      expect(result).not.toHaveProperty('revision_created_by');
      expect(result).not.toHaveProperty('revision_payload_hash');
      expect(result).not.toHaveProperty('banner_assets');
    });

    it('getQuestOpen > given partner programme names > then task shops use the customer-facing name (#2839)', async () => {
      const brandId = new Types.ObjectId();
      const query = makeQuery({
        _id: 'q1',
        start_date: new Date('2026-01-01'),
        end_date: new Date('2099-01-01'),
        publication_status: 'published',
        tasks: [
          {
            task_key: 'adidas',
            offer: {
              _id: 'offer-1',
              offer_name: 'Adidas MY - CPS',
              offer_name_display: 'Adidas MY - CPS',
            },
          },
          {
            task_key: 'shopee',
            offer: {
              _id: 'offer-2',
              offer_name: 'Shopee TH (KOL) - CPS',
              brand_id: brandId,
            },
          },
        ],
      });
      questModel.findOne.mockReturnValue(query);
      brandModel.find.mockReturnValue(
        makeQuery([{ _id: brandId, brand_name: 'Shopee Official' }]),
      );

      const result = (await service.getQuestOpen()) as any;

      expect(query.populate).toHaveBeenCalledWith({
        path: 'tasks.offer',
        select: expect.stringMatching(/\bbrand_id$/),
      });
      expect(
        result.tasks.map((task: any) => task.offer.offer_name_display),
      ).toEqual(['Adidas', 'Shopee Official']);
      // The stored partner name stays in offer_name; brand_id never ships.
      expect(result.tasks[1].offer.offer_name).toBe('Shopee TH (KOL) - CPS');
      expect(result.tasks[1].offer).not.toHaveProperty('brand_id');
      expect(brandModel.find).toHaveBeenCalledWith({
        _id: { $in: [brandId.toHexString()] },
        disabled: { $ne: true },
      });
    });
  });

  describe('getQuestAll', () => {
    it('getQuestAll > given no quests exist > then it throws HttpException', async () => {
      questModel.find.mockReturnValue(makeQuery([]));

      await expect(service.getQuestAll()).rejects.toBeInstanceOf(HttpException);
    });

    it('getQuestAll > given quests exist > then it returns them', async () => {
      const quests = [
        {
          _id: 'q1',
          start_date: new Date('2026-01-01'),
          end_date: new Date('2099-01-01'),
          revision_reason: 'Unreleased campaign rationale',
          revision_created_by: 'admin-secret',
          revision_request_key: 'private-command-key',
          revision_payload_hash: 'a'.repeat(64),
        },
        {
          _id: 'q2',
          start_date: new Date('2099-02-01'),
          end_date: new Date('2099-03-01'),
        },
      ];
      questModel.find.mockReturnValue(makeQuery(quests));

      const result = await service.getQuestAll();

      expect(questModel.find).toHaveBeenCalledWith({
        publication_status: { $ne: 'draft' },
      });
      expect(result).toEqual([
        expect.objectContaining({ _id: 'q1', status: 'open' }),
        expect.objectContaining({ _id: 'q2', status: 'scheduled' }),
      ]);
      expect(JSON.stringify(result)).not.toContain('admin-secret');
      expect(JSON.stringify(result)).not.toContain('private-command-key');
    });
  });

  describe('getSpacialPointNextRound bonus math', () => {
    // The next-round special-point payout is money-equivalent. Each lever must
    // be applied independently and stacked, and users earning nothing must be
    // dropped from the payout list.
    it('getSpacialPointNextRound > given a top-10 social spender over 300 > then bonuses stack to 190', async () => {
      jest.spyOn(service, 'getQuestRankListOfPoint').mockResolvedValue([
        {
          user_id: 'whale',
          username: 'w',
          email: 'e',
          point: 500,
          point_social_reward: 80,
        },
      ] as never);

      const result = await service.getSpacialPointNextRound(
        '2026-01-01',
        '2026-01-31',
      );

      expect(result).toHaveLength(1);
      expect(result[0].special_point_next_round).toBe(190); // 80 + 80 + 30
      expect(result[0].breakdown).toEqual({
        rank_bonus: 80,
        social_bonus: 80,
        spend_bonus: 30,
      });
      expect(result[0].rank).toBe(1);
    });

    it('getSpacialPointNextRound > given a user who qualifies for nothing > then they are filtered out of the payout', async () => {
      jest.spyOn(service, 'getQuestRankListOfPoint').mockResolvedValue(
        // 11 rows so the 11th is outside top-10, with no social reward and < 300 spend.
        Array.from({ length: 11 }, (_, i) => ({
          user_id: `u${i}`,
          username: 'n',
          email: 'e',
          point: i === 10 ? 100 : 1000,
          point_social_reward: i === 10 ? 0 : 80,
        })) as never,
      );

      const result = await service.getSpacialPointNextRound(
        '2026-01-01',
        '2026-01-31',
      );

      // Only top-10 qualify (each gets rank+social bonus); the 11th earns 0 and is dropped.
      expect(result).toHaveLength(10);
      expect(result.every((r) => r.user_id !== 'u10')).toBe(true);
    });

    it('getSpacialPointNextRound > given an exactly-300 spender outside top-10 with no social > then only the spend bonus of 30 applies', async () => {
      jest.spyOn(service, 'getQuestRankListOfPoint').mockResolvedValue(
        Array.from({ length: 11 }, (_, i) => ({
          user_id: `u${i}`,
          username: 'n',
          email: 'e',
          point: i === 10 ? 300 : 5000,
          point_social_reward: 0,
        })) as never,
      );

      const result = await service.getSpacialPointNextRound(
        '2026-01-01',
        '2026-01-31',
      );

      const target = result.find((r) => r.user_id === 'u10');
      expect(target).toBeDefined();
      expect(target?.special_point_next_round).toBe(30);
      expect(target?.breakdown).toEqual({
        rank_bonus: 0,
        social_bonus: 0,
        spend_bonus: 30,
      });
    });
  });

  describe('createQuest', () => {
    // Banners are validated for shape and minimum size, so a fixture has to be
    // the size its slot expects. These tests are about the write saga, the
    // replay hash and the quest record — not pixels — so they ask the shared
    // fixture for a passing image rather than carrying one.
    const image = (
      fieldname: string,
      buffer = questBannerImageBytes(fieldname),
    ) =>
      ({
        fieldname,
        originalname: `${fieldname}.png`,
        mimetype: 'image/png',
        size: buffer.length,
        buffer,
      }) as Express.Multer.File;
    const allFiles = () => ({
      banner_en: [image('banner_en')],
      banner_th: [image('banner_th')],
      sub_banner_en: [image('sub_banner_en')],
      sub_banner_th: [image('sub_banner_th')],
    });
    const dto = (overrides: Record<string, unknown> = {}) =>
      ({
        request_key: 'quest-media:point-service-test',
        campaign_revision: 0,
        expected_config_revision: 0,
        start_date: new Date('2099-06-27'),
        end_date: new Date('2099-06-30'),
        facebook_post: '',
        facebook_page: '',
        line: '',
        ...overrides,
      }) as never;

    /**
     * Phase 1 — GGQ is the core monthly feature and runs one at a time
     * (1st 00:01 to last day 23:59, never overlapping). Nothing enforced that:
     * overlap protection existed ONLY in the revision preflight, so two quests
     * created directly could both go live. The customer read returns a single
     * quest sorted by newest start, so the older one would simply vanish from
     * the app with no error anywhere.
     *
     * Written as a per-window check now so that when sponsor quests arrive
     * (which MAY overlap each other) the rule narrows by quest type rather
     * than needing to be rewritten.
     */
    /**
     * updateQuestCampaign delegates into createQuest with `_id` set, so the
     * same overlap check guards editing. Without excluding the quest being
     * edited it would collide with ITSELF and no campaign could ever be saved
     * twice — the check must skip its own row.
     */
    it('given an edit of an existing quest > then the overlap check excludes that quest', async () => {
      questModel.findOne.mockReturnValue(makeQuery(null));
      const questIdHex = '6942b79d7b9f8214ada6eed5';

      await service
        .updateQuestCampaign(questIdHex, dto() as never, allFiles())
        .catch(() => undefined);

      const overlapCall = questModel.findOne.mock.calls
        .map((call: unknown[]) => call[0] as Record<string, unknown>)
        .find((filter) => filter && '_id' in filter && 'end_date' in filter);
      expect(overlapCall).toBeDefined();
      expect(String((overlapCall!._id as { $ne: unknown }).$ne)).toBe(
        questIdHex,
      );
    });

    it('given another quest already covers these dates > then creation is refused instead of running two at once', async () => {
      questModel.findOne.mockReturnValue(
        makeQuery({ _id: 'existing-quest', name: 'GGQ September 2026' }),
      );

      await expect(
        service.createQuest(dto(), allFiles()),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({ code: 'QUEST_WINDOW_OVERLAP' }),
      });

      expect(questMediaWrite.execute).not.toHaveBeenCalled();
    });

    /**
     * Sponsor quests are a different product from the monthly campaign: a
     * sponsor buys their OWN competition, with its own leaderboard and its own
     * prizes, so it runs alongside GGQ and alongside other sponsor quests on
     * purpose. The window rule therefore narrows to the quest KIND rather than
     * spanning every quest.
     */
    it('given a sponsor quest over the same dates as a GGQ > then it is allowed', async () => {
      // A blocker exists in the collection; the point is that the sponsor
      // quest never asks about it.
      questModel.findOne.mockReturnValue(
        makeQuery({ _id: 'live-ggq', name: 'GGQ September 2026' }),
      );

      await service
        .createQuest(dto({ quest_type: 'sponsor' }), allFiles())
        .catch(() => undefined);

      const overlapCall = questModel.findOne.mock.calls
        .map((call: unknown[]) => call[0] as Record<string, unknown>)
        .find(
          (filter) => filter && 'end_date' in filter && 'start_date' in filter,
        );
      expect(overlapCall).toBeUndefined();
    });

    it('given a GGQ > then the window check only looks at other GGQs', async () => {
      questModel.findOne.mockReturnValue(makeQuery(null));

      await service.createQuest(dto(), allFiles()).catch(() => undefined);

      const overlapCall = questModel.findOne.mock.calls
        .map((call: unknown[]) => call[0] as Record<string, unknown>)
        .find(
          (filter) => filter && 'end_date' in filter && 'start_date' in filter,
        );
      // `$in: [..., null]` and not the bare string: every quest in the
      // database today has no quest_type field and every one is a GGQ, so a
      // literal match would see none of them and let a second GGQ go live.
      expect(overlapCall?.quest_type).toEqual({ $in: ['ggq', null] });
    });

    /**
     * The quest card in the app has to explain what each quest IS — with two
     * running at once, "GoGoQuest" and "Sponsor quest" is not enough to choose
     * between them. Thai and English, because the card renders in whichever
     * language the customer reads.
     */
    it('given a description > then both languages are saved', async () => {
      questModel.findOne.mockReturnValue(makeQuery(null));

      await service
        .createQuest(
          dto({
            description_en: 'Shop at Lotus and win',
            description_th: 'ช้อปที่โลตัสแล้วลุ้นรางวัล',
          }),
          allFiles(),
        )
        .catch(() => undefined);

      const written = JSON.stringify(questMediaWrite.execute.mock.calls);
      expect(written).toContain('Shop at Lotus and win');
      expect(written).toContain('ช้อปที่โลตัสแล้วลุ้นรางวัล');
    });

    it('given no description > then no key is written, so replay identity is untouched', async () => {
      // `questMediaPayloadHash` hashes the whole patch. An older admin build
      // that does not send the field must produce the same hash it always did,
      // and must not blank a stored description either.
      questModel.findOne.mockReturnValue(makeQuery(null));

      await service.createQuest(dto(), allFiles()).catch(() => undefined);

      expect(JSON.stringify(questMediaWrite.execute.mock.calls)).not.toContain(
        'description_en',
      );
    });

    it('given an empty description > then it is written, because that is the operator clearing the box', async () => {
      questModel.findOne.mockReturnValue(makeQuery(null));

      await service
        .createQuest(dto({ description_en: '' }), allFiles())
        .catch(() => undefined);

      expect(JSON.stringify(questMediaWrite.execute.mock.calls)).toContain(
        'description_en',
      );
    });

    /**
     * The kind is fixed at creation. Letting an edit change it would let a
     * live GGQ be relabelled "sponsor", which exempts it from the window rule
     * — and two GGQs live at once is the silent failure the rule exists to
     * stop. So an edit reads the STORED kind and ignores what the request
     * claims.
     */
    it('given an edit claiming to be a sponsor quest > then the stored GGQ kind is used instead', async () => {
      const questIdHex = '6942b79d7b9f8214ada6eed5';
      // First read is the stored-kind lookup, then the overlap probe.
      questModel.findOne
        .mockReturnValueOnce(makeQuery({ _id: questIdHex, quest_type: 'ggq' }))
        .mockReturnValue(makeQuery(null));

      await service
        .updateQuestCampaign(
          questIdHex,
          dto({ quest_type: 'sponsor' }) as never,
          allFiles(),
        )
        .catch(() => undefined);

      const overlapCall = questModel.findOne.mock.calls
        .map((call: unknown[]) => call[0] as Record<string, unknown>)
        .find(
          (filter) => filter && 'end_date' in filter && 'start_date' in filter,
        );
      expect(overlapCall?.quest_type).toEqual({ $in: ['ggq', null] });
    });

    /**
     * A sponsor quest only has a leaderboard of its own if it scores on the
     * per-quest model. legacy_v1 counts points by date with no quest attached,
     * so two quests over the same dates share one pool by construction — which
     * is exactly the situation a sponsor quest creates. Founder call 2026-09-02.
     */
    it('given a new sponsor quest > then it is created on the per-quest scoring model', async () => {
      questModel.findOne.mockReturnValue(makeQuery(null));

      await service
        .createQuest(dto({ quest_type: 'sponsor' }), allFiles())
        .catch(() => undefined);

      const written = questMediaWrite.execute.mock.calls
        .map((call: unknown[]) => call[0] as Record<string, any> | undefined)
        .filter(Boolean) as Record<string, any>[];
      const patches = written
        .map((call) => call.questPatch ?? call)
        .filter((patch) => patch && typeof patch === 'object');
      expect(patches.some((patch) => patch.reward_model === 'task_v2')).toBe(
        true,
      );
    });

    it('given a new GGQ > then no reward_model is forced, so existing replay hashes are untouched', async () => {
      // Same rule as quest_type: absent already reads as legacy_v1, and
      // `questMediaPayloadHash` hashes the patch, so writing a default would
      // change the replay identity of every ordinary create.
      questModel.findOne.mockReturnValue(makeQuery(null));

      await service.createQuest(dto(), allFiles()).catch(() => undefined);

      const written = questMediaWrite.execute.mock.calls
        .map(
          (call: unknown[]) => call[0] as Record<string, unknown> | undefined,
        )
        .filter(Boolean);
      for (const call of written) {
        expect(JSON.stringify(call)).not.toContain('reward_model');
      }
    });

    it('given a new GGQ > then no quest_type is written, so existing replay hashes are untouched', async () => {
      // Absent already reads as GGQ. Writing the field for the default kind
      // would change `questMediaPayloadHash` for every ordinary create.
      questModel.findOne.mockReturnValue(makeQuery(null));

      await service.createQuest(dto(), allFiles()).catch(() => undefined);

      const written = questMediaWrite.execute.mock.calls
        .map(
          (call: unknown[]) => call[0] as Record<string, unknown> | undefined,
        )
        .filter(Boolean);
      for (const call of written) {
        expect(JSON.stringify(call)).not.toContain('quest_type');
      }
    });

    /**
     * GGQ is the core monthly feature; GoGoPass is a paid add-on for some
     * members. The create path used to call assertGoGoPassQuestCompatible({})
     * — an EMPTY record, so it inspected nothing and could never pass while
     * entitlements were on. It was a hard block wearing a config error's
     * wording, and it stopped operators creating any quest at all (it also
     * fired before the helpful "create a future revision" message, hiding it).
     *
     * An add-on must not be able to veto the core feature. The three call
     * sites that inspect a REAL quest record stay; only the empty-record block
     * is gone.
     */
    it('given GoGoPass is enabled > then it no longer blocks creating a quest', async () => {
      const previousGoGoPass = process.env.REVENUECAT_ENTITLEMENTS_ENABLED;
      const previousWorkflow = process.env.QUEST_REVISION_WORKFLOW_ENABLED;
      process.env.REVENUECAT_ENTITLEMENTS_ENABLED = ' 1 ';
      process.env.QUEST_REVISION_WORKFLOW_ENABLED = 'false';

      let caught: unknown = null;
      try {
        await service.createQuest(dto(), allFiles());
      } catch (error) {
        caught = error;
      } finally {
        if (previousGoGoPass === undefined) {
          delete process.env.REVENUECAT_ENTITLEMENTS_ENABLED;
        } else {
          process.env.REVENUECAT_ENTITLEMENTS_ENABLED = previousGoGoPass;
        }
        if (previousWorkflow === undefined) {
          delete process.env.QUEST_REVISION_WORKFLOW_ENABLED;
        } else {
          process.env.QUEST_REVISION_WORKFLOW_ENABLED = previousWorkflow;
        }
      }

      const response = (caught as { response?: { code?: string } } | null)
        ?.response;
      expect(response?.code).not.toBe('GOGOPASS_QUEST_INCOMPATIBLE');
      // Proof it got past the gate into real creation work rather than
      // short-circuiting the way the old block did.
      expect(questMediaWrite.execute).toHaveBeenCalled();
    });

    it('blocks direct creation when the revision workflow rollout is enabled', async () => {
      const previous = process.env.QUEST_REVISION_WORKFLOW_ENABLED;
      process.env.QUEST_REVISION_WORKFLOW_ENABLED = 'true';
      try {
        await expect(
          service.createQuest(dto(), allFiles()),
        ).rejects.toMatchObject({
          status: 409,
          response: expect.objectContaining({
            code: 'QUEST_DIRECT_CREATE_DISABLED',
          }),
        });
      } finally {
        if (previous === undefined) {
          delete process.env.QUEST_REVISION_WORKFLOW_ENABLED;
        } else {
          process.env.QUEST_REVISION_WORKFLOW_ENABLED = previous;
        }
      }
      expect(questModel.findById).not.toHaveBeenCalled();
      expect(questMediaWrite.execute).not.toHaveBeenCalled();
    });

    it('allows a guarded QA create while ordinary direct creation is disabled', async () => {
      const previousWorkflow = process.env.QUEST_REVISION_WORKFLOW_ENABLED;
      const previousQa = process.env.QUEST_MEDIA_QA_ENABLED;
      const previousNodeEnv = process.env.NODE_ENV;
      process.env.QUEST_REVISION_WORKFLOW_ENABLED = 'true';
      process.env.QUEST_MEDIA_QA_ENABLED = 'true';
      process.env.NODE_ENV = 'test';
      questModel.findById.mockResolvedValue(null);
      questMediaWrite.execute.mockResolvedValue({
        _id: 'qa-quest',
        campaign_revision: 1,
      });

      try {
        await expect(
          service.createQuest(
            dto({
              request_key: 'quest-media:qa:revision-workflow-test',
              qa_marker: 'quest-media-qa:revision-workflow-test',
              qa_cleanup_nonce: 'n'.repeat(32),
            }),
            allFiles(),
          ),
        ).resolves.toEqual(expect.objectContaining({ campaign_revision: 1 }));
      } finally {
        if (previousWorkflow === undefined) {
          delete process.env.QUEST_REVISION_WORKFLOW_ENABLED;
        } else {
          process.env.QUEST_REVISION_WORKFLOW_ENABLED = previousWorkflow;
        }
        if (previousQa === undefined) {
          delete process.env.QUEST_MEDIA_QA_ENABLED;
        } else {
          process.env.QUEST_MEDIA_QA_ENABLED = previousQa;
        }
        process.env.NODE_ENV = previousNodeEnv;
      }

      expect(questMediaWrite.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          requestKey: 'quest-media:qa:revision-workflow-test',
          qaMarker: 'quest-media-qa:revision-workflow-test',
        }),
      );
    });

    it('requires all four actual multipart files for a new quest and ignores body strings', async () => {
      questModel.findById.mockResolvedValue(null);

      await expect(
        service.createQuest(
          dto({
            banner_en: 'stored:untrusted-en',
            banner_th: 'stored:untrusted-th',
            sub_banner_en: 'stored:untrusted-sub-en',
            sub_banner_th: 'stored:untrusted-sub-th',
          }),
          {},
        ),
      ).rejects.toMatchObject({
        message:
          'All four quest banners are required when creating a quest: Banner EN, Banner TH, Sub banner EN, Sub banner TH.',
        status: HttpStatus.BAD_REQUEST,
      });
      expect(questModel.findById).not.toHaveBeenCalled();
      expect(questMediaWrite.execute).not.toHaveBeenCalled();
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('validates every selected image before the durable writer or persistence', async () => {
      questModel.findById.mockResolvedValue(null);
      const files = allFiles();
      files.banner_th = [image('banner_th', Buffer.from('spoofed'))];

      await expect(service.createQuest(dto(), files)).rejects.toMatchObject({
        message:
          "Banner TH isn't a picture we can use. Save it as PNG, JPG or WebP.",
      });
      expect(questModel.findById).not.toHaveBeenCalled();
      expect(questMediaWrite.execute).not.toHaveBeenCalled();
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('rejects a nonexistent update id before the writer can upsert a partial-banner quest', async () => {
      const missingQuestId = new Types.ObjectId();
      questModel.findById.mockResolvedValue(null);

      await expect(
        service.createQuest(
          dto({ _id: String(missingQuestId), campaign_revision: 0 }),
          { banner_en: [image('banner_en')] },
        ),
      ).rejects.toMatchObject({
        message: 'Quest not found',
        status: HttpStatus.NOT_FOUND,
      });
      expect(questModel.findById).toHaveBeenCalledWith(missingQuestId);
      expect(questMediaWrite.execute).not.toHaveBeenCalled();
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('blocks rescheduling an incompatible published Quest while GoGoPass is enabled', async () => {
      const previous = process.env.REVENUECAT_ENTITLEMENTS_ENABLED;
      process.env.REVENUECAT_ENTITLEMENTS_ENABLED = ' yes ';
      const questId = new Types.ObjectId();
      questModel.findById.mockResolvedValue({
        _id: questId,
        campaign_revision: 2,
        config_revision: 3,
        end_date: new Date('2099-06-30T00:00:00.000Z'),
        publication_status: 'published',
        reward_model: 'legacy_v1',
        start_date: new Date('2099-06-01T00:00:00.000Z'),
        status: 'scheduled',
        tasks: [],
      });

      try {
        await expect(
          service.createQuest(
            dto({
              _id: String(questId),
              campaign_revision: 2,
              expected_config_revision: 3,
              start_date: new Date('2099-07-01T00:00:00.000Z'),
              end_date: new Date('2099-07-31T00:00:00.000Z'),
            }),
            {},
          ),
        ).rejects.toMatchObject({
          status: 400,
          response: expect.objectContaining({
            code: 'GOGOPASS_QUEST_INCOMPATIBLE',
            reason: 'reward_model',
          }),
        });
      } finally {
        if (previous === undefined) {
          delete process.env.REVENUECAT_ENTITLEMENTS_ENABLED;
        } else {
          process.env.REVENUECAT_ENTITLEMENTS_ENABLED = previous;
        }
      }

      expect(questMediaWrite.execute).not.toHaveBeenCalled();
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('passes four validated files, a stable command key, and a derived status to the durable writer', async () => {
      questModel.findById.mockResolvedValue(null);
      const saved = {
        _id: 'quest-with-media',
        campaign_revision: 1,
        media_command_key: 'private-media-command',
        banner_assets: { banner_en: { owner_key: 'private-owner' } },
      };
      questMediaWrite.execute.mockResolvedValue(saved);

      const result = await service.createQuest(dto(), allFiles());
      expect(result).toEqual(
        expect.objectContaining({
          _id: 'quest-with-media',
          campaign_revision: 1,
        }),
      );
      expect(result).not.toHaveProperty('media_command_key');
      expect(result).not.toHaveProperty('banner_assets');

      expect(questMediaWrite.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          requestKey: 'quest-media:point-service-test',
          expectedRevision: 0,
          payloadHash: expect.stringMatching(/^[a-f0-9]{64}$/),
          questPatch: expect.objectContaining({ status: 'scheduled' }),
          uploads: [
            expect.objectContaining({ role: 'banner_en' }),
            expect.objectContaining({ role: 'banner_th' }),
            expect.objectContaining({ role: 'sub_banner_en' }),
            expect.objectContaining({ role: 'sub_banner_th' }),
          ],
        }),
      );
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    /**
     * Quests carried no name at all until now — the admin listed them by date
     * range, so two campaigns a month apart read as two date ranges. The name
     * is an operator label; the customer payload must not gain a field.
     */
    it('saves the operator-facing quest name', async () => {
      questModel.findById.mockResolvedValue(null);
      questMediaWrite.execute.mockResolvedValue({
        _id: 'named-quest',
        campaign_revision: 1,
      });

      await service.createQuest(dto({ name: 'GGQ August 2026' }), allFiles());

      expect(questMediaWrite.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          questPatch: expect.objectContaining({ name: 'GGQ August 2026' }),
        }),
      );
    });

    it('leaves the name untouched when the request omits one', async () => {
      questModel.findById.mockResolvedValue(null);
      questMediaWrite.execute.mockResolvedValue({
        _id: 'unnamed-quest',
        campaign_revision: 1,
      });

      await service.createQuest(dto(), allFiles());

      const [{ questPatch }] = questMediaWrite.execute.mock.calls[0] as [
        { questPatch: Record<string, unknown> },
      ];
      expect(questPatch).not.toHaveProperty('name');
    });

    it('keeps an id-less create replay hash stable after later reward settings mutate the quest', async () => {
      const committedQuest = {
        _id: new Types.ObjectId(),
        campaign_revision: 1,
        end_date: new Date('2099-06-30'),
        reward_distribution_mode: 'manual',
        reward_distribution_delay_days: 0,
        reward_distribution_scheduled_at: null,
      };
      questModel.findById
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(committedQuest);
      questMediaWrite.execute.mockResolvedValue({
        _id: committedQuest._id,
        campaign_revision: 1,
      });

      await service.createQuest(dto(), allFiles());
      await service.createQuest(dto(), allFiles());

      const initial = questMediaWrite.execute.mock.calls[0][0];
      const replay = questMediaWrite.execute.mock.calls[1][0];
      expect(replay.payloadHash).toBe(initial.payloadHash);
      expect(replay.questPatch).toEqual(initial.questPatch);
      expect(replay.questPatch).toEqual(
        expect.objectContaining({
          reward_distribution_mode: 'campaign_end',
          reward_distribution_delay_days: 0,
          reward_distribution_scheduled_at: new Date('2099-06-30'),
        }),
      );
    });

    it('keeps a task-v2 schedule media retry stable after the first commit rotates task keys', async () => {
      const questId = new Types.ObjectId();
      const previousQuest = {
        _id: questId,
        campaign_revision: 3,
        config_revision: 5,
        reward_model: 'task_v2',
        start_date: new Date('2099-06-27'),
        end_date: new Date('2099-06-30'),
        tasks: [
          {
            task_key: 'task_schedule_old_1234',
            task_type: 'friend_referral',
            completion_rule: 'account_created',
            points: 50,
            sort_order: 0,
            enabled: true,
            wording: 'Invite',
            wording_en: 'Invite',
            wording_th: 'ชวนเพื่อน',
            notes: '',
          },
        ],
      };
      const committedQuest = {
        ...previousQuest,
        campaign_revision: 4,
        config_revision: 6,
        start_date: new Date('2099-07-01'),
        end_date: new Date('2099-07-31'),
        tasks: [
          {
            ...previousQuest.tasks[0],
            task_key: 'task_schedule_revision_6_1234',
          },
        ],
      };
      questModel.findById
        .mockResolvedValueOnce(previousQuest)
        .mockResolvedValueOnce(committedQuest);
      questMediaWrite.execute.mockResolvedValue(committedQuest);
      const request = dto({
        _id: String(questId),
        campaign_revision: 3,
        expected_config_revision: 5,
        start_date: new Date('2099-07-01'),
        end_date: new Date('2099-07-31'),
      });
      const files = { banner_en: [image('banner_en')] };

      await service.createQuest(request, files);
      await service.createQuest(request, files);

      const initial = questMediaWrite.execute.mock.calls[0][0];
      const replay = questMediaWrite.execute.mock.calls[1][0];
      expect(initial).toEqual(
        expect.objectContaining({
          economicChange: true,
          taskV2EconomicChange: true,
          commitFence: expect.any(Function),
        }),
      );
      expect(replay).toEqual(
        expect.objectContaining({
          economicChange: false,
          taskV2EconomicChange: false,
        }),
      );
      expect(replay.payloadHash).toBe(initial.payloadHash);
    });

    it('legacy quest > given a schedule edit > then the writer gets no commit fence, so its duplicate stays on the session-less 409 path (#6563)', async () => {
      const questId = new Types.ObjectId();
      const previousQuest = {
        _id: questId,
        campaign_revision: 3,
        config_revision: 5,
        reward_model: 'legacy_v1',
        start_date: new Date('2099-06-27'),
        end_date: new Date('2099-06-30'),
      };
      questModel.findById.mockResolvedValue(previousQuest);
      questMediaWrite.execute.mockResolvedValue({
        ...previousQuest,
        campaign_revision: 4,
        config_revision: 6,
      });

      await service.createQuest(
        dto({
          _id: String(questId),
          campaign_revision: 3,
          expected_config_revision: 5,
          start_date: new Date('2099-07-01'),
          end_date: new Date('2099-07-31'),
        }),
        { banner_en: [image('banner_en')] },
      );

      const input = questMediaWrite.execute.mock.calls[0][0];
      expect(input).toEqual(
        expect.objectContaining({
          economicChange: true,
          taskV2EconomicChange: false,
        }),
      );
      expect(input).not.toHaveProperty('commitFence');
      expect(
        questTaskStateInspector.withTaskConfigEditFence,
      ).not.toHaveBeenCalled();
    });

    it('task-v2 quest > given the commit meets a duplicate in the fence > then the real fence lets the same error leave its operation (#6563 review)', async () => {
      // Inside the fence's transaction a duplicate has already aborted it.
      // Swallowing it here (answering null) would let withTransaction commit
      // the aborted transaction and re-run the operation for up to 120 s.
      const questId = new Types.ObjectId();
      questModel.findById.mockResolvedValue({
        _id: questId,
        campaign_revision: 7,
        config_revision: 4,
        reward_model: 'task_v2',
        start_date: new Date('2099-06-27'),
        end_date: new Date('2099-06-30'),
        tasks: [
          {
            task_key: 'task_media_duplicate_old_1234',
            task_type: 'friend_referral',
            completion_rule: 'account_created',
            points: 50,
            sort_order: 0,
            enabled: true,
            wording: 'Invite',
            wording_en: 'Invite',
            wording_th: 'ชวนเพื่อน',
            notes: '',
          },
        ],
      });
      questMediaWrite.execute.mockResolvedValue({
        _id: questId,
        campaign_revision: 8,
        config_revision: 5,
      });
      await service.createQuest(
        dto({
          _id: String(questId),
          campaign_revision: 7,
          expected_config_revision: 4,
          start_date: new Date('2099-07-01'),
          end_date: new Date('2099-07-31'),
        }),
        { banner_en: [image('banner_en')] },
      );
      const input = questMediaWrite.execute.mock.calls[0][0];
      expect(input).toEqual(
        expect.objectContaining({
          taskV2EconomicChange: true,
          commitFence: expect.any(Function),
        }),
      );
      const session = { id: 'config-edit-session' };
      const outcomes: unknown[] = [];
      questTaskStateInspector.withTaskConfigEditFence.mockImplementationOnce(
        async (_questId, operation) => {
          try {
            const answer = await operation(
              { has_outbox: false, has_progress: false, has_award: false },
              session as never,
            );
            outcomes.push({ answered: answer });
            return answer;
          } catch (error) {
            outcomes.push({ left: error });
            throw error;
          }
        },
      );
      const duplicate = Object.assign(
        new Error('E11000 duplicate key error collection: quests index: _id_'),
        { code: 11000 },
      );
      const commit = jest.fn().mockRejectedValue(duplicate);

      await expect(input.commitFence(commit)).rejects.toBe(duplicate);

      expect(outcomes).toEqual([{ left: duplicate }]);
      expect(commit).toHaveBeenCalledTimes(1);
      expect(commit).toHaveBeenCalledWith(
        { has_outbox: false, has_progress: false, has_award: false },
        session,
      );
    });

    it('binds guarded QA marker and cleanup nonce identity into the durable command', async () => {
      const previousEnabled = process.env.QUEST_MEDIA_QA_ENABLED;
      const previousNodeEnv = process.env.NODE_ENV;
      process.env.QUEST_MEDIA_QA_ENABLED = 'true';
      process.env.NODE_ENV = 'test';
      questModel.findById.mockResolvedValue(null);
      questMediaWrite.execute.mockResolvedValue({
        _id: 'qa-quest',
        campaign_revision: 1,
      });
      const marker = 'quest-media-qa:point-service-test';
      const firstNonce = 'a'.repeat(32);
      const secondNonce = 'b'.repeat(32);

      try {
        await service.createQuest(
          dto({
            request_key: 'quest-media:qa:point-service-test',
            qa_marker: marker,
            qa_cleanup_nonce: firstNonce,
          }),
          allFiles(),
        );
        await service.createQuest(
          dto({
            request_key: 'quest-media:qa:point-service-test',
            qa_marker: marker,
            qa_cleanup_nonce: secondNonce,
          }),
          allFiles(),
        );
      } finally {
        if (previousEnabled === undefined) {
          delete process.env.QUEST_MEDIA_QA_ENABLED;
        } else {
          process.env.QUEST_MEDIA_QA_ENABLED = previousEnabled;
        }
        process.env.NODE_ENV = previousNodeEnv;
      }

      const first = questMediaWrite.execute.mock.calls[0][0];
      const second = questMediaWrite.execute.mock.calls[1][0];
      expect(first).toEqual(
        expect.objectContaining({
          qaMarker: marker,
          qaCleanupNonceHash: createHash('sha256')
            .update(firstNonce)
            .digest('hex'),
        }),
      );
      expect(second).toEqual(
        expect.objectContaining({
          qaMarker: marker,
          qaCleanupNonceHash: createHash('sha256')
            .update(secondNonce)
            .digest('hex'),
        }),
      );
      expect(second.payloadHash).not.toBe(first.payloadHash);
    });

    /**
     * The Facebook page, Facebook post and LINE link are OPTIONAL — the Quest
     * schema stores all three as `required: false` and the admin form marks
     * none of them required. The request contract disagreed: `@IsString()`
     * with no `@IsOptional()` demanded the FIELD BE PRESENT, which is why the
     * operator saw all three named as required in the 31 August wall of
     * errors (the multipart body had arrived empty, so they were absent).
     *
     * Loosening the contract alone would be a data-loss bug: the patch writes
     * all three unconditionally, so a client that legitimately omits one would
     * blank whatever is stored. They are therefore written only when the
     * request actually carries them — the same guard `name` already has.
     */
    it('given an edit that omits the social links > then the stored ones survive', async () => {
      const questId = new Types.ObjectId();
      const existingQuestRecord = {
        _id: questId,
        campaign_revision: 1,
        config_revision: 0,
        start_date: new Date('2099-06-27'),
        end_date: new Date('2099-06-30'),
        facebook_post: 'https://facebook.example/gogocash/posts/1',
        facebook_page: 'https://facebook.example/gogocash',
        line: 'https://line.example/gogocash',
        reward_model: 'legacy_v1',
      };
      questModel.findById.mockResolvedValue({
        ...existingQuestRecord,
        toObject: () => existingQuestRecord,
        $isDefault: () => false,
      });
      questModel.findOneAndUpdate.mockResolvedValue(existingQuestRecord);

      const body = dto({
        _id: String(questId),
        campaign_revision: 1,
      }) as Record<string, unknown>;
      delete body.facebook_post;
      delete body.facebook_page;
      delete body.line;

      await service.createQuest(body as never, {});

      // No banner uploads, so the save goes straight through the quest model
      // rather than the media write command.
      const [, update] = questModel.findOneAndUpdate.mock.calls[0] as [
        unknown,
        { $set: Record<string, unknown> },
      ];
      expect(update.$set).not.toHaveProperty('facebook_post');
      expect(update.$set).not.toHaveProperty('facebook_page');
      expect(update.$set).not.toHaveProperty('line');
    });

    it('given an edit that clears a social link to empty > then the clear is written', async () => {
      // Absent and empty must stay different: "I did not send this" leaves the
      // stored value alone, "I sent an empty box" is the operator deleting it.
      const questId = new Types.ObjectId();
      const existingQuestRecord = {
        _id: questId,
        campaign_revision: 1,
        config_revision: 0,
        start_date: new Date('2099-06-27'),
        end_date: new Date('2099-06-30'),
        facebook_post: 'https://facebook.example/gogocash/posts/1',
        facebook_page: 'https://facebook.example/gogocash',
        line: 'https://line.example/gogocash',
        reward_model: 'legacy_v1',
      };
      questModel.findById.mockResolvedValue({
        ...existingQuestRecord,
        toObject: () => existingQuestRecord,
        $isDefault: () => false,
      });
      questModel.findOneAndUpdate.mockResolvedValue(existingQuestRecord);

      await service.createQuest(
        dto({ _id: String(questId), campaign_revision: 1 }),
        {},
      );

      const [, update] = questModel.findOneAndUpdate.mock.calls[0] as [
        unknown,
        { $set: Record<string, unknown> },
      ];
      expect(update.$set.facebook_post).toBe('');
      expect(update.$set.facebook_page).toBe('');
      expect(update.$set.line).toBe('');
    });

    it('carries the same guarded QA ownership through a four-banner replacement', async () => {
      const previousEnabled = process.env.QUEST_MEDIA_QA_ENABLED;
      const previousNodeEnv = process.env.NODE_ENV;
      process.env.QUEST_MEDIA_QA_ENABLED = 'true';
      process.env.NODE_ENV = 'test';
      const questId = new Types.ObjectId();
      const marker = 'quest-media-qa:replacement-test';
      const existingQuestRecord = {
        _id: questId,
        campaign_revision: 1,
        config_revision: 0,
        qa_marker: marker,
        start_date: new Date('2099-06-27'),
        end_date: new Date('2099-06-30'),
        facebook_post: '',
        facebook_page: '',
        line: '',
        reward_model: 'legacy_v1',
      };
      const existingQuest = {
        ...existingQuestRecord,
        toObject: () => existingQuestRecord,
        $isDefault: () => false,
      };
      questModel.findById.mockResolvedValue(existingQuest);
      questMediaWrite.execute.mockResolvedValue({
        ...existingQuestRecord,
        campaign_revision: 2,
      });

      try {
        await service.createQuest(
          dto({
            _id: String(questId),
            request_key: 'quest-media:qa:replacement-test',
            campaign_revision: 1,
            qa_marker: marker,
            qa_cleanup_nonce: 'r'.repeat(32),
          }),
          allFiles(),
        );
      } finally {
        if (previousEnabled === undefined) {
          delete process.env.QUEST_MEDIA_QA_ENABLED;
        } else {
          process.env.QUEST_MEDIA_QA_ENABLED = previousEnabled;
        }
        process.env.NODE_ENV = previousNodeEnv;
      }

      expect(questMediaWrite.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          questId,
          expectedRevision: 1,
          qaMarker: marker,
          uploads: expect.arrayContaining([
            expect.objectContaining({ role: 'banner_en' }),
            expect.objectContaining({ role: 'banner_th' }),
            expect.objectContaining({ role: 'sub_banner_en' }),
            expect.objectContaining({ role: 'sub_banner_th' }),
          ]),
        }),
      );
    });

    it('rejects a QA replacement that does not own the existing marker', async () => {
      const previousEnabled = process.env.QUEST_MEDIA_QA_ENABLED;
      const previousNodeEnv = process.env.NODE_ENV;
      process.env.QUEST_MEDIA_QA_ENABLED = 'true';
      process.env.NODE_ENV = 'test';
      const questId = new Types.ObjectId();
      questModel.findById.mockResolvedValue({
        qa_marker: 'quest-media-qa:different-owner',
        toObject: () => ({
          qa_marker: 'quest-media-qa:different-owner',
        }),
        $isDefault: () => false,
      });

      try {
        await expect(
          service.createQuest(
            dto({
              _id: String(questId),
              request_key: 'quest-media:qa:replacement-owner-test',
              qa_marker: 'quest-media-qa:replacement-owner-test',
              qa_cleanup_nonce: 'o'.repeat(32),
            }),
            allFiles(),
          ),
        ).rejects.toMatchObject({
          message: 'QA marker does not own the existing quest',
        });
      } finally {
        if (previousEnabled === undefined) {
          delete process.env.QUEST_MEDIA_QA_ENABLED;
        } else {
          process.env.QUEST_MEDIA_QA_ENABLED = previousEnabled;
        }
        process.env.NODE_ENV = previousNodeEnv;
      }

      expect(questMediaWrite.execute).not.toHaveBeenCalled();
    });

    it('routes a genuine one-field replacement through the fenced writer', async () => {
      const questId = new Types.ObjectId();
      questModel.findById.mockResolvedValue({
        _id: questId,
        campaign_revision: 7,
        start_date: new Date('2099-06-27'),
        end_date: new Date('2099-06-30'),
        banner_en: 'stored:old-banner-en',
      });
      questMediaWrite.execute.mockResolvedValue({
        _id: questId,
        campaign_revision: 8,
      });

      await service.createQuest(
        dto({ _id: String(questId), campaign_revision: 7 }),
        { banner_en: [image('banner_en')] },
      );

      expect(questMediaWrite.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          questId,
          expectedRevision: 7,
          uploads: [expect.objectContaining({ role: 'banner_en' })],
        }),
      );
    });

    it('preserves closed status and payout-owned reward state on a presentation-only save', async () => {
      const questId = new Types.ObjectId();
      const existing = {
        _id: questId,
        revision_of: new Types.ObjectId(),
        publication_status: 'published',
        campaign_revision: 7,
        config_revision: 4,
        reward_model: 'task_v2',
        start_date: new Date('2099-06-27'),
        end_date: new Date('2099-06-30'),
        status: 'close',
        reward_status: false,
        facebook_post: '',
        facebook_page: '',
        line: '',
      };
      questModel.findById.mockResolvedValue(existing);
      questModel.findOneAndUpdate.mockResolvedValue({
        ...existing,
        campaign_revision: 8,
      });

      await service.createQuest(
        dto({
          _id: String(questId),
          campaign_revision: 7,
          expected_config_revision: 4,
          status: 'open',
          reward_status: true,
        }),
        {},
      );

      expect(questModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: questId,
          campaign_revision: 7,
        }),
        {
          $set: expect.not.objectContaining({
            status: expect.anything(),
            reward_status: expect.anything(),
            reward_distribution_mode: expect.anything(),
            reward_distribution_delay_days: expect.anything(),
            reward_distribution_scheduled_at: expect.anything(),
          }),
          $inc: { campaign_revision: 1 },
        },
        { returnDocument: 'after' },
      );
    });

    it('does not pass closed status or payout-owned reward state to the media writer', async () => {
      const questId = new Types.ObjectId();
      questModel.findById.mockResolvedValue({
        _id: questId,
        revision_of: new Types.ObjectId(),
        publication_status: 'published',
        campaign_revision: 7,
        config_revision: 4,
        reward_model: 'task_v2',
        start_date: new Date('2099-06-27'),
        end_date: new Date('2099-06-30'),
        status: 'close',
        reward_status: false,
        facebook_post: '',
        facebook_page: '',
        line: '',
      });
      questMediaWrite.execute.mockResolvedValue({
        _id: questId,
        campaign_revision: 8,
      });

      await service.createQuest(
        dto({
          _id: String(questId),
          campaign_revision: 7,
          expected_config_revision: 4,
          status: 'open',
          reward_status: true,
        }),
        { banner_en: [image('banner_en')] },
      );

      expect(questMediaWrite.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          questPatch: expect.not.objectContaining({
            status: expect.anything(),
            reward_status: expect.anything(),
            reward_distribution_mode: expect.anything(),
            reward_distribution_delay_days: expect.anything(),
            reward_distribution_scheduled_at: expect.anything(),
          }),
          requireDraftPublication: false,
        }),
      );
    });

    it('updates social-reward configuration through the economic fence and leaves banner refs untouched', async () => {
      const questId = new Types.ObjectId();
      const savedRecord = {
        _id: questId,
        campaign_revision: 4,
        revision_request_key: 'private-revision-command',
        banner_assets: { banner_en: { owner_key: 'private-owner' } },
      };
      const saved = { toObject: () => savedRecord };
      questModel.findById.mockResolvedValue({
        _id: questId,
        revision_of: new Types.ObjectId(),
        publication_status: 'draft',
        campaign_revision: 3,
        config_revision: 2,
        reward_model: 'task_v2',
        start_date: new Date('2099-06-27'),
        end_date: new Date('2099-06-30'),
        tasks: [
          {
            task_key: 'task_schedule_old_1234',
            task_type: 'friend_referral',
            completion_rule: 'account_created',
            points: 50,
            sort_order: 0,
            enabled: true,
            wording: 'Invite',
            wording_en: 'Invite',
            wording_th: 'ชวนเพื่อน',
            notes: '',
          },
        ],
        banner_en: 'stored:keep-me',
      });
      questModel.findOneAndUpdate.mockResolvedValue(saved);

      const result = await service.createQuest(
        dto({
          _id: String(questId),
          campaign_revision: 3,
          expected_config_revision: 2,
          facebook_post: 'copy-only-change',
        }),
        {},
      );
      expect(result).toEqual(
        expect.objectContaining({ _id: questId, campaign_revision: 4 }),
      );
      expect(result).not.toHaveProperty('revision_request_key');
      expect(result).not.toHaveProperty('banner_assets');

      expect(questModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: questId,
          campaign_revision: 3,
          config_revision: 2,
          publication_status: 'draft',
          start_date: { $gt: expect.any(Date) },
          $or: [
            { task_v2_state_frozen_at: { $exists: false } },
            { task_v2_state_frozen_at: null },
          ],
        },
        {
          $set: expect.not.objectContaining({ banner_en: expect.anything() }),
          $inc: { campaign_revision: 1, config_revision: 1 },
        },
        { returnDocument: 'after' },
      );
      expect(questMediaWrite.execute).not.toHaveBeenCalled();
      expect(
        questTaskStateInspector.withTaskConfigEditFence,
      ).toHaveBeenCalledWith(String(questId), expect.any(Function), {
        start_at: new Date('2099-06-27'),
        end_at: new Date('2099-06-30'),
      });
    });

    it('matches missing legacy revisions even when Mongoose hydrated defaults to zero', async () => {
      const questId = new Types.ObjectId();
      const legacyRecord = {
        _id: questId,
        start_date: new Date('2099-06-27'),
        end_date: new Date('2099-06-30'),
        reward_model: 'legacy_v1',
        campaign_revision: 0,
        config_revision: 0,
      };
      questModel.findById.mockResolvedValue({
        ...legacyRecord,
        $isDefault: jest.fn(
          (path: string) =>
            path === 'campaign_revision' || path === 'config_revision',
        ),
        toObject: jest.fn(() => ({ ...legacyRecord })),
      });
      questModel.findOneAndUpdate.mockResolvedValue({
        ...legacyRecord,
        start_date: new Date('2099-07-01'),
        end_date: new Date('2099-07-31'),
        campaign_revision: 1,
        config_revision: 1,
      });

      await service.createQuest(
        dto({
          _id: String(questId),
          campaign_revision: 0,
          expected_config_revision: 0,
          start_date: new Date('2099-07-01'),
          end_date: new Date('2099-07-31'),
        }),
        {},
      );

      expect(questModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: questId,
          $and: [
            {
              $or: [
                { campaign_revision: 0 },
                { campaign_revision: { $exists: false } },
              ],
            },
            {
              $or: [
                { config_revision: 0 },
                { config_revision: { $exists: false } },
              ],
            },
          ],
          start_date: { $gt: expect.any(Date) },
        },
        expect.objectContaining({
          $inc: { campaign_revision: 1, config_revision: 1 },
        }),
        { returnDocument: 'after' },
      );
    });

    it('serializes a direct task-v2 schedule change against event adoption and both revisions', async () => {
      const questId = new Types.ObjectId();
      questModel.findById.mockResolvedValue({
        _id: questId,
        campaign_revision: 3,
        config_revision: 5,
        reward_model: 'task_v2',
        start_date: new Date('2099-06-27'),
        end_date: new Date('2099-06-30'),
        tasks: [
          {
            task_key: 'task_schedule_old_1234',
            task_type: 'friend_referral',
            completion_rule: 'account_created',
            points: 50,
            sort_order: 0,
            enabled: true,
            wording: 'Invite',
            wording_en: 'Invite',
            wording_th: 'ชวนเพื่อน',
            notes: '',
          },
        ],
      });
      questModel.findOneAndUpdate.mockResolvedValue({
        _id: questId,
        campaign_revision: 4,
        config_revision: 6,
      });

      await service.createQuest(
        dto({
          _id: String(questId),
          campaign_revision: 3,
          expected_config_revision: 5,
          start_date: new Date('2099-07-01'),
          end_date: new Date('2099-07-31'),
        }),
        {},
      );

      expect(
        questTaskStateInspector.withTaskConfigEditFence,
      ).toHaveBeenCalledWith(String(questId), expect.any(Function), {
        start_at: new Date('2099-07-01'),
        end_at: new Date('2099-07-31'),
      });
      expect(questModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: questId,
          campaign_revision: 3,
          config_revision: 5,
          start_date: { $gt: expect.any(Date) },
          $or: [
            { task_v2_state_frozen_at: { $exists: false } },
            { task_v2_state_frozen_at: null },
          ],
        }),
        {
          $set: expect.objectContaining({
            start_date: new Date('2099-07-01'),
            end_date: new Date('2099-07-31'),
            tasks: [
              expect.objectContaining({
                task_key: expect.not.stringMatching(/^task_schedule_old_1234$/),
              }),
            ],
          }),
          $inc: { campaign_revision: 1, config_revision: 1 },
        },
        { returnDocument: 'after' },
      );
    });

    it('passes a commit-only task-v2 schedule fence to the durable media writer', async () => {
      const questId = new Types.ObjectId();
      questModel.findById.mockResolvedValue({
        _id: questId,
        campaign_revision: 7,
        config_revision: 4,
        reward_model: 'task_v2',
        start_date: new Date('2099-06-27'),
        end_date: new Date('2099-06-30'),
        tasks: [
          {
            task_key: 'task_media_schedule_old_1234',
            task_type: 'friend_referral',
            completion_rule: 'account_created',
            points: 50,
            sort_order: 0,
            enabled: true,
            wording: 'Invite',
            wording_en: 'Invite',
            wording_th: 'ชวนเพื่อน',
            notes: '',
          },
        ],
      });
      questMediaWrite.execute.mockResolvedValue({
        _id: questId,
        campaign_revision: 8,
        config_revision: 5,
      });

      await service.createQuest(
        dto({
          _id: String(questId),
          campaign_revision: 7,
          expected_config_revision: 4,
          start_date: new Date('2099-07-01'),
          end_date: new Date('2099-07-31'),
        }),
        { banner_en: [image('banner_en')] },
      );

      const input = questMediaWrite.execute.mock.calls[0][0];
      expect(input).toEqual(
        expect.objectContaining({
          expectedConfigRevision: 4,
          economicChange: true,
          taskV2EconomicChange: true,
          commitFence: expect.any(Function),
          questPatch: expect.objectContaining({
            tasks: [
              expect.objectContaining({
                task_key: expect.not.stringMatching(
                  /^task_media_schedule_old_1234$/,
                ),
              }),
            ],
          }),
        }),
      );
      const committed = jest.fn().mockResolvedValue('saved');
      await expect(input.commitFence(committed)).resolves.toBe('saved');
      expect(
        questTaskStateInspector.withTaskConfigEditFence,
      ).toHaveBeenCalledWith(String(questId), expect.any(Function), {
        start_at: new Date('2099-07-01'),
        end_at: new Date('2099-07-31'),
      });
      expect(committed).toHaveBeenCalledWith(
        {
          has_outbox: false,
          has_progress: false,
          has_award: false,
        },
        undefined,
      );
    });

    it('rejects schedule economics after a legacy quest starts', async () => {
      const questId = new Types.ObjectId();
      questModel.findById.mockResolvedValue({
        _id: questId,
        campaign_revision: 2,
        config_revision: 3,
        reward_model: 'legacy_v1',
        start_date: new Date('2020-06-01T00:00:00.000Z'),
        end_date: new Date('2099-06-30T00:00:00.000Z'),
      });

      await expect(
        service.createQuest(
          dto({
            _id: String(questId),
            campaign_revision: 2,
            expected_config_revision: 3,
            start_date: new Date('2099-07-01T00:00:00.000Z'),
            end_date: new Date('2099-07-31T00:00:00.000Z'),
          }),
          {},
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'QUEST_TASK_CONFIG_FROZEN',
          freeze_reason: 'QUEST_ALREADY_STARTED',
        }),
      });
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(questMediaWrite.execute).not.toHaveBeenCalled();
    });

    it('rejects social-reward configuration changes after a legacy quest starts', async () => {
      const questId = new Types.ObjectId();
      questModel.findById.mockResolvedValue({
        _id: questId,
        campaign_revision: 2,
        config_revision: 3,
        reward_model: 'legacy_v1',
        start_date: new Date('2020-06-01T00:00:00.000Z'),
        end_date: new Date('2099-06-30T00:00:00.000Z'),
        facebook_post: 'https://facebook.example/original',
        facebook_page: '',
        line: '',
      });

      await expect(
        service.createQuest(
          dto({
            _id: String(questId),
            campaign_revision: 2,
            expected_config_revision: 3,
            start_date: new Date('2020-06-01T00:00:00.000Z'),
            end_date: new Date('2099-06-30T00:00:00.000Z'),
            facebook_post: 'https://facebook.example/changed',
          }),
          {},
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'QUEST_TASK_CONFIG_FROZEN',
          freeze_reason: 'QUEST_ALREADY_STARTED',
        }),
      });
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(questMediaWrite.execute).not.toHaveBeenCalled();
    });

    it('rejects a brand-new campaign whose start window already began', async () => {
      questModel.findById.mockResolvedValue(null);

      await expect(
        service.createQuest(
          dto({
            start_date: new Date(Date.now() - 60_000),
            end_date: new Date('2099-06-30T00:00:00.000Z'),
          }),
          allFiles(),
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'QUEST_TASK_CONFIG_FROZEN',
          freeze_reason: 'QUEST_ALREADY_STARTED',
        }),
      });
      expect(questMediaWrite.execute).not.toHaveBeenCalled();
      expect(questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });
});

describe('PointService.netPointsForAction', () => {
  it("sums one member's rows for one action, net of removals", async () => {
    const userId = new Types.ObjectId().toHexString();
    const find = jest.fn().mockReturnValue(
      makeQuery([
        { type: 'add', point: 10 },
        { type: 'add', point: 10 },
        { type: 'remove', point: 10 },
      ]),
    );
    const service = buildPointService({ find });

    await expect(service.netPointsForAction(userId, 'ad_reward')).resolves.toBe(
      10,
    );
    expect(find).toHaveBeenCalledTimes(1);
    expect(find.mock.calls[0][0]).toEqual({
      user_id: new Types.ObjectId(userId),
      action: 'ad_reward',
      type: { $in: ['add', 'remove'] },
    });
    // Without `type` every row would sum to zero; the bound keeps a slow read
    // from holding up the whole status.
    expect(find.mock.calls[0][1]).toEqual({ _id: 0, point: 1, type: 1 });
    expect(find.mock.calls[0][2]).toEqual({ maxTimeMS: 2_000 });
  });
});
