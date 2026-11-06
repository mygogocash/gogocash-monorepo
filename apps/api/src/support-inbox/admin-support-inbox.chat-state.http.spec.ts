import 'reflect-metadata';
import {
  ConflictException,
  INestApplication,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  ADMIN_V2_INBOX_BLOCK_FORBIDDEN_CODE,
  ADMIN_V2_INBOX_BLOCK_FORBIDDEN_MESSAGE,
  ADMIN_V2_INBOX_BLOCK_REASON_MESSAGE,
  ADMIN_V2_INBOX_PATH,
  ADMIN_V2_INBOX_SEARCH_MESSAGE,
  ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE,
  adminV2InboxThreadActionPath,
} from '@gogocash/contracts';
import request from 'supertest';

import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import type { AdminGeoAccess } from '../admin/scope/admin-geo-scope';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { SanitisedExceptionFilter } from '../common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../common/validation-pipe.options';

import { AdminSupportInboxController } from './admin-support-inbox.controller';
import { SupportInboxService } from './support-inbox.service';

/*
 * #4273 (BE-08, page 12): the HTTP boundary of the v2 inbox's chat-state
 * writes and the list's search. The real global ValidationPipe, the route's
 * own pipe and the global error filter sit in front of the real controller,
 * so the paths, the 200 answers, the trimmed limits with their exact words
 * and the 409 code are proven over HTTP.
 */

const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const THREAD_ID = '65f0000000000000000000aa';
const MEMBER_ID = '65f0000000000000000000a1';
const AT = new Date('2026-10-30T03:00:00.000Z');

describe('Customer inbox chat-state routes over HTTP (#4273)', () => {
  let app: INestApplication;
  const flag = async () => ({ changed: true, gogocashUserId: MEMBER_ID });
  const inbox = {
    assertThreadInScope: jest.fn(async (_id: string, _a: unknown) => undefined),
    markThreadUnread: jest.fn(flag),
    setThreadFollowing: jest.fn(flag),
    setThreadAlertsMuted: jest.fn(flag),
    blockThread: jest.fn(
      async (_id: string, reason: string, actor: { label: string }) => ({
        block: { reason, at: AT, byLabel: actor.label },
        gogocashUserId: MEMBER_ID,
      }),
    ),
    unblockThread: jest.fn(flag),
    listThreads: jest.fn(async () => []),
    listThreadsPaged: jest.fn(async () => ({ items: [], next_cursor: null })),
  };
  const activity = {
    append: jest.fn(async (_input: unknown) => undefined),
    appendRead: jest.fn(async (_input: unknown) => undefined),
  };
  const scope = { resolveFromRequest: jest.fn(async () => TH_ONLY) };

  beforeAll(async () => {
    const allow = {
      canActivate: (context: {
        switchToHttp(): { getRequest(): Record<string, unknown> };
      }) => {
        context.switchToHttp().getRequest().user = {
          sub: 'admin-1',
          username: 'agent',
        };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminSupportInboxController],
      providers: [
        Reflector,
        { provide: SupportInboxService, useValue: inbox },
        { provide: AdminActivityService, useValue: activity },
        { provide: AdminScopeService, useValue: scope },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(allow)
      .overrideGuard(RolesGuard)
      .useValue(allow)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => jest.clearAllMocks());

  const server = () => app.getHttpServer();
  const path = (action: 'unread' | 'following' | 'alerts' | 'block') =>
    adminV2InboxThreadActionPath(THREAD_ID, action);

  it('POST unread answers 200 { ok, unread } and takes no body', async () => {
    const res = await request(server()).post(path('unread')).expect(200);
    expect(res.body).toEqual({ ok: true, unread: true });
    expect(inbox.markThreadUnread).toHaveBeenCalledWith(THREAD_ID);
  });

  it('POST following and alerts answer 200 with the new state', async () => {
    await request(server())
      .post(path('following'))
      .send({ following: true })
      .expect(200, { ok: true, following: true });
    await request(server())
      .post(path('alerts'))
      .send({ muted: false })
      .expect(200, { ok: true, alertsMuted: false });
    expect(inbox.setThreadFollowing).toHaveBeenCalledWith(THREAD_ID, true);
    expect(inbox.setThreadAlertsMuted).toHaveBeenCalledWith(THREAD_ID, false);
  });

  it.each([
    ['following', {}, 'following must be a boolean value'],
    ['following', { following: 'yes' }, 'following must be a boolean value'],
    ['alerts', { muted: 1 }, 'muted must be a boolean value'],
    ['alerts', { muted: true, until: 'x' }, 'property until should not exist'],
  ] as const)(
    'POST %s refuses %j with 400 and changes nothing',
    async (action, body, message) => {
      const res = await request(server())
        .post(path(action))
        .send(body)
        .expect(400);
      expect(res.body.message).toBe(message);
      expect(inbox.setThreadFollowing).not.toHaveBeenCalled();
      expect(inbox.setThreadAlertsMuted).not.toHaveBeenCalled();
    },
  );

  it('POST block trims the reason and answers 200 with the block', async () => {
    const res = await request(server())
      .post(path('block'))
      .send({ reason: '  Abusive language  ' })
      .expect(200);
    expect(res.body).toEqual({
      ok: true,
      block: {
        reason: 'Abusive language',
        at: AT.toISOString(),
        byLabel: 'agent',
      },
    });
    expect(inbox.blockThread).toHaveBeenCalledWith(
      THREAD_ID,
      'Abusive language',
      { id: 'admin-1', label: 'agent' },
    );
  });

  it.each([
    [{}],
    [{ reason: '' }],
    [{ reason: '    ' }],
    [{ reason: 'x'.repeat(501) }],
    [{ reason: ['Spam', 'Spam'] }],
    [{ reason: 42 }],
  ])(
    'POST block refuses %j with 400 and the contract words, once',
    async (body) => {
      const res = await request(server())
        .post(path('block'))
        .send(body)
        .expect(400);
      expect(res.body.message).toBe(ADMIN_V2_INBOX_BLOCK_REASON_MESSAGE);
      expect(inbox.blockThread).not.toHaveBeenCalled();
    },
  );

  it('POST block takes a reason of exactly 500 characters after trimming', async () => {
    await request(server())
      .post(path('block'))
      .send({ reason: ` ${'x'.repeat(500)} ` })
      .expect(200);
    expect(inbox.blockThread.mock.calls[0]?.[1]).toHaveLength(500);
  });

  it('DELETE block answers 200 { ok, block: null }', async () => {
    await request(server())
      .delete(path('block'))
      .expect(200, { ok: true, block: null });
    expect(inbox.unblockThread).toHaveBeenCalledWith(THREAD_ID);
  });

  it('a LINE or Messenger chat answers 409 THREAD_BLOCK_FORBIDDEN in the envelope, code kept', async () => {
    inbox.blockThread.mockRejectedValueOnce(
      new ConflictException({
        statusCode: 409,
        code: ADMIN_V2_INBOX_BLOCK_FORBIDDEN_CODE,
        message: ADMIN_V2_INBOX_BLOCK_FORBIDDEN_MESSAGE,
      }),
    );
    const res = await request(server())
      .post(path('block'))
      .send({ reason: 'Spam' })
      .expect(409);
    expect(res.body).toEqual({
      statusCode: 409,
      message: ADMIN_V2_INBOX_BLOCK_FORBIDDEN_MESSAGE,
      code: ADMIN_V2_INBOX_BLOCK_FORBIDDEN_CODE,
      timestamp: expect.any(String),
      path: path('block'),
    });
    expect(activity.append).not.toHaveBeenCalled();
  });

  describe('GET ?paged=1&search=', () => {
    it('trims the search and passes it to the paged list', async () => {
      await request(server())
        .get(ADMIN_V2_INBOX_PATH)
        .query({ paged: '1', search: '  Ploy  ' })
        .expect(200);
      expect(inbox.listThreadsPaged).toHaveBeenCalledWith(
        expect.objectContaining({ search: 'Ploy' }),
        TH_ONLY,
      );
    });

    it('takes 100 characters after trimming', async () => {
      await request(server())
        .get(ADMIN_V2_INBOX_PATH)
        .query({ paged: '1', search: ` ${'a'.repeat(100)} ` })
        .expect(200);
    });

    // Review round 1, L7: MongoDB refuses a NUL byte in a regular
    // expression, so the DTO refuses it first (400, not a 500).
    it.each([[''], ['   '], ['a'.repeat(101)], ['ab\u0000cd']])(
      'refuses search=%j with 400 and the contract words, and reads nothing',
      async (search) => {
        const res = await request(server())
          .get(ADMIN_V2_INBOX_PATH)
          .query({ paged: '1', search })
          .expect(400);
        expect(res.body.message).toBe(ADMIN_V2_INBOX_SEARCH_MESSAGE);
        expect(inbox.listThreadsPaged).not.toHaveBeenCalled();
      },
    );

    it('refuses an over-long search holding a NUL byte once, with the contract words', async () => {
      const res = await request(server())
        .get(ADMIN_V2_INBOX_PATH)
        .query({ paged: '1', search: `${'a'.repeat(101)}\u0000` })
        .expect(400);
      expect(res.body.message).toBe(ADMIN_V2_INBOX_SEARCH_MESSAGE);
      expect(inbox.listThreadsPaged).not.toHaveBeenCalled();
    });

    it('refuses a repeated search once, with the contract words', async () => {
      const res = await request(server())
        .get(`${ADMIN_V2_INBOX_PATH}?paged=1&search=a&search=b`)
        .expect(400);
      expect(res.body.message).toBe(ADMIN_V2_INBOX_SEARCH_MESSAGE);
    });

    it('a search past its cap answers 503 with the contract words, never the search', async () => {
      inbox.listThreadsPaged.mockRejectedValueOnce(
        new ServiceUnavailableException(ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE),
      );
      const res = await request(server())
        .get(ADMIN_V2_INBOX_PATH)
        .query({ paged: '1', search: 'secret-needle' })
        .expect(503);
      expect(res.body).toMatchObject({
        statusCode: 503,
        message: ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE,
      });
      expect(JSON.stringify(res.body)).not.toContain('secret-needle');
      expect(activity.appendRead).not.toHaveBeenCalled();
    });

    it('never echoes the search in an error', async () => {
      const res = await request(server())
        .get(ADMIN_V2_INBOX_PATH)
        .query({ paged: '1', search: 'x'.repeat(101), cursor: 'bad cursor' })
        .expect(400);
      expect(JSON.stringify(res.body)).not.toContain('x'.repeat(101));
    });
  });
});
