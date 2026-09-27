import 'reflect-metadata';

import {
  ForbiddenException,
  Global,
  Module,
  type ExecutionContext,
} from '@nestjs/common';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from '../admin/permissions.decorator';
import { ROLES_KEY } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';
import { AdminRoleRecord } from '../admin/roles/admin-role.schema';
import { AdminRoleService } from '../admin/roles/admin-role.service';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../common/validation-pipe.options';
import { AdminChannelUsageController } from './admin-channel-usage.controller';
import { ChannelUsageModule } from './channel-usage.module';
import { ChannelUsageService } from './channel-usage.service';
import { ChannelUsageQueryDto } from './dto/channel-usage-query.dto';
import { ChannelUsageSnapshot } from './schemas/channel-usage-snapshot.schema';

const handler = AdminChannelUsageController.prototype.get as object;

async function errorsFor(query: Record<string, unknown>): Promise<string[]> {
  const dto = plainToInstance(ChannelUsageQueryDto, query);
  const errors = await validate(dto, {
    whitelist: GLOBAL_VALIDATION_PIPE_OPTIONS.whitelist,
    forbidNonWhitelisted: GLOBAL_VALIDATION_PIPE_OPTIONS.forbidNonWhitelisted,
  });
  return errors.map((error) => error.property);
}

/**
 * At boot, MongooseModule.forRoot provides the connection globally (the admin
 * auth guard injects it). This stands in for exactly that, and nothing else.
 */
@Global()
@Module({
  providers: [{ provide: getConnectionToken(), useValue: {} }],
  exports: [getConnectionToken()],
})
class GlobalConnectionStandIn {}

describe('AdminChannelUsageController', () => {
  it('is mounted at /admin/channel-usage behind the admin guard pair', () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, AdminChannelUsageController),
    ).toBe('admin/channel-usage');
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AdminChannelUsageController),
    ).toEqual([AuthAdminGuard, RolesGuard]);
  });

  it('requires viewer plus the inbox:view catalog permission', () => {
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual([
      'inbox:view',
    ]);
  });

  /**
   * The module's OWN RolesGuard, built by Nest DI. Without AdminRoleModule the
   * guard's optional AdminRoleService is absent and every custom role is
   * refused, however it was granted — the route's `inbox:view` would be dead
   * metadata.
   */
  describe('custom roles through the module wiring', () => {
    async function moduleGuard(): Promise<RolesGuard> {
      const catalog: Record<string, string[]> = {
        usage_reader: ['inbox:view'],
        no_inbox: ['dashboard:view'],
      };
      const moduleRef = await Test.createTestingModule({
        imports: [GlobalConnectionStandIn, ChannelUsageModule],
      })
        .overrideProvider(getModelToken(ChannelUsageSnapshot.name))
        .useValue({})
        .overrideProvider(getModelToken(AdminRoleRecord.name))
        .useValue({})
        .overrideProvider(ChannelUsageService)
        .useValue({})
        .overrideProvider(AdminRoleService)
        .useValue({
          permissionsForRole: async (role: string | null | undefined) =>
            catalog[String(role)] ?? [],
        })
        .compile();
      return moduleRef.get(RolesGuard);
    }

    function contextFor(role: string): ExecutionContext {
      return {
        getHandler: () => handler,
        getClass: () => AdminChannelUsageController,
        switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
      } as unknown as ExecutionContext;
    }

    it('lets a custom role holding inbox:view read the report', async () => {
      const guard = await moduleGuard();
      await expect(
        Promise.resolve(guard.canActivate(contextFor('usage_reader'))),
      ).resolves.toBe(true);
    });

    it('still refuses a custom role without inbox:view', async () => {
      const guard = await moduleGuard();
      await expect(
        Promise.resolve().then(() => guard.canActivate(contextFor('no_inbox'))),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  it('defaults to 6 months', async () => {
    const usage = { getUsage: jest.fn().mockResolvedValue({ months: [] }) };
    const controller = new AdminChannelUsageController(usage as never);

    await controller.get(plainToInstance(ChannelUsageQueryDto, {}));

    expect(usage.getUsage).toHaveBeenCalledWith(6);
  });

  it('passes a validated month count through', async () => {
    const usage = { getUsage: jest.fn().mockResolvedValue({ months: [] }) };
    const controller = new AdminChannelUsageController(usage as never);

    await controller.get(
      plainToInstance(ChannelUsageQueryDto, { months: '12' }),
    );

    expect(usage.getUsage).toHaveBeenCalledWith(12);
  });

  it('accepts 1..12 from the querystring', async () => {
    expect(await errorsFor({ months: '1' })).toEqual([]);
    expect(await errorsFor({ months: '12' })).toEqual([]);
    expect(await errorsFor({})).toEqual([]);
  });

  it.each(['0', '13', '-1', '1.5', 'abc', ''])(
    'rejects months=%p',
    async (months) => {
      expect(await errorsFor({ months })).toContain('months');
    },
  );

  it('rejects unknown query fields instead of ignoring them', async () => {
    expect(await errorsFor({ months: '3', channel: 'line_oa' })).toContain(
      'channel',
    );
  });
});
