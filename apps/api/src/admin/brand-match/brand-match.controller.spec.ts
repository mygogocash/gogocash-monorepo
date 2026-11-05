import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import {
  METHOD_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from '../permissions.decorator';
import { ROLES_KEY } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { BrandMatchController } from './brand-match.controller';

const GUARDS_METADATA = '__guards__';
const proto = BrandMatchController.prototype as unknown as Record<
  string,
  object
>;

describe('BrandMatchController (#5486 slice B)', () => {
  it('is mounted at admin/brand-match behind the admin guards', () => {
    expect(Reflect.getMetadata(PATH_METADATA, BrandMatchController)).toBe(
      'admin/brand-match',
    );
    expect(Reflect.getMetadata(GUARDS_METADATA, BrandMatchController)).toEqual([
      AuthAdminGuard,
      RolesGuard,
    ]);
  });

  it('POST / requires support + brands:manage, like Find', () => {
    expect(Reflect.getMetadata(METHOD_METADATA, proto.match)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(PATH_METADATA, proto.match)).toBe('/');
    expect(Reflect.getMetadata(ROLES_KEY, proto.match)).toEqual(['support']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.match)).toEqual([
      'brands:manage',
    ]);
  });

  it("delegates to the service with the admin's markets", async () => {
    const answer = { status: 'not_found' };
    const match = jest.fn().mockResolvedValue(answer);
    const access = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    const resolveFromRequest = jest.fn().mockResolvedValue(access);
    const controller = new BrandMatchController(
      { match } as never,
      { resolveFromRequest } as never,
    );
    const req = { user: { sub: 'admin-1', scope: access.scope } };
    const dto = { partner: 'involve', campaign_id: '7208', name: 'Shopee' };
    await expect(controller.match(dto as never, req as never)).resolves.toBe(
      answer,
    );
    expect(resolveFromRequest).toHaveBeenCalledWith(req);
    expect(match).toHaveBeenCalledWith(dto, access);
  });

  it('needs the scope service: no optional fallback to head office', () => {
    const params = Reflect.getMetadata(
      PARAMTYPES_METADATA,
      BrandMatchController,
    ) as unknown[];
    expect(params).toHaveLength(2);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, BrandMatchController) ?? [],
    ).toEqual([]);
  });
});
