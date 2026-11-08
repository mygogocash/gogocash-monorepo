import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ADMIN_V2_DASHBOARD_NUMBERS_RANGE_MESSAGE } from '@gogocash/contracts';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { DashboardController } from './dashboard.controller';
import {
  DashboardInsightsQueryDto,
  DashboardNumbersQueryDto,
} from './dto/dashboard-query.dto';

describe('DashboardController contract', () => {
  it('keeps the canonical dashboard namespace protected by AuthAdminGuard', () => {
    expect(Reflect.getMetadata(PATH_METADATA, DashboardController)).toBe(
      'admin/dashboard',
    );
    expect(Reflect.getMetadata(GUARDS_METADATA, DashboardController)).toContain(
      AuthAdminGuard,
    );
  });

  it('passes the selected range to the insights service', async () => {
    const dashboardService = {
      getInsights: jest.fn().mockResolvedValue({ range: '30d' }),
    };
    const controller = new DashboardController(dashboardService as never);

    await expect(controller.getInsights({ range: '30d' })).resolves.toEqual({
      range: '30d',
    });
    expect(dashboardService.getInsights).toHaveBeenCalledWith(
      '30d',
      HQ_ACCESS,
      undefined,
      { share: false },
    );
  });

  // #4366 review round 2 (L1): GoGoCash's share costs a read that prices
  // every counted order, so only a request that asks for it pays for it.
  it.each([
    [{ range: '30d', include: 'share' }, true],
    [{ range: '30d' }, false],
  ])(
    'asks the insights service for the share only when the query is include=share (%p)',
    async (query, share) => {
      const dashboardService = {
        getInsights: jest.fn().mockResolvedValue({ range: '30d' }),
      };
      const controller = new DashboardController(dashboardService as never);

      await controller.getInsights(query as never);

      expect(dashboardService.getInsights).toHaveBeenCalledWith(
        '30d',
        HQ_ACCESS,
        undefined,
        { share },
      );
    },
  );

  it('passes the requested market with the signed-in admin access to the insights service', async () => {
    const access = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    const dashboardService = {
      getInsights: jest.fn().mockResolvedValue({ range: '7d' }),
    };
    const adminScope = {
      resolveFromRequest: jest.fn().mockResolvedValue(access),
    };
    const controller = new DashboardController(
      dashboardService as never,
      adminScope as never,
    );
    const req = { user: { sub: 'admin-1' } };

    await controller.getInsights({ range: '7d', market: 'TH' }, req as never);

    expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
    expect(dashboardService.getInsights).toHaveBeenCalledWith(
      '7d',
      access,
      'TH',
      { share: false },
    );
  });
});

describe('DashboardInsightsQueryDto', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const validate = (query: Record<string, unknown>) =>
    pipe.transform(query, {
      type: 'query',
      metatype: DashboardInsightsQueryDto,
    });

  it.each(['VN', 'th', ''])('accepts market=%p', async (market) => {
    await expect(validate({ range: '30d', market })).resolves.toMatchObject({
      market,
    });
  });

  it('accepts a query with no market', async () => {
    await expect(validate({ range: '30d' })).resolves.toEqual(
      expect.not.objectContaining({ market: expect.anything() }),
    );
  });

  it.each(['VNM', 'Vietnam', 'T', 'T1', ' TH', 'all'])(
    'refuses market=%p, which is not an ISO-2 code',
    async (market) => {
      await expect(validate({ market })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    },
  );

  it('accepts include=share and a query without include', async () => {
    await expect(
      validate({ range: '30d', include: 'share' }),
    ).resolves.toMatchObject({ include: 'share' });
    await expect(validate({ range: '30d' })).resolves.toEqual(
      expect.not.objectContaining({ include: expect.anything() }),
    );
  });

  it.each([
    ['Share'],
    ['SHARE'],
    ['shares'],
    [' share'],
    [''],
    ['all'],
    [['share', 'share']],
    [{ $ne: null }],
  ])('refuses include=%p with the contract words', async (include) => {
    const refused = await validate({ include }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(BadRequestException);
    expect((refused as BadRequestException).getResponse()).toMatchObject({
      message: expect.arrayContaining(['include must be share']),
    });
  });

  it('refuses a market sent as an operator object', async () => {
    await expect(
      validate({ market: { $ne: null } as unknown as string }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

/**
 * #5708 S18 slice 1: the dashboard numbers read fails closed. Without the
 * country-scope service it would read every country, and without the
 * access-log service it would read unlogged, so it refuses instead of
 * falling back to head office. A session with no admin identity is refused
 * first. The full route (guards, pipe, scope, log) is pinned in
 * `dashboard-numbers.http.spec.ts`.
 */
describe('DashboardController.getNumbers fails closed (#5708)', () => {
  const signedIn = { user: { sub: 'admin-1', username: 'Support One' } };
  const access = {
    scope: { kind: 'country', countryCodes: ['TH'] },
    countrySet: ['TH'],
  };

  function make(options: { scope?: boolean; activity?: boolean } = {}) {
    const getInsights = jest.fn().mockResolvedValue({});
    const resolveFromRequest = jest.fn().mockResolvedValue(access);
    const appendRead = jest.fn().mockResolvedValue(undefined);
    const controller = new DashboardController(
      { getInsights } as never,
      options.scope === false ? undefined : ({ resolveFromRequest } as never),
      options.activity === false ? undefined : ({ appendRead } as never),
    );
    return { controller, getInsights, resolveFromRequest, appendRead };
  }

  it('refuses without the country-scope service, before anything is read or logged', async () => {
    const { controller, getInsights, appendRead } = make({ scope: false });

    await expect(
      controller.getNumbers({}, signedIn as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(getInsights).not.toHaveBeenCalled();
    expect(appendRead).not.toHaveBeenCalled();
  });

  it('refuses without the access-log service, before anything is read', async () => {
    const { controller, getInsights, resolveFromRequest } = make({
      activity: false,
    });

    await expect(
      controller.getNumbers({}, signedIn as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(resolveFromRequest).not.toHaveBeenCalled();
    expect(getInsights).not.toHaveBeenCalled();
  });

  it('refuses a session with no admin identity, before the scope is resolved', async () => {
    const { controller, getInsights, resolveFromRequest } = make();

    await expect(
      controller.getNumbers({}, { user: {} } as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(resolveFromRequest).not.toHaveBeenCalled();
    expect(getInsights).not.toHaveBeenCalled();
  });
});

describe('DashboardNumbersQueryDto (#5708)', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const validate = (query: Record<string, unknown>) =>
    pipe.transform(query, {
      type: 'query',
      metatype: DashboardNumbersQueryDto,
    });

  it.each(['7d', '30d', '90d', 'all'])('accepts range=%p', async (range) => {
    await expect(validate({ range })).resolves.toMatchObject({ range });
  });

  it('accepts a query with no range and no market', async () => {
    const query = (await validate({})) as Record<string, unknown>;
    expect(query.range).toBeUndefined();
    expect(query.market).toBeUndefined();
  });

  it.each([
    ['custom:2026-07-01:2026-07-02'],
    ['7D'],
    [''],
    ['30'],
    [['7d', '30d']],
    [{ $ne: null }],
  ])('refuses range=%p with the contract words', async (range) => {
    const refused = await validate({ range }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(BadRequestException);
    expect((refused as BadRequestException).getResponse()).toMatchObject({
      message: expect.arrayContaining([
        ADMIN_V2_DASHBOARD_NUMBERS_RANGE_MESSAGE,
      ]),
    });
  });

  it.each(['VNM', 'Vietnam', 'T1', ' TH'])(
    'refuses market=%p, which is not an ISO-2 code',
    async (market) => {
      await expect(validate({ market })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    },
  );
});
