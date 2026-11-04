import {
  BadGatewayException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import axios from 'axios';
import { ImpactService } from './impact.service';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

const MEMBER = '64b7f0c2a1b2c3d4e5f60718';

function actions(count: number, offset = 0): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, i) => ({
    Id: `A-${offset + i}`,
    CampaignId: 50251,
    State: 'APPROVED',
    EventDate: '2026-07-10T00:00:00Z',
    SubId1: MEMBER,
    Currency: 'THB',
  }));
}

describe('ImpactService.getConversions (#3111)', () => {
  const OLD_ENV = { ...process.env };
  let service: ImpactService;

  beforeEach(() => {
    mockedAxios.get.mockReset();
    process.env.IMPACT_ACCOUNT_SID = 'IR123';
    process.env.IMPACT_AUTH_TOKEN = 'secret';
    service = new ImpactService();
  });

  afterEach(() => {
    jest.useRealTimers();
    process.env = { ...OLD_ENV };
  });

  it('given one month > then it asks Impact for that window in JSON and maps the rows', async () => {
    mockedAxios.get.mockResolvedValueOnce({
      data: {
        Actions: [
          {
            Id: 'A-1',
            CampaignId: 50251,
            State: 'APPROVED',
            SubId1: MEMBER,
            EventDate: '2026-07-10T00:00:00Z',
            Currency: 'THB',
          },
        ],
      },
    } as never);

    const rows = await service.getConversions('2026-07-01', '2026-07-31');

    expect(mockedAxios.get).toHaveBeenCalledWith(
      'https://api.impact.com/Mediapartners/IR123/Actions',
      {
        params: {
          StartDate: '2026-07-01T00:00:00Z',
          EndDate: '2026-07-31T23:59:59Z',
          Page: 1,
          PageSize: 500,
        },
        auth: { username: 'IR123', password: 'secret' },
        headers: { Accept: 'application/json' },
        timeout: 20000,
      },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ provider_conversion_id: 'A-1' });
  });

  it('given a full page then a short one > then it reads both and stops', async () => {
    mockedAxios.get
      .mockResolvedValueOnce({ data: { Actions: actions(500) } } as never)
      .mockResolvedValueOnce({ data: { Actions: actions(1, 500) } } as never);

    const rows = await service.getConversions('2026-07-01', '2026-07-31');

    expect(rows).toHaveLength(501);
    expect(mockedAxios.get).toHaveBeenCalledTimes(2);
  });

  it('given @numpages is 1 > then it stops after the first page', async () => {
    mockedAxios.get.mockResolvedValueOnce({
      data: { Actions: actions(500), '@numpages': '1' },
    } as never);

    const rows = await service.getConversions('2026-07-01', '2026-07-31');

    expect(rows).toHaveLength(500);
    expect(mockedAxios.get).toHaveBeenCalledTimes(1);
  });

  it('given a short first page and @numpages says 2 > then it reads both pages', async () => {
    mockedAxios.get
      .mockResolvedValueOnce({
        data: { Actions: actions(100), '@numpages': '2' },
      } as never)
      .mockResolvedValueOnce({
        data: { Actions: actions(100, 100), '@numpages': '2' },
      } as never);

    const rows = await service.getConversions('2026-07-01', '2026-07-31');

    expect(rows).toHaveLength(200);
    expect(mockedAxios.get).toHaveBeenCalledTimes(2);
    expect(mockedAxios.get.mock.calls[1][1]).toMatchObject({
      params: expect.objectContaining({ Page: 2 }),
    });
  });

  it('given @numpages says more pages than the cap > then the month fails, never a partial read', async () => {
    mockedAxios.get.mockResolvedValue({
      data: { Actions: actions(100), '@numpages': '3' },
    } as never);

    await expect(
      service.getConversions('2026-07-01', '2026-07-31', { maxPages: 2 }),
    ).rejects.toThrow('IMPACT_CONVERSIONS_PAGE_CAP');
    expect(mockedAxios.get).toHaveBeenCalledTimes(2);
  });

  it('given Impact still has more pages at the cap > then the month fails after exactly the capped calls', async () => {
    mockedAxios.get.mockResolvedValue({
      data: { Actions: actions(500) },
    } as never);

    await expect(
      service.getConversions('2026-07-01', '2026-07-31', { maxPages: 2 }),
    ).rejects.toThrow('IMPACT_CONVERSIONS_PAGE_CAP');
    expect(mockedAxios.get).toHaveBeenCalledTimes(2);
  });

  it('given a 403 from Impact > then it fails with the status only, never the credentials', async () => {
    mockedAxios.get.mockRejectedValueOnce({ response: { status: 403 } });

    const error = (await service
      .getConversions('2026-07-01', '2026-07-31')
      .catch((e: unknown) => e)) as BadGatewayException;

    expect(error).toBeInstanceOf(BadGatewayException);
    expect(error.getResponse()).toEqual({
      code: 'IMPACT_UPSTREAM_ERROR',
      upstreamStatusCode: 403,
    });
    const text = JSON.stringify(error.getResponse());
    expect(text).not.toContain('secret');
    expect(text).not.toContain('IR123');
  });

  it.each([
    ['an XML string', '<xml/>'],
    ['an object without Actions', {}],
  ])(
    'given %s > then the month fails, never reads as no orders',
    async (_label, body) => {
      mockedAxios.get.mockResolvedValueOnce({ data: body } as never);

      const error = (await service
        .getConversions('2026-07-01', '2026-07-31')
        .catch((e: unknown) => e)) as BadGatewayException;

      expect(error).toBeInstanceOf(BadGatewayException);
      expect(error.getResponse()).toEqual({
        code: 'IMPACT_UNEXPECTED_RESPONSE',
      });
    },
  );

  it('given every Action in the month has no Currency > then the month fails, never reads as ok', async () => {
    mockedAxios.get.mockResolvedValueOnce({
      data: {
        Actions: actions(2).map((row) => ({ ...row, Currency: undefined })),
      },
    } as never);

    await expect(
      service.getConversions('2026-07-01', '2026-07-31'),
    ).rejects.toThrow('IMPACT_ACTION_NO_CURRENCY');
  });

  it('given some Actions have no Currency > then only the ones with a currency are read, and the drop is counted and logged by count only', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const report = { droppedNoCurrency: 0 };
    mockedAxios.get.mockResolvedValueOnce({
      data: {
        Actions: [...actions(1), { ...actions(1, 1)[0], Currency: undefined }],
      },
    } as never);

    const rows = await service.getConversions('2026-07-01', '2026-07-31', {
      report,
    });

    expect(warn).toHaveBeenCalledWith(
      'impact_actions_dropped_no_currency month=2026-07 count=1',
    );
    expect(report.droppedNoCurrency).toBe(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      provider_conversion_id: 'A-0',
      currency: 'THB',
    });
    warn.mockRestore();
  });

  it('given no credentials > then it refuses before any request', async () => {
    delete process.env.IMPACT_AUTH_TOKEN;

    await expect(
      service.getConversions('2026-07-01', '2026-07-31'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(mockedAxios.get).not.toHaveBeenCalled();
  });

  it('given a window longer than 45 days > then it is refused before any request', async () => {
    await expect(
      service.getConversions('2026-07-01', '2026-08-31'),
    ).rejects.toThrow('IMPACT_CONVERSIONS_BAD_WINDOW');
    expect(mockedAxios.get).not.toHaveBeenCalled();
  });

  it('given an end date after now > then the window ends now, not in the future', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-20T12:00:00Z'));
    mockedAxios.get.mockResolvedValueOnce({ data: { Actions: [] } } as never);

    await service.getConversions('2026-10-01', '2026-10-31');

    expect(mockedAxios.get).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        params: expect.objectContaining({ EndDate: '2026-10-20T12:00:00Z' }),
      }),
    );
  });
});

describe('ImpactService.getActiveContracts (#3111 slice 3)', () => {
  const OLD_ENV = { ...process.env };
  let service: ImpactService;

  beforeEach(() => {
    mockedAxios.get.mockReset();
    process.env.IMPACT_ACCOUNT_SID = 'IR123';
    process.env.IMPACT_AUTH_TOKEN = 'secret';
    service = new ImpactService();
  });

  afterEach(() => {
    process.env = { ...OLD_ENV };
  });

  it('asks Impact for the account contracts in JSON, with the API version that returns conditional groups', async () => {
    mockedAxios.get.mockResolvedValueOnce({
      data: {
        Contracts: [{ Id: 'C-1', CampaignId: '50251', Status: 'ACTIVE' }],
      },
    } as never);

    const rows = await service.getActiveContracts();

    expect(mockedAxios.get).toHaveBeenCalledWith(
      'https://api.impact.com/Mediapartners/IR123/Contracts',
      {
        params: { Page: 1, PageSize: 1000, IrVersion: 16 },
        auth: { username: 'IR123', password: 'secret' },
        headers: { Accept: 'application/json' },
        timeout: 20000,
      },
    );
    expect(rows).toEqual([
      { Id: 'C-1', CampaignId: '50251', Status: 'ACTIVE' },
    ]);
  });

  it('follows the page count Impact declares', async () => {
    mockedAxios.get
      .mockResolvedValueOnce({
        data: { Contracts: [{ Id: 'C-1' }], '@numpages': '2' },
      } as never)
      .mockResolvedValueOnce({
        data: { Contracts: [{ Id: 'C-2' }], '@numpages': '2' },
      } as never);
    await expect(service.getActiveContracts()).resolves.toEqual([
      { Id: 'C-1' },
      { Id: 'C-2' },
    ]);
    expect(mockedAxios.get).toHaveBeenCalledTimes(2);
  });

  it('given more pages than the cap > then it fails and returns nothing', async () => {
    mockedAxios.get.mockResolvedValue({
      data: { Contracts: [{ Id: 'C-1' }], '@numpages': '9' },
    } as never);
    await expect(service.getActiveContracts({ maxPages: 2 })).rejects.toThrow(
      'IMPACT_CONTRACTS_PAGE_CAP',
    );
    expect(mockedAxios.get).toHaveBeenCalledTimes(2);
  });

  it('given a full page and no page count > then it fails rather than read part of the list', async () => {
    const full = Array.from({ length: 1000 }, (_, i) => ({ Id: `C-${i}` }));
    mockedAxios.get.mockResolvedValueOnce({
      data: { Contracts: full },
    } as never);
    await expect(service.getActiveContracts()).rejects.toThrow(
      'IMPACT_CONTRACTS_PAGING_UNKNOWN',
    );
  });

  it('given a body without a Contracts list > then IMPACT_UNEXPECTED_RESPONSE', async () => {
    mockedAxios.get.mockResolvedValueOnce({ data: '<Contracts/>' } as never);
    await expect(service.getActiveContracts()).rejects.toMatchObject({
      response: { code: 'IMPACT_UNEXPECTED_RESPONSE' },
    });
  });

  it('given a refused request > then IMPACT_UPSTREAM_ERROR with the status only', async () => {
    mockedAxios.get.mockRejectedValueOnce({
      response: { status: 403 },
      config: {
        url: 'https://api.impact.com/Mediapartners/IR123/Contracts',
        auth: { username: 'IR123', password: 'secret' },
      },
    });
    const error = await service.getActiveContracts().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadGatewayException);
    const body = (error as BadGatewayException).getResponse();
    expect(body).toEqual({
      code: 'IMPACT_UPSTREAM_ERROR',
      upstreamStatusCode: 403,
    });
    expect(JSON.stringify(body)).not.toMatch(/secret|IR123/);
  });

  it('PIN: given no credentials > then it refuses before any request', async () => {
    delete process.env.IMPACT_AUTH_TOKEN;
    await expect(service.getActiveContracts()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(mockedAxios.get).not.toHaveBeenCalled();
  });
});
