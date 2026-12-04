import { Test, TestingModule } from '@nestjs/testing';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Request } from 'express';
import { PointController } from './point.controller';
import { PointService } from './point.service';
import { TasksService } from './tasksService';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { Types } from 'mongoose';
import { QuestMediaQaService } from './quest-media-qa.service';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { QuestRevisionService } from './quest-revision.service';
import { ReferralProgrammeService } from './referral-programme.service';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';

/**
 * PointController is a thin HTTP delegator: it forwards each route to the right
 * PointService/TasksService method and, for authenticated routes, extracts the
 * caller id from req['user'].sub. The behavior contract under test is therefore
 * "the right service method is called with the right arguments (and the right
 * user id)" — getting the wrong id here means one user's quest points/PII would
 * be read or written under another user's request.
 */
describe('PointController', () => {
  let controller: PointController;
  let pointService: jest.Mocked<PointService>;
  let tasksService: jest.Mocked<TasksService>;
  let questMediaQa: jest.Mocked<QuestMediaQaService>;
  let questTaskCatalog: jest.Mocked<QuestTaskCatalogService>;
  let questRevision: jest.Mocked<QuestRevisionService>;

  // A sentinel each delegating method returns so we can assert the controller
  // returns the service result verbatim (no transformation).
  const RESULT = Symbol('service-result');

  const pointServiceMock = {
    create: jest.fn().mockReturnValue(RESULT),
    findAll: jest.fn().mockReturnValue(RESULT),
    getPoint: jest.fn().mockReturnValue(RESULT),
    getListReferral: jest.fn().mockReturnValue(RESULT),
    getQuestRankList: jest.fn().mockReturnValue(RESULT),
    getMyQuestRankListOfPoint: jest.fn().mockReturnValue(RESULT),
    getQuestLiveRankBundle: jest.fn().mockReturnValue(RESULT),
    getQuestRankListOfPoint: jest.fn().mockReturnValue(RESULT),
    getPublicQuestLeaderboard: jest.fn().mockReturnValue(RESULT),
    createQuest: jest.fn().mockReturnValue(RESULT),
    updateQuestCampaign: jest.fn().mockReturnValue(RESULT),
    closeQuest: jest.fn().mockReturnValue(RESULT),
    getQuestAdmin: jest.fn().mockReturnValue(RESULT),
    getQuestAdminLeaderboard: jest.fn().mockReturnValue(RESULT),
    getQuestTaskDeeplinkSummary: jest.fn().mockReturnValue(RESULT),
    getQuestManagementCapabilities: jest.fn().mockReturnValue(RESULT),
    getQuestOpen: jest.fn().mockReturnValue(RESULT),
    getQuestSocial: jest.fn().mockReturnValue(RESULT),
    getQuestAll: jest.fn().mockReturnValue(RESULT),
    getQuestEndTRound: jest.fn().mockReturnValue(RESULT),
    questSocial: jest.fn().mockReturnValue(RESULT),
    updateQuestSocial: jest.fn().mockReturnValue(RESULT),
    getMyPointSumEveryMonth: jest.fn().mockReturnValue(RESULT),
    getSpacialPointNextRound: jest.fn().mockReturnValue(RESULT),
  };

  const tasksServiceMock = {
    handleCron: jest.fn().mockReturnValue(RESULT),
  };
  const questMediaQaMock = {
    readiness: jest.fn().mockReturnValue(RESULT),
    status: jest.fn().mockReturnValue(RESULT),
    cleanupAcceptance: jest.fn().mockReturnValue(RESULT),
  };
  const questTaskCatalogMock = {
    getPublicCatalog: jest.fn().mockReturnValue(RESULT),
    getAdminCatalog: jest.fn().mockReturnValue(RESULT),
  };
  const questRevisionMock = {
    createRevision: jest.fn().mockReturnValue(RESULT),
    publishRevision: jest.fn().mockReturnValue(RESULT),
  };

  // Build a fake Express request carrying the auth-resolved user, mirroring what
  // FirebaseAuthGuard/AuthAdminGuard set on request['user'].
  const reqWithUser = (sub: string): Request & { user: { sub: string } } =>
    ({ user: { sub } }) as Request & { user: { sub: string } };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [PointController],
      providers: [
        { provide: PointService, useValue: pointServiceMock },
        { provide: TasksService, useValue: tasksServiceMock },
        { provide: QuestMediaQaService, useValue: questMediaQaMock },
        { provide: QuestTaskCatalogService, useValue: questTaskCatalogMock },
        { provide: QuestRevisionService, useValue: questRevisionMock },
        { provide: ReferralProgrammeService, useValue: {} },
        // #5862 R-L7: a controller with no scope service now refuses, so the
        // unit wires one that answers head office, as the tests expect.
        {
          provide: AdminScopeService,
          useValue: { resolveFromRequest: jest.fn(async () => HQ_ACCESS) },
        },
      ],
    })
      // The guards have their own DB/JWT deps; the controller's behavior does not
      // depend on them, so neutralize them to keep the test a fast unit.
      .overrideGuard(FirebaseAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(AuthAdminGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(TermsAcceptanceGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<PointController>(PointController);
    pointService = module.get(PointService);
    tasksService = module.get(TasksService);
    questMediaQa = module.get(QuestMediaQaService);
    questTaskCatalog = module.get(QuestTaskCatalogService);
    questRevision = module.get(QuestRevisionService);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('getQuestTaskCatalog delegates the public read to QuestTaskCatalogService', () => {
    expect(controller.getQuestTaskCatalog()).toBe(RESULT);
    expect(questTaskCatalog.getPublicCatalog).toHaveBeenCalledTimes(1);
  });

  it('getQuestManagementCapabilities delegates the protected admin capability read', () => {
    expect(controller.getQuestManagementCapabilities()).toBe(RESULT);
    expect(pointService.getQuestManagementCapabilities).toHaveBeenCalledTimes(
      1,
    );
  });

  it('rate-limits the public task catalog to sixty reads per minute per edge IP', () => {
    expect(
      Reflect.getMetadata(
        RATE_LIMIT_KEY,
        PointController.prototype.getQuestTaskCatalog,
      ),
    ).toEqual({ windowMs: 60_000, max: 60 });
  });

  it('getQuestAdminEffectiveTasks delegates the protected quest read by id', async () => {
    await expect(
      controller.getQuestAdminEffectiveTasks('quest-1'),
    ).resolves.toBe(RESULT);
    expect(questTaskCatalog.getAdminCatalog).toHaveBeenCalledWith(
      'quest-1',
      HQ_ACCESS,
    );
  });

  it('getQuestAdminLeaderboard delegates the protected quest read by id', async () => {
    await expect(controller.getQuestAdminLeaderboard('quest-1')).resolves.toBe(
      RESULT,
    );
    expect(pointService.getQuestAdminLeaderboard).toHaveBeenCalledWith(
      'quest-1',
      HQ_ACCESS,
    );
  });

  it('getQuestTaskDeeplinkSummary delegates the protected quest read by id', async () => {
    await expect(
      controller.getQuestTaskDeeplinkSummary('quest-1'),
    ).resolves.toBe(RESULT);
    expect(pointService.getQuestTaskDeeplinkSummary).toHaveBeenCalledWith(
      'quest-1',
      HQ_ACCESS,
    );
  });

  it('keeps effective task previews read-only for every authenticated admin', () => {
    const method = PointController.prototype.getQuestAdminEffectiveTasks;

    expect(Reflect.getMetadata(GUARDS_METADATA, method)).toEqual([
      AuthAdminGuard,
      RolesGuard,
    ]);
    // Every authenticated admin still passes: `viewer` is the lowest tier and
    // roleHasAccess is a rank comparison. Declaring it is what stops RolesGuard
    // failing open here.
    expect(Reflect.getMetadata(ROLES_KEY, method)).toEqual(['viewer']);
  });

  // prod-readiness F2: quest-list returns every user's email + per-conversion
  // sale amounts and has no first-party customer consumer, so it must be
  // admin-only (previously unguarded => unauthenticated mass-PII leak).
  it('keeps the cross-user quest-list analytics route admin-only', () => {
    const method = PointController.prototype.getQuestRankList;

    expect(Reflect.getMetadata(GUARDS_METADATA, method)).toEqual([
      AuthAdminGuard,
      RolesGuard,
    ]);
    // Every authenticated admin still reads it — `viewer` is the lowest tier.
    // The declaration is what closes RolesGuard's fail-open path.
    expect(Reflect.getMetadata(ROLES_KEY, method)).toEqual(['viewer']);
  });

  it.each([
    'createQuestRevision',
    'publishQuestRevision',
    'updateQuestCampaign',
  ] as const)('keeps %s superadmin-only', (methodName) => {
    const method = PointController.prototype[methodName];

    expect(Reflect.getMetadata(GUARDS_METADATA, method)).toEqual([
      AuthAdminGuard,
      RolesGuard,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, method)).toEqual(['superadmin']);
  });

  it('createQuestRevision delegates with the authenticated admin actor', () => {
    const input = { request_key: 'quest-revision:test' } as never;
    expect(
      controller.createQuestRevision(reqWithUser('admin-1'), 'quest-1', input),
    ).toBe(RESULT);
    expect(questRevision.createRevision).toHaveBeenCalledWith(
      'quest-1',
      input,
      'admin-1',
    );
  });

  it('publishQuestRevision delegates with the authenticated admin actor', () => {
    const input = { request_key: 'quest-publish:test' } as never;
    expect(
      controller.publishQuestRevision(reqWithUser('admin-1'), 'quest-1', input),
    ).toBe(RESULT);
    expect(questRevision.publishRevision).toHaveBeenCalledWith(
      'quest-1',
      input,
      'admin-1',
    );
  });

  describe('create', () => {
    it('create > given a CreatePointDto > then it forwards the dto to PointService.create and returns its result', () => {
      const dto = { foo: 'bar' } as never;

      const result = controller.create(dto);

      expect(pointService.create).toHaveBeenCalledTimes(1);
      expect(pointService.create).toHaveBeenCalledWith(dto);
      expect(result).toBe(RESULT);
    });
  });

  describe('findAll', () => {
    it('findAll > given no arguments > then it delegates to PointService.findAll', () => {
      const result = controller.findAll();

      expect(pointService.findAll).toHaveBeenCalledTimes(1);
      expect(result).toBe(RESULT);
    });
  });

  describe('findOne', () => {
    // Reads the caller's own point balance — must scope to req.user.sub, never a
    // client-supplied id.
    it('findOne > given an authenticated request > then it reads the point of req.user.sub', () => {
      const result = controller.findOne(reqWithUser('user-123'));

      expect(pointService.getPoint).toHaveBeenCalledWith('user-123');
      expect(result).toBe(RESULT);
    });

    it('findOne > given a request with no resolved user > then it passes undefined (does not crash)', async () => {
      await controller.findOne({} as unknown as Request);

      expect(pointService.getPoint).toHaveBeenCalledWith(undefined);
    });
  });

  describe('getListReferral', () => {
    it('getListReferral > given an authenticated request > then it lists referrals for req.user.sub', async () => {
      await controller.getListReferral(reqWithUser('ref-owner'));

      expect(pointService.getListReferral).toHaveBeenCalledWith('ref-owner');
    });
  });

  describe('getQuestRankList', () => {
    it('getQuestRankList > given a start and end date > then it forwards both to PointService.getQuestRankList', async () => {
      await expect(
        controller.getQuestRankList('2024-01-01', '2024-01-31'),
      ).resolves.toBe(RESULT);

      expect(pointService.getQuestRankList).toHaveBeenCalledWith(
        '2024-01-01',
        '2024-01-31',
        undefined,
        HQ_ACCESS,
      );
    });
  });

  describe('getMyQuestRank', () => {
    // Per-user quest ranking — the user id must come from the token, and the date
    // window must be passed through in order.
    it('getMyQuestRank > given an authenticated request and date range > then it queries req.user.sub for that window', async () => {
      await controller.getMyQuestRank(
        reqWithUser('me-99'),
        '2024-02-01',
        '2024-02-29',
      );

      expect(pointService.getMyQuestRankListOfPoint).toHaveBeenCalledWith(
        'me-99',
        '2024-02-01',
        '2024-02-29',
      );
    });
  });

  describe('getQuestLiveRank', () => {
    it('uses the authenticated user id and exact Quest window for the combined live read', () => {
      const result = controller.getQuestLiveRank(
        reqWithUser('me-99'),
        '2024-02-01',
        '2024-02-29',
      );

      expect(pointService.getQuestLiveRankBundle).toHaveBeenCalledWith(
        'me-99',
        '2024-02-01',
        '2024-02-29',
      );
      expect(result).toBe(RESULT);
    });

    it('is protected by the customer Firebase auth guard', () => {
      const guards = Reflect.getMetadata(
        GUARDS_METADATA,
        PointController.prototype.getQuestLiveRank,
      );
      expect(guards).toContain(FirebaseAuthGuard);
      expect(guards).toContain(RateLimitGuard);
      expect(
        Reflect.getMetadata(
          RATE_LIMIT_KEY,
          PointController.prototype.getQuestLiveRank,
        ),
      ).toEqual({
        windowMs: 60_000,
        max: 30,
        key: 'quest-live-rank-authenticated',
        authenticatedPrincipal: { maxPerClient: 600 },
      });
    });
  });

  describe('addPoint (check-points route)', () => {
    // NOTE: despite the handler name "addPoint", it does NOT add points; it
    // delegates to the read-only, PII-stripped public leaderboard projection
    // (prod-readiness F1). Pinning the actual current behavior so a refactor
    // can't silently turn this into a write or re-expose PII.
    it('addPoint > given a date range > then it delegates to the PII-stripped getPublicQuestLeaderboard (read-only, not a points mutation)', () => {
      const result = controller.addPoint('2024-03-01', '2024-03-31');

      expect(pointService.getPublicQuestLeaderboard).toHaveBeenCalledWith(
        '2024-03-01',
        '2024-03-31',
      );
      // must NOT call the full-shape method directly on the public route.
      expect(pointService.getQuestRankListOfPoint).not.toHaveBeenCalled();
      expect(tasksService.handleCron).not.toHaveBeenCalled();
      expect(result).toBe(RESULT);
    });

    // Unauthenticated public leaderboard — conservative 120/min because when
    // CF_EDGE_SECRET is unset the rate-limit key falls back to client IP /
    // unknown (spoofable). Explicit key so this route shares one bucket.
    it('addPoint > rate-limits the public check-points leaderboard', () => {
      const method = PointController.prototype.addPoint;
      expect(Reflect.getMetadata(GUARDS_METADATA, method)).toEqual([
        RateLimitGuard,
      ]);
      expect(Reflect.getMetadata(RATE_LIMIT_KEY, method)).toEqual({
        windowMs: 60_000,
        max: 120,
        key: 'quest-leaderboard-public',
      });
    });
  });

  describe('savePoint', () => {
    it('savePoint > given no arguments > then it triggers TasksService.handleCron', () => {
      const result = controller.savePoint();

      expect(tasksService.handleCron).toHaveBeenCalledTimes(1);
      expect(result).toBe(RESULT);
    });
  });

  describe('createQuest', () => {
    // Admin quest creation with banner uploads: both the DTO and the uploaded
    // file map must reach the service unmodified, or banners would be dropped.
    it('createQuest > given a quest dto and uploaded files > then it forwards both to PointService.createQuest', () => {
      const dto = {
        start_date: new Date('2024-01-01'),
        end_date: new Date('2024-01-31'),
        status: 'open',
      } as never;
      const files = {
        banner_en: [{ originalname: 'en.png' }],
        banner_th: [{ originalname: 'th.png' }],
      } as never;

      const req = {} as Request;
      const result = controller.createQuest(dto, files, req);

      expect(pointService.createQuest).toHaveBeenCalledWith(
        dto,
        files,
        undefined,
      );
      expect(result).toBe(RESULT);
    });
  });

  describe('updateQuestCampaign', () => {
    it('forwards the route id, campaign dto, and partial banner uploads to PointService (#636)', () => {
      const dto = {
        request_key: 'quest-media:update-request',
        campaign_revision: 3,
        expected_config_revision: 7,
        start_date: new Date('2024-01-01'),
        end_date: new Date('2024-01-31'),
        facebook_post: '',
        facebook_page: '',
        line: '',
      };
      const files = {
        banner_en: [{ originalname: 'replacement-en.png' }],
      } as never;

      const req = {} as Request;
      const result = controller.updateQuestCampaign(
        'quest-636',
        dto,
        files,
        req,
      );

      expect(pointService.updateQuestCampaign).toHaveBeenCalledWith(
        'quest-636',
        dto,
        files,
        undefined,
      );
      expect(result).toBe(RESULT);
    });
  });

  describe('quest media acceptance routes', () => {
    it('returns the read-only readiness contract', () => {
      expect(controller.getQuestMediaReadiness()).toBe(RESULT);
      expect(questMediaQa.readiness).toHaveBeenCalledTimes(1);
    });

    it('reads nonce-scoped QA status by request key', () => {
      expect(controller.getQuestMediaQaStatus('quest-media:qa:test')).toBe(
        RESULT,
      );
      expect(questMediaQa.status).toHaveBeenCalledWith('quest-media:qa:test');
    });

    it('delegates guarded acceptance cleanup without changing its body', () => {
      const input = {
        quest_id: new Types.ObjectId().toHexString(),
        request_key: 'quest-media:qa:test-command',
        qa_marker: 'quest-media-qa:test-marker',
        cleanup_nonce: 'n'.repeat(32),
      };
      expect(controller.cleanupQuestMediaAcceptance(input)).toBe(RESULT);
      expect(questMediaQa.cleanupAcceptance).toHaveBeenCalledWith(input);
    });
  });

  describe('closeQuest', () => {
    it('closeQuest > given a CloseQuestDto > then it forwards it to PointService.closeQuest', async () => {
      const dto = {
        quest_id: new Types.ObjectId().toHexString(),
        expected_campaign_revision: 2,
        status: 'close',
      } as never;

      const req = {} as Request;
      await controller.closeQuest(dto, req);

      expect(pointService.closeQuest).toHaveBeenCalledWith(dto, undefined);
    });
  });

  describe('getAdminQuestOpen', () => {
    it('getAdminQuestOpen > when called > then it delegates to PointService.getQuestAdmin with the admin scope', async () => {
      const result = await controller.getAdminQuestOpen();

      expect(pointService.getQuestAdmin).toHaveBeenCalledTimes(1);
      expect(pointService.getQuestAdmin).toHaveBeenCalledWith(HQ_ACCESS);
      expect(result).toBe(RESULT);
    });
  });

  describe('getQuestOpen', () => {
    it('getQuestOpen > when called > then it delegates to PointService.getQuestOpen', async () => {
      await controller.getQuestOpen();

      expect(pointService.getQuestOpen).toHaveBeenCalledTimes(1);
    });
  });

  describe('getQuestSocial', () => {
    it('getQuestSocial > given an authenticated request > then it reads social quests for req.user.sub', async () => {
      await controller.getQuestSocial(reqWithUser('social-user'));

      expect(pointService.getQuestSocial).toHaveBeenCalledWith('social-user');
    });
  });

  describe('getQuestAll', () => {
    it('getQuestAll > when called > then it delegates to PointService.getQuestAll', async () => {
      await controller.getQuestAll();

      expect(pointService.getQuestAll).toHaveBeenCalledTimes(1);
    });
  });

  describe('getQuestEndToRound', () => {
    // Admin-only round aggregation that returns user PII; verify it forwards the
    // window to the (correctly spelled) service method.
    it('getQuestEndToRound > given a date range > then it forwards both dates to PointService.getQuestEndTRound', async () => {
      await controller.getQuestEndToRound('2024-04-01', '2024-04-30');

      expect(pointService.getQuestEndTRound).toHaveBeenCalledWith(
        '2024-04-01',
        '2024-04-30',
        HQ_ACCESS,
      );
    });
  });

  describe('questSocial', () => {
    // Mutating a social-quest action: id from token, plus the type/action route
    // params, all in order.
    it('questSocial > given type and action params > then it calls PointService.questSocial with req.user.sub, type, action', async () => {
      await controller.questSocial(
        reqWithUser('qs-user'),
        'facebook',
        'follow',
      );

      expect(pointService.questSocial).toHaveBeenCalledWith(
        'qs-user',
        'facebook',
        'follow',
      );
    });

    it('questSocial > authenticates before charging the claim rate budget', () => {
      const method = PointController.prototype.questSocial;
      expect(Reflect.getMetadata(GUARDS_METADATA, method)).toEqual([
        FirebaseAuthGuard,
        TermsAcceptanceGuard,
        RateLimitGuard,
      ]);
      expect(Reflect.getMetadata(RATE_LIMIT_KEY, method)).toEqual({
        windowMs: 60_000,
        max: 20,
        key: 'quest-social-claim',
      });
    });
  });

  describe('updateQuestSocial', () => {
    // The route :id is the quest id; the actor must still be the token user, not
    // the path id. Assert both reach the service in the right slots.
    it('updateQuestSocial > given a quest id param > then it passes (req.user.sub, id) to PointService.updateQuestSocial', async () => {
      await controller.updateQuestSocial(reqWithUser('actor-1'), 'quest-42');

      expect(pointService.updateQuestSocial).toHaveBeenCalledWith(
        'actor-1',
        'quest-42',
      );
    });

    it('updateQuestSocial > shares the quest-social-claim rate budget after auth', () => {
      const method = PointController.prototype.updateQuestSocial;
      expect(Reflect.getMetadata(GUARDS_METADATA, method)).toEqual([
        FirebaseAuthGuard,
        TermsAcceptanceGuard,
        RateLimitGuard,
      ]);
      expect(Reflect.getMetadata(RATE_LIMIT_KEY, method)).toEqual({
        windowMs: 60_000,
        max: 20,
        key: 'quest-social-claim',
      });
    });
  });

  describe('getMyPointSumAllMonth', () => {
    it('getMyPointSumAllMonth > given an authenticated request > then it sums months for req.user.sub', async () => {
      await controller.getMyPointSumAllMonth(reqWithUser('sum-user'));

      expect(pointService.getMyPointSumEveryMonth).toHaveBeenCalledWith(
        'sum-user',
      );
    });
  });

  describe('getSpacialPointNextRound', () => {
    it('getSpacialPointNextRound > given a date range > then it forwards both dates to PointService.getSpacialPointNextRound', async () => {
      await controller.getSpacialPointNextRound('2024-05-01', '2024-05-31');

      expect(pointService.getSpacialPointNextRound).toHaveBeenCalledWith(
        '2024-05-01',
        '2024-05-31',
        HQ_ACCESS,
      );
    });
  });
});
