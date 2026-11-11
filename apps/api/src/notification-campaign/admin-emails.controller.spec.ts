import 'reflect-metadata';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from 'src/admin/permissions.decorator';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';

import { AdminEmailsController } from './admin-emails.controller';

const GUARDS_METADATA = '__guards__';
const PATH_METADATA = 'path';
const METHOD_METADATA = 'method';

const proto = AdminEmailsController.prototype as unknown as Record<
  string,
  unknown
>;

function rolesOf(method: string): string[] {
  return (
    (Reflect.getMetadata(ROLES_KEY, proto[method] as object) as string[]) ?? []
  );
}

function permissionsOf(method: string): string[] {
  return (
    (Reflect.getMetadata(
      PERMISSIONS_KEY,
      proto[method] as object,
    ) as string[]) ?? []
  );
}

describe('AdminEmailsController wiring', () => {
  it('is mounted at admin/emails', () => {
    expect(Reflect.getMetadata(PATH_METADATA, AdminEmailsController)).toBe(
      'admin/emails',
    );
  });

  it('gates the controller behind admin auth and roles', () => {
    expect(
      (Reflect.getMetadata(
        GUARDS_METADATA,
        AdminEmailsController,
      ) as unknown[]) ?? [],
    ).toEqual(expect.arrayContaining([AuthAdminGuard, RolesGuard]));
  });

  // #4232 (page 50, decision 2): member emails are Super Admin only. The
  // route checks no permission: D6 (#4380) keeps every permission a Super
  // Admin route checks out of the custom-role catalog, and notification:view
  // is in it.
  it('keeps members to Super Admin, as a GET, with no custom-role permission', () => {
    expect(rolesOf('members')).toEqual(['superadmin']);
    expect(permissionsOf('members')).toEqual([]);
    expect(Reflect.getMetadata(METHOD_METADATA, proto.members as object)).toBe(
      0,
    );
  });

  it.each(['catalog', 'opsRouting'])(
    'leaves %s open to viewer with notification:view',
    (method) => {
      expect(rolesOf(method)).toEqual(['viewer']);
      expect(permissionsOf(method)).toEqual(['notification:view']);
      expect(
        Reflect.getMetadata(METHOD_METADATA, proto[method] as object),
      ).toBe(0);
    },
  );

  // #5723 (email slice 2.2): any admin who can see the catalog can preview a
  // message. It shows fixed sample values, never member data, so it writes no
  // access-log row and has no market scope; each admin gets 30 a minute.
  it('serves the preview at GET templates/:key/preview to viewer with notification:view, rate-limited per admin', () => {
    const handler = proto.preview as object;
    expect(handler).toBeDefined();
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(
      'templates/:key/preview',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(0);
    expect(rolesOf('preview')).toEqual(['viewer']);
    expect(permissionsOf('preview')).toEqual(['notification:view']);
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      RateLimitGuard,
    ]);
    expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual({
      windowMs: 60_000,
      max: 30,
      authenticatedPrincipal: { maxPerClient: 120 },
    });
  });
});

describe('AdminEmailsController preview', () => {
  it('passes the key, locale and format to the preview service as they came', async () => {
    const answer = { key: 'withdrawal.paid' };
    const preview = jest.fn().mockResolvedValue(answer);
    const controller = new AdminEmailsController(
      {} as never,
      {} as never,
      {} as never,
      { preview } as never,
    );

    await expect(
      controller.preview('withdrawal.paid', 'th', 'text'),
    ).resolves.toBe(answer);
    expect(preview).toHaveBeenCalledWith('withdrawal.paid', 'th', 'text');
  });
});

const HQ = { scope: { kind: 'hq' }, countrySet: 'all' };

describe('AdminEmailsController members geo scope', () => {
  it('passes the requesting admin geo scope to the member list', async () => {
    const access = {
      scope: { kind: 'country', countryCodes: ['VN'] },
      countrySet: ['VN'],
    };
    const listMembers = jest.fn().mockResolvedValue({
      members: [],
      pagination: { page: 1, limit: 50, total: 0 },
    });
    const resolveFromRequest = jest.fn().mockResolvedValue(access);
    const req = { user: { sub: 'admin-1', email: 'vn@gogocash.com' } };
    const controller = new AdminEmailsController(
      { listMembers, catalog: jest.fn(), opsRouting: jest.fn() } as never,
      { appendRead: jest.fn().mockResolvedValue(undefined) } as never,
      { resolveFromRequest } as never,
      {} as never,
    );

    await controller.members(undefined, 1, 50, req as never);

    expect(resolveFromRequest).toHaveBeenCalledWith(req);
    expect(listMembers).toHaveBeenCalledWith(undefined, 1, 50, access);
  });
});

describe('AdminEmailsController members audit', () => {
  it('writes a notification.email_list_viewed row without the email addresses in metadata', async () => {
    const listMembers = jest.fn().mockResolvedValue({
      members: [
        { id: 'aaaaaaaaaaaaaaaaaaaaaaaa', email: 'secret@example.com' },
      ],
      pagination: { page: 1, limit: 50, total: 1 },
    });
    const appendRead = jest.fn().mockResolvedValue(undefined);
    const controller = new AdminEmailsController(
      { listMembers, catalog: jest.fn(), opsRouting: jest.fn() } as never,
      { appendRead } as never,
      { resolveFromRequest: jest.fn().mockResolvedValue(HQ) } as never,
      {} as never,
    );
    const req = {
      user: { sub: 'admin-1', email: 'ops@gogocash.com' },
    };

    await controller.members('TH', 1, 50, req as never);

    expect(appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'notification.email_list_viewed',
        metadata: expect.objectContaining({
          subject_ids: ['aaaaaaaaaaaaaaaaaaaaaaaa'],
        }),
      }),
    );
    expect(JSON.stringify(appendRead.mock.calls)).not.toContain(
      'secret@example.com',
    );
  });

  it('does not return the list when the audit write fails', async () => {
    const appendRead = jest.fn().mockRejectedValue(new Error('mongo down'));
    const controller = new AdminEmailsController(
      {
        listMembers: jest.fn().mockResolvedValue({
          members: [],
          pagination: { page: 1, limit: 50, total: 0 },
        }),
        catalog: jest.fn(),
        opsRouting: jest.fn(),
      } as never,
      { appendRead } as never,
      { resolveFromRequest: jest.fn().mockResolvedValue(HQ) } as never,
      {} as never,
    );

    await expect(
      controller.members('TH', 1, 50, {
        user: { sub: 'admin-1', email: 'ops@gogocash.com' },
      } as never),
    ).rejects.toThrow('mongo down');
  });
});
