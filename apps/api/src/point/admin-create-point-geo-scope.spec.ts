import { PointService } from './point.service';
import {
  ADMIN_GEO_MINTING_HQ_ONLY,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

describe('adminCreatePoint leftover minting geo', () => {
  it('blocks a country token before resolving the recipient', async () => {
    const service = Object.create(PointService.prototype) as PointService;
    const resolve = jest.fn();
    (service as unknown as Record<string, unknown>)[
      'resolveAdminPointRecipient'
    ] = resolve;

    await expect(
      service.adminCreatePoint(
        {
          point_name: 'Loyalty top-up',
          point_amount: 500,
          user: 'member@example.co',
        },
        { id: 'admin-1', label: 'ops@example.co' },
        undefined,
        TH_ACCESS,
      ),
    ).rejects.toThrow(ADMIN_GEO_MINTING_HQ_ONLY);
    expect(resolve).not.toHaveBeenCalled();
  });
});
