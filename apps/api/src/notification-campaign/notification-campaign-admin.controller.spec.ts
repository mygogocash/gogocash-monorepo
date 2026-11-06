import 'reflect-metadata';

import { ForbiddenException, ValidationPipe } from '@nestjs/common';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from 'src/admin/permissions.decorator';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import type { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import {
  ApproveNotificationCampaignDto,
  SendBackNotificationCampaignDto,
  SendNotificationCampaignDto,
} from './dto/notification-campaign.dto';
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
    expect(handlers.sort()).toEqual(
      [...READS, ...WRITES, 'approve', 'retract', 'sendBack'].sort(),
    );
  });

  it('keeps approval for built-in admin and above, or notification:approve', () => {
    expect(rolesOf('approve')).toEqual(['approver']);
    expect(permissionsOf('approve')).toEqual(['notification:approve']);
    expect(routeOf('approve')).toEqual({ path: ':id/approve', method: 1 });
  });

  it('gives Send back the same access as Approve, on its own POST route (#4232)', () => {
    expect(rolesOf('sendBack')).toEqual(['approver']);
    expect(permissionsOf('sendBack')).toEqual(['notification:approve']);
    expect(routeOf('sendBack')).toEqual({ path: ':id/send-back', method: 1 });
  });

  it('lets campaign managers retract on its own POST route', () => {
    expect(rolesOf('retract')).toEqual(['support']);
    expect(permissionsOf('retract')).toEqual(['notification:manage']);
    expect(routeOf('retract')).toEqual({ path: ':id/retract', method: 1 });
  });

  it('keeps send and cancel on their own POST routes, separate from the save', () => {
    expect(routeOf('create')).toEqual({ path: '/', method: 1 });
    expect(routeOf('update')).toEqual({ path: ':id', method: 2 });
    expect(routeOf('send')).toEqual({ path: ':id/send', method: 1 });
    expect(routeOf('cancel')).toEqual({ path: ':id/cancel', method: 1 });
    expect(routeOf('preview')).toEqual({ path: 'preview', method: 1 });
  });
});

/** Stands in for AdminScopeService; resolves every request to `access`. */
function scopeResolving(access: AdminGeoAccess = HQ_ACCESS) {
  return {
    resolveFromRequest: jest.fn().mockResolvedValue(access),
  } as unknown as AdminScopeService;
}

describe('NotificationCampaignAdminController delegation', () => {
  function controllerWith(
    overrides: Record<string, jest.Mock>,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    return new NotificationCampaignAdminController(
      {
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
      } as unknown as NotificationCampaignService,
      scopeResolving(access),
    );
  }

  it('passes the market scope through on reads', async () => {
    const list = jest.fn().mockResolvedValue({ campaigns: [] });
    await controllerWith({ list }).list('VN');
    expect(list).toHaveBeenCalledWith('VN', HQ_ACCESS);
  });

  // The reads are viewer-rank and the preview lists member emails, so each
  // one must carry the admin's markets down to the service that clamps them.
  describe('admin geo scope on reads', () => {
    const TH_ONLY: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    const req = { user: { sub: 'admin-5' } } as never;

    it('passes the admin scope to the campaign list and the single read', async () => {
      const list = jest.fn().mockResolvedValue({ campaigns: [] });
      const get = jest.fn().mockResolvedValue({ id: 'c1' });
      const controller = controllerWith({ list, get }, TH_ONLY);

      await controller.list('VN', req);
      await controller.get('c1', 'VN', req);

      expect(list).toHaveBeenCalledWith('VN', TH_ONLY);
      expect(get).toHaveBeenCalledWith('c1', 'VN', TH_ONLY);
    });

    it('passes the admin scope to the audience preview', async () => {
      const previewAudience = jest.fn().mockResolvedValue({
        recipient_count: 0,
        reachable_count: 0,
        email_reachable_count: 0,
      });
      await controllerWith({ previewAudience }, TH_ONLY).preview(
        { audience: {}, list_emails: true } as never,
        'VN',
        { user: { sub: 'admin-5', role: 'superadmin' } } as never,
      );
      expect(previewAudience).toHaveBeenCalledWith(
        {},
        'VN',
        { listEmails: true, emailsCursor: undefined },
        TH_ONLY,
      );
    });

    it('writes no access-log row when the preview is refused', async () => {
      const previewAudience = jest
        .fn()
        .mockRejectedValue(new ForbiddenException());
      const appendRead = jest.fn();
      const controller = new NotificationCampaignAdminController(
        { previewAudience } as unknown as NotificationCampaignService,
        scopeResolving(TH_ONLY),
        { appendRead } as never,
      );

      await expect(
        controller.preview(
          { audience: {}, list_emails: true } as never,
          'VN',
          req,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(appendRead).not.toHaveBeenCalled();
    });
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
      HQ_ACCESS,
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
      scopeResolving(),
      { appendRead } as never,
    );

    await controller.preview(
      {
        audience: {},
        list_emails: true,
      } as never,
      'TH',
      {
        user: { sub: 'admin-1', email: 'ops@gogocash.com', role: 'superadmin' },
      } as never,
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

  it('forwards the confirmed recipient count and the verified admin id to the send', async () => {
    const send = jest.fn().mockResolvedValue({ id: 'c1' });
    await controllerWith({ send }).send(
      'c1',
      { expected_recipient_count: 12 } as never,
      'TH',
      { user: { sub: 'admin-1' } } as never,
    );
    expect(send).toHaveBeenCalledWith(
      'c1',
      { expected_recipient_count: 12 },
      HQ_ACCESS,
      'TH',
      'admin-1',
    );
  });

  it('forwards the version the sender saw to the send, with the count (#5265)', async () => {
    const send = jest.fn().mockResolvedValue({ id: 'c1' });
    await controllerWith({ send }).send(
      'c1',
      {
        expected_recipient_count: 12,
        expected_updated_at: '2026-09-27T02:00:00.000Z',
      },
      'TH',
      { user: { sub: 'admin-1' } } as never,
    );
    expect(send).toHaveBeenCalledWith(
      'c1',
      {
        expected_recipient_count: 12,
        expected_updated_at: '2026-09-27T02:00:00.000Z',
      },
      HQ_ACCESS,
      'TH',
      'admin-1',
    );
  });

  it('reads sent_by from the verified token, never from req.admin', async () => {
    const send = jest.fn().mockResolvedValue({ id: 'c1' });
    await controllerWith({ send }).send(
      'c1',
      { expected_recipient_count: 1 } as never,
      'TH',
      { admin: { id: 'spoofed' }, user: { sub: 'admin-7' } } as never,
    );
    expect(send.mock.calls[0][4]).toBe('admin-7');
  });

  it('refuses a send whose admin session has no identity', async () => {
    const send = jest.fn();
    await expect(
      controllerWith({ send }).send(
        'c1',
        { expected_recipient_count: 1 } as never,
        'TH',
        { user: {} } as never,
      ),
    ).rejects.toMatchObject({ status: 401 });
    expect(send).not.toHaveBeenCalled();
  });

  it('records the author on create and update', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'c1' });
    const update = jest.fn().mockResolvedValue({ id: 'c1' });
    const controller = controllerWith({ create, update });
    const req = { user: { sub: 'admin-2' } } as never;

    await controller.create({ name: 'x' } as never, 'TH', req);
    await controller.update('c1', { name: 'x' } as never, 'TH', req);

    expect(create).toHaveBeenCalledWith(
      { name: 'x' },
      HQ_ACCESS,
      'TH',
      'admin-2',
    );
    expect(update).toHaveBeenCalledWith(
      'c1',
      { name: 'x' },
      HQ_ACCESS,
      'TH',
      'admin-2',
    );
  });

  it('approves as the verified admin and audits ids only', async () => {
    const approve = jest
      .fn()
      .mockResolvedValue({ campaign: { id: 'c1' }, changed: true });
    const append = jest.fn().mockResolvedValue(undefined);
    const controller = new NotificationCampaignAdminController(
      { approve } as unknown as NotificationCampaignService,
      scopeResolving(),
      { append } as never,
    );

    await expect(
      controller.approve('c1', {}, 'TH', {
        user: { sub: 'admin-3', email: 'ops@gogocash.com' },
      } as never),
    ).resolves.toEqual({ campaign: { id: 'c1' } });

    expect(approve).toHaveBeenCalledWith(
      'c1',
      'admin-3',
      HQ_ACCESS,
      'TH',
      undefined,
    );
    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_type: 'admin',
        actor_id: 'admin-3',
        action: 'notification_campaign.approved',
        entity_type: 'notification_campaign',
        entity_id: 'c1',
      }),
    );
  });

  describe('a repeated approval (review round 1, L3)', () => {
    const APPROVED = {
      id: 'c1',
      approved_by: 'admin-3',
      approved_at: '2026-10-30T09:00:00.000Z',
    };

    function approveController(history: Record<string, unknown>[]) {
      const approve = jest
        .fn()
        .mockResolvedValue({ campaign: APPROVED, changed: false });
      const append = jest.fn().mockResolvedValue(undefined);
      const listEntityHistory = jest.fn().mockResolvedValue({
        rows: history,
        total: history.length,
        page: 1,
        limit: 1,
      });
      const controller = new NotificationCampaignAdminController(
        { approve } as unknown as NotificationCampaignService,
        scopeResolving(),
        { append, listEntityHistory } as never,
      );
      return { controller, append, listEntityHistory };
    }

    it('writes the entry when the first attempt approved but lost it', async () => {
      const { controller, append, listEntityHistory } = approveController([]);

      await controller.approve('c1', {}, 'TH', {
        user: { sub: 'admin-3', email: 'ops@gogocash.com' },
      } as never);

      expect(listEntityHistory).toHaveBeenCalledWith({
        entity_type: 'notification_campaign',
        entity_id: 'c1',
        actions: ['notification_campaign.approved'],
        limit: 1,
      });
      expect(append).toHaveBeenCalledTimes(1);
      expect(append).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'notification_campaign.approved',
          actor_id: 'admin-3',
          metadata: { market: 'TH', approved_at: '2026-10-30T09:00:00.000Z' },
        }),
      );
    });

    it('writes no second entry when the history already holds it', async () => {
      const { controller, append } = approveController([
        {
          actor_id: 'admin-3',
          metadata: { market: 'TH', approved_at: '2026-10-30T09:00:00.000Z' },
        },
      ]);

      await controller.approve('c1', {}, 'TH', {
        user: { sub: 'admin-3' },
      } as never);

      expect(append).not.toHaveBeenCalled();
    });

    it('counts an entry written before entries recorded approved_at when it is not older than the approval', async () => {
      // Approved before this release: the entry has no approved_at. It was
      // written after the approval it records, so a repeat adds nothing.
      const { controller, append } = approveController([
        {
          actor_id: 'admin-3',
          occurred_at: new Date('2026-10-30T09:00:00.120Z'),
          metadata: { market: 'TH' },
        },
      ]);

      await controller.approve('c1', {}, 'TH', {
        user: { sub: 'admin-3' },
      } as never);

      expect(append).not.toHaveBeenCalled();
    });

    it('writes the entry when the newest one without approved_at is older than the approval', async () => {
      // That entry records an earlier approval by the same admin, cleared by
      // an edit since; the entry for this approval is the one that was lost.
      const { controller, append } = approveController([
        {
          actor_id: 'admin-3',
          occurred_at: new Date('2026-10-29T09:00:00.000Z'),
          metadata: { market: 'TH' },
        },
      ]);

      await controller.approve('c1', {}, 'TH', {
        user: { sub: 'admin-3' },
      } as never);

      expect(append).toHaveBeenCalledTimes(1);
      expect(append).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: { market: 'TH', approved_at: '2026-10-30T09:00:00.000Z' },
        }),
      );
    });
  });

  it('passes the version the approver saw through to the service', async () => {
    const approve = jest
      .fn()
      .mockResolvedValue({ campaign: { id: 'c1' }, changed: true });
    const controller = new NotificationCampaignAdminController(
      { approve } as unknown as NotificationCampaignService,
      scopeResolving(),
    );

    await controller.approve(
      'c1',
      { expected_updated_at: '2026-09-27T02:00:00.000Z' },
      'TH',
      { user: { sub: 'admin-3' } } as never,
    );

    expect(approve).toHaveBeenCalledWith(
      'c1',
      'admin-3',
      HQ_ACCESS,
      'TH',
      '2026-09-27T02:00:00.000Z',
    );
  });

  it('retracts, audits the reason length but never its text', async () => {
    const retract = jest
      .fn()
      .mockResolvedValue({ campaign: { id: 'c1' }, changed: true });
    const append = jest.fn().mockResolvedValue(undefined);
    const controller = new NotificationCampaignAdminController(
      { retract } as unknown as NotificationCampaignService,
      scopeResolving(),
      { append } as never,
    );

    await controller.retract(
      'c1',
      { reason: 'Wrong shop list for member 0812345678' } as never,
      'TH',
      { user: { sub: 'admin-4' } } as never,
    );

    expect(retract).toHaveBeenCalledWith(
      'c1',
      'Wrong shop list for member 0812345678',
      'admin-4',
      HQ_ACCESS,
      'TH',
    );
    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'notification_campaign.retracted',
        metadata: expect.objectContaining({ reason_length: 37 }),
      }),
    );
    expect(JSON.stringify(append.mock.calls)).not.toContain('0812345678');
  });

  it('does not write a second audit row for a no-op retract', async () => {
    const retract = jest
      .fn()
      .mockResolvedValue({ campaign: { id: 'c1' }, changed: false });
    const append = jest.fn();
    const controller = new NotificationCampaignAdminController(
      { retract } as unknown as NotificationCampaignService,
      scopeResolving(),
      { append } as never,
    );

    await controller.retract('c1', { reason: 'again' } as never, 'TH', {
      user: { sub: 'admin-4' },
    } as never);

    expect(append).not.toHaveBeenCalled();
  });

  /**
   * Member emails are Super Admin only (#4232, page 50 decision 2). The
   * preview stays a viewer read for its counts, which the composer needs
   * before every send; only its email page is withheld from other roles,
   * and nothing is read or logged for them.
   */
  describe('member emails in the preview are Super Admin only (#4232)', () => {
    const PREVIEW = {
      recipient_count: 1,
      reachable_count: 0,
      email_reachable_count: 1,
    };

    it.each([
      ['viewer', 'viewer'],
      ['support', 'support'],
      ['approver', 'approver'],
      ['UI admin', 'admin'],
      ['Accountant', 'accountant'],
      ['custom role', 'ops_custom'],
      ['token with no role', undefined],
    ])(
      'counts without emails for a %s and writes no access-log row',
      async (_name, role) => {
        const previewAudience = jest.fn().mockResolvedValue(PREVIEW);
        const appendRead = jest.fn();
        const controller = new NotificationCampaignAdminController(
          { previewAudience } as unknown as NotificationCampaignService,
          scopeResolving(),
          { appendRead } as never,
        );

        await expect(
          controller.preview(
            { audience: {}, list_emails: true, emails_cursor: 'abc' } as never,
            'TH',
            {
              user: { sub: 'admin-1', ...(role ? { role } : {}) },
            } as never,
          ),
        ).resolves.toEqual(PREVIEW);

        expect(previewAudience).toHaveBeenCalledWith(
          {},
          'TH',
          { listEmails: false, emailsCursor: undefined },
          HQ_ACCESS,
        );
        expect(appendRead).not.toHaveBeenCalled();
      },
    );

    it.each(['superadmin', 'super_admin'])(
      'lists emails for a %s and logs the opening',
      async (role) => {
        const previewAudience = jest.fn().mockResolvedValue({
          ...PREVIEW,
          emails: [{ id: 'aaaaaaaaaaaaaaaaaaaaaaaa', email: 'a@example.com' }],
        });
        const appendRead = jest.fn().mockResolvedValue(undefined);
        const controller = new NotificationCampaignAdminController(
          { previewAudience } as unknown as NotificationCampaignService,
          scopeResolving(),
          { appendRead } as never,
        );

        await controller.preview(
          { audience: {}, list_emails: true, emails_cursor: 'abc' } as never,
          'TH',
          { user: { sub: 'owner-1', role } } as never,
        );

        expect(previewAudience).toHaveBeenCalledWith(
          {},
          'TH',
          { listEmails: true, emailsCursor: 'abc' },
          HQ_ACCESS,
        );
        expect(appendRead).toHaveBeenCalledTimes(1);
        expect(appendRead).toHaveBeenCalledWith(
          expect.objectContaining({ action: 'notification.email_list_viewed' }),
        );
      },
    );
  });

  describe('send back (#4232)', () => {
    const SENT_BACK = {
      campaign: {
        id: 'c1',
        status: 'draft',
        send_back: { note: 'n', by: 'b', at: '2026-10-30T09:00:00.000Z' },
      },
      changed: true,
    };

    function sendBackController(
      result: unknown = SENT_BACK,
      history: Record<string, unknown>[] = [],
    ) {
      const sendBack = jest.fn().mockResolvedValue(result);
      const append = jest.fn().mockResolvedValue(undefined);
      const listEntityHistory = jest.fn().mockResolvedValue({
        rows: history,
        total: history.length,
        page: 1,
        limit: 1,
      });
      const controller = new NotificationCampaignAdminController(
        { sendBack } as unknown as NotificationCampaignService,
        scopeResolving(),
        { append, listEntityHistory } as never,
      );
      return { controller, sendBack, append, listEntityHistory };
    }

    it('sends back as the verified admin, recorded by their email', async () => {
      const { controller, sendBack } = sendBackController();

      await expect(
        controller.sendBack(
          'c1',
          {
            note: 'Fix the shop list',
            expected_updated_at: '2026-10-30T09:00:00.000Z',
          },
          'TH',
          {
            user: {
              sub: 'admin-3',
              username: 'reviewer',
              email: 'reviewer@gogocash.co',
            },
          } as never,
        ),
      ).resolves.toEqual(SENT_BACK);

      expect(sendBack).toHaveBeenCalledWith(
        'c1',
        'Fix the shop list',
        { id: 'admin-3', by: 'reviewer@gogocash.co' },
        HQ_ACCESS,
        'TH',
        '2026-10-30T09:00:00.000Z',
      );
    });

    it('records the username when the token carries no email', async () => {
      const { controller, sendBack } = sendBackController();

      await controller.sendBack('c1', { note: 'n' }, 'TH', {
        user: { sub: 'admin-3', username: 'reviewer' },
      } as never);

      expect(sendBack.mock.calls[0][2]).toEqual({
        id: 'admin-3',
        by: 'reviewer',
      });
    });

    it('refuses a session with no identity before anything is read', async () => {
      const { controller, sendBack } = sendBackController();
      await expect(
        controller.sendBack('c1', { note: 'n' }, 'TH', {
          user: {},
        } as never),
      ).rejects.toMatchObject({ status: 401 });
      expect(sendBack).not.toHaveBeenCalled();
    });

    it('writes one Platform activity entry with the note length, never its text', async () => {
      const { controller, append } = sendBackController();

      await controller.sendBack(
        'c1',
        { note: 'Wrong shop list for member 0812345678' },
        'TH',
        { user: { sub: 'admin-3', email: 'reviewer@gogocash.co' } } as never,
      );

      expect(append).toHaveBeenCalledTimes(1);
      expect(append).toHaveBeenCalledWith({
        actor_type: 'admin',
        actor_id: 'admin-3',
        actor_label: 'reviewer@gogocash.co',
        action: 'notification_campaign.sent_back',
        entity_type: 'notification_campaign',
        entity_id: 'c1',
        summary: 'Sent a notification campaign back to its writer',
        metadata: {
          market: 'TH',
          note_length: 37,
          sent_back_at: '2026-10-30T09:00:00.000Z',
        },
      });
      expect(JSON.stringify(append.mock.calls)).not.toContain('0812345678');
    });

    it('writes no second entry for a repeated send back whose entry exists', async () => {
      const { controller, append, listEntityHistory } = sendBackController(
        { ...SENT_BACK, changed: false },
        [
          {
            actor_id: 'admin-3',
            metadata: {
              market: 'TH',
              note_length: 1,
              sent_back_at: '2026-10-30T09:00:00.000Z',
            },
          },
        ],
      );

      await controller.sendBack('c1', { note: 'n' }, 'TH', {
        user: { sub: 'admin-3' },
      } as never);

      expect(listEntityHistory).toHaveBeenCalledWith({
        entity_type: 'notification_campaign',
        entity_id: 'c1',
        actions: ['notification_campaign.sent_back'],
        limit: 1,
      });
      expect(append).not.toHaveBeenCalled();
    });

    /**
     * Review round 1, L3: the campaign write committed, then the entry
     * failed (a 500). The retry is a no-op in the service, and must still
     * leave the one entry the send back owes Platform activity.
     */
    it.each([
      ['no entry at all', []],
      [
        'only an earlier send back by the same admin',
        [
          {
            actor_id: 'admin-3',
            metadata: { sent_back_at: '2026-10-29T09:00:00.000Z' },
          },
        ],
      ],
      [
        'only another admin’s entry',
        [
          {
            actor_id: 'admin-9',
            metadata: { sent_back_at: '2026-10-30T09:00:00.000Z' },
          },
        ],
      ],
    ])(
      'writes the entry on a repeat when the history holds %s',
      async (_name, history) => {
        const { controller, append } = sendBackController(
          { ...SENT_BACK, changed: false },
          history,
        );

        await controller.sendBack('c1', { note: 'n' }, 'TH', {
          user: { sub: 'admin-3', email: 'reviewer@gogocash.co' },
        } as never);

        expect(append).toHaveBeenCalledTimes(1);
        expect(append).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'notification_campaign.sent_back',
            actor_id: 'admin-3',
            entity_id: 'c1',
            metadata: {
              market: 'TH',
              note_length: 1,
              sent_back_at: '2026-10-30T09:00:00.000Z',
            },
          }),
        );
      },
    );

    it('reads no history for a first send back', async () => {
      const { controller, listEntityHistory } = sendBackController();
      await controller.sendBack('c1', { note: 'n' }, 'TH', {
        user: { sub: 'admin-3' },
      } as never);
      expect(listEntityHistory).not.toHaveBeenCalled();
    });
  });

  it('wraps a campaign in the single-campaign envelope', async () => {
    await expect(controllerWith({}).cancel('c1')).resolves.toEqual({
      campaign: { id: 'c1' },
    });
  });
});

/**
 * The approve body runs through the same global pipe as production
 * (whitelist + forbidNonWhitelisted), so the version pin is validated and
 * nothing else rides along.
 */
describe('ApproveNotificationCampaignDto through the global pipe', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata = {
    type: 'body' as const,
    metatype: ApproveNotificationCampaignDto,
    data: '',
  };

  it('keeps an ISO-8601 version pin', async () => {
    const dto = (await pipe.transform(
      { expected_updated_at: '2026-09-27T02:00:00.000Z' },
      metadata,
    )) as ApproveNotificationCampaignDto;
    expect(dto.expected_updated_at).toBe('2026-09-27T02:00:00.000Z');
  });

  it('accepts an empty body, the pre-pin admin build', async () => {
    const dto = (await pipe.transform(
      {},
      metadata,
    )) as ApproveNotificationCampaignDto;
    expect(dto.expected_updated_at).toBeUndefined();
  });

  it.each([
    ['not a timestamp', { expected_updated_at: 'yesterday' }],
    ['not a string', { expected_updated_at: 1_790_000_000_000 }],
    ['an unknown field', { approved_by: 'admin-9' }],
  ])('400s %s', async (_name, body) => {
    await expect(pipe.transform(body, metadata)).rejects.toMatchObject({
      status: 400,
    });
  });
});

/**
 * The send body runs through the production pipe (#5265): the confirmed
 * count is required, the version pin is optional and ISO-8601, as on
 * approve, and no other key rides along.
 */
describe('SendNotificationCampaignDto through the global pipe', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata = {
    type: 'body' as const,
    metatype: SendNotificationCampaignDto,
    data: '',
  };

  it('keeps the count and an ISO-8601 version pin', async () => {
    const dto = (await pipe.transform(
      {
        expected_recipient_count: 1420,
        expected_updated_at: '2026-09-27T02:00:00.000Z',
      },
      metadata,
    )) as SendNotificationCampaignDto;
    expect({ ...dto }).toEqual({
      expected_recipient_count: 1420,
      expected_updated_at: '2026-09-27T02:00:00.000Z',
    });
  });

  it('accepts the count alone, the body an older admin build sends', async () => {
    const dto = (await pipe.transform(
      { expected_recipient_count: 1420 },
      metadata,
    )) as SendNotificationCampaignDto;
    expect({ ...dto }).toEqual({ expected_recipient_count: 1420 });
  });

  it.each([
    [
      'a version that is not a timestamp',
      { expected_recipient_count: 1420, expected_updated_at: 'yesterday' },
    ],
    [
      'a version that is not a string',
      {
        expected_recipient_count: 1420,
        expected_updated_at: 1_790_000_000_000,
      },
    ],
    [
      'an unknown field',
      { expected_recipient_count: 1420, sent_by: 'admin-9' },
    ],
    ['no count', { expected_updated_at: '2026-09-27T02:00:00.000Z' }],
  ])('400s %s', async (_name, body) => {
    await expect(pipe.transform(body, metadata)).rejects.toMatchObject({
      status: 400,
    });
  });
});

/**
 * The Send back body runs through the production pipe: the note is trimmed
 * and required in the contract's words, at most 200 characters, the version
 * pin is ISO-8601, and no other key rides along (#4232).
 */
describe('SendBackNotificationCampaignDto through the global pipe', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata = {
    type: 'body' as const,
    metatype: SendBackNotificationCampaignDto,
    data: '',
  };
  const messageOf = async (body: unknown) => {
    try {
      await pipe.transform(body, metadata);
    } catch (error) {
      return (error as { getResponse(): { message: unknown } }).getResponse()
        .message;
    }
    throw new Error('expected a 400');
  };

  it('trims the note and keeps the version pin', async () => {
    const dto = (await pipe.transform(
      {
        note: '  Fix the shop list  ',
        expected_updated_at: '2026-10-30T09:00:00.000Z',
      },
      metadata,
    )) as SendBackNotificationCampaignDto;
    expect({ ...dto }).toEqual({
      note: 'Fix the shop list',
      expected_updated_at: '2026-10-30T09:00:00.000Z',
    });
  });

  it('keeps a note of exactly 200 characters after the trim', async () => {
    const dto = (await pipe.transform(
      { note: ` ${'a'.repeat(200)} ` },
      metadata,
    )) as SendBackNotificationCampaignDto;
    expect(dto.note).toHaveLength(200);
  });

  it.each([
    ['missing', {}],
    ['empty', { note: '' }],
    ['blank', { note: '   ' }],
    ['not a string', { note: 42 }],
  ])('400s a %s note with the contract words alone', async (_name, body) => {
    await expect(messageOf(body)).resolves.toEqual([
      'Say why the campaign is sent back.',
    ]);
  });

  it('400s a note of 201 characters with the pipe words', async () => {
    await expect(messageOf({ note: 'a'.repeat(201) })).resolves.toEqual([
      'note must be shorter than or equal to 200 characters',
    ]);
  });

  it.each([
    [
      'a version that is not a timestamp',
      { note: 'n', expected_updated_at: 'yesterday' },
    ],
    ['an unknown field', { note: 'n', status: 'draft' }],
  ])('400s %s', async (_name, body) => {
    await expect(pipe.transform(body, metadata)).rejects.toMatchObject({
      status: 400,
    });
  });
});
