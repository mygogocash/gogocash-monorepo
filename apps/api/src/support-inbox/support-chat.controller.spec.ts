import 'reflect-metadata';

import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Types } from 'mongoose';

import { PERMISSIONS_KEY } from '../admin/permissions.decorator';
import { ROLES_KEY } from '../admin/roles.decorator';
import { FirebaseAuthGuard } from '../auth/firebase-auth.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from '../auth/rate-limit.guard';
import { TermsAcceptanceGuard } from '../legal-documents/terms-acceptance.guard';
import { TERMS_ACCESS_KEY } from '../legal-documents/terms-access.decorator';

import { AdminSupportInboxController } from './admin-support-inbox.controller';
import { SupportChatController } from './support-chat.controller';
import type { SupportChatService } from './support-chat.service';
import type { SupportInboxService } from './support-inbox.service';

/**
 * S10 (plan 2026-09-27 §5.3, §5.5): member route wiring and behaviour, plus
 * the admin close/read routes.
 */

const PATH_METADATA = 'path';
const METHOD_METADATA = 'method';

const proto = SupportChatController.prototype as unknown as Record<
  string,
  object
>;
const HANDLERS = ['home', 'messages', 'send', 'markRead'] as const;

function route(method: string) {
  return {
    path: Reflect.getMetadata(PATH_METADATA, proto[method]) as string,
    // Nest's RequestMethod enum: 0 GET, 1 POST.
    method: Reflect.getMetadata(METHOD_METADATA, proto[method]) as number,
  };
}

const MEMBER = String(new Types.ObjectId());

function makeController() {
  const service = {
    home: jest.fn().mockResolvedValue({
      thread: null,
      topics: ['coupon'],
      support_hours: null,
      attachments_enabled: false,
    }),
    listMessages: jest
      .fn()
      .mockResolvedValue({ items: [], next_before: null, latest: null }),
    send: jest.fn().mockResolvedValue({
      created: true,
      result: { message: { id: 'm1' }, thread: { state: 'with_team' } },
    }),
    markRead: jest.fn().mockResolvedValue(undefined),
  };
  const controller = new SupportChatController(
    service as unknown as SupportChatService,
  );
  const response = { setHeader: jest.fn(), status: jest.fn() };
  // Explicit arity: `req(undefined)` must mean "no subject", not the default.
  const req = (...args: unknown[]) =>
    ({ user: { sub: args.length ? args[0] : MEMBER } }) as never;
  return { controller, service, response, req };
}

describe('SupportChatController wiring', () => {
  it('is mounted at support/chat with essential Terms access (T5)', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SupportChatController)).toBe(
      'support/chat',
    );
    expect(Reflect.getMetadata(TERMS_ACCESS_KEY, SupportChatController)).toBe(
      'essential',
    );
  });

  it('declares exactly the four member routes, none taking an id', () => {
    const handlers = Object.getOwnPropertyNames(proto).filter(
      (name) =>
        name !== 'constructor' &&
        Reflect.getMetadata(PATH_METADATA, proto[name]) !== undefined,
    );
    expect(handlers).toEqual([...HANDLERS]);
    expect(route('home')).toEqual({ path: '/', method: 0 });
    expect(route('messages')).toEqual({ path: 'messages', method: 0 });
    expect(route('send')).toEqual({ path: 'messages', method: 1 });
    expect(route('markRead')).toEqual({ path: 'read', method: 1 });
    for (const name of HANDLERS) {
      expect(route(name).path).not.toContain(':');
    }
  });

  it.each(HANDLERS)(
    '%s runs Firebase auth, then Terms, then the principal rate limit',
    (method) => {
      expect(Reflect.getMetadata(GUARDS_METADATA, proto[method])).toEqual([
        FirebaseAuthGuard,
        TermsAcceptanceGuard,
        RateLimitGuard,
      ]);
    },
  );

  it.each([
    ['home', 120, 300],
    ['messages', 120, 300],
    ['send', 10, 30],
    ['markRead', 60, 150],
  ])(
    '%s is limited to %i/min per member (%i per client)',
    (method, max, perClient) => {
      expect(Reflect.getMetadata(RATE_LIMIT_KEY, proto[method])).toMatchObject({
        windowMs: 60_000,
        max,
        authenticatedPrincipal: { maxPerClient: perClient },
      });
    },
  );
});

describe('SupportChatController behaviour', () => {
  afterEach(() => {
    delete process.env.SUPPORT_CHAT_ENABLED;
  });

  it.each([
    [
      'home',
      (c: ReturnType<typeof makeController>) =>
        c.controller.home(c.req(), {}, c.response as never),
    ],
    [
      'messages',
      (c: ReturnType<typeof makeController>) =>
        c.controller.messages(c.req(), {}, c.response as never),
    ],
    [
      'send',
      (c: ReturnType<typeof makeController>) =>
        c.controller.send(c.req(), {} as never, c.response as never),
    ],
    [
      'markRead',
      (c: ReturnType<typeof makeController>) =>
        c.controller.markRead(c.req(), { through: 'x' }),
    ],
  ])(
    '%s answers 404 SUPPORT_CHAT_DISABLED while the flag is off',
    async (_name, call) => {
      for (const value of [undefined, '0', 'true', ' 1 ']) {
        if (value === undefined) delete process.env.SUPPORT_CHAT_ENABLED;
        else process.env.SUPPORT_CHAT_ENABLED = value;
        const c = makeController();
        await expect(call(c)).rejects.toMatchObject({
          status: 404,
          response: { code: 'SUPPORT_CHAT_DISABLED' },
        });
        expect(c.service.home).not.toHaveBeenCalled();
        expect(c.service.send).not.toHaveBeenCalled();
      }
    },
  );

  it('refuses a missing or malformed subject with 401 and never falls back', async () => {
    process.env.SUPPORT_CHAT_ENABLED = '1';
    for (const sub of [undefined, '', 'not-an-id', 42]) {
      const c = makeController();
      await expect(
        c.controller.home(c.req(sub), {}, c.response as never),
      ).rejects.toMatchObject({ status: 401 });
      expect(c.service.home).not.toHaveBeenCalled();
    }
  });

  it('passes only the verified subject to the service', async () => {
    process.env.SUPPORT_CHAT_ENABLED = '1';
    const c = makeController();
    await c.controller.messages(
      c.req(),
      { before: 'abc', limit: '10', locale: 'th' },
      c.response as never,
    );
    expect(c.service.listMessages).toHaveBeenCalledWith(MEMBER, {
      before: 'abc',
      after: undefined,
      limit: '10',
      locale: 'th',
    });
  });

  it('answers 201 for a first write and 200 for an identical replay', async () => {
    process.env.SUPPORT_CHAT_ENABLED = '1';
    const c = makeController();
    const body = { client_message_id: 'k', kind: 'text', body: 'hi' } as never;

    await c.controller.send(c.req(), body, c.response as never);
    expect(c.response.status).toHaveBeenLastCalledWith(201);

    c.service.send.mockResolvedValueOnce({
      created: false,
      result: { message: { id: 'm1' }, thread: { state: 'with_team' } },
    });
    const replay = await c.controller.send(c.req(), body, c.response as never);
    expect(c.response.status).toHaveBeenLastCalledWith(200);
    expect(replay).toEqual({
      message: { id: 'm1' },
      thread: { state: 'with_team' },
    });
  });

  it('sets a weak ETag and private no-cache on the thread summary', async () => {
    process.env.SUPPORT_CHAT_ENABLED = '1';
    const c = makeController();
    await c.controller.home(c.req(), { locale: 'en' }, c.response as never);
    const headers = Object.fromEntries(c.response.setHeader.mock.calls);
    expect(headers['Cache-Control']).toBe('private, no-cache');
    expect(headers.ETag).toMatch(/^W\/"[0-9a-f]{32}"$/);

    // Same body, same tag: the 304 path is stable between polls.
    const again = makeController();
    await again.controller.home(
      again.req(),
      { locale: 'en' },
      again.response as never,
    );
    expect(Object.fromEntries(again.response.setHeader.mock.calls).ETag).toBe(
      headers.ETag,
    );
  });

  // Added in the production port: the flag-on read route, keyed on the
  // verified subject only (the 404 case for it is in the table above).
  it('marks read for the verified subject only when the flag is on', async () => {
    process.env.SUPPORT_CHAT_ENABLED = '1';
    const c = makeController();
    await expect(
      c.controller.markRead(c.req(), { through: 'cursor-1' }),
    ).resolves.toBeUndefined();
    expect(c.service.markRead).toHaveBeenCalledWith(MEMBER, 'cursor-1');
  });
});

describe('AdminSupportInboxController close / read (S10)', () => {
  const adminProto = AdminSupportInboxController.prototype as unknown as Record<
    string,
    object
  >;

  it('requires support + inbox:manage', () => {
    for (const method of ['close', 'markRead']) {
      expect(Reflect.getMetadata(ROLES_KEY, adminProto[method])).toEqual([
        'support',
      ]);
      expect(Reflect.getMetadata(PERMISSIONS_KEY, adminProto[method])).toEqual([
        'inbox:manage',
      ]);
    }
    expect(Reflect.getMetadata(PATH_METADATA, adminProto.close)).toBe(
      ':threadId/close',
    );
    expect(Reflect.getMetadata(PATH_METADATA, adminProto.markRead)).toBe(
      ':threadId/read',
    );
  });

  it('audits a close once, with ids only, and not a repeat close', async () => {
    const inbox = {
      closeThread: jest
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          alreadyClosed: false,
          closedAt: new Date(),
        })
        .mockResolvedValueOnce({
          ok: true,
          alreadyClosed: true,
          closedAt: new Date(),
        }),
      markThreadRead: jest.fn().mockResolvedValue(undefined),
      // S14: every write is market-scoped first (HQ here).
      assertThreadInScope: jest.fn().mockResolvedValue(undefined),
    };
    const activity = { append: jest.fn().mockResolvedValue(undefined) };
    const scope = {
      resolveFromRequest: jest
        .fn()
        .mockResolvedValue({ scope: { kind: 'hq' }, countrySet: 'all' }),
    };
    const controller = new AdminSupportInboxController(
      inbox as unknown as SupportInboxService,
      activity as never,
      scope as never,
    );
    const req = {
      admin: { id: 'admin-1', label: 'Ops', role: 'support' },
      user: { sub: 'admin-1', role: 'support' },
    } as never;

    await controller.close('t1', req);
    await controller.close('t1', req);

    expect(inbox.closeThread).toHaveBeenCalledWith('t1', expect.any(String));
    expect(activity.append).toHaveBeenCalledTimes(1);
    expect(activity.append.mock.calls[0][0]).toMatchObject({
      action: 'support_inbox.thread_closed',
      entity_type: 'support_thread',
      entity_id: 't1',
    });

    await controller.markRead('t1', req);
    expect(inbox.markThreadRead).toHaveBeenCalledWith('t1');
  });
});
