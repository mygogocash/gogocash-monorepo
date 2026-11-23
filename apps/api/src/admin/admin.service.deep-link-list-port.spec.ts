import { ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { AdminDeepLinkListPort } from './admin-deep-link-list.port';
import { AdminService } from './admin.service';
import { HQ_ACCESS, type AdminGeoAccess } from './scope/admin-geo-scope';

/**
 * #6402 Part 31: `AdminService.getDeepLinkList` on `AdminDeepLinkListPort`,
 * in CI. The service runs on a stub port; every other dependency, every
 * model included, is a bare object, so a read that went to a model instead
 * of the port would throw. The service keeps its two decisions (a missing or
 * inconsistent scope is refused, an admin with no market reads nothing) and
 * hands the port the caller's markets, as a plain list or `'all'`; the
 * port's rows are the answer, as they come.
 */
async function build() {
  const port = { listDeepLinks: jest.fn() };
  const moduleRef = await Test.createTestingModule({
    providers: [
      AdminService,
      { provide: AdminDeepLinkListPort, useValue: port },
    ],
  })
    .useMocker(() => ({}))
    .compile();
  return { service: moduleRef.get(AdminService), port };
}

describe('AdminService deep-link list on AdminDeepLinkListPort (#6402 Part 31)', () => {
  it.each([
    ['head office', HQ_ACCESS, 'all'],
    [
      "Thailand's team",
      {
        scope: { kind: 'country', countryCodes: ['TH'] },
        countrySet: ['TH'],
      },
      ['TH'],
    ],
    [
      'a region',
      {
        scope: { kind: 'region', regionIds: ['mekong'] },
        countrySet: ['VN', 'LA'],
      },
      ['VN', 'LA'],
    ],
  ] as Array<[string, AdminGeoAccess, unknown]>)(
    "asks the port once with the caller's markets: %s",
    async (_name, access, markets) => {
      const h = await build();
      const rows = [{ _id: '686502000000000000000003' }];
      h.port.listDeepLinks.mockResolvedValueOnce(rows);
      await expect(h.service.getDeepLinkList(access)).resolves.toBe(rows);
      expect(h.port.listDeepLinks).toHaveBeenCalledTimes(1);
      expect(h.port.listDeepLinks).toHaveBeenCalledWith(markets);
    },
  );

  it('answers an empty list for an admin with no market, without asking the port', async () => {
    const h = await build();
    await expect(
      h.service.getDeepLinkList({
        scope: { kind: 'region', regionIds: ['missing-region'] },
        countrySet: [],
      }),
    ).resolves.toEqual([]);
    expect(h.port.listDeepLinks).not.toHaveBeenCalled();
  });

  it('refuses a missing scope before asking the port', async () => {
    const h = await build();
    await expect(
      h.service.getDeepLinkList(undefined as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.port.listDeepLinks).not.toHaveBeenCalled();
  });

  it("rejects with the port's error unchanged", async () => {
    const h = await build();
    const down = new Error('the store is down');
    h.port.listDeepLinks.mockRejectedValueOnce(down);
    await expect(h.service.getDeepLinkList(HQ_ACCESS)).rejects.toBe(down);
  });
});
