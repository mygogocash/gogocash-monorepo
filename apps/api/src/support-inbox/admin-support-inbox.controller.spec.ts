import {
  ForbiddenException,
  NotFoundException,
  ValidationPipe,
  type ExecutionContext,
} from '@nestjs/common';
import { GUARDS_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';

import { AdminActivityModule } from '../admin/activity/admin-activity.module';
import { ADMIN_NATIVE_WRITE_CAPABILITY_KEY } from '../admin/admin-native-write-capability';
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

    it('keeps native admin writes refused (capability metadata unchanged)', () => {
      for (const method of ['send', 'link', 'close', 'markRead', 'mute']) {
        expect(
          Reflect.getMetadata(ADMIN_NATIVE_WRITE_CAPABILITY_KEY, proto[method]),
        ).toBeDefined();
      }
    });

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
        { clientRequestId: key },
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
