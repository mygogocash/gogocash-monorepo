import { ForbiddenException } from '@nestjs/common';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import type { AdminScopeService } from 'src/admin/scope/admin-scope.service';

import { SponsorAdminController } from './sponsor.admin.controller';
import type { SponsorService } from './sponsor.service';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const VN_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};
const REGION_WITH_TH: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN'],
};
const EMPTY_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['empty'] },
  countrySet: [],
};

describe('SponsorAdminController write scope (#5650)', () => {
  const createAccount = jest.fn();
  const createCampaign = jest.fn();
  const createMission = jest.fn();
  const approveMission = jest.fn();
  const adminMarkInvoicePaid = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    createAccount.mockResolvedValue({ ok: true });
    createCampaign.mockResolvedValue({ ok: true });
    createMission.mockResolvedValue({ ok: true });
    approveMission.mockResolvedValue({ ok: true });
    adminMarkInvoicePaid.mockResolvedValue({ ok: true });
  });

  function makeController(access: AdminGeoAccess | null) {
    const service = {
      createAccount,
      createCampaign,
      createMission,
      transitionMission: approveMission,
      markInvoicePaid: adminMarkInvoicePaid,
    } as unknown as SponsorService;
    const adminScope = {
      resolveFromRequest: jest.fn().mockResolvedValue(access),
    } as unknown as AdminScopeService;
    return new SponsorAdminController(service, adminScope);
  }

  it.each([
    ['HQ', HQ_ACCESS],
    ['TH-only country admin', TH_ACCESS],
    ['region containing TH', REGION_WITH_TH],
  ])('allows %s to invoke sponsor admin writes', async (_label, access) => {
    const controller = makeController(access);
    const req = { admin: { id: 'admin-1' } };

    await expect(
      controller.createAccount({} as never, req as never),
    ).resolves.toEqual({ ok: true });
    await expect(
      controller.createCampaign({} as never, req as never),
    ).resolves.toEqual({ ok: true });
    await expect(
      controller.createMission({} as never, req as never),
    ).resolves.toEqual({ ok: true });
    await expect(
      controller.approveMission('6427fb000000000000000001', req as never),
    ).resolves.toEqual({ ok: true });
    await expect(
      controller.markInvoicePaid('6427fb000000000000000002', req as never),
    ).resolves.toEqual({ ok: true });
  });

  it.each([
    ['VN-only country admin', VN_ACCESS],
    ['empty region', EMPTY_REGION],
  ])(
    'refuses %s with 403 before calling SponsorService',
    async (_label, access) => {
      const controller = makeController(access);
      const req = { admin: { id: 'admin-1' } };

      await expect(
        controller.createAccount({} as never, req as never),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        controller.createCampaign({} as never, req as never),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        controller.createMission({} as never, req as never),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        controller.approveMission('6427fb000000000000000001', req as never),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        controller.markInvoicePaid('6427fb000000000000000002', req as never),
      ).rejects.toThrow(ForbiddenException);

      expect(createAccount).not.toHaveBeenCalled();
      expect(createCampaign).not.toHaveBeenCalled();
      expect(createMission).not.toHaveBeenCalled();
      expect(approveMission).not.toHaveBeenCalled();
      expect(adminMarkInvoicePaid).not.toHaveBeenCalled();
    },
  );

  it('refuses no-scope caller with 403 ADMIN_GEO_OUT_OF_SCOPE', async () => {
    const controller = makeController(null);
    await expect(
      controller.createAccount({} as never, {} as never),
    ).rejects.toThrow(new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE));
    expect(createAccount).not.toHaveBeenCalled();
  });
});
