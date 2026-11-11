import 'reflect-metadata';
import {
  ForbiddenException,
  INestApplication,
  Logger,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  ADMIN_V2_INVITE_CODE_JOURNEYS_PATH,
  ADMIN_V2_INVITE_CODE_JOURNEYS_READ_ACTION,
  ADMIN_V2_INVITE_CODE_MAX_LENGTH,
  type AdminV2InviteCodeJourneysResponse,
} from '@gogocash/contracts';
import request from 'supertest';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { AdminActivityService } from '../activity/admin-activity.service';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import { ReferralsController } from './referrals.controller';
import { ReferralsService } from './referrals.service';

/*
 * #4971 (BE-19, page 46 board 1B): the HTTP boundary of the invite code
 * search. The real route table, the real global ValidationPipe and the real
 * SanitisedExceptionFilter, behind stand-in guards (who may reach the route
 * and its rate limit are pinned in admin-rbac-guards.spec.ts). Each search is
 * a member read: one access-log entry naming the friends shown and the
 * inviter whose invite was searched, never the code typed.
 */

const PATH = ADMIN_V2_INVITE_CODE_JOURNEYS_PATH;
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const ADMIN = { sub: 'th-admin', email: 'th.ops@gogocash.co', role: 'viewer' };
const INDEX_NOT_READY =
  'Invite code search is not set up yet: the converted-visit index has not been built. Ask an engineer to run npm run migrate:referral-visit-converted-index.';
const FRIEND_A = '665f0c0ffee00000000c0101';
const FRIEND_B = '665f0c0ffee00000000c0102';
const INVITER = '665f0c0ffee00000000c0001';
const ANSWER: AdminV2InviteCodeJourneysResponse = {
  code: 'GG7N2K',
  window_days: 90,
  since: '2026-08-05T05:00:00.000Z',
  total: 2,
  total_capped: false,
  journeys: [FRIEND_A, FRIEND_B].map((friend_id) => ({
    friend_id,
    joined_at: '2026-11-01T03:00:00.000Z',
    device: 'iphone',
    link_shape: 'ref',
    consent_granted: false,
    first_seen_at: '2026-11-01T02:48:00.000Z',
    last_seen_at: '2026-11-01T03:00:00.000Z',
    steps: [],
    stopped_at: 'signup_completed',
  })),
};
/** What the service hands the controller: the answer, and who was searched. */
const SEARCH = { answer: ANSWER, inviterId: INVITER as string | null };

const asAdmin = (user: Record<string, unknown> | null) => ({
  canActivate: (context: {
    switchToHttp(): { getRequest(): Record<string, unknown> };
  }) => {
    if (user) context.switchToHttp().getRequest().user = { ...user };
    return true;
  },
});

describe('GET /admin/referral-funnel/journeys over HTTP (#4971)', () => {
  let app: INestApplication;
  let errorLog: jest.SpyInstance;
  const service = {
    getFunnel: jest.fn(async () => ({ range: '30d' })),
    getInviteCodeJourneys: jest.fn(
      async (_query: unknown, _access: unknown) => SEARCH,
    ),
  };
  const appendRead = jest.fn(async (_entry: unknown) => undefined);
  const scope = {
    resolveFromRequest: jest.fn(async (_req: unknown) => TH_ONLY),
  };

  beforeAll(async () => {
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const allow = asAdmin(ADMIN);
    const moduleRef = await Test.createTestingModule({
      controllers: [ReferralsController],
      providers: [
        Reflector,
        { provide: ReferralsService, useValue: service },
        { provide: AdminActivityService, useValue: { appendRead } },
        { provide: AdminScopeService, useValue: scope },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(allow)
      .overrideGuard(RolesGuard)
      .useValue(allow)
      .overrideGuard(RateLimitGuard)
      .useValue(allow)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
    errorLog.mockRestore();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    appendRead.mockImplementation(async () => undefined);
    service.getInviteCodeJourneys.mockImplementation(async () => SEARCH);
  });

  it("answers the service's journeys for the code, in the scope this request resolves to", async () => {
    const res = await request(app.getHttpServer())
      .get(PATH)
      .query({ code: 'gg7-n2k' })
      .expect(200);
    expect(res.body).toEqual(ANSWER);
    expect(service.getInviteCodeJourneys).toHaveBeenCalledTimes(1);
    expect(service.getInviteCodeJourneys).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'gg7-n2k' }),
      TH_ONLY,
    );
    expect(service.getFunnel).not.toHaveBeenCalled();
    expect(scope.resolveFromRequest).toHaveBeenCalledWith(
      expect.objectContaining({ user: ADMIN }),
    );
  });

  it('still routes the funnel to the funnel', async () => {
    await request(app.getHttpServer())
      .get('/admin/referral-funnel')
      .expect(200);
    expect(service.getFunnel).toHaveBeenCalledTimes(1);
    expect(service.getInviteCodeJourneys).not.toHaveBeenCalled();
  });

  it('writes one access-log entry per search: the count, the friends shown and the inviter searched, never the code', async () => {
    await request(app.getHttpServer())
      .get(PATH)
      .query({ code: 'GG7N2K' })
      .expect(200);
    expect(appendRead).toHaveBeenCalledTimes(1);
    expect(appendRead).toHaveBeenCalledWith({
      actor_id: 'th-admin',
      actor_label: 'th.ops@gogocash.co',
      action: ADMIN_V2_INVITE_CODE_JOURNEYS_READ_ACTION,
      entity_type: 'referral',
      summary: 'Searched an invite code',
      metadata: {
        result_count: 2,
        query_kind: 'text',
        query_len: 6,
        subject_ids: [FRIEND_A, FRIEND_B, INVITER],
      },
    });
    expect(JSON.stringify(appendRead.mock.calls)).not.toMatch(/GG7N2K/i);
  });

  it('never puts the inviter in the answer', async () => {
    const res = await request(app.getHttpServer())
      .get(PATH)
      .query({ code: 'GG7N2K' })
      .expect(200);
    expect(JSON.stringify(res.body)).not.toContain(INVITER);
  });

  it('a code no member holds logs the friends shown only', async () => {
    service.getInviteCodeJourneys.mockImplementation(async () => ({
      answer: ANSWER,
      inviterId: null,
    }));
    await request(app.getHttpServer())
      .get(PATH)
      .query({ code: 'GG7N2K' })
      .expect(200);
    expect(appendRead.mock.calls[0]?.[0]).toMatchObject({
      metadata: { result_count: 2, subject_ids: [FRIEND_A, FRIEND_B] },
    });
  });

  /*
   * Review round 2, L1: the entry counts every journey found, like GET
   * /admin/referrals' total, not only the 50 an answer lists.
   */
  it('logs the whole count found, not only the journeys shown', async () => {
    service.getInviteCodeJourneys.mockImplementation(async () => ({
      answer: { ...ANSWER, total: 500, total_capped: true },
      inviterId: INVITER,
    }));
    await request(app.getHttpServer())
      .get(PATH)
      .query({ code: 'GG7N2K' })
      .expect(200);
    expect(appendRead.mock.calls[0]?.[0]).toMatchObject({
      metadata: {
        result_count: 500,
        subject_ids: [FRIEND_A, FRIEND_B, INVITER],
      },
    });
  });

  it('logs a search that found nobody too, naming the inviter searched', async () => {
    service.getInviteCodeJourneys.mockImplementation(async () => ({
      answer: { ...ANSWER, total: 0, journeys: [] },
      inviterId: INVITER,
    }));
    await request(app.getHttpServer())
      .get(PATH)
      .query({ code: 'ZZZZZZ' })
      .expect(200);
    expect(appendRead).toHaveBeenCalledTimes(1);
    expect(appendRead.mock.calls[0]?.[0]).toMatchObject({
      action: ADMIN_V2_INVITE_CODE_JOURNEYS_READ_ACTION,
      metadata: { result_count: 0, subject_ids: [INVITER] },
    });
  });

  it('fails the search when its access-log entry cannot be written', async () => {
    appendRead.mockImplementation(async () => {
      throw new Error('activity store down');
    });
    const res = await request(app.getHttpServer())
      .get(PATH)
      .query({ code: 'GG7N2K' })
      .expect(500);
    expect(res.body).not.toHaveProperty('journeys');
  });

  it("answers the service's refusal in the API's envelope, and logs nothing", async () => {
    service.getInviteCodeJourneys.mockImplementation(async () => {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    });
    const res = await request(app.getHttpServer())
      .get(PATH)
      .query({ code: 'GG7N2K' })
      .expect(403);
    expect(res.body).toEqual({
      statusCode: 403,
      message: ADMIN_GEO_OUT_OF_SCOPE,
      timestamp: expect.any(String),
      path: `${PATH}?code=[redacted]`,
    });
    expect(appendRead).not.toHaveBeenCalled();
  });

  it('answers a missing index as 503 INVITE_CODE_JOURNEYS_INDEX_NOT_READY, the code and the words surviving the filter, and logs nothing (#5359)', async () => {
    service.getInviteCodeJourneys.mockImplementation(async () => {
      throw new ServiceUnavailableException({
        code: 'INVITE_CODE_JOURNEYS_INDEX_NOT_READY',
        message: INDEX_NOT_READY,
      });
    });
    const res = await request(app.getHttpServer())
      .get(PATH)
      .query({ code: 'GG7N2K' })
      .expect(503);
    expect(res.body).toEqual({
      statusCode: 503,
      code: 'INVITE_CODE_JOURNEYS_INDEX_NOT_READY',
      message: INDEX_NOT_READY,
      timestamp: expect.any(String),
      path: `${PATH}?code=[redacted]`,
    });
    expect(appendRead).not.toHaveBeenCalled();
  });

  it.each([
    [
      'no code',
      {},
      `code must be shorter than or equal to ${ADMIN_V2_INVITE_CODE_MAX_LENGTH} characters, code must be a string`,
    ],
    [
      'a code past 64 characters',
      { code: 'A'.repeat(ADMIN_V2_INVITE_CODE_MAX_LENGTH + 1) },
      `code must be shorter than or equal to ${ADMIN_V2_INVITE_CODE_MAX_LENGTH} characters`,
    ],
    [
      'a key the route does not take',
      { code: 'GG7N2K', range: '30d' },
      'property range should not exist',
    ],
  ])(
    'refuses %s with 400 and the pipe words, before anything is read or logged',
    async (_label, query, message) => {
      const res = await request(app.getHttpServer())
        .get(PATH)
        .query(query)
        .expect(400);
      expect(res.body.message).toBe(message);
      expect(service.getInviteCodeJourneys).not.toHaveBeenCalled();
      expect(scope.resolveFromRequest).not.toHaveBeenCalled();
      expect(appendRead).not.toHaveBeenCalled();
    },
  );
});
