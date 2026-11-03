import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { DashboardController } from './dashboard.controller';
import { DashboardInsightsQueryDto } from './dto/dashboard-query.dto';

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
