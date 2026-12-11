import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import {
  ADMIN_V2_MEMBER_MESSAGES_READ_ACTION,
  ADMIN_V2_SIGN_INS_IP_MESSAGE,
  ADMIN_V2_SIGN_INS_READ_ACTION,
} from '@gogocash/contracts';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { isAdminReadAction } from '../activity/admin-activity-read';
import { ADMIN_MCP_READ_KEY } from '../admin-mcp-write';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from '../permissions.decorator';
import { ROLES_KEY } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { MemberActivityQueryDto } from './dto/member-activity-query.dto';
import { MemberBillingQueryDto } from './dto/member-billing-query.dto';
import { MemberMessagesQueryDto } from './dto/member-messages-query.dto';
import { MemberSignInsQueryDto } from './dto/member-sign-ins-query.dto';
import { MemberActivityController } from './member-activity.controller';

const memberId = '665f0c0ffee0000000000001';

function setup(opts: { auditFails?: boolean } = {}) {
  const page = {
    data: [
      {
        id: `withdraw:000000000000000000000a01:paid`,
        type: 'withdrawal_paid',
        title: 'Withdrawal paid',
        amount: 250,
        currency: 'THB',
        status: 'paid',
        related_type: 'withdraw',
        related_id: '000000000000000000000a01',
        detail: null,
        occurred_at: '2026-10-01T09:30:00.000Z',
      },
    ],
    meta: { total: 42, page: 1, limit: 20, totalPages: 3 },
  };
  const billingPage = {
    data: [],
    meta: { total: 7, page: 1, limit: 50, totalPages: 1 },
    trial: { status: 'used', first_event_at: '2026-09-01T00:00:00.000Z' },
    recording: true,
  };
  const signInsPage = {
    data: [
      {
        at: '2026-10-28T02:15:00.000Z',
        action: 'sign_in',
        authMethod: 'line',
        ip: '203.0.113.24',
        ipTrusted: true,
        platform: 'ios',
        appVersion: '1.0.12',
      },
    ],
    meta: { total: 3, page: 1, limit: 20, totalPages: 1 },
  };
  const messagesPage = {
    data: [
      {
        id: '665f0c0ffee00000000000b1',
        event: 'withdrawal.paid',
        eventLabel: 'Withdrawal paid',
        channel: 'email',
        status: 'sent',
        errorKind: null,
        outcome: 'delivered',
        at: '2026-11-01T03:00:00.000Z',
        sentAt: '2026-11-01T03:00:05.000Z',
        providerIdShort: '4ef9a417',
      },
    ],
    meta: { total: 9, page: 2, limit: 5, totalPages: 2 },
  };
  const memberActivity = {
    list: jest.fn().mockResolvedValue(page),
    billing: jest.fn().mockResolvedValue(billingPage),
    signIns: jest.fn().mockResolvedValue(signInsPage),
    messages: jest.fn().mockResolvedValue(messagesPage),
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
  const controller = new MemberActivityController(
    memberActivity as never,
    activity as never,
    adminScope as never,
  );
  const req = { user: { sub: 'admin-1', email: 'ops@gogocash.co' } };
  return {
    controller,
    memberActivity,
    activity,
    adminScope,
    req,
    countryAccess,
    billingPage,
    signInsPage,
    messagesPage,
  };
}

describe('MemberActivityController (#3477)', () => {
  it('reads the timeline inside the admin’s own country scope', async () => {
    const { controller, memberActivity, adminScope, req, countryAccess } =
      setup();

    const body = await controller.list(
      memberId,
      { type: ['withdrawal_paid'], limit: 20 },
      req as never,
    );

    expect(body.meta.total).toBe(42);
    expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
    expect(memberActivity.list).toHaveBeenCalledWith(
      memberId,
      { type: ['withdrawal_paid'], limit: 20 },
      countryAccess,
    );
    expect(memberActivity.list.mock.calls[0][2]).not.toBe(HQ_ACCESS);
  });

  it('writes one read row for this member to the admin access log', async () => {
    const { controller, activity, req } = setup();

    await controller.list(memberId, { search: 'Lazada' }, req as never);

    expect(activity.appendRead).toHaveBeenCalledTimes(1);
    expect(activity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_id: 'admin-1',
        action: 'member.activity_viewed',
        entity_type: 'user',
        entity_id: memberId,
        metadata: expect.objectContaining({
          result_count: 42,
          page: 1,
          limit: 20,
          query_kind: 'text',
          query_len: 6,
        }),
      }),
    );
    // The search text itself is never stored, only its kind and length.
    expect(JSON.stringify(activity.appendRead.mock.calls)).not.toContain(
      'Lazada',
    );
    // The real sink refuses an unregistered read action, so it must be listed.
    expect(isAdminReadAction('member.activity_viewed')).toBe(true);
  });

  it('fails the read when the access log cannot be written', async () => {
    const { controller, req } = setup({ auditFails: true });

    await expect(controller.list(memberId, {}, req as never)).rejects.toThrow(
      'audit down',
    );
  });

  it('is admin-only at the viewer floor, like the other member reads', () => {
    const handler = MemberActivityController.prototype.list;
    expect(Reflect.getMetadata('__guards__', MemberActivityController)).toEqual(
      [AuthAdminGuard, RolesGuard],
    );
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toBeUndefined();
    // Member money history stays in the admin console, not the MCP read list.
    expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBeUndefined();
  });

  describe('query validation (global pipe)', () => {
    const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
    const validate = (value: unknown) =>
      pipe.transform(value, {
        type: 'query',
        metatype: MemberActivityQueryDto,
      });

    it.each([
      ['a page size over 100', { limit: '101' }],
      ['a page size of 0', { limit: '0' }],
      ['an operator-shaped page', { page: '-1' }],
      // Each type reads page x limit rows, so the page is bounded too.
      ['a page past 1000', { page: '1001' }],
      ['an unknown type', { type: 'withdrawal_paid,bank_details' }],
      [
        'more types than the 24 defined activity types',
        { type: Array.from({ length: 25 }, () => 'gogopass_renewal') },
      ],
      ['a datetime instead of a day', { from: '2026-10-01T00:00:00Z' }],
      ['an over-long search', { search: 'x'.repeat(101) }],
      ['an array search', { search: ['a', 'b'] }],
      ['an unknown key', { $where: '1' }],
    ])('refuses %s before it reaches the service', async (_label, value) => {
      await expect(validate(value)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('accepts one or more types, a day range, a search and paging', async () => {
      await expect(
        validate({
          type: [
            'withdrawal_paid',
            'reward,invite_reward',
            'gogopass_initial,gogopass_refund',
          ],
          from: '2026-10-01',
          to: '2026-10-31',
          search: 'Lazada',
          page: '2',
          limit: '100',
        }),
      ).resolves.toEqual(
        expect.objectContaining({
          type: [
            'withdrawal_paid',
            'reward',
            'invite_reward',
            'gogopass_initial',
            'gogopass_refund',
          ],
          from: '2026-10-01',
          to: '2026-10-31',
          search: 'Lazada',
          page: 2,
          limit: 100,
        }),
      );
    });
  });
});

describe('MemberActivityController billing (#4069)', () => {
  it('reads the billing page inside the country scope of the admin', async () => {
    const {
      controller,
      memberActivity,
      adminScope,
      req,
      countryAccess,
      billingPage,
    } = setup();

    const body = await controller.billing(
      memberId,
      { page: 1, limit: 50 },
      req as never,
    );

    expect(body).toBe(billingPage);
    expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
    expect(memberActivity.billing).toHaveBeenCalledWith(
      memberId,
      { page: 1, limit: 50 },
      countryAccess,
    );
  });

  it('writes one member.billing_viewed read row for this member', async () => {
    const { controller, activity, req } = setup();

    await controller.billing(memberId, { page: 1, limit: 50 }, req as never);

    expect(activity.appendRead).toHaveBeenCalledTimes(1);
    expect(activity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_id: 'admin-1',
        action: 'member.billing_viewed',
        entity_type: 'user',
        entity_id: memberId,
        metadata: expect.objectContaining({
          result_count: 7,
          page: 1,
          limit: 50,
        }),
      }),
    );
    // The real sink refuses an unregistered read action, so it must be listed.
    expect(isAdminReadAction('member.billing_viewed')).toBe(true);
  });

  it('fails the billing read when the access log cannot be written', async () => {
    const { controller, req } = setup({ auditFails: true });

    await expect(
      controller.billing(memberId, {}, req as never),
    ).rejects.toThrow('audit down');
  });

  it('is admin-only at the viewer floor and not readable through the admin MCP', () => {
    const handler = MemberActivityController.prototype.billing;
    expect(Reflect.getMetadata('__guards__', MemberActivityController)).toEqual(
      [AuthAdminGuard, RolesGuard],
    );
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBeUndefined();
    // The guard also reads the class: an allowlist there opens this read.
    expect(
      Reflect.getMetadata(ADMIN_MCP_READ_KEY, MemberActivityController),
    ).toBeUndefined();
  });

  describe('query validation (global pipe)', () => {
    const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
    const validate = (value: unknown) =>
      pipe.transform(value, {
        type: 'query',
        metatype: MemberBillingQueryDto,
      });

    it.each([
      ['a page size over 100', { limit: '101' }],
      ['a page size of 0', { limit: '0' }],
      ['a page of 0', { page: '0' }],
      ['a page past 1000', { page: '1001' }],
      ['an unknown key', { type: 'renewal' }],
    ])('refuses %s before it reaches the service', async (_label, value) => {
      await expect(validate(value)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('accepts a page and a page size', async () => {
      await expect(validate({ page: '2', limit: '100' })).resolves.toEqual(
        expect.objectContaining({ page: 2, limit: 100 }),
      );
    });
  });
});

describe('MemberActivityController sign-ins (#3478)', () => {
  it('reads the sign-ins inside the country scope of the admin', async () => {
    const {
      controller,
      memberActivity,
      adminScope,
      req,
      countryAccess,
      signInsPage,
    } = setup();
    const query = {
      from: '2026-10-01',
      to: '2026-10-31',
      ip: '203.0.113.',
      page: 1,
      limit: 20,
    };

    const body = await controller.signIns(memberId, query, req as never);

    expect(body).toBe(signInsPage);
    expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
    expect(memberActivity.signIns).toHaveBeenCalledWith(
      memberId,
      query,
      countryAccess,
    );
  });

  it('writes one member.sign_ins_viewed read row with the page numbers, never the IP searched', async () => {
    const { controller, activity, req } = setup();

    await controller.signIns(
      memberId,
      { ip: '203.0.113.', page: 1, limit: 20 },
      req as never,
    );

    expect(activity.appendRead).toHaveBeenCalledTimes(1);
    expect(activity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_id: 'admin-1',
        action: ADMIN_V2_SIGN_INS_READ_ACTION,
        entity_type: 'user',
        entity_id: memberId,
        metadata: {
          result_count: 3,
          page: 1,
          limit: 20,
          query_kind: 'empty',
          query_len: 0,
          subject_ids: [],
        },
      }),
    );
    expect(JSON.stringify(activity.appendRead.mock.calls)).not.toContain(
      '203.0.113',
    );
    // The real sink refuses an unregistered read action, so it must be listed.
    expect(isAdminReadAction(ADMIN_V2_SIGN_INS_READ_ACTION)).toBe(true);
  });

  it('fails the sign-ins read when the access log cannot be written', async () => {
    const { controller, req } = setup({ auditFails: true });

    await expect(
      controller.signIns(memberId, {}, req as never),
    ).rejects.toThrow('audit down');
  });

  it('is admin-only at the viewer floor and not readable through the admin MCP', () => {
    const handler = MemberActivityController.prototype.signIns;
    expect(Reflect.getMetadata('__guards__', MemberActivityController)).toEqual(
      [AuthAdminGuard, RolesGuard],
    );
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBeUndefined();
    expect(
      Reflect.getMetadata(ADMIN_MCP_READ_KEY, MemberActivityController),
    ).toBeUndefined();
  });

  describe('query validation (global pipe)', () => {
    const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
    const validate = (value: unknown) =>
      pipe.transform(value, {
        type: 'query',
        metatype: MemberSignInsQueryDto,
      });
    const refusal = async (value: unknown) => {
      const error: unknown = await validate(value).then(
        () => undefined,
        (rejected: unknown) => rejected,
      );
      expect(error).toBeInstanceOf(BadRequestException);
      return (error as BadRequestException).getResponse();
    };

    it.each([
      ['a page size over 100', { limit: '101' }],
      ['a page size of 0', { limit: '0' }],
      ['a page of 0', { page: '0' }],
      ['a page past 1000', { page: '1001' }],
      ['a datetime instead of a day', { from: '2026-10-01T00:00:00Z' }],
      ['a day written another way', { to: '28-10-2026' }],
      ['an IP with a wildcard', { ip: '203.0.113.*' }],
      ['an empty IP', { ip: '' }],
      ['an IP over 45 characters', { ip: '1'.repeat(46) }],
      ['two IPs', { ip: ['203.0.113.1', '198.51.100.7'] }],
      ['an unknown key', { search: '203.0.113.1' }],
    ])('refuses %s before it reaches the service', async (_label, value) => {
      await refusal(value);
    });

    it("answers in the contract's words", async () => {
      await expect(refusal({ ip: 'not-an-ip' })).resolves.toMatchObject({
        message: [ADMIN_V2_SIGN_INS_IP_MESSAGE],
      });
      await expect(refusal({ limit: '101' })).resolves.toMatchObject({
        message: ['limit must not be greater than 100'],
      });
      await expect(refusal({ from: '2026-1-1' })).resolves.toMatchObject({
        message: [
          String.raw`from must match /^\d{4}-\d{2}-\d{2}$/ regular expression`,
        ],
      });
    });

    it('accepts a day range, an IP start in either case and paging', async () => {
      await expect(
        validate({
          from: '2026-10-01',
          to: '2026-10-31',
          ip: '2001:DB8:',
          page: '2',
          limit: '100',
        }),
      ).resolves.toEqual(
        expect.objectContaining({
          from: '2026-10-01',
          to: '2026-10-31',
          ip: '2001:DB8:',
          page: 2,
          limit: 100,
        }),
      );
    });
  });
});

/**
 * #5723 slice 2.4: the member's Messages tab. Super Admin only, as the member
 * emails on Campaigns (#4232 decision 2); the admin's country scope goes to
 * the service, and every answered read writes one access-log row.
 */
describe('MemberActivityController messages (#5723 slice 2.4)', () => {
  it('reads the messages inside the country scope of the admin', async () => {
    const {
      controller,
      memberActivity,
      adminScope,
      req,
      countryAccess,
      messagesPage,
    } = setup();
    const query = { channel: 'email' as const, page: 2, limit: 5 };

    const body = await controller.messages(memberId, query, req as never);

    expect(body).toBe(messagesPage);
    expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
    expect(memberActivity.messages).toHaveBeenCalledWith(
      memberId,
      query,
      countryAccess,
    );
    expect(memberActivity.messages.mock.calls[0][2]).not.toBe(HQ_ACCESS);
  });

  it('writes one member.messages_viewed read row naming the member, with the page numbers', async () => {
    const { controller, activity, req } = setup();

    await controller.messages(
      memberId,
      { channel: 'email', page: 2, limit: 5 },
      req as never,
    );

    expect(ADMIN_V2_MEMBER_MESSAGES_READ_ACTION).toBe('member.messages_viewed');
    expect(activity.appendRead).toHaveBeenCalledTimes(1);
    expect(activity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_id: 'admin-1',
        action: ADMIN_V2_MEMBER_MESSAGES_READ_ACTION,
        entity_type: 'user',
        entity_id: memberId,
        metadata: {
          result_count: 9,
          page: 2,
          limit: 5,
          query_kind: 'empty',
          query_len: 0,
          subject_ids: [],
        },
      }),
    );
    // The read row holds no row of the list, not even the provider id.
    expect(JSON.stringify(activity.appendRead.mock.calls)).not.toContain(
      '4ef9a417',
    );
    // The real sink refuses an unregistered read action, so it must be listed.
    expect(isAdminReadAction(ADMIN_V2_MEMBER_MESSAGES_READ_ACTION)).toBe(true);
  });

  it('writes no read row and returns nothing when the service refuses (out of scope)', async () => {
    const { controller, memberActivity, activity, req } = setup();
    memberActivity.messages.mockRejectedValueOnce(
      new Error('This record is outside your assigned markets.'),
    );

    await expect(
      controller.messages(memberId, {}, req as never),
    ).rejects.toThrow('This record is outside your assigned markets.');
    expect(activity.appendRead).not.toHaveBeenCalled();
  });

  it('fails the read when the access log cannot be written', async () => {
    const { controller, req } = setup({ auditFails: true });

    await expect(
      controller.messages(memberId, {}, req as never),
    ).rejects.toThrow('audit down');
  });

  it('is Super Admin only on the handler, with no permission, and not readable through the admin MCP', () => {
    const handler = MemberActivityController.prototype.messages;
    expect(Reflect.getMetadata('__guards__', MemberActivityController)).toEqual(
      [AuthAdminGuard, RolesGuard],
    );
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['superadmin']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBeUndefined();
  });

  describe('query validation (global pipe)', () => {
    const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
    const validate = (value: unknown) =>
      pipe.transform(value, {
        type: 'query',
        metatype: MemberMessagesQueryDto,
      });
    const refusal = async (value: unknown) => {
      const error: unknown = await validate(value).then(
        () => undefined,
        (rejected: unknown) => rejected,
      );
      expect(error).toBeInstanceOf(BadRequestException);
      return (error as BadRequestException).getResponse();
    };

    it.each([
      ['a page size over 100', { limit: '101' }],
      ['a page size of 0', { limit: '0' }],
      ['a page of 0', { page: '0' }],
      ['a page past 1000', { page: '1001' }],
      ['a channel the list does not hold', { channel: 'promo_push_cap' }],
      ['an empty channel', { channel: '' }],
      ['two channels', { channel: ['email', 'push'] }],
      ['an unknown key', { search: 'withdrawal' }],
    ])('refuses %s before it reaches the service', async (_label, value) => {
      await refusal(value);
    });

    it("answers in the pipe's words the contract quotes", async () => {
      await expect(refusal({ channel: 'sms' })).resolves.toMatchObject({
        message: [
          'channel must be one of the following values: email, push, line, in_app',
        ],
      });
      await expect(refusal({ limit: '101' })).resolves.toMatchObject({
        message: ['limit must not be greater than 100'],
      });
      await expect(
        refusal({ channel: ['email', 'push'] }),
      ).resolves.toMatchObject({
        message: [
          'channel must be one of the following values: email, push, line, in_app',
          'channel must be a string',
        ],
      });
    });

    it('accepts each channel and paging', async () => {
      for (const channel of ['email', 'push', 'line', 'in_app']) {
        await expect(
          validate({ channel, page: '2', limit: '100' }),
        ).resolves.toEqual(
          expect.objectContaining({ channel, page: 2, limit: 100 }),
        );
      }
      await expect(validate({})).resolves.toEqual({});
    });
  });
});
