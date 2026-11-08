import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import {
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common/enums/request-method.enum';

import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { UniversalSearchBodyDto } from './dto/universal-search-body.dto';
import { UniversalSearchQueryDto } from './dto/universal-search-query.dto';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { ADMIN_MCP_READ_KEY } from '../admin-mcp-write';
import { PERMISSIONS_KEY } from '../permissions.decorator';
import { ROLES_KEY } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { UniversalSearchController } from './universal-search.controller';

const memberId = '652a3ed1d92d82000b8b5035';

function result(withMember: boolean) {
  return {
    query: '763322654',
    searched_as: ['phone', 'partner_record', 'order_number'],
    chains: [
      {
        member: withMember
          ? {
              _id: memberId,
              email: 's***@example.com',
              mobile: '***5678',
            }
          : null,
        member_missing: false,
        matched_by: ['partner_record'],
        conversions: [{ conversion_id: '763322654' }],
        claims: [],
        taps: [],
        payouts: [],
      },
    ],
    truncated: false,
  };
}

function setup(opts: { auditFails?: boolean } = {}) {
  const universalSearch = {
    search: jest.fn().mockResolvedValue(result(true)),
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
  const controller = new UniversalSearchController(
    universalSearch as never,
    activity as never,
    adminScope as never,
  );
  const req = { user: { sub: 'admin-1', email: 'ops@gogocash.co' } };
  return {
    controller,
    universalSearch,
    activity,
    adminScope,
    req,
    countryAccess,
  };
}

describe('UniversalSearchController (#3132)', () => {
  it('searches inside the admin’s own country scope', async () => {
    const { controller, universalSearch, adminScope, req, countryAccess } =
      setup();

    await controller.search({ q: '763322654', limit: '5' }, req as never);

    expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
    expect(universalSearch.search).toHaveBeenCalledWith(
      '763322654',
      { limit: '5', includeCompensations: true },
      countryAccess,
    );
    expect(universalSearch.search.mock.calls[0][2]).not.toBe(HQ_ACCESS);
  });

  it.each([
    'viewer',
    'support',
    'approver',
    'superadmin',
    'super_admin',
    'admin',
    'editor',
    'accountant',
  ])(
    'lets the built-in role %s read compensations, as its Rewards history does',
    async (role) => {
      const { controller, universalSearch, req } = setup();

      await controller.search({ q: '763322654' }, {
        ...req,
        user: { ...req.user, role },
      } as never);

      expect(universalSearch.search).toHaveBeenCalledWith(
        '763322654',
        expect.objectContaining({ includeCompensations: true }),
        expect.anything(),
      );
    },
  );

  it.each(['ops_custom', 'custom-role-1'])(
    'keeps compensations from the custom role %s, which cannot open the Rewards history',
    async (role) => {
      const { controller, universalSearch, req } = setup();

      const body = await controller.search({ q: '763322654' }, {
        ...req,
        user: { ...req.user, role },
      } as never);

      expect(universalSearch.search).toHaveBeenCalledWith(
        '763322654',
        expect.objectContaining({ includeCompensations: false }),
        expect.anything(),
      );
      expect(body).toEqual(result(true));
    },
  );

  it('writes every search to the access log with the members it returned', async () => {
    const { controller, activity, req } = setup();

    const body = await controller.search({ q: '763322654' }, req as never);

    expect(body.chains).toHaveLength(1);
    expect(activity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_id: 'admin-1',
        action: 'universal_search.viewed',
        entity_type: 'universal_search',
        metadata: expect.objectContaining({
          query_kind: 'phone',
          query_len: 9,
          result_count: 1,
          subject_ids: [memberId],
        }),
      }),
    );
    // The query text itself is never stored, only its kind and length.
    expect(JSON.stringify(activity.appendRead.mock.calls)).not.toContain(
      '763322654',
    );
  });

  it('logs a search that returned no member too', async () => {
    const { controller, universalSearch, activity, req } = setup();
    universalSearch.search.mockResolvedValueOnce(result(false));

    await controller.search({ q: 'LZD-555' }, req as never);

    expect(activity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ subject_ids: [], result_count: 0 }),
      }),
    );
  });

  it('fails the search when the access log cannot be written', async () => {
    const { controller, req } = setup({ auditFails: true });

    await expect(
      controller.search({ q: '763322654' }, req as never),
    ).rejects.toThrow('audit down');
  });

  it('is admin-only, viewer floor plus every screen’s read permission, and rate limited', () => {
    const handler = UniversalSearchController.prototype.search;
    expect(
      Reflect.getMetadata('__guards__', UniversalSearchController),
    ).toEqual([AuthAdminGuard, RolesGuard, RateLimitGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual([
      'conversion:view',
      'users:view',
      'withdraw:view',
      'brands:view',
    ]);
    // Per signed-in admin, so colleagues behind one address do not share it.
    // One budget with the POST (#5862 P-L4), so switching method buys none.
    expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual({
      key: 'admin-universal-search',
      windowMs: 60_000,
      max: 60,
      authenticatedPrincipal: { maxPerClient: 240 },
    });
    // Not on the admin MCP read allowlist: a member-data search stays in the
    // admin console.
    expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBeUndefined();
  });

  describe('query validation (global pipe)', () => {
    const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
    const validate = (value: unknown) =>
      pipe.transform(value, {
        type: 'query',
        metatype: UniversalSearchQueryDto,
      });

    it.each([
      ['a missing q', {}],
      ['an array q (?q=a&q=b)', { q: ['a', 'b'] }],
      ['an over-long q', { q: 'x'.repeat(121) }],
      ['an operator-shaped limit', { q: 'LZD-555', limit: '-1' }],
      ['an unknown key', { q: 'LZD-555', $where: '1' }],
    ])('refuses %s before it reaches the service', async (_label, value) => {
      await expect(validate(value)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('accepts a query and a numeric limit', async () => {
      await expect(validate({ q: 'LZD-555', limit: '5' })).resolves.toEqual(
        expect.objectContaining({ q: 'LZD-555', limit: '5' }),
      );
    });
  });

  /**
   * #5862 P-L4: the same search as a POST, the text in the body, so this
   * search's typed email or phone stays out of its request address (Railway
   * and Cloudflare keep addresses, not bodies). The GET stays for older admin
   * builds during the rollout, with the same guards, roles, budget and access
   * log.
   */
  describe('POST /admin/universal-search (#5862 P-L4)', () => {
    it('searches the body text inside the admin’s own country scope', async () => {
      const { controller, universalSearch, adminScope, req, countryAccess } =
        setup();

      await controller.searchByBody(
        { q: 'somchai@example.com', limit: 5 },
        req as never,
      );

      expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
      expect(universalSearch.search).toHaveBeenCalledWith(
        'somchai@example.com',
        { limit: 5, includeCompensations: true },
        countryAccess,
      );
      expect(universalSearch.search.mock.calls[0][2]).not.toBe(HQ_ACCESS);
    });

    it('keeps compensations from a custom role, as the GET does', async () => {
      const { controller, universalSearch, req } = setup();

      await controller.searchByBody({ q: '0812345678' }, {
        ...req,
        user: { ...req.user, role: 'ops_custom' },
      } as never);

      expect(universalSearch.search).toHaveBeenCalledWith(
        '0812345678',
        expect.objectContaining({ includeCompensations: false }),
        expect.anything(),
      );
    });

    it('writes the access-log row with the kind and length, never the search', async () => {
      const { controller, activity, req } = setup();

      const body = await controller.searchByBody(
        { q: '0812345678' },
        req as never,
      );

      expect(body).toEqual(result(true));
      expect(activity.appendRead).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'universal_search.viewed',
          entity_type: 'universal_search',
          metadata: expect.objectContaining({
            query_kind: 'phone',
            query_len: 10,
            result_count: 1,
            subject_ids: [memberId],
          }),
        }),
      );
      expect(JSON.stringify(activity.appendRead.mock.calls)).not.toContain(
        '0812345678',
      );
    });

    it('fails the search when the access log cannot be written', async () => {
      const { controller, req } = setup({ auditFails: true });

      await expect(
        controller.searchByBody({ q: '0812345678' }, req as never),
      ).rejects.toThrow('audit down');
    });

    it('is a POST on the same path answering 200, with the GET’s guards, roles, permissions and shared budget, not MCP readable', () => {
      const get = UniversalSearchController.prototype.search;
      const post = UniversalSearchController.prototype.searchByBody;
      expect(Reflect.getMetadata(METHOD_METADATA, get)).toBe(RequestMethod.GET);
      expect(Reflect.getMetadata(METHOD_METADATA, post)).toBe(
        RequestMethod.POST,
      );
      expect(Reflect.getMetadata(PATH_METADATA, post)).toBe(
        Reflect.getMetadata(PATH_METADATA, get),
      );
      // A read: 200, not the POST default 201.
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, post)).toBe(200);
      expect(Reflect.getMetadata(ROLES_KEY, post)).toEqual(['viewer']);
      expect(Reflect.getMetadata(PERMISSIONS_KEY, post)).toEqual(
        Reflect.getMetadata(PERMISSIONS_KEY, get),
      );
      expect(Reflect.getMetadata(RATE_LIMIT_KEY, post)).toEqual(
        Reflect.getMetadata(RATE_LIMIT_KEY, get),
      );
      expect(Reflect.getMetadata(RATE_LIMIT_KEY, post).key).toBe(
        'admin-universal-search',
      );
      expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, post)).toBeUndefined();
    });

    describe('body validation (global pipe)', () => {
      const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
      const validate = (value: unknown) =>
        pipe.transform(value, {
          type: 'body',
          metatype: UniversalSearchBodyDto,
        });

      it.each([
        ['a missing q', {}],
        ['an array q', { q: ['a', 'b'] }],
        ['a number q', { q: 812345678 }],
        ['an over-long q', { q: 'x'.repeat(121) }],
        ['a zero limit', { q: 'LZD-555', limit: 0 }],
        ['a fractional limit', { q: 'LZD-555', limit: 1.5 }],
        ['a string limit', { q: 'LZD-555', limit: '5' }],
        ['an unknown key', { q: 'LZD-555', $where: '1' }],
      ])('refuses %s before it reaches the service', async (_label, value) => {
        await expect(validate(value)).rejects.toBeInstanceOf(
          BadRequestException,
        );
      });

      it('accepts a query, with or without a whole-number limit', async () => {
        await expect(validate({ q: 'LZD-555', limit: 5 })).resolves.toEqual(
          expect.objectContaining({ q: 'LZD-555', limit: 5 }),
        );
        await expect(validate({ q: 'somchai@example.com' })).resolves.toEqual(
          expect.objectContaining({ q: 'somchai@example.com' }),
        );
      });
    });
  });
});
