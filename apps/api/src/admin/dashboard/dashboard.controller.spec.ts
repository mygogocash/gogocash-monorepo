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
    );
  });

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

  it('refuses a market sent as an operator object', async () => {
    await expect(
      validate({ market: { $ne: null } as unknown as string }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
