import 'reflect-metadata';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from 'src/admin/permissions.decorator';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';

import { NotificationCampaignAdminController } from './notification-campaign-admin.controller';
import type { NotificationCampaignService } from './notification-campaign.service';

const GUARDS_METADATA = '__guards__';
const PATH_METADATA = 'path';
const METHOD_METADATA = 'method';

const proto =
  NotificationCampaignAdminController.prototype as unknown as Record<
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

function routeOf(method: string) {
  const handler = proto[method] as object;
  return {
    path: Reflect.getMetadata(PATH_METADATA, handler) as string,
    // Nest's RequestMethod enum: 0 GET, 1 POST, 2 PUT.
    method: Reflect.getMetadata(METHOD_METADATA, handler) as number,
  };
}

const READS = ['list', 'get', 'preview'];
const WRITES = ['create', 'update', 'send', 'cancel'];

describe('NotificationCampaignAdminController wiring', () => {
  it('is mounted at admin/notification-campaigns', () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, NotificationCampaignAdminController),
    ).toBe('admin/notification-campaigns');
  });

  it('gates the whole controller behind admin auth and roles', () => {
    expect(
      (Reflect.getMetadata(
        GUARDS_METADATA,
        NotificationCampaignAdminController,
      ) as unknown[]) ?? [],
    ).toEqual(expect.arrayContaining([AuthAdminGuard, RolesGuard]));
  });

  it.each(READS)(
    'leaves %s open to viewer with notification:view',
    (method) => {
      expect(rolesOf(method)).toEqual(['viewer']);
      expect(permissionsOf(method)).toEqual(['notification:view']);
    },
  );

  it.each(WRITES)(
    'requires support plus notification:manage for %s',
    (method) => {
      expect(rolesOf(method)).toEqual(['support']);
      expect(permissionsOf(method)).toEqual(['notification:manage']);
    },
  );

  it('never leaves a handler ungated — an unlisted route is an open blast door', () => {
    const handlers = Object.getOwnPropertyNames(proto).filter(
      (name) =>
        name !== 'constructor' &&
        Reflect.getMetadata(PATH_METADATA, proto[name] as object) !== undefined,
    );
    expect(handlers.sort()).toEqual([...READS, ...WRITES].sort());
  });

  it('keeps send and cancel on their own POST routes, separate from the save', () => {
    expect(routeOf('create')).toEqual({ path: '/', method: 1 });
    expect(routeOf('update')).toEqual({ path: ':id', method: 2 });
    expect(routeOf('send')).toEqual({ path: ':id/send', method: 1 });
    expect(routeOf('cancel')).toEqual({ path: ':id/cancel', method: 1 });
    expect(routeOf('preview')).toEqual({ path: 'preview', method: 1 });
  });
});

describe('NotificationCampaignAdminController delegation', () => {
  function controllerWith(overrides: Record<string, jest.Mock>) {
    return new NotificationCampaignAdminController({
      list: jest.fn().mockResolvedValue({ campaigns: [] }),
      get: jest.fn().mockResolvedValue({ id: 'c1' }),
      previewAudience: jest.fn().mockResolvedValue({
        recipient_count: 0,
        reachable_count: 0,
        email_reachable_count: 0,
      }),
      create: jest.fn().mockResolvedValue({ id: 'c1' }),
      update: jest.fn().mockResolvedValue({ id: 'c1' }),
      send: jest.fn().mockResolvedValue({ id: 'c1' }),
      cancel: jest.fn().mockResolvedValue({ id: 'c1' }),
      ...overrides,
    } as unknown as NotificationCampaignService);
  }

  it('passes the market scope through on reads', async () => {
    const list = jest.fn().mockResolvedValue({ campaigns: [] });
    await controllerWith({ list }).list('VN');
    expect(list).toHaveBeenCalledWith('VN');
  });

  it('forwards only the audience to the dry run', async () => {
    const previewAudience = jest
      .fn()
      .mockResolvedValue({ recipient_count: 7, reachable_count: 2 });
    const dto = { audience: { countries: ['TH'] } } as never;

    await expect(
      controllerWith({ previewAudience }).preview(dto, 'TH'),
    ).resolves.toEqual({ recipient_count: 7, reachable_count: 2 });
    expect(previewAudience).toHaveBeenCalledWith(
      { countries: ['TH'] },
      'TH',
      { listEmails: false, emailsCursor: undefined },
    );
  });

  it('access-logs listed preview emails without putting addresses in metadata', async () => {
    const previewAudience = jest.fn().mockResolvedValue({
      recipient_count: 1,
      reachable_count: 0,
      email_reachable_count: 1,
      emails: [{ id: 'aaaaaaaaaaaaaaaaaaaaaaaa', email: 'secret@example.com' }],
    });
    const appendRead = jest.fn().mockResolvedValue(undefined);
    const controller = new NotificationCampaignAdminController(
      { previewAudience } as unknown as NotificationCampaignService,
      undefined,
      { appendRead } as never,
    );

    await controller.preview(
      {
        audience: {},
        list_emails: true,
      } as never,
      'TH',
      { user: { sub: 'admin-1', email: 'ops@gogocash.com' } } as never,
    );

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

  it('forwards the confirmed recipient count to the send', async () => {
    const send = jest.fn().mockResolvedValue({ id: 'c1' });
    await controllerWith({ send }).send(
      'c1',
      { expected_recipient_count: 12 } as never,
      'TH',
    );
    expect(send).toHaveBeenCalledWith(
      'c1',
      { expected_recipient_count: 12 },
      undefined,
      'TH',
      undefined,
    );
  });

  it('wraps a campaign in the single-campaign envelope', async () => {
    await expect(controllerWith({}).cancel('c1')).resolves.toEqual({
      campaign: { id: 'c1' },
    });
  });
});
