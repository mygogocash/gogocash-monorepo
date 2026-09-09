import 'reflect-metadata';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from 'src/admin/permissions.decorator';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';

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

  it.each(['members', 'catalog', 'opsRouting'])(
    'leaves %s open to viewer with notification:view',
    (method) => {
      expect(rolesOf(method)).toEqual(['viewer']);
      expect(permissionsOf(method)).toEqual(['notification:view']);
      expect(
        Reflect.getMetadata(METHOD_METADATA, proto[method] as object),
      ).toBe(0);
    },
  );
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
    );

    await expect(
      controller.members('TH', 1, 50, {
        user: { sub: 'admin-1', email: 'ops@gogocash.com' },
      } as never),
    ).rejects.toThrow('mongo down');
  });
});
