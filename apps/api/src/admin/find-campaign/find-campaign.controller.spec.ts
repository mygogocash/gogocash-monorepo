import 'reflect-metadata';
import { PATH_METADATA } from '@nestjs/common/constants';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from '../permissions.decorator';
import { ROLES_KEY } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { FindCampaignController } from './find-campaign.controller';

const GUARDS_METADATA = '__guards__';
const proto = FindCampaignController.prototype as unknown as Record<
  string,
  object
>;

describe('FindCampaignController (#3890)', () => {
  it('is mounted at admin/find-campaign behind the admin guards', () => {
    expect(Reflect.getMetadata(PATH_METADATA, FindCampaignController)).toBe(
      'admin/find-campaign',
    );
    expect(
      Reflect.getMetadata(GUARDS_METADATA, FindCampaignController),
    ).toEqual([AuthAdminGuard, RolesGuard]);
  });

  it('POST / requires support + brands:manage', () => {
    expect(Reflect.getMetadata(ROLES_KEY, proto.find)).toEqual(['support']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.find)).toEqual([
      'brands:manage',
    ]);
  });

  it("delegates to the service with the admin's markets (#5486)", async () => {
    const find = jest.fn().mockResolvedValue({ status: 'not_found' });
    const access = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    const resolveFromRequest = jest.fn().mockResolvedValue(access);
    const controller = new FindCampaignController(
      { find } as never,
      { resolveFromRequest } as never,
    );
    const req = { user: { sub: 'admin-1', scope: access.scope } };
    await expect(
      controller.find(
        {
          partner: 'involve',
          link: 'https://invl.me/aff_c?offer_id=1',
        },
        req as never,
      ),
    ).resolves.toEqual({ status: 'not_found' });
    expect(resolveFromRequest).toHaveBeenCalledWith(req);
    expect(find).toHaveBeenCalledWith(
      'involve',
      'https://invl.me/aff_c?offer_id=1',
      access,
    );
  });
});
