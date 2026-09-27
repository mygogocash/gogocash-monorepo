import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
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

import { AdminSupportInboxController } from './admin-support-inbox.controller';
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
    });

    it('keeps native admin writes refused (capability metadata unchanged)', () => {
      for (const method of ['send', 'link']) {
        expect(
          Reflect.getMetadata(ADMIN_NATIVE_WRITE_CAPABILITY_KEY, proto[method]),
        ).toBeDefined();
      }
    });

    it('wires the role catalog and audit modules so custom roles resolve', () => {
      const imports =
        Reflect.getMetadata(MODULE_METADATA.IMPORTS, SupportInboxModule) ?? [];
      expect(imports).toEqual(
        expect.arrayContaining([AdminRoleModule, AdminActivityModule]),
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
    function makeController() {
      const inbox = {
        listThreads: jest.fn(async () => []),
        listThreadsPaged: jest.fn(async () => ({
          items: [],
          next_cursor: null,
        })),
        getThread: jest.fn(async () => ({ thread: {}, messages: [] })),
        getThreadPaged: jest.fn(async () => ({
          thread: {},
          messages: [],
          next_before: null,
        })),
        linkThread: jest.fn(async () => ({ thread: {}, messages: [] })),
        sendReply: jest.fn(async () => ({
          ok: true as const,
          providerMessageId: 'out:t:k',
          messageId: '65f000000000000000000001',
          deliveryState: 'sent' as const,
          duplicate: false,
        })),
      };
      const activity = {
        append: jest.fn(async (_input: unknown) => undefined),
      };
      const controller = new AdminSupportInboxController(
        inbox as never,
        activity as never,
      );
      return { controller, inbox, activity };
    }
    const req = { user: { sub: 'admin-1', username: 'agent' } };
    const threadId = '65f0000000000000000000aa';

    it('keeps the legacy list untouched without paged=1', async () => {
      const { controller, inbox } = makeController();
      await controller.list({});
      await controller.list({ limit: '10' });
      await controller.list({ limit: 'abc' });
      expect(inbox.listThreads.mock.calls).toEqual([[50], [10], [50]]);
      expect(inbox.listThreadsPaged).not.toHaveBeenCalled();
    });

    it('routes paged=1 with parsed filters', async () => {
      const { controller, inbox } = makeController();
      await controller.list({
        paged: '1',
        channel: 'in_app',
        status: 'open',
        unanswered: '1',
        limit: '20',
      });
      expect(inbox.listThreadsPaged).toHaveBeenCalledWith({
        channel: 'in_app',
        status: 'open',
        unanswered: true,
        cursor: undefined,
        limit: 20,
      });
    });

    it('rejects a paged limit outside 1..50 with 400 INVALID_LIMIT', async () => {
      const { controller } = makeController();
      await expect(
        (async () => {
          await controller.list({ paged: '1', limit: '51' });
        })(),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'INVALID_LIMIT' },
      });
    });

    it('routes the paged thread view', async () => {
      const { controller, inbox } = makeController();
      await controller.get(threadId, {});
      await controller.get(threadId, { paged: '1', before: 'abc', limit: '5' });
      expect(inbox.getThread).toHaveBeenCalledWith(threadId);
      expect(inbox.getThreadPaged).toHaveBeenCalledWith(threadId, {
        before: 'abc',
        limit: 5,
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
