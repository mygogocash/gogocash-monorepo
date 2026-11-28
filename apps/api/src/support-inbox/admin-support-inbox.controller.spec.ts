import {
  ForbiddenException,
  NotFoundException,
  RequestMethod,
  ValidationPipe,
  type ExecutionContext,
} from '@nestjs/common';
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  MODULE_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';

import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';

import { AdminActivityModule } from '../admin/activity/admin-activity.module';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from '../admin/permissions.decorator';
import { ROLES_KEY } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';
import { AdminRoleModule } from '../admin/roles/admin-role.module';
import type { AdminRoleService } from '../admin/roles/admin-role.service';
import { HQ_ACCESS, type AdminGeoAccess } from '../admin/scope/admin-geo-scope';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';

import { AdminSupportInboxController } from './admin-support-inbox.controller';
import { MuteSupportThreadDto } from './dto/mute-support-thread.dto';
import { SupportInboxModule } from './support-inbox.module';

/**
 * S4 G4 — every customer-inbox route carries a catalog permission so a custom
 * role can be granted inbox access, while built-in ranks keep their floors.
 */

const proto = AdminSupportInboxController.prototype as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;

const rolesOn = (method: string) =>
  Reflect.getMetadata(ROLES_KEY, proto[method]) ?? [];
const permissionsOn = (method: string) =>
  Reflect.getMetadata(PERMISSIONS_KEY, proto[method]) ?? [];

function contextFor(method: string, user: Record<string, unknown>) {
  return {
    getHandler: () => proto[method],
    getClass: () => AdminSupportInboxController,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

function guardWithCatalog(catalog: Record<string, string[]>) {
  const roles = {
    permissionsForRole: async (role: string | null | undefined) =>
      catalog[String(role)] ?? [],
  } as unknown as AdminRoleService;
  return new RolesGuard(new Reflector(), roles);
}

describe('AdminSupportInboxController (S4)', () => {
  describe('route metadata', () => {
    it('keeps admin auth + roles guard on the class', () => {
      expect(
        Reflect.getMetadata(GUARDS_METADATA, AdminSupportInboxController),
      ).toEqual([AuthAdminGuard, RolesGuard]);
    });

    // #4273: the list and its counts. Auth stays on the class, ahead of this
    // guard. 60 a minute per admin, 240 per address.
    it.each(['list', 'summary'])(
      '%s is rate limited per admin after auth',
      (method) => {
        expect(Reflect.getMetadata(GUARDS_METADATA, proto[method])).toEqual([
          RateLimitGuard,
        ]);
        expect(Reflect.getMetadata(RATE_LIMIT_KEY, proto[method])).toEqual({
          windowMs: 60_000,
          max: 60,
          authenticatedPrincipal: { maxPerClient: 240 },
        });
      },
    );

    it('requires inbox:view on reads and inbox:manage on writes', () => {
      expect(rolesOn('list')).toEqual(['viewer']);
      expect(permissionsOn('list')).toEqual(['inbox:view']);
      expect(rolesOn('get')).toEqual(['viewer']);
      expect(permissionsOn('get')).toEqual(['inbox:view']);
      expect(rolesOn('send')).toEqual(['support']);
      expect(permissionsOn('send')).toEqual(['inbox:manage']);
      expect(rolesOn('link')).toEqual(['support']);
      expect(permissionsOn('link')).toEqual(['inbox:manage']);
      expect(rolesOn('mute')).toEqual(['support']);
      expect(permissionsOn('mute')).toEqual(['inbox:manage']);
    });

    // #4273: the v2 inbox's chat-state writes. Each answers 200, as mute does.
    it.each([
      ['markUnread', 'POST', ':threadId/unread'],
      ['setFollowing', 'POST', ':threadId/following'],
      ['setAlerts', 'POST', ':threadId/alerts'],
      ['block', 'POST', ':threadId/block'],
      ['unblock', 'DELETE', ':threadId/block'],
    ])(
      '%s is %s %s, support + inbox:manage, answering 200 (#4273)',
      (method, verb, path) => {
        expect(rolesOn(method)).toEqual(['support']);
        expect(permissionsOn(method)).toEqual(['inbox:manage']);
        expect(Reflect.getMetadata(PATH_METADATA, proto[method])).toBe(path);
        expect(Reflect.getMetadata(METHOD_METADATA, proto[method])).toBe(
          verb === 'POST' ? RequestMethod.POST : RequestMethod.DELETE,
        );
        expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto[method])).toBe(
          200,
        );
      },
    );

    it('wires the role catalog and audit modules so custom roles resolve', () => {
      const imports =
        Reflect.getMetadata(MODULE_METADATA.IMPORTS, SupportInboxModule) ?? [];
      expect(imports).toEqual(
        expect.arrayContaining([
          AdminRoleModule,
          AdminActivityModule,
          // S14: market scope for every inbox read and write.
          AdminScopeModule,
        ]),
      );
    });
  });

  describe('RolesGuard with a custom role', () => {
    const catalog = {
      inbox_agent: ['inbox:view', 'inbox:manage'],
      inbox_reader: ['inbox:view'],
    };

    it('lets a custom role with inbox:manage send', async () => {
      const guard = guardWithCatalog(catalog);
      await expect(
        guard.canActivate(contextFor('send', { role: 'inbox_agent' })),
      ).resolves.toBe(true);
    });

    it('refuses send for a custom role with only inbox:view, but lets it read', async () => {
      const guard = guardWithCatalog(catalog);
      await expect(
        Promise.resolve().then(() =>
          guard.canActivate(contextFor('send', { role: 'inbox_reader' })),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        Promise.resolve(
          guard.canActivate(contextFor('list', { role: 'inbox_reader' })),
        ),
      ).resolves.toBe(true);
    });

    it('keeps built-in floors: viewer reads but cannot send', () => {
      const guard = guardWithCatalog(catalog);
      expect(guard.canActivate(contextFor('list', { role: 'viewer' }))).toBe(
        true,
      );
      expect(() =>
        guard.canActivate(contextFor('send', { role: 'viewer' })),
      ).toThrow(ForbiddenException);
    });
  });

  describe('handlers', () => {
    const memberA = '65f0000000000000000000a1';
    const memberB = '65f0000000000000000000b2';

    function makeController(access: AdminGeoAccess = HQ_ACCESS) {
      const inbox = {
        listThreads: jest.fn(async (_limit: number, _access: unknown) => [
          { id: 't1', gogocashUserId: memberA },
          { id: 't2', gogocashUserId: null },
        ]),
        listThreadsPaged: jest.fn(
          async (_query: unknown, _access: unknown) => ({
            items: [
              { id: 't1', gogocashUserId: memberA },
              { id: 't2', gogocashUserId: memberB },
              { id: 't3', gogocashUserId: null },
            ],
            next_cursor: null,
          }),
        ),
        getThread: jest.fn(async (_id: string, _access: unknown) => ({
          thread: { id: 't1', gogocashUserId: memberA },
          messages: [{ body: 'private member text' }],
        })),
        getThreadPaged: jest.fn(
          async (_id: string, _query: unknown, _access: unknown) => ({
            thread: { id: 't1', gogocashUserId: memberA },
            messages: [{ body: 'private member text' }],
            next_before: null,
          }),
        ),
        assertThreadInScope: jest.fn(
          async (_id: string, _access: unknown) => undefined,
        ),
        linkThread: jest.fn(async () => ({ thread: {}, messages: [] })),
        sendReply: jest.fn(async () => ({
          ok: true as const,
          providerMessageId: 'out:t:k',
          messageId: '65f000000000000000000001',
          deliveryState: 'sent' as const,
          duplicate: false,
        })),
        closeThread: jest.fn(async () => ({
          ok: true as const,
          alreadyClosed: false,
          closedAt: new Date(),
        })),
        markThreadRead: jest.fn(async () => undefined),
        muteThread: jest.fn(async (_id: string, until: Date | null) => ({
          ok: true as const,
          supportBlockedUntil: until,
          changed: true,
          gogocashUserId: memberA,
        })),
        markThreadUnread: jest.fn(async (_id: string) => ({
          changed: true,
          gogocashUserId: memberA as string | null,
        })),
        setThreadFollowing: jest.fn(async (_id: string, _on: boolean) => ({
          changed: true,
          gogocashUserId: memberA as string | null,
        })),
        setThreadAlertsMuted: jest.fn(async (_id: string, _on: boolean) => ({
          changed: true,
          gogocashUserId: memberA as string | null,
        })),
        blockThread: jest.fn(
          async (
            _id: string,
            reason: string,
            actor: { id: string; label: string },
          ) => ({
            block: {
              reason,
              at: new Date('2026-10-30T03:00:00.000Z'),
              byLabel: actor.label,
            },
            gogocashUserId: memberA as string | null,
          }),
        ),
        unblockThread: jest.fn(async (_id: string) => ({
          changed: true,
          gogocashUserId: memberA as string | null,
        })),
        summarizeThreads: jest.fn(
          async (_query: unknown, _access: unknown) => ({ summary: {} }),
        ),
        // #4273 slice 3: a searched count also names the members it matched.
        summarizeThreadSearch: jest.fn(
          async (_query: unknown, _access: unknown) => ({
            response: {
              summary: {
                counts: {
                  all: 3,
                  waiting: 1,
                  in_app: 2,
                  line_oa: 1,
                  messenger: 0,
                },
              },
            },
            matchedMemberIds: [memberB, memberA],
          }),
        ),
      };
      const activity = {
        append: jest.fn(async (_input: unknown) => undefined),
        appendRead: jest.fn(async (_input: unknown) => undefined),
      };
      const scope = {
        resolveFromRequest: jest.fn(async (_req: unknown) => access),
      };
      const controller = new AdminSupportInboxController(
        inbox as never,
        activity as never,
        scope as never,
      );
      return { controller, inbox, activity, scope };
    }
    const req = { user: { sub: 'admin-1', username: 'agent' } };
    const otherReq = { user: { sub: 'admin-2', username: 'other' } };
    const threadId = '65f0000000000000000000aa';
    const TH_ONLY: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('keeps the legacy list untouched without paged=1, now scoped to the admin', async () => {
      const { controller, inbox, scope } = makeController();
      await controller.list({}, req as never);
      await controller.list({ limit: '10' }, otherReq as never);
      await controller.list({ limit: 'abc' }, req as never);
      expect(inbox.listThreads.mock.calls).toEqual([
        [50, HQ_ACCESS],
        [10, HQ_ACCESS],
        [50, HQ_ACCESS],
      ]);
      expect(inbox.listThreadsPaged).not.toHaveBeenCalled();
      expect(scope.resolveFromRequest).toHaveBeenCalledWith(req);
    });

    it('routes paged=1 with parsed filters and the resolved market scope', async () => {
      const { controller, inbox } = makeController(TH_ONLY);
      await controller.list(
        {
          paged: '1',
          channel: 'in_app',
          status: 'open',
          unanswered: '1',
          limit: '20',
        },
        req as never,
      );
      expect(inbox.listThreadsPaged).toHaveBeenCalledWith(
        {
          channel: 'in_app',
          status: 'open',
          unanswered: true,
          cursor: undefined,
          limit: 20,
        },
        TH_ONLY,
      );
    });

    it('rejects a paged limit outside 1..50 with 400 INVALID_LIMIT and reads nothing', async () => {
      const { controller, inbox, activity } = makeController();
      await expect(
        (async () => {
          await controller.list({ paged: '1', limit: '51' }, req as never);
        })(),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'INVALID_LIMIT' },
      });
      expect(inbox.listThreadsPaged).not.toHaveBeenCalled();
      expect(activity.appendRead).not.toHaveBeenCalled();
    });

    it('routes the paged thread view with the resolved market scope', async () => {
      const { controller, inbox } = makeController(TH_ONLY);
      await controller.get(threadId, {}, req as never);
      await controller.get(
        threadId,
        { paged: '1', before: 'abc', limit: '5' },
        otherReq as never,
      );
      expect(inbox.getThread).toHaveBeenCalledWith(threadId, TH_ONLY);
      expect(inbox.getThreadPaged).toHaveBeenCalledWith(
        threadId,
        { before: 'abc', limit: 5 },
        TH_ONLY,
      );
    });

    describe('read audit (S14, T3)', () => {
      it('records the thread list read with the linked members as subject ids', async () => {
        const { controller, activity } = makeController();
        await controller.list({ paged: '1' }, req as never);
        expect(activity.appendRead).toHaveBeenCalledTimes(1);
        expect(activity.appendRead.mock.calls[0]?.[0]).toEqual({
          actor_id: 'admin-1',
          actor_label: 'agent',
          action: 'support_inbox.thread_list_viewed',
          entity_type: 'support_thread',
          entity_id: undefined,
          summary: expect.any(String),
          metadata: expect.objectContaining({
            result_count: 3,
            subject_ids: [memberA, memberB],
          }),
        });
        const legacy = makeController();
        await legacy.controller.list({}, req as never);
        expect(legacy.activity.appendRead.mock.calls[0]?.[0]).toMatchObject({
          action: 'support_inbox.thread_list_viewed',
          metadata: { result_count: 2, subject_ids: [memberA] },
        });
      });

      it('records a thread view with the thread id and its member, never message text', async () => {
        const { controller, activity } = makeController();
        await controller.get(threadId, { paged: '1' }, req as never);
        expect(activity.appendRead).toHaveBeenCalledTimes(1);
        const row = activity.appendRead.mock.calls[0]?.[0];
        expect(row).toMatchObject({
          actor_id: 'admin-1',
          action: 'support_inbox.thread_viewed',
          entity_type: 'support_thread',
          entity_id: threadId,
          metadata: { result_count: 1, subject_ids: [memberA] },
        });
        expect(JSON.stringify(row)).not.toContain('private member text');
      });

      it('writes no read row when the thread is refused (out of scope or missing)', async () => {
        const { controller, inbox, activity } = makeController(TH_ONLY);
        inbox.getThread.mockRejectedValueOnce(
          new NotFoundException('Support thread not found.'),
        );
        await expect(
          controller.get(threadId, {}, req as never),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(activity.appendRead).not.toHaveBeenCalled();
      });

      it('fails the read (no data returned) when the access log cannot be written', async () => {
        const { controller, activity } = makeController();
        activity.appendRead.mockRejectedValueOnce(new Error('audit down'));
        await expect(
          controller.get(threadId, {}, req as never),
        ).rejects.toThrow('audit down');
        // Not remembered: the next poll tries to log again.
        await controller.get(threadId, {}, req as never);
        expect(activity.appendRead).toHaveBeenCalledTimes(2);
      });

      it('refuses a read without an admin identity before touching the inbox', async () => {
        const { controller, inbox } = makeController();
        await expect(controller.list({}, {} as never)).rejects.toMatchObject({
          status: 401,
        });
        expect(inbox.listThreads).not.toHaveBeenCalled();
      });

      it('coalesces polling: one row per admin, thread and member set per 5 minutes', async () => {
        const now = jest.spyOn(Date, 'now');
        now.mockReturnValue(1_000_000);
        const { controller, inbox, activity } = makeController();

        await controller.get(threadId, { paged: '1' }, req as never);
        await controller.get(threadId, { paged: '1' }, req as never);
        await controller.list({ paged: '1' }, req as never);
        await controller.list({ paged: '1' }, req as never);
        expect(activity.appendRead).toHaveBeenCalledTimes(2);

        // Another admin reading the same thread is its own row.
        await controller.get(threadId, { paged: '1' }, otherReq as never);
        expect(activity.appendRead).toHaveBeenCalledTimes(3);

        // A new member appears in the list: a new row at once.
        inbox.listThreadsPaged.mockResolvedValueOnce({
          items: [
            { id: 't9', gogocashUserId: '65f0000000000000000000c3' },
            { id: 't1', gogocashUserId: memberA },
          ],
          next_cursor: null,
        });
        await controller.list({ paged: '1' }, req as never);
        expect(activity.appendRead).toHaveBeenCalledTimes(4);

        // After the window the same read is logged again.
        now.mockReturnValue(1_000_000 + 5 * 60 * 1000);
        await controller.get(threadId, { paged: '1' }, req as never);
        expect(activity.appendRead).toHaveBeenCalledTimes(5);
      });
    });

    describe('market scope on writes (S14, T3)', () => {
      const writes: Array<
        [
          string,
          (c: AdminSupportInboxController) => Promise<unknown>,
          keyof ReturnType<typeof makeController>['inbox'],
        ]
      > = [
        [
          'send',
          (c) => c.send(threadId, { body: 'hello' }, req as never),
          'sendReply',
        ],
        [
          'link',
          (c) => c.link(threadId, { userId: memberA }, req as never),
          'linkThread',
        ],
        ['close', (c) => c.close(threadId, req as never), 'closeThread'],
        [
          'markRead',
          (c) => c.markRead(threadId, req as never),
          'markThreadRead',
        ],
        [
          'mute',
          (c) =>
            c.mute(
              threadId,
              { until: '2099-01-01T00:00:00.000Z' },
              req as never,
            ),
          'muteThread',
        ],
        [
          'markUnread',
          (c) => c.markUnread(threadId, req as never),
          'markThreadUnread',
        ],
        [
          'setFollowing',
          (c) => c.setFollowing(threadId, { following: true }, req as never),
          'setThreadFollowing',
        ],
        [
          'setAlerts',
          (c) => c.setAlerts(threadId, { muted: true }, req as never),
          'setThreadAlertsMuted',
        ],
        [
          'block',
          (c) => c.block(threadId, { reason: 'Spam' }, req as never),
          'blockThread',
        ],
        ['unblock', (c) => c.unblock(threadId, req as never), 'unblockThread'],
      ];

      it.each(writes)(
        '%s checks the thread is in the admin scope first',
        async (_name, call, method) => {
          const { controller, inbox } = makeController(TH_ONLY);
          await call(controller);
          expect(inbox.assertThreadInScope).toHaveBeenCalledWith(
            threadId,
            TH_ONLY,
          );
          expect(
            inbox.assertThreadInScope.mock.invocationCallOrder[0],
          ).toBeLessThan(
            (inbox[method] as jest.Mock).mock.invocationCallOrder[0],
          );
        },
      );

      it.each(writes)(
        '%s writes and audits nothing for an out-of-scope thread (404)',
        async (_name, call, method) => {
          const { controller, inbox, activity } = makeController(TH_ONLY);
          inbox.assertThreadInScope.mockRejectedValueOnce(
            new NotFoundException('Support thread not found.'),
          );
          await expect(call(controller)).rejects.toBeInstanceOf(
            NotFoundException,
          );
          expect(inbox[method]).not.toHaveBeenCalled();
          expect(activity.append).not.toHaveBeenCalled();
        },
      );
    });

    describe('chat-state writes (#4273)', () => {
      // Answers by the request it is given, like the real service, so a
      // handler that drops the request (or never asks) cannot pass.
      function makeScopedController() {
        const made = makeController();
        made.scope.resolveFromRequest.mockImplementation(
          async (asked: unknown) => (asked === req ? TH_ONLY : HQ_ACCESS),
        );
        return made;
      }
      const calls: Array<
        [
          string,
          (c: AdminSupportInboxController, r: unknown) => Promise<unknown>,
          keyof ReturnType<typeof makeController>['inbox'],
        ]
      > = [
        [
          'markUnread',
          (c, r) => c.markUnread(threadId, r as never),
          'markThreadUnread',
        ],
        [
          'setFollowing',
          (c, r) => c.setFollowing(threadId, { following: false }, r as never),
          'setThreadFollowing',
        ],
        [
          'setAlerts',
          (c, r) => c.setAlerts(threadId, { muted: false }, r as never),
          'setThreadAlertsMuted',
        ],
        [
          'block',
          (c, r) => c.block(threadId, { reason: 'Spam' }, r as never),
          'blockThread',
        ],
        ['unblock', (c, r) => c.unblock(threadId, r as never), 'unblockThread'],
      ];

      it.each(calls)(
        '%s resolves the scope from this request and checks the chat in it',
        async (_name, call) => {
          const { controller, inbox, scope } = makeScopedController();
          await call(controller, req);
          expect(scope.resolveFromRequest).toHaveBeenCalledWith(req);
          expect(inbox.assertThreadInScope).toHaveBeenCalledWith(
            threadId,
            TH_ONLY,
          );
        },
      );

      it.each(calls)(
        '%s refuses a request without an admin identity before any read',
        async (_name, call, method) => {
          const { controller, inbox, activity } = makeController();
          await expect(call(controller, {})).rejects.toMatchObject({
            status: 401,
          });
          expect(inbox.assertThreadInScope).not.toHaveBeenCalled();
          expect(inbox[method]).not.toHaveBeenCalled();
          expect(activity.append).not.toHaveBeenCalled();
        },
      );

      it('mark as unread answers unread and audits ids only', async () => {
        const { controller, inbox, activity } = makeController();
        await expect(
          controller.markUnread(threadId, req as never),
        ).resolves.toEqual({ ok: true, unread: true });
        expect(inbox.markThreadUnread).toHaveBeenCalledWith(threadId);
        expect(activity.append).toHaveBeenCalledTimes(1);
        expect(activity.append.mock.calls[0]?.[0]).toEqual({
          actor_type: 'admin',
          actor_id: 'admin-1',
          actor_label: 'agent',
          action: 'support_inbox.thread_marked_unread',
          entity_type: 'support_thread',
          entity_id: threadId,
          summary: expect.any(String),
          metadata: { subject_ids: [memberA] },
        });
      });

      it('following and alerts answer the new state and audit each change as its own action', async () => {
        const { controller, inbox, activity } = makeController();
        await expect(
          controller.setFollowing(threadId, { following: true }, req as never),
        ).resolves.toEqual({ ok: true, following: true });
        await expect(
          controller.setFollowing(threadId, { following: false }, req as never),
        ).resolves.toEqual({ ok: true, following: false });
        await expect(
          controller.setAlerts(threadId, { muted: true }, req as never),
        ).resolves.toEqual({ ok: true, alertsMuted: true });
        await expect(
          controller.setAlerts(threadId, { muted: false }, req as never),
        ).resolves.toEqual({ ok: true, alertsMuted: false });
        expect(inbox.setThreadFollowing.mock.calls).toEqual([
          [threadId, true],
          [threadId, false],
        ]);
        expect(inbox.setThreadAlertsMuted.mock.calls).toEqual([
          [threadId, true],
          [threadId, false],
        ]);
        expect(
          activity.append.mock.calls.map(
            ([row]) => (row as { action: string }).action,
          ),
        ).toEqual([
          'support_inbox.thread_followed',
          'support_inbox.thread_unfollowed',
          'support_inbox.thread_alerts_muted',
          'support_inbox.thread_alerts_unmuted',
        ]);
        for (const [row] of activity.append.mock.calls) {
          expect(row).toMatchObject({
            entity_type: 'support_thread',
            entity_id: threadId,
            metadata: { subject_ids: [memberA] },
          });
        }
      });

      it('writes no activity event when nothing changed', async () => {
        const { controller, inbox, activity } = makeController();
        const same = { changed: false, gogocashUserId: memberA };
        inbox.markThreadUnread.mockResolvedValueOnce(same);
        inbox.setThreadFollowing.mockResolvedValueOnce(same);
        inbox.setThreadAlertsMuted.mockResolvedValueOnce(same);
        inbox.unblockThread.mockResolvedValueOnce(same);
        await controller.markUnread(threadId, req as never);
        await controller.setFollowing(
          threadId,
          { following: true },
          req as never,
        );
        await controller.setAlerts(threadId, { muted: true }, req as never);
        await expect(
          controller.unblock(threadId, req as never),
        ).resolves.toEqual({ ok: true, block: null });
        expect(activity.append).not.toHaveBeenCalled();
      });

      it('block answers the block and audits the reason length only, never its words', async () => {
        const { controller, inbox, activity } = makeController();
        const reason = 'Sent threats to the team';
        const result = await controller.block(
          threadId,
          { reason },
          req as never,
        );
        expect(inbox.blockThread).toHaveBeenCalledWith(threadId, reason, {
          id: 'admin-1',
          label: 'agent',
        });
        expect(result).toEqual({
          ok: true,
          block: {
            reason,
            at: new Date('2026-10-30T03:00:00.000Z'),
            byLabel: 'agent',
          },
        });
        expect(activity.append).toHaveBeenCalledTimes(1);
        expect(activity.append.mock.calls[0]?.[0]).toEqual({
          actor_type: 'admin',
          actor_id: 'admin-1',
          actor_label: 'agent',
          action: 'support_inbox.thread_blocked',
          entity_type: 'support_thread',
          entity_id: threadId,
          summary: expect.any(String),
          metadata: { reason_length: reason.length, subject_ids: [memberA] },
        });
        expect(JSON.stringify(activity.append.mock.calls)).not.toMatch(
          /threats/i,
        );
      });

      it('unblock answers a null block and audits ids only', async () => {
        const { controller, activity } = makeController();
        await expect(
          controller.unblock(threadId, req as never),
        ).resolves.toEqual({ ok: true, block: null });
        expect(activity.append.mock.calls[0]?.[0]).toMatchObject({
          action: 'support_inbox.thread_unblocked',
          entity_id: threadId,
          metadata: { subject_ids: [memberA] },
        });
      });

      it('an unlinked chat audits an empty subject list', async () => {
        const { controller, inbox, activity } = makeController();
        inbox.setThreadFollowing.mockResolvedValueOnce({
          changed: true,
          gogocashUserId: null,
        });
        await controller.setFollowing(
          threadId,
          { following: true },
          req as never,
        );
        expect(activity.append.mock.calls[0]?.[0]).toMatchObject({
          metadata: { subject_ids: [] },
        });
      });

      it('does not audit when the service refuses', async () => {
        const { controller, inbox, activity } = makeController();
        inbox.blockThread.mockRejectedValueOnce(new Error('409'));
        await expect(
          controller.block(threadId, { reason: 'Spam' }, req as never),
        ).rejects.toThrow('409');
        expect(activity.append).not.toHaveBeenCalled();
      });
    });

    describe('search (#4273)', () => {
      it('passes the search to the paged list, inside the scope this request resolves to', async () => {
        const { controller, inbox, scope } = makeController();
        scope.resolveFromRequest.mockImplementation(async (asked: unknown) =>
          asked === req ? TH_ONLY : HQ_ACCESS,
        );
        await controller.list({ paged: '1', search: 'ploy' }, req as never);
        expect(inbox.listThreadsPaged).toHaveBeenCalledWith(
          expect.objectContaining({ search: 'ploy' }),
          TH_ONLY,
        );
      });

      it('never writes the search into the access log', async () => {
        const { controller, activity } = makeController();
        await controller.list(
          { paged: '1', search: 'secret-needle' },
          req as never,
        );
        expect(activity.appendRead).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(activity.appendRead.mock.calls)).not.toContain(
          'secret-needle',
        );
      });

      it('records what kind of search it was and its length, so a targeted lookup is told from browsing', async () => {
        const { controller, activity } = makeController();
        // Not a member on the page, so only the search could carry it.
        const userId = '65F0000000000000000000C3';
        await controller.list({ paged: '1', search: userId }, req as never);
        expect(activity.appendRead.mock.calls[0]?.[0]).toMatchObject({
          action: 'support_inbox.thread_list_viewed',
          metadata: { query_kind: 'objectid', query_len: 24 },
        });
        expect(JSON.stringify(activity.appendRead.mock.calls)).not.toMatch(
          /65F0000000000000000000C3/i,
        );

        const words = makeController();
        await words.controller.list(
          { paged: '1', search: 'ploy' },
          req as never,
        );
        expect(words.activity.appendRead.mock.calls[0]?.[0]).toMatchObject({
          metadata: { query_kind: 'text', query_len: 4 },
        });
        const browsing = makeController();
        await browsing.controller.list({ paged: '1' }, req as never);
        expect(browsing.activity.appendRead.mock.calls[0]?.[0]).toMatchObject({
          metadata: { query_kind: 'empty', query_len: 0 },
        });
      });

      it('logs a search at once even when browsing just logged the same members', async () => {
        const { controller, activity } = makeController();
        await controller.list({ paged: '1' }, req as never);
        await controller.list({ paged: '1', search: 'ploy' }, req as never);
        await controller.list({ paged: '1', search: 'ploy' }, req as never);
        expect(
          activity.appendRead.mock.calls.map(
            ([input]) =>
              (input as { metadata: { query_kind: string } }).metadata
                .query_kind,
          ),
        ).toEqual(['empty', 'text']);
      });

      describe('an unlinked chat found by search (#4273 call 5A)', () => {
        const unlinkedA = '65f0000000000000000000d1';
        const unlinkedB = '65f0000000000000000000d2';
        const lineId = 'U1234567890abcdef1234567890abcdef';

        function withPage(items: Array<Record<string, unknown>>) {
          const made = makeController();
          made.inbox.listThreadsPaged.mockResolvedValue({
            items,
            next_cursor: null,
          } as never);
          return made;
        }

        it('logs the matched chat ids, and never the LINE id searched for', async () => {
          const { controller, activity } = withPage([
            { id: unlinkedA, gogocashUserId: null, channelUserId: lineId },
            { id: unlinkedB, gogocashUserId: null, channelUserId: 'm-psid' },
          ]);
          await controller.list({ paged: '1', search: lineId }, req as never);
          expect(activity.appendRead.mock.calls[0]?.[0]).toMatchObject({
            metadata: {
              query_len: lineId.length,
              thread_ids: [unlinkedA, unlinkedB],
            },
          });
          const logged = JSON.stringify(activity.appendRead.mock.calls);
          expect(logged).not.toContain(lineId);
          expect(logged).not.toContain('m-psid');
        });

        it('names only the unlinked chats; a linked chat is logged as its member', async () => {
          const { controller, activity } = withPage([
            { id: '65f0000000000000000000e1', gogocashUserId: memberA },
            { id: unlinkedA, gogocashUserId: null },
          ]);
          await controller.list({ paged: '1', search: 'ploy' }, req as never);
          expect(activity.appendRead.mock.calls[0]?.[0]).toMatchObject({
            metadata: { subject_ids: [memberA], thread_ids: [unlinkedA] },
          });
        });

        it('adds no chat ids to a view that is not a search', async () => {
          const { controller, activity } = withPage([
            { id: unlinkedA, gogocashUserId: null },
          ]);
          await controller.list({ paged: '1' }, req as never);
          expect(activity.appendRead.mock.calls[0]?.[0]).not.toMatchObject({
            metadata: { thread_ids: expect.anything() },
          });
        });

        it('logs again when the same search matches other unlinked chats', async () => {
          const { controller, inbox, activity } = withPage([
            { id: unlinkedA, gogocashUserId: null },
          ]);
          await controller.list({ paged: '1', search: 'ploy' }, req as never);
          await controller.list({ paged: '1', search: 'ploy' }, req as never);
          expect(activity.appendRead).toHaveBeenCalledTimes(1);
          inbox.listThreadsPaged.mockResolvedValue({
            items: [{ id: unlinkedB, gogocashUserId: null }],
            next_cursor: null,
          } as never);
          await controller.list({ paged: '1', search: 'ploy' }, req as never);
          expect(activity.appendRead).toHaveBeenCalledTimes(2);
        });
      });

      it('passes the search to the side-menu counts, inside the scope this request resolves to', async () => {
        const { controller, inbox, scope } = makeController();
        scope.resolveFromRequest.mockImplementation(async (asked: unknown) =>
          asked === req ? TH_ONLY : HQ_ACCESS,
        );
        await controller.summary(
          { paged: '1', search: 'ploy', channel: 'in_app' },
          req as never,
        );
        expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
        expect(scope.resolveFromRequest.mock.calls[0]?.[0]).toBe(req);
        expect(inbox.summarizeThreadSearch).toHaveBeenCalledWith(
          {
            channel: 'in_app',
            status: undefined,
            unanswered: false,
            search: 'ploy',
          },
          TH_ONLY,
        );
        expect(inbox.summarizeThreads).not.toHaveBeenCalled();
      });

      /*
       * #4273 slice 3 (#5295 review round 2, L2): a searched count is an
       * existence check (a count filtered by a User ID or a LINE ID confirms
       * a member's chat), so each searched view writes one access-log row
       * before the counts are answered, as the list's search does and as the
       * MyCashback users and credit score counts do (R103).
       */
      describe('a searched count is a logged personal-data read (#4273 slice 3)', () => {
        it('writes one read row: the kind and length of the search, the chats counted and the members matched, never the words', async () => {
          const { controller, activity } = makeController(TH_ONLY);
          const answer = await controller.summary(
            { search: 'Ploy.S', channel: 'in_app' },
            req as never,
          );
          expect(answer).toEqual({
            summary: {
              counts: {
                all: 3,
                waiting: 1,
                in_app: 2,
                line_oa: 1,
                messenger: 0,
              },
            },
          });
          expect(activity.append).not.toHaveBeenCalled();
          expect(activity.appendRead).toHaveBeenCalledTimes(1);
          const row = activity.appendRead.mock.calls[0]?.[0];
          expect(row).toEqual({
            actor_id: 'admin-1',
            actor_label: 'agent',
            action: 'support_inbox.summary_viewed',
            entity_type: 'support_thread',
            entity_id: undefined,
            summary: 'Searched the customer inbox counts',
            metadata: {
              result_count: 3,
              query_kind: 'text',
              query_len: 6,
              subject_ids: [memberB, memberA],
            },
          });
          expect(JSON.stringify(row).toLowerCase()).not.toContain('ploy');
        });

        // Review round 1, L2 (mutant R21): a search that matched nothing is
        // still an existence check (it says the member has no chat here).
        it('logs a searched view that matched nothing too: one row with result_count 0 and no member', async () => {
          const { controller, inbox, activity } = makeController();
          inbox.summarizeThreadSearch.mockResolvedValueOnce({
            response: {
              summary: {
                counts: {
                  all: 0,
                  waiting: 0,
                  in_app: 0,
                  line_oa: 0,
                  messenger: 0,
                },
              },
            },
            matchedMemberIds: [],
          });
          await controller.summary({ search: 'nobody-here' }, req as never);
          expect(activity.appendRead).toHaveBeenCalledTimes(1);
          expect(activity.appendRead.mock.calls[0]?.[0]).toMatchObject({
            action: 'support_inbox.summary_viewed',
            metadata: {
              result_count: 0,
              query_kind: 'text',
              query_len: 'nobody-here'.length,
              subject_ids: [],
            },
          });
        });

        it('logs every searched view, the same search again included (the counts are not polled)', async () => {
          const { controller, activity } = makeController();
          await controller.summary({ search: 'ploy' }, req as never);
          await controller.summary({ search: 'ploy' }, req as never);
          expect(activity.appendRead).toHaveBeenCalledTimes(2);
        });

        it('names the user id kind of a User ID search, never the id typed', async () => {
          const { controller, activity } = makeController();
          await controller.summary({ search: memberA }, req as never);
          const row = activity.appendRead.mock.calls[0]?.[0] as {
            metadata: Record<string, unknown>;
          };
          expect(row.metadata).toMatchObject({
            query_kind: 'objectid',
            query_len: 24,
          });
          // The id is named only as a member the search matched.
          expect(row.metadata.subject_ids).toEqual([memberB, memberA]);
        });

        it('counts without a search stay unlogged: no member and no words leave them', async () => {
          const { controller, inbox, activity } = makeController();
          await controller.summary({ channel: 'in_app' }, req as never);
          expect(inbox.summarizeThreads).toHaveBeenCalledTimes(1);
          expect(inbox.summarizeThreadSearch).not.toHaveBeenCalled();
          expect(activity.appendRead).not.toHaveBeenCalled();
        });

        it('answers nothing when the read row cannot be written', async () => {
          const { controller, activity } = makeController();
          activity.appendRead.mockRejectedValueOnce(new Error('log down'));
          await expect(
            controller.summary({ search: 'ploy' }, req as never),
          ).rejects.toThrow('log down');
        });

        it('writes no row when the counts fail (a 503 past the cap)', async () => {
          const { controller, inbox, activity } = makeController();
          inbox.summarizeThreadSearch.mockRejectedValueOnce(
            new Error('search timed out'),
          );
          await expect(
            controller.summary({ search: 'ploy' }, req as never),
          ).rejects.toThrow('search timed out');
          expect(activity.appendRead).not.toHaveBeenCalled();
        });
      });
    });

    describe('mute (S14, T7)', () => {
      it('pauses the member until the given instant and audits ids and the end time only', async () => {
        const { controller, inbox, activity } = makeController();
        const until = '2099-01-01T00:00:00.000Z';
        const result = await controller.mute(threadId, { until }, req as never);
        expect(inbox.muteThread).toHaveBeenCalledWith(
          threadId,
          new Date(until),
        );
        expect(result).toEqual({
          ok: true,
          supportBlockedUntil: new Date(until),
        });
        expect(activity.append).toHaveBeenCalledTimes(1);
        expect(activity.append.mock.calls[0]?.[0]).toMatchObject({
          actor_type: 'admin',
          actor_id: 'admin-1',
          action: 'support_inbox.thread_muted',
          entity_type: 'support_thread',
          entity_id: threadId,
          metadata: { until, subject_ids: [memberA] },
        });
      });

      it('lifts the pause with until=null and audits it as an unmute', async () => {
        const { controller, inbox, activity } = makeController();
        const result = await controller.mute(
          threadId,
          { until: null },
          req as never,
        );
        expect(inbox.muteThread).toHaveBeenCalledWith(threadId, null);
        expect(result).toEqual({ ok: true, supportBlockedUntil: null });
        expect(activity.append.mock.calls[0]?.[0]).toMatchObject({
          action: 'support_inbox.thread_unmuted',
          metadata: { until: null, subject_ids: [memberA] },
        });
      });

      it('writes no audit row when nothing changed', async () => {
        const { controller, inbox, activity } = makeController();
        inbox.muteThread.mockResolvedValueOnce({
          ok: true as const,
          supportBlockedUntil: null,
          changed: false,
          gogocashUserId: memberA,
        });
        await controller.mute(threadId, { until: null }, req as never);
        expect(activity.append).not.toHaveBeenCalled();
      });

      describe('MuteSupportThreadDto', () => {
        const pipe = new ValidationPipe({
          transform: true,
          whitelist: true,
          forbidNonWhitelisted: true,
        });
        const validate = (value: unknown) =>
          pipe.transform(value, {
            type: 'body',
            metatype: MuteSupportThreadDto,
          });

        it('accepts an ISO instant with a time zone, or null', async () => {
          await expect(
            validate({ until: '2026-10-01T09:00:00.000Z' }),
          ).resolves.toMatchObject({ until: '2026-10-01T09:00:00.000Z' });
          await expect(
            validate({ until: '2026-10-01T16:00:00+07:00' }),
          ).resolves.toMatchObject({ until: '2026-10-01T16:00:00+07:00' });
          await expect(validate({ until: null })).resolves.toMatchObject({
            until: null,
          });
        });

        it.each([
          [{}],
          [{ until: 'soon' }],
          [{ until: '2026-10-01T09:00:00' }],
          [{ until: '2026-10-01' }],
          [{ until: 1_900_000_000_000 }],
          [{ until: '2026-10-01T09:00:00.000Z', reason: 'spam' }],
        ])('rejects %j with 400', async (body) => {
          await expect(validate(body)).rejects.toMatchObject({ status: 400 });
        });
      });
    });

    it('passes client_request_id through and audits ids and lengths only', async () => {
      const { controller, inbox, activity } = makeController();
      const key = '0b5c8f3e-9a51-4c1e-8f7a-2d6f3b9c1e4a';
      await controller.send(
        threadId,
        { body: 'secret member-facing text', client_request_id: key },
        req as never,
      );
      expect(inbox.sendReply).toHaveBeenCalledWith(
        threadId,
        'secret member-facing text',
        expect.objectContaining({ id: 'admin-1' }),
        { clientRequestId: key, access: HQ_ACCESS },
      );
      expect(activity.append).toHaveBeenCalledTimes(1);
      const audit = JSON.stringify(activity.append.mock.calls[0]);
      expect(audit).not.toContain('secret member-facing text');
      expect(activity.append.mock.calls[0]?.[0]).toMatchObject({
        actor_type: 'admin',
        actor_id: 'admin-1',
        action: 'support_inbox.reply_sent',
        entity_type: 'support_thread',
        entity_id: threadId,
        metadata: {
          message_id: '65f000000000000000000001',
          body_length: 'secret member-facing text'.length,
          duplicate: false,
          delivery_state: 'sent',
        },
      });
    });

    it('audits the chat a late Messenger reply went to, by kind only (#4273 call 1A)', async () => {
      const { controller, inbox, activity } = makeController();
      inbox.sendReply.mockResolvedValueOnce({
        ok: true as const,
        providerMessageId: 'out:t:k',
        messageId: '65f000000000000000000001',
        deliveryState: 'sent' as const,
        duplicate: false,
        deliveredVia: 'in_app',
      } as never);
      await controller.send(threadId, { body: 'late hello' }, req as never);
      expect(activity.append.mock.calls[0]?.[0]).toMatchObject({
        metadata: { delivered_via: 'in_app' },
      });
      expect(JSON.stringify(activity.append.mock.calls)).not.toContain(
        'late hello',
      );
    });

    it('adds no delivered_via to an ordinary reply audit', async () => {
      const { controller, activity } = makeController();
      await controller.send(threadId, { body: 'hello' }, req as never);
      expect(activity.append.mock.calls[0]?.[0]).not.toHaveProperty(
        'metadata.delivered_via',
      );
    });

    it('hands the late-reply reroute the market scope resolved for this request, never a wider one (#4273 call 3A)', async () => {
      const { controller, inbox, scope } = makeController();
      // Answers by the request it is given, so a handler that widens the
      // scope, or reads another request's, cannot pass.
      scope.resolveFromRequest.mockImplementation(async (asked: unknown) =>
        asked === req ? TH_ONLY : HQ_ACCESS,
      );
      const key = '7d1e2f3a-9a51-4c1e-8f7a-2d6f3b9c1e5b';

      await controller.send(
        threadId,
        { body: 'late hello', client_request_id: key },
        req as never,
      );

      expect(inbox.assertThreadInScope).toHaveBeenCalledWith(threadId, TH_ONLY);
      expect(inbox.sendReply).toHaveBeenCalledWith(
        threadId,
        'late hello',
        expect.objectContaining({ id: 'admin-1' }),
        { clientRequestId: key, access: TH_ONLY },
      );
    });

    it('audits a link with ids only', async () => {
      const { controller, inbox, activity } = makeController();
      const userId = '65f0000000000000000000bb';
      await controller.link(threadId, { userId }, req as never);
      expect(inbox.linkThread).toHaveBeenCalledWith(threadId, userId);
      expect(activity.append.mock.calls[0]?.[0]).toMatchObject({
        action: 'support_inbox.thread_linked',
        entity_type: 'support_thread',
        entity_id: threadId,
        metadata: { user_id: userId, subject_ids: [userId] },
      });
    });

    it('does not audit when the service refuses', async () => {
      const { controller, inbox, activity } = makeController();
      inbox.linkThread.mockRejectedValueOnce(new Error('409'));
      await expect(
        controller.link(threadId, { userId: 'x' }, req as never),
      ).rejects.toThrow('409');
      expect(activity.append).not.toHaveBeenCalled();
    });
  });
});
