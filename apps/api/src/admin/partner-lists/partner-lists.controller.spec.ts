import 'reflect-metadata';
import {
  ExecutionContext,
  ForbiddenException,
  RequestMethod,
} from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from '../permissions.decorator';
import { ROLES_KEY } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { AcceptPartnerListDto } from './partner-lists.dto';
import { PartnerListsController } from './partner-lists.controller';

const proto = PartnerListsController.prototype as unknown as Record<
  string,
  object
>;
const REQ = { user: { sub: 'owner-1', username: 'owner' } } as never;

function contextFor(method: string, user: Record<string, unknown>) {
  const request = { user };
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => proto[method],
    getClass: () => PartnerListsController,
  } as unknown as ExecutionContext;
}

describe('PartnerListsController (#3112 accept this list)', () => {
  it('is mounted at admin/partner-lists behind the admin guards', () => {
    expect(Reflect.getMetadata(PATH_METADATA, PartnerListsController)).toBe(
      'admin/partner-lists',
    );
    expect(Reflect.getMetadata('__guards__', PartnerListsController)).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
  });

  it.each([
    ['status', RequestMethod.GET, '/'],
    ['preview', RequestMethod.POST, ':source/accept/preview'],
    ['accept', RequestMethod.POST, ':source/accept'],
  ])('routes %s', (method, verb, path) => {
    expect(Reflect.getMetadata(METHOD_METADATA, proto[method])).toBe(verb);
    expect(Reflect.getMetadata(PATH_METADATA, proto[method])).toBe(path);
  });

  it('keeps the read at viewer so every admin sees the refusal', () => {
    expect(Reflect.getMetadata(ROLES_KEY, proto.status)).toEqual(['viewer']);
  });

  it('keeps preview and accept at superadmin, with no permission a custom role could use to get below it', () => {
    for (const method of ['preview', 'accept']) {
      expect(Reflect.getMetadata(ROLES_KEY, proto[method])).toEqual([
        'superadmin',
      ]);
      expect(
        Reflect.getMetadata(PERMISSIONS_KEY, proto[method]),
      ).toBeUndefined();
    }
  });

  describe('RolesGuard on accept', () => {
    const guard = new RolesGuard(new Reflector());

    it.each([
      ['the Admin tier', { sub: 'a-1', role: 'approver' }],
      ['support', { sub: 's-1', role: 'support' }],
      ['viewer', { sub: 'v-1', role: 'viewer' }],
      ['no role claim', { sub: 'x-1' }],
      [
        'a custom role holding every catalogue permission',
        {
          sub: 'c-1',
          role: 'catalogue-ops',
          permissions: ['brands:view', 'brands:manage', 'catalog:manage'],
        },
      ],
    ])('refuses %s', (_label, user) => {
      for (const method of ['preview', 'accept']) {
        expect(() => guard.canActivate(contextFor(method, user))).toThrow(
          ForbiddenException,
        );
      }
    });

    it.each([
      ['superadmin', { sub: 'o-1', role: 'superadmin' }],
      ['super_admin (UI vocabulary)', { sub: 'o-2', role: 'super_admin' }],
    ])('lets %s through', (_label, user) => {
      for (const method of ['preview', 'accept']) {
        expect(guard.canActivate(contextFor(method, user))).toBe(true);
      }
    });
  });

  it('passes the signed-in admin as the actor and the request scope to the service', async () => {
    const accept = jest.fn().mockResolvedValue({ status: 'accepted' });
    const adminScope = {
      resolveFromRequest: jest.fn().mockResolvedValue(HQ_ACCESS),
    };
    const controller = new PartnerListsController(
      { accept } as never,
      adminScope as never,
    );
    const body = {
      reason: 'The partner confirmed the brands left.',
      confirm: true as const,
      refused_at: '2026-10-20T22:03:00.000Z',
      refused_count: 112,
    };

    await controller.accept('involve', body, REQ);

    expect(accept).toHaveBeenCalledWith('involve', body, HQ_ACCESS, {
      id: 'owner-1',
      label: 'owner',
    });
  });

  describe('AcceptPartnerListDto', () => {
    const valid = {
      reason: '  The partner confirmed the brands left.  ',
      confirm: true,
      refused_at: '2026-10-20T22:03:00.000Z',
      refused_count: 112,
    };
    const errorsFor = async (body: Record<string, unknown>) =>
      (await validate(plainToInstance(AcceptPartnerListDto, body))).map(
        (error) => error.property,
      );

    it('accepts a reasoned, confirmed body and trims the reason', async () => {
      const dto = plainToInstance(AcceptPartnerListDto, valid);
      expect(await validate(dto)).toEqual([]);
      expect(dto.reason).toBe('The partner confirmed the brands left.');
    });

    it.each([
      ['reason missing', { reason: undefined }, 'reason'],
      ['reason too short', { reason: 'left' }, 'reason'],
      ['reason only spaces', { reason: '            ' }, 'reason'],
      ['reason too long', { reason: 'x'.repeat(501) }, 'reason'],
      ['confirm false', { confirm: false }, 'confirm'],
      ['confirm missing', { confirm: undefined }, 'confirm'],
      ['refused_at not a date', { refused_at: 'yesterday' }, 'refused_at'],
      ['refused_count zero', { refused_count: 0 }, 'refused_count'],
      ['refused_count fractional', { refused_count: 1.5 }, 'refused_count'],
    ])('rejects %s', async (_label, patch, property) => {
      expect(await errorsFor({ ...valid, ...patch })).toContain(property);
    });
  });
});
