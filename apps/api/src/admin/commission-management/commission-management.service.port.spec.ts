import { ForbiddenException, NotFoundException } from '@nestjs/common';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import {
  CommissionManagementPort,
  type CommissionProgrammeRow,
} from './commission-management.port';
import { CommissionManagementService } from './commission-management.service';

/**
 * #6402 Part 41: what `CommissionManagementService` asks its port, in CI. The
 * service keeps the market checks, the network check and the Manual fee
 * flag; the port does every read and write. These pin the arguments each
 * call gets (the trimmed id and link, the programme's own `_id`, the source
 * and the markets), the order of Get best rate's calls (the fee, the read
 * just before the write, then the write), and the answers that send nothing.
 */
const ID = '640241060000000000000001';
const SWITCH = 'PROGRAM_MANUAL_FEE_ENABLED';

type Call = [string, ...unknown[]];

function stubPort(programme: CommissionProgrammeRow | null) {
  const calls: Call[] = [];
  const record =
    <T>(name: string, answer: T) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args]);
      return answer;
    };
  class Stub extends CommissionManagementPort {
    findBrandRows = record('findBrandRows', [] as CommissionProgrammeRow[]);
    findProgramme = record('findProgramme', programme);
    saveAppLink = record('saveAppLink', undefined);
    manualFeePercent = record('manualFeePercent', 30);
    manualFeeBefore = record('manualFeeBefore', null);
    savePartnerRefresh = record('savePartnerRefresh', undefined);
  }
  return { port: new Stub(), calls };
}

const programme = (over: Partial<CommissionProgrammeRow> = {}) =>
  ({
    _id: ID,
    source: 'involve',
    offer_id: 8001,
    countries_iso: ['TH'],
    commissions: [{ Commission: '5%' }],
    ...over,
  }) as CommissionProgrammeRow;

const TH: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
} as never;

function serviceOn(row: CommissionProgrammeRow | null, refresh?: object) {
  const stub = stubPort(row);
  const registry = {
    providerFor: () =>
      refresh === undefined
        ? null
        : {
            source: 'involve',
            isEnabled: () => true,
            refreshOffer: async () => ({ ...refresh }),
          },
  };
  return {
    service: new CommissionManagementService(stub.port, registry as never),
    calls: stub.calls,
  };
}

describe('CommissionManagementService on its port (#6402 Part 41)', () => {
  const saved = process.env[SWITCH];
  afterEach(() => {
    if (saved === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = saved;
  });

  it('asks for the brand list by the network source and the markets', async () => {
    const { service, calls } = serviceOn(null);
    await service.listBrands('accesstrade', TH);
    await service.listBrands(undefined, HQ_ACCESS);
    expect(calls).toEqual([
      ['findBrandRows', 'accesstrade', ['TH']],
      ['findBrandRows', null, 'all'],
    ]);
  });

  it('asks nothing for a team with no country, or a network it does not know', async () => {
    const { service, calls } = serviceOn(null);
    const noCountry = {
      scope: { kind: 'country', countryCodes: [] },
      countrySet: [],
    } as never;
    await expect(service.listBrands(undefined, noCountry)).resolves.toEqual({
      data: [],
    });
    await expect(service.listBrands('synthetic-network')).resolves.toEqual({
      data: [],
    });
    expect(calls).toEqual([]);
  });

  it('saves a link by the trimmed id, on the programme read, with the trimmed link', async () => {
    const { service, calls } = serviceOn(programme());
    const answer = await service.updateDeeplink(
      { offerId: `  ${ID} `, deeplink: ' https://app.example.invalid/x  ' },
      HQ_ACCESS,
    );
    expect(calls).toEqual([
      ['findProgramme', ID],
      ['saveAppLink', ID, 'https://app.example.invalid/x'],
    ]);
    expect(answer).toEqual({
      success: true,
      data: { offerId: `  ${ID} `, deeplink: 'https://app.example.invalid/x' },
    });
  });

  it('answers 404 and writes nothing for a programme the port does not find', async () => {
    const { service, calls } = serviceOn(null);
    await expect(
      service.updateDeeplink(
        { offerId: 'not-an-id', deeplink: 'https://app.example.invalid/x' },
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(calls).toEqual([['findProgramme', 'not-an-id']]);
  });

  it('checks the markets before Save link writes', async () => {
    const { service, calls } = serviceOn(programme({ countries_iso: ['SG'] }));
    await expect(
      service.updateDeeplink(
        { offerId: ID, deeplink: 'https://app.example.invalid/x' },
        TH,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(calls).toEqual([['findProgramme', ID]]);
  });

  it('refreshes: the fee, the read just before the write, then the write, each by the programme id', async () => {
    process.env[SWITCH] = '1';
    const { service, calls } = serviceOn(programme(), {
      commissions: [{ Commission: '4%' }],
      brand_id: 'synthetic-fenced',
    });
    await service.fetchBest(
      { offerId: ` ${ID} `, affiliateNetworkId: 'involve_asia' },
      HQ_ACCESS,
    );
    expect(calls).toEqual([
      ['findProgramme', ID],
      ['manualFeePercent'],
      ['manualFeeBefore', ID, 30],
      ['savePartnerRefresh', ID, { commissions: [{ Commission: '4%' }] }],
    ]);
  });

  it('writes nothing when the partner answers nothing to write', async () => {
    const { service, calls } = serviceOn(programme(), {
      brand_id: 'synthetic-fenced',
    });
    await service.fetchBest(
      { offerId: ID, affiliateNetworkId: 'involve_asia' },
      HQ_ACCESS,
    );
    expect(calls).toEqual([['findProgramme', ID]]);
  });
});
