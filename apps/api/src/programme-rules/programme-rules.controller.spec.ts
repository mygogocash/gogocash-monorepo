import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from 'src/admin/permissions.decorator';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';

import {
  ProgrammeRulesController,
  RecordProgrammeRulesDto,
} from './programme-rules.controller';

const proto = ProgrammeRulesController.prototype as unknown as Record<
  string,
  object
>;
const roles = (method: string) =>
  (Reflect.getMetadata(ROLES_KEY, proto[method]) as string[]) ?? [];
const permissions = (method: string) =>
  (Reflect.getMetadata(PERMISSIONS_KEY, proto[method]) as string[]) ?? [];

function setup() {
  const service = {
    report: jest.fn().mockResolvedValue({ rows: [] }),
    viewForOffer: jest.fn().mockResolvedValue({ offer: {} }),
    recordOperatorRules: jest.fn().mockResolvedValue({ offer: {} }),
  };
  const adminScope = {
    resolveFromRequest: jest.fn().mockResolvedValue(HQ_ACCESS),
  };
  const controller = new ProgrammeRulesController(
    service as never,
    adminScope as never,
  );
  return { controller, service, adminScope };
}

const VALID = {
  allowed_methods: ['cashback'],
  prohibited_methods: ['sub_network'],
  cashback: 'allowed',
  source_url: 'https://app.involve.asia/publisher/offers/4648',
  checked_on: '2026-10-20',
};

async function validate(body: unknown) {
  return new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  }).transform(body, { type: 'body', metatype: RecordProgrammeRulesDto });
}

describe('ProgrammeRulesController (#3130 slice D)', () => {
  it('guards every route with the admin session and roles', () => {
    expect(Reflect.getMetadata('__guards__', ProgrammeRulesController)).toEqual(
      [AuthAdminGuard, RolesGuard],
    );
  });

  it('reads are viewer + brands:view; recording rules is superadmin only', () => {
    expect(roles('report')).toEqual(['viewer']);
    expect(permissions('report')).toEqual(['brands:view']);
    expect(roles('viewForOffer')).toEqual(['viewer']);
    expect(permissions('viewForOffer')).toEqual(['brands:view']);
    expect(roles('record')).toEqual(['superadmin']);
    // No catalog permission: a custom role cannot record rules.
    expect(permissions('record')).toEqual([]);
  });

  it('passes the caller market scope to every read and write', async () => {
    const { controller, service, adminScope } = setup();
    const req = { user: { sub: 'admin-1', username: 'ops' } } as never;

    await controller.report(req);
    await controller.viewForOffer('abc', req);
    await controller.record('abc', VALID as never, req);

    expect(adminScope.resolveFromRequest).toHaveBeenCalledTimes(3);
    expect(service.report).toHaveBeenCalledWith(HQ_ACCESS);
    expect(service.viewForOffer).toHaveBeenCalledWith('abc', HQ_ACCESS);
    expect(service.recordOperatorRules).toHaveBeenCalledWith(
      'abc',
      VALID,
      HQ_ACCESS,
      { id: 'admin-1', label: 'ops' },
    );
  });

  it('refuses to record without an admin identity', async () => {
    const { controller, service } = setup();
    await expect(
      controller.record('abc', VALID as never, {} as never),
    ).rejects.toThrow('missing an identity');
    expect(service.recordOperatorRules).not.toHaveBeenCalled();
  });

  it('validates the body: closed method list, Yes/No cashback, an https source link and a date', async () => {
    await expect(validate(VALID)).resolves.toBeInstanceOf(
      RecordProgrammeRulesDto,
    );
    for (const bad of [
      { ...VALID, allowed_methods: ['cash back'] },
      { ...VALID, cashback: 'unknown' },
      { ...VALID, source_url: 'http://app.involve.asia/offers/1' },
      { ...VALID, source_url: 'javascript:alert(1)' },
      { ...VALID, checked_on: '20/10/2026' },
      { ...VALID, note: 'x'.repeat(501) },
      { ...VALID, extra: true },
    ]) {
      await expect(validate(bad)).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it('declares the body pipe on the write', () => {
    const args = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      ProgrammeRulesController,
      'record',
    ) as Record<string, { pipes?: unknown[] }>;
    const bodyArg = Object.entries(args).find(([key]) =>
      key.startsWith('3:'),
    )?.[1];
    expect(bodyArg?.pipes?.[0]).toBeInstanceOf(ValidationPipe);
  });
});
