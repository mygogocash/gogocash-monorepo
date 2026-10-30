import 'reflect-metadata';
import { PATH_METADATA } from '@nestjs/common/constants';

import { ADMIN_V2_MEMBER_LOOKUP_PATH } from '@gogocash/contracts';

import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { isAdminReadAction } from '../activity/admin-activity-read';
import { ADMIN_MCP_READ_KEY } from '../admin-mcp-write';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { MONEY_APPROVAL_KEY } from '../money-approval';
import { PERMISSIONS_KEY } from '../permissions.decorator';
import { ROLES_KEY } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { MemberLookupController } from './member-lookup.controller';

const SOMCHAI_ID = '665f0c0ffee00000000000a1';
const TWIN_A_ID = '665f0c0ffee00000000000a4';
const TWIN_B_ID = '665f0c0ffee00000000000a5';
const SOMCHAI = {
  userId: SOMCHAI_ID,
  name: { displayName: 'somchai.k', source: 'username' as const },
  status: 'active' as const,
  walletFrozen: false,
  walletFrozenAt: null,
  matchedBy: 'email' as const,
};

function setup(opts: { auditFails?: boolean } = {}) {
  const req = {
    user: {
      sub: 'admin-1',
      email: 'ops@gogocash.co',
      username: 'Support One',
      role: 'support',
    },
  };
  const countryAccess = {
    scope: { kind: 'country', countryCodes: ['TH'] },
    countrySet: ['TH'],
  };
  // Answers by the request it is given, like the real service: this request
  // is a Thai admin's; anything else has no admin on it and reads as HQ.
  const adminScope = {
    resolveFromRequest: jest.fn(async (request: unknown) =>
      request === req ? countryAccess : HQ_ACCESS,
    ),
  };
  const memberLookup = {
    lookup: jest.fn().mockResolvedValue({
      response: { member: SOMCHAI, ambiguous: false },
      matchedIds: [SOMCHAI_ID],
    }),
  };
  const activity = {
    appendRead: opts.auditFails
      ? jest.fn().mockRejectedValue(new Error('audit down'))
      : jest.fn().mockResolvedValue(undefined),
  };
  const controller = new MemberLookupController(
    memberLookup as never,
    activity as never,
    adminScope as never,
  );
  return { controller, memberLookup, activity, adminScope, req, countryAccess };
}

describe('MemberLookupController (#4363, BE-05)', () => {
  it('looks up inside the scope resolved from this request', async () => {
    const { controller, memberLookup, adminScope, req, countryAccess } =
      setup();
    await controller.lookup({ q: 'somchai@example.com' }, req as never);
    expect(adminScope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
    expect(memberLookup.lookup).toHaveBeenCalledWith(
      'somchai@example.com',
      countryAccess,
    );
    expect(memberLookup.lookup.mock.calls[0][1]).toBe(countryAccess);
  });

  it('answers the contract shape only: the matched account ids stay on the server', async () => {
    const { controller, req } = setup();
    const body = await controller.lookup(
      { q: 'somchai@example.com' },
      req as never,
    );
    expect(body).toEqual({ member: SOMCHAI, ambiguous: false });
    expect(Object.keys(body).sort()).toEqual(['ambiguous', 'member']);
  });

  it('writes one member.lookup_viewed read row: kind, length, count and member, never the search', async () => {
    const { controller, activity, req } = setup();
    await controller.lookup({ q: 'somchai@example.com' }, req as never);
    expect(activity.appendRead).toHaveBeenCalledTimes(1);
    expect(activity.appendRead).toHaveBeenCalledWith({
      actor_id: 'admin-1',
      actor_label: 'Support One',
      action: 'member.lookup_viewed',
      entity_type: 'user',
      entity_id: SOMCHAI_ID,
      summary: 'Looked up a member by email, phone or member ID',
      metadata: {
        result_count: 1,
        query_kind: 'email',
        query_len: 19,
        subject_ids: [SOMCHAI_ID],
      },
    });
    expect(JSON.stringify(activity.appendRead.mock.calls)).not.toContain(
      'somchai',
    );
    // The real sink refuses an unregistered read action.
    expect(isAdminReadAction('member.lookup_viewed')).toBe(true);
  });

  it('logs a phone lookup as a phone, never the number', async () => {
    const { controller, memberLookup, activity, req } = setup();
    memberLookup.lookup.mockResolvedValueOnce({
      response: {
        member: { ...SOMCHAI, matchedBy: 'phone' },
        ambiguous: false,
      },
      matchedIds: [SOMCHAI_ID],
    });
    await controller.lookup({ q: '+66 89-876-5432' }, req as never);
    expect(activity.appendRead.mock.calls[0][0].metadata).toEqual({
      result_count: 1,
      query_kind: 'phone',
      query_len: 15,
      subject_ids: [SOMCHAI_ID],
    });
    const logged = JSON.stringify(activity.appendRead.mock.calls);
    expect(logged).not.toContain('898765432');
    expect(logged).not.toContain('89-876');
  });

  it('logs an ambiguous lookup with both accounts and no member', async () => {
    const { controller, memberLookup, activity, req } = setup();
    memberLookup.lookup.mockResolvedValueOnce({
      response: { member: null, ambiguous: true },
      matchedIds: [TWIN_A_ID, TWIN_B_ID],
    });
    const body = await controller.lookup(
      { q: 'Twin@Example.com' },
      req as never,
    );
    expect(body).toEqual({ member: null, ambiguous: true });
    expect(activity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_id: undefined,
        metadata: {
          result_count: 2,
          query_kind: 'email',
          query_len: 16,
          subject_ids: [TWIN_A_ID, TWIN_B_ID],
        },
      }),
    );
  });

  it('logs a lookup that found nobody', async () => {
    const { controller, memberLookup, activity, req } = setup();
    memberLookup.lookup.mockResolvedValueOnce({
      response: { member: null, ambiguous: false },
      matchedIds: [],
    });
    await controller.lookup({ q: '665f0c0ffee00000000000ff' }, req as never);
    expect(activity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_id: undefined,
        metadata: {
          result_count: 0,
          query_kind: 'objectid',
          query_len: 24,
          subject_ids: [],
        },
      }),
    );
  });

  it('fails the lookup when the access log cannot be written', async () => {
    const { controller, req } = setup({ auditFails: true });
    await expect(
      controller.lookup({ q: 'somchai@example.com' }, req as never),
    ).rejects.toThrow('audit down');
  });

  it('is guarded, viewer floor with no permission list, 30 a minute per admin, not MCP-readable, at the contract path', () => {
    const handler = MemberLookupController.prototype.lookup;
    expect(Reflect.getMetadata('__guards__', MemberLookupController)).toEqual([
      AuthAdminGuard,
      RolesGuard,
      RateLimitGuard,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toBeUndefined();
    expect(
      Reflect.getMetadata(PERMISSIONS_KEY, MemberLookupController),
    ).toBeUndefined();
    expect(Reflect.getMetadata(MONEY_APPROVAL_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual({
      windowMs: 60_000,
      max: 30,
      authenticatedPrincipal: { maxPerClient: 120 },
    });
    expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBeUndefined();
    expect(
      Reflect.getMetadata(ADMIN_MCP_READ_KEY, MemberLookupController),
    ).toBeUndefined();
    expect(
      `/${Reflect.getMetadata(PATH_METADATA, MemberLookupController)}/${Reflect.getMetadata(PATH_METADATA, handler)}`,
    ).toBe(ADMIN_V2_MEMBER_LOOKUP_PATH);
  });
});
