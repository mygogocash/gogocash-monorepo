import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ADMIN_MCP_READ_KEY } from '../admin-mcp-write';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { ROLES_KEY } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { AdminActivityController } from './admin-activity.controller';
import { ExportAdminActivityQueryDto } from './dto/export-admin-activity-query.dto';
import { ListAdminActivityQueryDto } from './dto/list-admin-activity-query.dto';

describe('AdminActivityController contract', () => {
  it('allows the read-only viewer role to list activity', () => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      AdminActivityController.prototype.list,
    ) as string[] | undefined;

    expect(roles).toContain('viewer');
  });

  it.each([
    [{ page: '0' }, 'page'],
    [{ page: '1.5' }, 'page'],
    [{ limit: '101' }, 'limit'],
    [{ from: 'not-a-date' }, 'from'],
    [{ to: 'not-a-date' }, 'to'],
    [{ search: 'x'.repeat(101) }, 'search'],
    [{ actor_id: 'x'.repeat(201) }, 'actor_id'],
    [{ action: 'x'.repeat(201) }, 'action'],
    [{ entity_id: 'x'.repeat(201) }, 'entity_id'],
    [{ entity_type: 'x'.repeat(201) }, 'entity_type'],
    [{ brand_id: 'x'.repeat(201) }, 'brand_id'],
  ])('rejects an unsafe query %p', async (input, property) => {
    const dto = plainToInstance(ListAdminActivityQueryDto, input);
    const errors = await validate(dto);

    expect(errors.map((error) => error.property)).toContain(property);
  });

  it('transforms bounded pagination values', async () => {
    const dto = plainToInstance(ListAdminActivityQueryDto, {
      page: '2',
      limit: '50',
      search: 'coupon',
    });

    await expect(validate(dto)).resolves.toEqual([]);
    expect(dto).toMatchObject({ page: 2, limit: 50, search: 'coupon' });
  });

  it('transforms include_reads from a query string', async () => {
    const dto = plainToInstance(ListAdminActivityQueryDto, {
      include_reads: 'true',
    });

    await expect(validate(dto)).resolves.toEqual([]);
    expect(dto.include_reads).toBe(true);
  });

  // The list handler's ValidationPipe. Unknown keys are not on the DTO, so
  // only these options reject them. `via` is a display field, not a filter.
  const listPipe = { whitelist: true, forbidNonWhitelisted: true };

  it.each([[{ via: 'webmcp' }], [{ limit_extra: '1' }]])(
    'rejects an unknown list query key %p',
    async (input) => {
      const dto = plainToInstance(ListAdminActivityQueryDto, input);
      const errors = await validate(dto, listPipe);

      expect(errors.map((error) => error.property)).toEqual(Object.keys(input));
    },
  );

  it('accepts the platform activity page filters, including an action outside the page dropdown', async () => {
    const dto = plainToInstance(ListAdminActivityQueryDto, {
      page: '2',
      search: 'coupon',
      action: 'wallet.adjusted',
      actor_id: 'admin-1',
      entity_id: 'returned item',
      from: '2026-11-01',
      to: '2026-11-10',
      include_reads: 'true',
    });

    await expect(validate(dto, listPipe)).resolves.toEqual([]);
    expect(dto).toMatchObject({
      page: 2,
      search: 'coupon',
      action: 'wallet.adjusted',
      actor_id: 'admin-1',
      entity_id: 'returned item',
      from: '2026-11-01',
      to: '2026-11-10',
      include_reads: true,
    });
  });
});

describe('AdminActivityController exportCsv (#3960)', () => {
  const handler = AdminActivityController.prototype.exportCsv;
  const validation = { whitelist: true, forbidNonWhitelisted: true };

  function setup(
    opts: {
      appendFails?: boolean;
      exportFails?: unknown;
      withoutScope?: boolean;
    } = {},
  ) {
    const countryAccess = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    const activity = {
      exportCsv: opts.exportFails
        ? jest.fn().mockRejectedValue(opts.exportFails)
        : jest.fn().mockResolvedValue({ csv: 'CSV', rowCount: 2 }),
      appendRead: opts.appendFails
        ? jest.fn().mockRejectedValue(new Error('audit down'))
        : jest.fn().mockResolvedValue(undefined),
    };
    const adminScope = {
      resolveFromRequest: jest.fn().mockResolvedValue(countryAccess),
    };
    const controller = opts.withoutScope
      ? new AdminActivityController(activity as never)
      : new AdminActivityController(activity as never, adminScope as never);
    const req = { user: { sub: 'admin-1', email: 'ops@gogocash.co' } };
    const res = { setHeader: jest.fn(), send: jest.fn() };
    return { controller, activity, adminScope, req, res, countryAccess };
  }

  it('is limited to support and up, is kept off MCP, and is rate limited', () => {
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['support']);
    expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata('__guards__', handler)).toEqual([
      RateLimitGuard,
    ]);
    expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual({
      windowMs: 60_000,
      max: 10,
    });
    expect(Reflect.getMetadata('__guards__', AdminActivityController)).toEqual([
      AuthAdminGuard,
      RolesGuard,
    ]);
  });

  it.each([
    [{ page: '2' }, 'page'],
    [{ limit: '50' }, 'limit'],
    [{ search: 'x'.repeat(101) }, 'search'],
    [{ actor_id: 'x'.repeat(201) }, 'actor_id'],
    [{ from: 'not-a-date' }, 'from'],
  ])('refuses the query %p on the export', async (input, property) => {
    const dto = plainToInstance(ExportAdminActivityQueryDto, input);
    const errors = await validate(dto, validation);

    expect(errors.map((error) => error.property)).toContain(property);
  });

  it('transforms include_reads from a query string on the export', async () => {
    const dto = plainToInstance(ExportAdminActivityQueryDto, {
      include_reads: 'true',
    });

    await expect(validate(dto, validation)).resolves.toEqual([]);
    expect(dto.include_reads).toBe(true);
  });

  it('exports in the admin scope, logs the read before sending, and sends the CSV', async () => {
    const { controller, activity, adminScope, req, res, countryAccess } =
      setup();

    await controller.exportCsv(
      { search: 'coupon' },
      req as never,
      res as never,
    );

    expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
    expect(activity.exportCsv).toHaveBeenCalledWith(
      { search: 'coupon' },
      countryAccess,
    );
    expect(activity.exportCsv.mock.calls[0][1]).not.toBe(HQ_ACCESS);
    expect(activity.appendRead).toHaveBeenCalledTimes(1);
    expect(activity.appendRead).toHaveBeenCalledWith({
      actor_id: 'admin-1',
      actor_label: 'ops@gogocash.co',
      action: 'activity.exported',
      entity_type: 'admin_activity',
      summary: 'Exported Platform activity',
      metadata: { result_count: 2, query_kind: 'text', query_len: 6 },
    });
    expect(JSON.stringify(activity.appendRead.mock.calls)).not.toContain(
      'coupon',
    );
    expect(res.setHeader).toHaveBeenCalledWith(
      'Content-Type',
      'text/csv; charset=utf-8',
    );
    expect(res.setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      expect.stringMatching(
        /^attachment; filename="platform-activity-\d{4}-\d{2}-\d{2}\.csv"$/,
      ),
    );
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.send).toHaveBeenCalledTimes(1);
    expect(res.send).toHaveBeenCalledWith('CSV');
    expect(activity.appendRead.mock.invocationCallOrder[0]).toBeLessThan(
      res.send.mock.invocationCallOrder[0],
    );
  });

  it('records a 24-hex entity id as the subject, and never a free-text one', async () => {
    const byId = setup();
    await byId.controller.exportCsv(
      { entity_id: '64b000000000000000000c01' },
      byId.req as never,
      byId.res as never,
    );

    expect(byId.activity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          subject_ids: ['64b000000000000000000c01'],
        }),
      }),
    );

    const freeText = setup();
    await freeText.controller.exportCsv(
      { entity_id: 'someone@example.com' },
      freeText.req as never,
      freeText.res as never,
    );

    const logged = freeText.activity.appendRead.mock.calls[0][0] as {
      metadata: Record<string, unknown>;
    };
    expect(logged.metadata).not.toHaveProperty('subject_ids');
    expect(
      JSON.stringify(freeText.activity.appendRead.mock.calls),
    ).not.toContain('someone@example.com');
  });

  it('sends nothing when the access log cannot be written', async () => {
    const { controller, res, req } = setup({ appendFails: true });

    await expect(
      controller.exportCsv({}, req as never, res as never),
    ).rejects.toThrow('audit down');
    expect(res.send).not.toHaveBeenCalled();
  });

  it('sends nothing and logs nothing when the row cap refuses the export', async () => {
    const { controller, activity, res, req } = setup({
      exportFails: new BadRequestException('Narrow the dates or filters'),
    });

    await expect(
      controller.exportCsv({}, req as never, res as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(activity.appendRead).not.toHaveBeenCalled();
    expect(res.send).not.toHaveBeenCalled();
  });

  it('refuses without the admin scope service, and never reads the export', async () => {
    const { controller, activity, res, req } = setup({ withoutScope: true });

    await expect(
      controller.exportCsv({}, req as never, res as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(activity.exportCsv).not.toHaveBeenCalled();
    expect(res.send).not.toHaveBeenCalled();
  });
});
