import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';

import {
  ADMIN_V2_GOGOPASS_MEMBER_READ_ACTION,
  ADMIN_V2_GOGOPASS_MEMBERS_READ_ACTION,
} from '@gogocash/contracts';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { isAdminReadAction } from '../activity/admin-activity-read';
import { ADMIN_MCP_READ_KEY, ADMIN_MCP_WRITE_KEY } from '../admin-mcp-write';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from '../permissions.decorator';
import { ROLES_KEY } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import { AdminGoGoPassController } from './admin-gogopass.controller';
import { AdminGoGoPassService } from './admin-gogopass.service';
import { AdminGoGoPassMembersQueryDto } from './dto/admin-gogopass-members-query.dto';

/**
 * #4209 (BE-10): the controller's part of the three GoGoPass admin reads. The
 * list and the one-member read each write one personal-data read row; the
 * summary writes none. A failed log write fails the read.
 */

const U1 = '665f0c0ffee0000000000a01';
const U2 = '665f0c0ffee0000000000a02';

function setup(opts: { auditFails?: boolean } = {}) {
  const summary = {
    entitlementId: 'gogopass',
    pilotMembers: 4,
    pilotCap: 100,
    freeWithdrawalsUsed: 3,
    feesWaived: { amount: 47.9, currency: 'THB' },
    extraQuestPoints: 38,
    benefits: {
      questBoostPercent: 20,
      freeWithdrawalsPerMonth: 2,
      waiverCap: { amount: 20, currency: 'THB' },
    },
    renewalsRecorded: false,
  };
  const page = {
    data: [
      {
        userId: U2,
        memberName: { displayName: 'Nok_Thai', source: 'username' },
        joinedAt: '2026-03-01T00:00:00.000Z',
        store: 'play_store',
        status: 'cancelled',
        freeWithdrawalsUsed: 2,
      },
      {
        userId: U1,
        memberName: { displayName: 'somchai.k', source: 'username' },
        joinedAt: '2026-01-15T00:00:00.000Z',
        store: 'app_store',
        status: 'active',
        freeWithdrawalsUsed: 1,
      },
    ],
    meta: { total: 12, page: 2, limit: 2, totalPages: 6 },
  };
  const member = {
    ...page.data[1],
    renewsAt: null,
    renewalsRecorded: false,
    feesWaived: { amount: 15.5, currency: 'THB' },
    extraQuestPoints: 30,
  };
  const gogopass = {
    summary: jest.fn().mockResolvedValue(summary),
    members: jest.fn().mockResolvedValue(page),
    member: jest.fn().mockResolvedValue(member),
  };
  const activity = {
    appendRead: opts.auditFails
      ? jest.fn().mockRejectedValue(new Error('audit down'))
      : jest.fn().mockResolvedValue(undefined),
  };
  const countryAccess = {
    scope: { kind: 'country', countryCodes: ['TH'] },
    countrySet: ['TH'],
  };
  const adminScope = {
    resolveFromRequest: jest.fn().mockResolvedValue(countryAccess),
  };
  const controller = new AdminGoGoPassController(
    gogopass as never,
    activity as never,
    adminScope as never,
  );
  const req = { user: { sub: 'admin-1', email: 'ops@gogocash.co' } };
  return {
    controller,
    gogopass,
    activity,
    adminScope,
    req,
    countryAccess,
    summary,
    page,
    member,
  };
}

describe('AdminGoGoPassController (#4209)', () => {
  it('reads the summary inside the admin’s own country scope and logs nothing', async () => {
    const { controller, gogopass, activity, adminScope, req, countryAccess } =
      setup();

    const body = await controller.summary(req as never);

    expect(body.pilotMembers).toBe(4);
    expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
    expect(gogopass.summary).toHaveBeenCalledWith(countryAccess);
    expect(gogopass.summary.mock.calls[0][0]).not.toBe(HQ_ACCESS);
    // Counts only: not a personal-data read.
    expect(activity.appendRead).not.toHaveBeenCalled();
  });

  it('reads the list inside the scope and writes one gogopass.members_viewed row', async () => {
    const { controller, gogopass, activity, req, countryAccess, page } =
      setup();
    const query = {
      q: 'Somchai',
      status: 'active' as const,
      page: 2,
      limit: 2,
    };

    const body = await controller.members(query, req as never);

    expect(body).toBe(page);
    expect(gogopass.members).toHaveBeenCalledWith(query, countryAccess);
    expect(activity.appendRead).toHaveBeenCalledTimes(1);
    expect(activity.appendRead).toHaveBeenCalledWith({
      actor_id: 'admin-1',
      actor_label: expect.any(String),
      action: ADMIN_V2_GOGOPASS_MEMBERS_READ_ACTION,
      entity_type: 'user',
      entity_id: undefined,
      summary: expect.any(String),
      metadata: {
        result_count: 12,
        page: 2,
        limit: 2,
        query_kind: 'text',
        query_len: 7,
        subject_ids: [U2, U1],
      },
    });
    // The search text is never stored, only its kind and length.
    expect(JSON.stringify(activity.appendRead.mock.calls)).not.toMatch(
      /somchai/i,
    );
    // The real sink refuses an unregistered read action, so it must be listed.
    expect(isAdminReadAction(ADMIN_V2_GOGOPASS_MEMBERS_READ_ACTION)).toBe(true);
  });

  it('logs a list read with no search as an empty query', async () => {
    const { controller, activity, req } = setup();

    await controller.members({}, req as never);

    expect(activity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          query_kind: 'empty',
          query_len: 0,
        }),
      }),
    );
  });

  it('reads one member inside the scope and writes one gogopass.member_viewed row on the user', async () => {
    const { controller, gogopass, activity, req, countryAccess, member } =
      setup();

    const body = await controller.member(U1, req as never);

    expect(body).toBe(member);
    expect(gogopass.member).toHaveBeenCalledWith(U1, countryAccess);
    expect(activity.appendRead).toHaveBeenCalledTimes(1);
    expect(activity.appendRead).toHaveBeenCalledWith({
      actor_id: 'admin-1',
      actor_label: expect.any(String),
      action: ADMIN_V2_GOGOPASS_MEMBER_READ_ACTION,
      entity_type: 'user',
      entity_id: U1,
      summary: expect.any(String),
      metadata: {
        result_count: 1,
        query_kind: 'empty',
        query_len: 0,
        subject_ids: [U1],
      },
    });
    expect(isAdminReadAction(ADMIN_V2_GOGOPASS_MEMBER_READ_ACTION)).toBe(true);
  });

  it('logs nothing when the read itself fails', async () => {
    const { controller, gogopass, activity, req } = setup();
    gogopass.member.mockRejectedValueOnce(new Error('not found'));
    gogopass.members.mockRejectedValueOnce(new Error('db down'));

    await expect(controller.member(U1, req as never)).rejects.toThrow(
      'not found',
    );
    await expect(controller.members({}, req as never)).rejects.toThrow(
      'db down',
    );
    expect(activity.appendRead).not.toHaveBeenCalled();
  });

  it('fails the list and the member read when the access log cannot be written', async () => {
    const { controller, req } = setup({ auditFails: true });

    await expect(controller.members({}, req as never)).rejects.toThrow(
      'audit down',
    );
    await expect(controller.member(U1, req as never)).rejects.toThrow(
      'audit down',
    );
  });

  it.each(['summary', 'members', 'member'] as const)(
    '%s is a viewer read behind AuthAdminGuard and RolesGuard, not readable or writable through the admin MCP',
    (method) => {
      const handler = AdminGoGoPassController.prototype[method];
      expect(
        Reflect.getMetadata('__guards__', AdminGoGoPassController),
      ).toEqual([AuthAdminGuard, RolesGuard]);
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
      expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toBeUndefined();
      expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBeUndefined();
      expect(Reflect.getMetadata(ADMIN_MCP_WRITE_KEY, handler)).toBeUndefined();
    },
  );

  it('carries no MCP key on the class either, which the guard also reads', () => {
    expect(
      Reflect.getMetadata(ADMIN_MCP_READ_KEY, AdminGoGoPassController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(ADMIN_MCP_WRITE_KEY, AdminGoGoPassController),
    ).toBeUndefined();
  });

  it('requires the scope service: no dependency is @Optional, so a wiring mistake fails closed', () => {
    expect(
      Reflect.getMetadata('design:paramtypes', AdminGoGoPassController),
    ).toEqual([AdminGoGoPassService, expect.any(Function), AdminScopeService]);
    expect(
      Reflect.getMetadata('optional:paramtypes', AdminGoGoPassController),
    ).toBeUndefined();
  });

  describe('query validation (global pipe)', () => {
    const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
    const validate = (value: unknown) =>
      pipe.transform(value, {
        type: 'query',
        metatype: AdminGoGoPassMembersQueryDto,
      });

    it('trims q and turns page and limit into numbers', async () => {
      await expect(
        validate({ q: '  Nok ', status: 'cancelled', page: '2', limit: '100' }),
      ).resolves.toEqual(
        expect.objectContaining({
          q: 'Nok',
          status: 'cancelled',
          page: 2,
          limit: 100,
        }),
      );
    });

    it.each([
      ['an unknown key', { $where: '1' }],
      ['a page of 0', { page: '0' }],
      ['a page past 1000', { page: '1001' }],
      ['a limit of 0', { limit: '0' }],
      ['a limit over 100', { limit: '101' }],
      ['a status outside the list', { status: 'paused' }],
      ['a repeated q', { q: ['a', 'b'] }],
    ])('refuses %s before it reaches the service', async (_label, value) => {
      await expect(validate(value)).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
