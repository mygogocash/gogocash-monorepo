import 'reflect-metadata';
import {
  HttpStatus,
  RequestMethod,
  UnauthorizedException,
} from '@nestjs/common';
import {
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PARAMTYPES_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';

import { PERMISSIONS_KEY } from '../permissions.decorator';
import { ROLES_KEY } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { BrandJoinController } from './brand-join.controller';
import { BrandJoinService } from './brand-join.service';

const proto = BrandJoinController.prototype as unknown as Record<
  string,
  object
>;
const REQ = {
  user: { sub: 'admin-1', email: 'ops@gogocash.co', role: 'superadmin' },
} as never;
const BODY = {
  partner: 'involve' as const,
  campaign_id: '7208',
  picks: [{ country: 'TH', brand_id: '65f0c0c0c0c0c0c0c0c0c0c0' }],
  request_id: 'join-12345678',
};

describe('BrandJoinController (#5486 slice C)', () => {
  it('is mounted at admin/brand-join behind the admin guards', () => {
    expect(Reflect.getMetadata(PATH_METADATA, BrandJoinController)).toBe(
      'admin/brand-join',
    );
    expect(Reflect.getMetadata('__guards__', BrandJoinController)).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
  });

  it.each([
    ['join', RequestMethod.POST, '/'],
    ['undo', RequestMethod.POST, ':id/undo'],
  ])('routes %s, answering 200', (method, verb, path) => {
    expect(Reflect.getMetadata(METHOD_METADATA, proto[method])).toBe(verb);
    expect(Reflect.getMetadata(PATH_METADATA, proto[method])).toBe(path);
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto[method])).toBe(
      HttpStatus.OK,
    );
  });

  it('keeps both routes at superadmin, with no catalog permission that could lower the bar', () => {
    for (const method of ['join', 'undo']) {
      expect(Reflect.getMetadata(ROLES_KEY, proto[method])).toEqual([
        'superadmin',
      ]);
      expect(
        Reflect.getMetadata(PERMISSIONS_KEY, proto[method]),
      ).toBeUndefined();
    }
  });

  it('needs the scope service (fail closed), not an optional one', () => {
    expect(
      Reflect.getMetadata(PARAMTYPES_METADATA, BrandJoinController),
    ).toEqual([BrandJoinService, AdminScopeService]);
  });

  it('given a join > then the signed-in admin and their markets are passed on', async () => {
    const join = jest.fn().mockResolvedValue({ join: {}, replayed: false });
    const resolveFromRequest = jest.fn().mockResolvedValue(HQ_ACCESS);
    const controller = new BrandJoinController(
      { join } as never,
      { resolveFromRequest } as never,
    );

    await controller.join(BODY as never, REQ);

    expect(resolveFromRequest).toHaveBeenCalledWith(REQ);
    expect(join).toHaveBeenCalledWith(BODY, HQ_ACCESS, {
      id: 'admin-1',
      label: 'ops@gogocash.co',
      role: 'superadmin',
    });
  });

  it('given an undo > then the id, the markets and the admin are passed on', async () => {
    const undo = jest.fn().mockResolvedValue({ join: {}, replayed: false });
    const resolveFromRequest = jest.fn().mockResolvedValue(HQ_ACCESS);
    const controller = new BrandJoinController(
      { undo } as never,
      { resolveFromRequest } as never,
    );

    await controller.undo('65f0c0c0c0c0c0c0c0c0c0c1', REQ);

    expect(undo).toHaveBeenCalledWith(
      '65f0c0c0c0c0c0c0c0c0c0c1',
      HQ_ACCESS,
      expect.objectContaining({ id: 'admin-1' }),
    );
  });

  it('given a session with no admin identity > then nothing is joined or undone', async () => {
    const join = jest.fn();
    const undo = jest.fn();
    const controller = new BrandJoinController(
      { join, undo } as never,
      { resolveFromRequest: jest.fn() } as never,
    );
    await expect(
      controller.join(BODY as never, { user: {} } as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      controller.undo('65f0c0c0c0c0c0c0c0c0c0c1', { user: {} } as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(join).not.toHaveBeenCalled();
    expect(undo).not.toHaveBeenCalled();
  });
});
