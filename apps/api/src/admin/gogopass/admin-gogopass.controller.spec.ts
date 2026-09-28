import 'reflect-metadata';
import { ForbiddenException, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Types } from 'mongoose';

import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from '../permissions.decorator';
import { ROLES_KEY } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import {
  ADMIN_GOGOPASS_HQ_ONLY,
  AdminGoGoPassController,
} from './admin-gogopass.controller';

const GUARDS = '__guards__';
const proto = AdminGoGoPassController.prototype as unknown as Record<
  string,
  object
>;
const HANDLERS = Object.getOwnPropertyNames(
  AdminGoGoPassController.prototype,
).filter(
  (name) =>
    name !== 'constructor' &&
    Reflect.getMetadata(PATH_METADATA, proto[name]) !== undefined,
);

const userId = new Types.ObjectId().toHexString();
const request = { user: { sub: 'admin-1', username: 'ops', role: 'viewer' } };

function page<T>(data: T[], total = data.length) {
  return { data, page: 1, limit: 20, total, totalPages: total ? 1 : 0 };
}

function build(access: AdminGeoAccess = HQ_ACCESS) {
  const service = {
    getSummary: jest.fn().mockResolvedValue({ generatedAt: 'x' }),
    listInboxFailures: jest.fn().mockResolvedValue(page([])),
    listLedger: jest
      .fn()
      .mockResolvedValue(page([{ userId }, { userId: null }])),
    listMembers: jest.fn().mockResolvedValue(page([{ userId }], 41)),
    listRedemptions: jest.fn().mockResolvedValue(page([{ userId }])),
    listStaleVerification: jest.fn().mockResolvedValue(page([{ userId }])),
  };
  const activity = { appendRead: jest.fn().mockResolvedValue(undefined) };
  const scope = { resolveFromRequest: jest.fn().mockResolvedValue(access) };
  const controller = new AdminGoGoPassController(
    service as never,
    activity as never,
    scope as never,
  );
  return { activity, controller, scope, service };
}

describe('AdminGoGoPassController RBAC and shape', () => {
  it('guards the whole controller with admin auth and roles', () => {
    expect(Reflect.getMetadata(GUARDS, AdminGoGoPassController)).toEqual([
      AuthAdminGuard,
      RolesGuard,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, AdminGoGoPassController)).toEqual([
      'viewer',
    ]);
    expect(
      Reflect.getMetadata(PERMISSIONS_KEY, AdminGoGoPassController),
    ).toEqual(['users:view']);
    expect(Reflect.getMetadata(PATH_METADATA, AdminGoGoPassController)).toBe(
      'admin/gogopass',
    );
  });

  it('exposes exactly the six read routes, all GET, none overriding the class roles', () => {
    expect(
      HANDLERS.map((name) =>
        Reflect.getMetadata(PATH_METADATA, proto[name]),
      ).sort(),
    ).toEqual([
      'inbox-failures',
      'ledger',
      'members',
      'redemptions',
      'stale-verification',
      'summary',
    ]);
    for (const name of HANDLERS) {
      expect(Reflect.getMetadata(METHOD_METADATA, proto[name])).toBe(
        RequestMethod.GET,
      );
      expect(Reflect.getMetadata(ROLES_KEY, proto[name])).toBeUndefined();
    }
  });
});

describe('AdminGoGoPassController HQ scope', () => {
  it.each([
    ['getSummary', {}],
    ['listMembers', {}],
    ['listStaleVerification', {}],
    ['listLedger', {}],
    ['listInboxFailures', {}],
    ['listRedemptions', {}],
  ] as const)(
    '%s refuses a country-scoped admin before reading anything',
    async (handler, query) => {
      const { activity, controller, service } = build({
        scope: { kind: 'country', countryCodes: ['TH'] },
        countrySet: ['TH'],
      });

      const call =
        handler === 'getSummary'
          ? controller.getSummary(request as never)
          : (
              controller[handler] as (
                q: unknown,
                r: unknown,
              ) => Promise<unknown>
            )(query, request);

      await expect(call).rejects.toBeInstanceOf(ForbiddenException);
      await expect(call).rejects.toThrow(ADMIN_GOGOPASS_HQ_ONLY);
      for (const fn of Object.values(service))
        expect(fn).not.toHaveBeenCalled();
      expect(activity.appendRead).not.toHaveBeenCalled();
    },
  );
});

describe('AdminGoGoPassController read audit', () => {
  it('records a members read with counts, query kind and subject ids only', async () => {
    const { activity, controller, service } = build();

    const result = await controller.listMembers(
      { search: 'somchai@example.com', page: 1, limit: 20 },
      request as never,
    );

    expect(service.listMembers).toHaveBeenCalledWith({
      search: 'somchai@example.com',
      page: 1,
      limit: 20,
    });
    expect(result.total).toBe(41);
    expect(activity.appendRead).toHaveBeenCalledTimes(1);
    const entry = activity.appendRead.mock.calls[0][0];
    expect(entry).toMatchObject({
      actor_id: 'admin-1',
      actor_label: 'ops',
      action: 'gogopass.members_viewed',
      entity_type: 'gogopass_membership',
      metadata: {
        result_count: 41,
        query_kind: 'email',
        query_len: 'somchai@example.com'.length,
        subject_ids: [userId],
      },
    });
    expect(JSON.stringify(entry)).not.toContain('somchai@example.com');
  });

  it.each([
    [
      'listStaleVerification',
      'gogopass.stale_verification_viewed',
      'gogopass_membership',
    ],
    ['listLedger', 'gogopass.ledger_viewed', 'gogopass_billing_event'],
    [
      'listInboxFailures',
      'gogopass.inbox_failures_viewed',
      'revenuecat_webhook_event',
    ],
    [
      'listRedemptions',
      'gogopass.redemptions_viewed',
      'gogopass_benefit_redemption',
    ],
  ] as const)('%s records %s', async (handler, action, entityType) => {
    const { activity, controller } = build();

    await (controller[handler] as (q: unknown, r: unknown) => Promise<unknown>)(
      {},
      request,
    );

    expect(activity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({ action, entity_type: entityType }),
    );
  });

  it('skips unlinked ledger rows when naming subjects', async () => {
    const { activity, controller } = build();

    await controller.listLedger({}, request as never);

    expect(activity.appendRead.mock.calls[0][0].metadata.subject_ids).toEqual([
      userId,
    ]);
  });

  it('fails the read when the audit record cannot be written', async () => {
    const { activity, controller } = build();
    activity.appendRead.mockRejectedValue(new Error('audit down'));

    await expect(
      controller.listRedemptions({}, request as never),
    ).rejects.toThrow('audit down');
  });

  it('does not audit the counts-only summary', async () => {
    const { activity, controller, service } = build();

    await controller.getSummary(request as never);

    expect(service.getSummary).toHaveBeenCalledTimes(1);
    expect(activity.appendRead).not.toHaveBeenCalled();
  });
});
