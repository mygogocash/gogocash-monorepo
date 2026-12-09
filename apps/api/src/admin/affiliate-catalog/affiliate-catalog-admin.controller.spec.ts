import { ForbiddenException } from '@nestjs/common';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import type { AdminScopeService } from 'src/admin/scope/admin-scope.service';

import { AffiliateCatalogAdminController } from './affiliate-catalog-admin.controller';
import type { AffiliateCatalogAdminService } from './affiliate-catalog-admin.service';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const REGION_ACCESS: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN'],
};

describe('AffiliateCatalogAdminController (#5650)', () => {
  const syncNow = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    syncNow.mockResolvedValue({ ok: true });
  });

  function makeController(access: AdminGeoAccess | null) {
    const service = { syncNow } as unknown as AffiliateCatalogAdminService;
    const adminScope = {
      resolveFromRequest: jest.fn().mockResolvedValue(access),
    } as unknown as AdminScopeService;
    return new AffiliateCatalogAdminController(service, adminScope);
  }

  it('allows HQ to trigger affiliate sync-offers', async () => {
    const controller = makeController(HQ_ACCESS);
    await expect(controller.syncNow({} as never)).resolves.toEqual({
      ok: true,
    });
    expect(syncNow).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['TH-only country admin', TH_ACCESS],
    ['region admin', REGION_ACCESS],
  ])('refuses %s with 403 before calling syncNow', async (_label, access) => {
    const controller = makeController(access);
    await expect(controller.syncNow({} as never)).rejects.toThrow(
      ForbiddenException,
    );
    expect(syncNow).not.toHaveBeenCalled();
  });

  it('refuses no-scope caller with 403 ADMIN_GEO_OUT_OF_SCOPE', async () => {
    const controller = makeController(null);
    await expect(controller.syncNow({} as never)).rejects.toThrow(
      new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE),
    );
    expect(syncNow).not.toHaveBeenCalled();
  });
});
