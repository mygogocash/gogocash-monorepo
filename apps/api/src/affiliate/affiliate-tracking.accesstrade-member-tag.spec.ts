import { BadGatewayException, BadRequestException } from '@nestjs/common';
import axios from 'axios';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { AccesstradeAffiliateProvider } from '../accesstrade/accesstrade.provider';
import { MongoAccesstradeAdapter } from '../accesstrade/accesstrade.mongo.adapter';
import { AccesstradeService } from '../accesstrade/accesstrade.service';
import { AffiliateTrackingService } from './affiliate-tracking.service';
import { BACKUP_PARTNER_ENABLED_ENV } from './backup-partner';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

/**
 * #3111 — no AccessTrade link leaves the server without the member's uid.
 *
 * The real AccessTrade provider and service sit behind the real mint funnel
 * (`AffiliateTrackingService`), which every AccessTrade click-out goes
 * through: Shop Now (`POST /affiliate/tracking-link`), sponsor `/go`
 * (`mintForUser`) and the backup-partner retry. Only the partner's HTTP and
 * the Mongo models are stubbed. AccessTrade's quicklink answers with an
 * untagged link here, so any path that still reached it would show up as that
 * link in a result.
 */
describe('AccessTrade member tag through the mint funnel (#3111)', () => {
  const memberId = '68bf99fed9667685c1637607';
  const TAGGED = 'https://atth.me/tagged-creative';
  const UNTAGGED = 'https://atth.me/untagged-quicklink';
  const MEMBER_TAG_UNAVAILABLE = {
    response: expect.objectContaining({
      code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
    }),
    status: 422,
  };

  const OLD_ENV = { ...process.env };
  beforeEach(() => {
    process.env.ACCESSTRADE_USERNAME = 'pub@gogocash.co';
    process.env.ACCESSTRADE_PASSWORD = 'secret123';
    process.env.ACCESSTRADE_SITE_ID = '555';
    process.env.ACCESSTRADE_API_BASE = 'https://gurkha.accesstrade.in.th';
    delete process.env[BACKUP_PARTNER_ENABLED_ENV];
    mockedAxios.get.mockImplementation((url: string) =>
      Promise.resolve(
        String(url).includes('/publishers/auth/')
          ? { data: { userUid: 'uid-1', secretKey: 'sk-1' } }
          : { data: { affiliateLink: UNTAGGED } },
      ),
    );
    mockedAxios.post = jest
      .fn()
      .mockResolvedValue({ data: { affiliateLink: TAGGED } }) as never;
  });
  afterEach(() => {
    process.env = { ...OLD_ENV };
    mockedAxios.get.mockReset();
    jest.clearAllMocks();
  });

  const lazadaAccesstrade = {
    source: 'accesstrade',
    offer_id: 520,
    merchant_id: 520,
    tracking_link: 'https://atth.me/c/520',
    merchant_domains: ['lazada.co.th', 'pages.lazada.co.th'],
  };

  function build(
    rows: Record<string, unknown>[],
    primary?: { mintTrackingLink: jest.Mock },
  ) {
    const offerModel = {
      findOne: jest.fn((filter: Record<string, unknown>) => ({
        select: () => ({
          lean: () =>
            Promise.resolve(
              rows.find(
                (row) =>
                  row.offer_id === filter.offer_id &&
                  (typeof filter.source !== 'string' ||
                    row.source === filter.source),
              ) ?? null,
            ),
        }),
      })),
    };
    const deeplinkModel = {
      findOne: jest.fn(() => ({
        lean: () => ({ exec: () => Promise.resolve(null) }),
      })),
      create: jest.fn((row: { deeplink: string }) => Promise.resolve(row)),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    const accesstrade = new AccesstradeAffiliateProvider(
      new AccesstradeService(
        new MongoAccesstradeAdapter(
          {} as never,
          deeplinkModel as never,
          new MongoAffiliateCatalogueAdapter({} as never, {} as never),
          undefined,
        ),
      ),
    );
    const involve = primary && {
      isEnabled: () => true,
      isTrustedTrackingLink: () => true,
      ...primary,
    };
    const registry = {
      providerFor: (source: string) =>
        source === 'accesstrade'
          ? accesstrade
          : source === 'involve'
            ? (involve ?? null)
            : null,
    };
    const backupPartners = {
      findBackup: jest.fn().mockResolvedValue({
        source: 'accesstrade',
        offer_id: 520,
        merchant_id: 520,
        deeplink: '',
      }),
    };
    const service = new AffiliateTrackingService(
      new MongoAffiliateCatalogueAdapter(offerModel as never, {} as never),
      registry as never,
      undefined,
      backupPartners as never,
    );
    return { service, deeplinkModel };
  }

  function expectOnlyTaggedCreatives(landingUrl: string): void {
    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    const [url, body] = (mockedAxios.post as jest.Mock).mock.calls[0];
    expect(String(url)).toMatch(/\/campaigns\/520\/creatives\/custom$/);
    expect(body).toMatchObject({
      landingUrl,
      subIds: [{ label: 'uid', value: memberId, name: 'uid' }],
    });
    for (const [getUrl] of mockedAxios.get.mock.calls) {
      expect(String(getUrl)).not.toContain('quicklink');
    }
  }

  function expectNoAccesstradeCall(): void {
    expect(mockedAxios.get).not.toHaveBeenCalled();
    expect(mockedAxios.post).not.toHaveBeenCalled();
  }

  it('given a Shop Now tap with no product page > then the link is a member-tagged creative landing on the shop home page', async () => {
    const { service, deeplinkModel } = build([lazadaAccesstrade]);

    await expect(
      service.mintForUserWithinBudget(
        {
          source: 'accesstrade',
          offer_id: 520,
          merchant_id: 520,
          deeplink: '',
        },
        memberId,
        2_500,
      ),
    ).resolves.toEqual({ status: 'ready', deeplink: TAGGED });

    expectOnlyTaggedCreatives('https://lazada.co.th/');
    expect(deeplinkModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'accesstrade',
        destination_url: 'https://lazada.co.th/',
      }),
    );
  });

  it('given a no-code coupon carrying the stored partner link > then it is minted as the same tagged home-page creative', async () => {
    const { service } = build([lazadaAccesstrade]);

    await expect(
      service.mintForUser(
        {
          source: 'accesstrade',
          offer_id: 520,
          merchant_id: 520,
          deeplink: 'https://atth.me/c/520',
        },
        memberId,
      ),
    ).resolves.toEqual({ deeplink: TAGGED });

    expectOnlyTaggedCreatives('https://lazada.co.th/');
  });

  it('given a product page on the shop own domain > then the creative lands on that page with the member tag', async () => {
    const { service } = build([lazadaAccesstrade]);

    await expect(
      service.mintForUser(
        {
          source: 'accesstrade',
          offer_id: 520,
          merchant_id: 520,
          deeplink: 'https://www.lazada.co.th/products/i123.html',
        },
        memberId,
      ),
    ).resolves.toEqual({ deeplink: TAGGED });

    expectOnlyTaggedCreatives('https://www.lazada.co.th/products/i123.html');
  });

  it('given a landing page outside the shop own domains > then nothing is minted', async () => {
    const { service } = build([lazadaAccesstrade]);

    await expect(
      service.mintForUser(
        {
          source: 'accesstrade',
          offer_id: 520,
          merchant_id: 520,
          deeplink: 'https://attacker.example/lazada.co.th',
        },
        memberId,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expectNoAccesstradeCall();
  });

  it('given a shop with no reviewed domain > then a Shop Now tap is refused with a code the app treats as unavailable, and AccessTrade is never called', async () => {
    const { merchant_domains: _drop, ...unreviewed } = lazadaAccesstrade;
    const { service, deeplinkModel } = build([unreviewed]);

    await expect(
      service.mintForUserWithinBudget(
        {
          source: 'accesstrade',
          offer_id: 520,
          merchant_id: 520,
          deeplink: '',
        },
        memberId,
        2_500,
      ),
    ).rejects.toMatchObject(MEMBER_TAG_UNAVAILABLE);
    expectNoAccesstradeCall();
    expect(deeplinkModel.create).not.toHaveBeenCalled();
  });

  it('given the backup partner switch on and AccessTrade as the backup > then the backup link is the member-tagged home-page creative too', async () => {
    process.env[BACKUP_PARTNER_ENABLED_ENV] = '1';
    const primaryError = new BadGatewayException({
      code: 'PROVIDER_UNAVAILABLE',
    });
    const { service } = build(
      [
        {
          source: 'involve',
          offer_id: 4648,
          merchant_id: 11,
          tracking_link: 'https://invol.co/lazada',
          merchant_domains: ['lazada.co.th'],
        },
        lazadaAccesstrade,
      ],
      { mintTrackingLink: jest.fn().mockRejectedValue(primaryError) },
    );

    await expect(
      service.mintForUserWithinBudget(
        { source: 'involve', offer_id: 4648, merchant_id: 11, deeplink: '' },
        memberId,
        2_500,
      ),
    ).resolves.toEqual({ status: 'ready', deeplink: TAGGED });
    expectOnlyTaggedCreatives('https://lazada.co.th/');
  });

  it('given the backup partner switch on and an AccessTrade backup with no reviewed domain > then the member gets the primary error, not an untagged link', async () => {
    process.env[BACKUP_PARTNER_ENABLED_ENV] = '1';
    const primaryError = new BadGatewayException({
      code: 'PROVIDER_UNAVAILABLE',
    });
    const { merchant_domains: _drop, ...unreviewed } = lazadaAccesstrade;
    const { service } = build(
      [
        {
          source: 'involve',
          offer_id: 4648,
          merchant_id: 11,
          tracking_link: 'https://invol.co/lazada',
          merchant_domains: ['lazada.co.th'],
        },
        unreviewed,
      ],
      { mintTrackingLink: jest.fn().mockRejectedValue(primaryError) },
    );

    await expect(
      service.mintForUserWithinBudget(
        { source: 'involve', offer_id: 4648, merchant_id: 11, deeplink: '' },
        memberId,
        2_500,
      ),
    ).rejects.toBe(primaryError);
    expectNoAccesstradeCall();
  });

  // A guard on the source itself: the untagged quicklink endpoint must not
  // come back through some new helper the tests above do not exercise.
  it('never asks AccessTrade for its untagged quicklink anywhere in the AccessTrade module', () => {
    const dir = join(__dirname, '..', 'accesstrade');
    const sources = readdirSync(dir).filter(
      (name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'),
    );
    expect(sources.length).toBeGreaterThan(0);
    for (const name of sources) {
      expect(readFileSync(join(dir, name), 'utf8')).not.toMatch(
        /creatives\/quicklink/i,
      );
    }
  });
});
