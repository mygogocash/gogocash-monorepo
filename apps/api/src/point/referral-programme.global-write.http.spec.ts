import 'reflect-metadata';
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { PointController } from './point.controller';
import { PointService } from './point.service';
import { QuestMediaQaService } from './quest-media-qa.service';
import { QuestRevisionService } from './quest-revision.service';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { ReferralProgrammeService } from './referral-programme.service';
import { TasksService } from './tasksService';

/*
 * #5301 / #5326: PATCH /point/admin-referral-programme (page 45, the referral
 * offer card) is the wording every country's members read, so it is head
 * office's (founder decision, 2 Nov 2026). A region lead and a
 * country-scoped Super Admin are refused with 403 and an allowlisted code,
 * and nothing is stored. Head office still saves. Both reads are unchanged.
 *
 * The real route table, the real global ValidationPipe and the real
 * SanitisedExceptionFilter, behind stand-in guards (who may reach the route
 * is pinned in referral-programme.controller-routes.spec.ts).
 */

const SEA_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN'],
};
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const ACCESS_BY_ADMIN: Record<string, AdminGeoAccess> = {
  'hq-admin': HQ_ACCESS,
  'sea-admin': SEA_REGION,
  'th-admin': TH_ONLY,
};

const WORDING = { cash_tag_en: 'Invite a friend, earn more' };
const ADMIN_VIEW = { copy: { cash_tag_en: 'Invite a friend' }, problems: [] };
const APP_VIEW = { percent: 10, copy: { cash_tag_en: 'Invite a friend' } };

describe('PATCH /point/admin-referral-programme is head office only (#5301, #5326)', () => {
  let app: INestApplication;
  const referralProgramme = {
    save: jest.fn(async () => ({ saved: true })),
    getForAdmin: jest.fn(async () => ADMIN_VIEW),
    getForApp: jest.fn(async () => APP_VIEW),
  };
  const scope = {
    resolveFromRequest: jest.fn(
      async (req: { user?: { sub?: string } }) =>
        ACCESS_BY_ADMIN[req.user?.sub ?? ''] ?? HQ_ACCESS,
    ),
  };

  beforeAll(async () => {
    // The admin named in the test header signs in as a Super Admin.
    const signedIn = {
      canActivate: (context: ExecutionContext) => {
        const req = context.switchToHttp().getRequest<{
          headers: Record<string, string | undefined>;
          user?: unknown;
        }>();
        req.user = {
          sub: req.headers['x-test-admin'],
          username: `${req.headers['x-test-admin']}@gogocash.co`,
          role: 'superadmin',
        };
        return true;
      },
    };
    const passThrough = { canActivate: () => true };
    const moduleRef = await Test.createTestingModule({
      controllers: [PointController],
      providers: [
        { provide: PointService, useValue: {} },
        { provide: TasksService, useValue: {} },
        { provide: QuestMediaQaService, useValue: {} },
        { provide: QuestTaskCatalogService, useValue: {} },
        { provide: QuestRevisionService, useValue: {} },
        { provide: ReferralProgrammeService, useValue: referralProgramme },
        { provide: AdminScopeService, useValue: scope },
      ],
    })
      // Nest instantiates every guard the controller references.
      .overrideGuard(AuthAdminGuard)
      .useValue(signedIn)
      .overrideGuard(RolesGuard)
      .useValue(passThrough)
      .overrideGuard(FirebaseAuthGuard)
      .useValue(passThrough)
      .overrideGuard(RateLimitGuard)
      .useValue(passThrough)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(passThrough)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new SanitisedExceptionFilter());
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => jest.clearAllMocks());

  const patch = (admin: string, body: Record<string, unknown> = WORDING) =>
    request(app.getHttpServer())
      .patch('/point/admin-referral-programme')
      .set('x-test-admin', admin)
      .send(body);

  it('given a head-office Super Admin > then the wording is saved', async () => {
    const response = await patch('hq-admin');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ saved: true });
    expect(referralProgramme.save).toHaveBeenCalledTimes(1);
    expect(referralProgramme.save).toHaveBeenCalledWith(
      expect.objectContaining(WORDING),
      expect.objectContaining({ id: 'hq-admin' }),
    );
  });

  it.each<[string, string, Record<string, unknown>]>([
    ['sea-admin', 'the card wording', WORDING],
    ['sea-admin', 'the inviter reward rules', { inviter_reward_percent: 12 }],
    ['th-admin', 'the card wording', WORDING],
    ['th-admin', 'the inviter reward rules', { inviter_reward_percent: 12 }],
  ])(
    'given a Super Admin who is not head office (%s) saving %s > then 403 with the allowlisted code, and nothing is stored',
    async (admin, _label, body) => {
      const response = await patch(admin, body);

      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({
        statusCode: 403,
        code: 'GLOBAL_SETTING_COUNTRY_SCOPED',
        message:
          'This setting applies to every country, so only head office can change it. Nothing was saved.',
      });
      expect(referralProgramme.save).not.toHaveBeenCalled();
    },
  );

  it.each(['sea-admin', 'th-admin'])(
    'given a Super Admin who is not head office (%s) > then the admin read and the app read are unchanged',
    async (adminId) => {
      const admin = await request(app.getHttpServer())
        .get('/point/admin-referral-programme')
        .set('x-test-admin', adminId);
      const app_ = await request(app.getHttpServer()).get(
        '/point/referral-programme',
      );

      expect(admin.status).toBe(200);
      expect(admin.body).toEqual(ADMIN_VIEW);
      expect(app_.status).toBe(200);
      expect(app_.body).toEqual(APP_VIEW);
    },
  );

  it('given a session with no admin identity > then 401 before any scope read', async () => {
    const response = await patch('');

    expect(response.status).toBe(401);
    expect(scope.resolveFromRequest).not.toHaveBeenCalled();
    expect(referralProgramme.save).not.toHaveBeenCalled();
  });
});
