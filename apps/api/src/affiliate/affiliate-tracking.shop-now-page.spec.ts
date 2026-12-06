import {
  BadGatewayException,
  BadRequestException,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';

import type { CreateTrackingLinkDto } from './dto/create-tracking-link.dto';
import { MongoAffiliateCatalogueAdapter } from './affiliate-catalogue.mongo.adapter';
import { AffiliateTrackingService } from './affiliate-tracking.service';
import { BACKUP_PARTNER_ENABLED_ENV } from './backup-partner';
import { InvolveAffiliateProvider } from './involve.provider';

/**
 * #3054: the Shop now page as the destination of a general mint.
 *
 * Behind SHOP_NOW_PAGE_MINT_ENABLED (only the literal `1` turns it on). A
 * general mint targets the offer's page on the main partner. The page is checked
 * again at every mint; one that fails takes the default link and logs one line
 * per programme per Bangkok day. The backup partner always takes its own default
 * link, and no mint answers SHOP_NOW_PAGE_REFUSED.
 */
describe('AffiliateTrackingService Shop now page on a general mint (#3054)', () => {
  const userId = '68bf99fed9667685c1637607';
  const SWITCH = 'SHOP_NOW_PAGE_MINT_ENABLED';
  const PAGE = 'https://merchant.example/shop/now';
  /**
   * The programme's default destination (no page) in destination lists. Named,
   * because toEqual ignores undefined array items, so a missing mint would pass.
   */
  const DEFAULT = 'default';
  const MEMBER_LINK = 'https://tracking.example/member-link';
  const saved = {
    switch: process.env[SWITCH],
    backup: process.env[BACKUP_PARTNER_ENABLED_ENV],
  };
  let warn: jest.SpyInstance;

  function restoreEnv(key: string, value: string | undefined): void {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  beforeEach(() => {
    process.env[SWITCH] = '1';
    delete process.env[BACKUP_PARTNER_ENABLED_ENV];
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    restoreEnv(SWITCH, saved.switch);
    restoreEnv(BACKUP_PARTNER_ENABLED_ENV, saved.backup);
  });

  const mintRequest: CreateTrackingLinkDto = {
    source: 'optimise',
    offer_id: 5031,
    merchant_id: 103877,
    deeplink: '',
  };

  function optimiseOffer(overrides: Record<string, unknown> = {}) {
    return {
      source: 'optimise',
      offer_id: 5031,
      merchant_id: 103877,
      preview_url: 'https://merchant.example',
      tracking_link: 'https://tracking.example/c/5031',
      merchant_domains: ['merchant.example'],
      shop_now_url: PAGE,
      ...overrides,
    };
  }

  type ProviderStub = {
    isEnabled: jest.Mock;
    mintTrackingLink: jest.Mock;
    isTrustedTrackingLink: jest.Mock;
    readCachedTrackingLink?: jest.Mock;
    readCachedDestinationLink?: jest.Mock;
    memberTagNeedsLandingUrl?: boolean;
  };

  function providerStub(overrides: Partial<ProviderStub> = {}): ProviderStub {
    return {
      isEnabled: jest.fn().mockReturnValue(true),
      mintTrackingLink: jest.fn().mockResolvedValue({ deeplink: MEMBER_LINK }),
      isTrustedTrackingLink: jest.fn().mockReturnValue(true),
      ...overrides,
    };
  }

  /** Catalogue rows by offer id, so a test can change a row between mints. */
  function build(
    rows: Record<number, Record<string, unknown>>,
    providers: Record<string, ProviderStub>,
    backupPartners?: { findBackup: jest.Mock },
  ) {
    const findOne = jest.fn((query: { offer_id: number }) => ({
      select: () => ({
        lean: () => Promise.resolve(rows[query.offer_id] ?? null),
      }),
    }));
    const registry = {
      providerFor: jest.fn((source: string) => providers[source] ?? null),
    };
    const service = new AffiliateTrackingService(
      new MongoAffiliateCatalogueAdapter({ findOne } as never, {} as never),
      registry as never,
      undefined,
      backupPartners as never,
    );
    return { service };
  }

  /** The `targetUrl` each provider mint was asked for, in call order. */
  function mintedDestinations(provider: ProviderStub) {
    return provider.mintTrackingLink.mock.calls.map(
      ([input]) => input.targetUrl ?? DEFAULT,
    );
  }

  /** The #3054 fallback log lines, which name the offer and the reason. */
  function shopNowLogs(): string[] {
    return warn.mock.calls
      .map(([message]) => String(message))
      .filter((message) => message.includes('Shop now page'));
  }

  describe('switch', () => {
    it.each([
      ['unset', undefined],
      ['0', '0'],
      ['true', 'true'],
      ['1 with spaces', ' 1 '],
    ])(
      'given the switch is %s, then a general mint keeps the default link and sends no page',
      async (_label, value) => {
        restoreEnv(SWITCH, value);
        const provider = providerStub();
        const { service } = build(
          { 5031: optimiseOffer() },
          { optimise: provider },
        );

        await service.mintForUser(mintRequest, userId);

        expect(mintedDestinations(provider)).toEqual([DEFAULT]);
      },
    );
  });

  describe('general mint', () => {
    it('given the switch on and a page that passes, then the general mint targets the Shop now page on the main partner', async () => {
      const provider = providerStub();
      const { service } = build(
        { 5031: optimiseOffer() },
        { optimise: provider },
      );

      await expect(service.mintForUser(mintRequest, userId)).resolves.toEqual({
        deeplink: MEMBER_LINK,
      });

      expect(provider.mintTrackingLink).toHaveBeenCalledWith({
        userId,
        offerId: 5031,
        merchantId: 103877,
        targetUrl: PAGE,
        shopNowPage: true,
      });
    });

    it('given the switch on and the stored tracking link as the destination, then it is a general mint and opens the page', async () => {
      const provider = providerStub();
      const { service } = build(
        { 5031: optimiseOffer() },
        { optimise: provider },
      );

      await service.mintForUser(
        { ...mintRequest, deeplink: 'https://tracking.example/c/5031' },
        userId,
      );

      expect(mintedDestinations(provider)).toEqual([PAGE]);
    });

    it('given the switch on and a product link the member picked, then that product link is the destination and the page is not used', async () => {
      const provider = providerStub();
      const { service } = build(
        { 5031: optimiseOffer() },
        { optimise: provider },
      );

      await service.mintForUser(
        { ...mintRequest, deeplink: 'https://merchant.example/product/1' },
        userId,
      );

      expect(mintedDestinations(provider)).toEqual([
        'https://merchant.example/product/1',
      ]);
    });
  });

  describe('page checked at every mint', () => {
    it('given a page that stops passing between two mints, then the next mint takes the default link and logs the reason once', async () => {
      const provider = providerStub();
      const rows: Record<number, Record<string, unknown>> = {
        5031: optimiseOffer(),
      };
      const { service } = build(rows, { optimise: provider });
      await service.mintForUser(mintRequest, userId);

      rows[5031] = optimiseOffer({ merchant_domains: ['other.example'] });
      await expect(service.mintForUser(mintRequest, userId)).resolves.toEqual({
        deeplink: MEMBER_LINK,
      });

      expect(mintedDestinations(provider)).toEqual([PAGE, DEFAULT]);
      expect(shopNowLogs()).toHaveLength(1);
      expect(shopNowLogs()[0]).toContain('Offer 5031 (optimise)');
      expect(shopNowLogs()[0]).toContain(
        "is not in this offer's merchant website domains",
      );
    });

    it.each([
      [
        'mintForUser',
        (service: AffiliateTrackingService) =>
          service.mintForUser(mintRequest, userId),
      ],
      [
        'mintForUserWithinBudget',
        (service: AffiliateTrackingService) =>
          service.mintForUserWithinBudget(mintRequest, userId, 1500),
      ],
    ])(
      'given a page that fails the check, then %s answers the default link and never SHOP_NOW_PAGE_REFUSED',
      async (_entry, mint) => {
        const provider = providerStub();
        const { service } = build(
          { 5031: optimiseOffer({ merchant_domains: ['other.example'] }) },
          { optimise: provider },
        );

        await expect(mint(service)).resolves.toMatchObject({
          deeplink: MEMBER_LINK,
        });

        expect(mintedDestinations(provider)).toEqual([DEFAULT]);
        expect(shopNowLogs()).toHaveLength(1);
      },
    );

    it('given two programmes whose pages fail on one Bangkok day, then each logs once that day and once more on the next day', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-28T09:00:00+07:00'));
      const failing = { merchant_domains: ['other.example'] };
      const { service } = build(
        {
          5031: optimiseOffer(failing),
          6001: optimiseOffer({ offer_id: 6001, ...failing }),
        },
        { optimise: providerStub() },
      );

      await service.mintForUser(mintRequest, userId);
      await service.mintForUser(mintRequest, userId);
      await service.mintForUser({ ...mintRequest, offer_id: 6001 }, userId);
      expect(shopNowLogs()).toHaveLength(2);

      jest.setSystemTime(new Date('2026-10-29T00:30:00+07:00'));
      await service.mintForUser(mintRequest, userId);
      expect(shopNowLogs()).toHaveLength(3);
      expect(shopNowLogs()[2]).toContain('Offer 5031');
    });
  });

  describe('partner down', () => {
    it('given the switch on and the primary partner down, then the primary mints the page and the backup mints its own default link', async () => {
      process.env[BACKUP_PARTNER_ENABLED_ENV] = '1';
      const primary = providerStub({
        mintTrackingLink: jest.fn().mockRejectedValue(
          new ServiceUnavailableException({
            message: 'Affiliate provider timed out',
            code: 'PROVIDER_UNAVAILABLE',
          }),
        ),
      });
      const backup = providerStub({
        mintTrackingLink: jest
          .fn()
          .mockResolvedValue({ deeplink: 'https://tracking.example/backup' }),
      });
      const backupPartners = {
        findBackup: jest.fn().mockResolvedValue({
          source: 'involve',
          offer_id: 7001,
          merchant_id: 8001,
          deeplink: '',
        }),
      };
      const { service } = build(
        {
          5031: optimiseOffer(),
          7001: optimiseOffer({
            source: 'involve',
            offer_id: 7001,
            merchant_id: 8001,
            tracking_link: 'https://tracking.example/c/7001',
            shop_now_url: 'https://merchant.example/backup-page',
          }),
        },
        { optimise: primary, involve: backup },
        backupPartners,
      );

      await expect(
        service.mintForUserWithinBudget(mintRequest, userId, 1500),
      ).resolves.toEqual({
        status: 'ready',
        deeplink: 'https://tracking.example/backup',
      });

      expect(mintedDestinations(primary)).toEqual([PAGE]);
      expect(mintedDestinations(backup)).toEqual([DEFAULT]);
    });
  });

  describe('status poll', () => {
    it('given the switch on, then the status poll reads the page destination the mint wrote', async () => {
      const provider = providerStub({
        readCachedTrackingLink: jest.fn().mockResolvedValue(null),
      });
      const { service } = build(
        { 5031: optimiseOffer() },
        { optimise: provider },
      );

      await expect(
        service.readMintStatus(mintRequest, userId),
      ).resolves.toEqual({ status: 'pending' });

      expect(
        provider.readCachedTrackingLink.mock.calls.map(
          ([input]) => input.targetUrl ?? DEFAULT,
        ),
      ).toEqual([PAGE, DEFAULT]);
    });
  });

  describe('changed page', () => {
    it('given the page is changed between two mints, then the second mint targets the new page', async () => {
      const provider = providerStub();
      const rows: Record<number, Record<string, unknown>> = {
        5031: optimiseOffer({
          shop_now_url: 'https://merchant.example/shop/old',
        }),
      };
      const { service } = build(rows, { optimise: provider });
      await service.mintForUser(mintRequest, userId);

      rows[5031] = optimiseOffer({
        shop_now_url: 'https://merchant.example/shop/new',
      });
      await service.mintForUser(mintRequest, userId);

      expect(mintedDestinations(provider)).toEqual([
        'https://merchant.example/shop/old',
        'https://merchant.example/shop/new',
      ]);
    });
  });

  describe('AccessTrade member-tag landing page (#3111)', () => {
    const accessTradeRequest: CreateTrackingLinkDto = {
      source: 'accesstrade',
      offer_id: 77,
      merchant_id: 88,
      deeplink: '',
    };

    function accessTradeOffer(overrides: Record<string, unknown> = {}) {
      return optimiseOffer({
        source: 'accesstrade',
        offer_id: 77,
        merchant_id: 88,
        tracking_link: 'https://tracking.example/c/77',
        ...overrides,
      });
    }

    it('given the switch on and a page that passes, then the page replaces the member-tag home page', async () => {
      const provider = providerStub({ memberTagNeedsLandingUrl: true });
      const { service } = build(
        { 77: accessTradeOffer() },
        { accesstrade: provider },
      );

      await service.mintForUser(accessTradeRequest, userId);

      expect(mintedDestinations(provider)).toEqual([PAGE]);
    });

    it('given the switch on and a page that fails, then the mint takes the member-tag home page and logs the reason once', async () => {
      const provider = providerStub({ memberTagNeedsLandingUrl: true });
      const { service } = build(
        { 77: accessTradeOffer({ merchant_domains: ['shop.example'] }) },
        { accesstrade: provider },
      );

      await service.mintForUser(accessTradeRequest, userId);

      expect(mintedDestinations(provider)).toEqual(['https://shop.example/']);
      expect(shopNowLogs()).toHaveLength(1);
    });
  });

  describe('page mint refused, default retry (#3054)', () => {
    const DEFAULT_LINK = 'https://tracking.example/default-link';
    const involveRequest: CreateTrackingLinkDto = {
      ...mintRequest,
      source: 'involve',
    };

    function rationedRefusal() {
      return new UnprocessableEntityException({
        message: "This month's cashback-link budget for new shops is used up.",
        code: 'INVOLVE_MINT_QUOTA_RATIONED',
      });
    }

    it.each([
      [
        'mintForUser',
        (service: AffiliateTrackingService) =>
          service.mintForUser(involveRequest, userId),
      ],
      [
        'mintForUserWithinBudget',
        (service: AffiliateTrackingService) =>
          service.mintForUserWithinBudget(involveRequest, userId, 1500),
      ],
    ])(
      'given the page mint is rationed on a cache miss and the default link is cached, then %s serves the cached default link and logs the fallback once',
      async (_entry, mint) => {
        // Involve refuses only the new page destination. The default destination
        // is cached, so a mint for it is answered from the cache, not a new mint.
        const provider = providerStub({
          readCachedTrackingLink: jest.fn().mockResolvedValue(null),
          mintTrackingLink: jest.fn(
            async ({ targetUrl }: { targetUrl?: string }) => {
              if (targetUrl) throw rationedRefusal();
              return { deeplink: DEFAULT_LINK };
            },
          ),
        });
        const { service } = build(
          { 5031: optimiseOffer({ source: 'involve' }) },
          { involve: provider },
        );

        await expect(mint(service)).resolves.toMatchObject({
          deeplink: DEFAULT_LINK,
        });

        expect(mintedDestinations(provider)).toEqual([PAGE, DEFAULT]);
        expect(shopNowLogs()).toHaveLength(1);
        expect(shopNowLogs()[0]).toContain('INVOLVE_MINT_QUOTA_RATIONED');
      },
    );

    it('given the page mint and the default are both rationed, then the default refusal is the answer, with no third attempt and no fallback log', async () => {
      const provider = providerStub({
        mintTrackingLink: jest.fn().mockRejectedValue(rationedRefusal()),
      });
      const { service } = build(
        { 5031: optimiseOffer({ source: 'involve' }) },
        { involve: provider },
      );

      await expect(
        service.mintForUser(involveRequest, userId),
      ).rejects.toMatchObject({
        status: 422,
        response: expect.objectContaining({
          code: 'INVOLVE_MINT_QUOTA_RATIONED',
        }),
      });

      expect(mintedDestinations(provider)).toEqual([PAGE, DEFAULT]);
      expect(shopNowLogs()).toHaveLength(0);
    });

    it('given the partner refuses the page with the backup on, then the default is tried before the backup takes over', async () => {
      process.env[BACKUP_PARTNER_ENABLED_ENV] = '1';
      const primary = providerStub({
        mintTrackingLink: jest.fn().mockRejectedValue(
          new BadRequestException({
            message: 'Partner rejected the destination',
            code: 'PROVIDER_REJECTED',
          }),
        ),
      });
      const backup = providerStub({
        mintTrackingLink: jest
          .fn()
          .mockResolvedValue({ deeplink: 'https://tracking.example/backup' }),
      });
      const backupPartners = {
        findBackup: jest.fn().mockResolvedValue({
          source: 'optimise',
          offer_id: 6001,
          merchant_id: 8001,
          deeplink: '',
        }),
      };
      const { service } = build(
        {
          5031: optimiseOffer({ source: 'involve' }),
          6001: optimiseOffer({
            offer_id: 6001,
            merchant_id: 8001,
            tracking_link: 'https://tracking.example/c/6001',
            shop_now_url: 'https://merchant.example/backup-page',
          }),
        },
        { involve: primary, optimise: backup },
        backupPartners,
      );

      await expect(
        service.mintForUserWithinBudget(involveRequest, userId, 1500),
      ).resolves.toEqual({
        status: 'ready',
        deeplink: 'https://tracking.example/backup',
      });

      expect(mintedDestinations(primary)).toEqual([PAGE, DEFAULT]);
      expect(mintedDestinations(backup)).toEqual([DEFAULT]);
    });
  });

  describe('partner refusal, timeout and poll of the page (#3054 review)', () => {
    const DEFAULT_LINK = 'https://tracking.example/default-link';
    const BACKUP_LINK = 'https://tracking.example/backup-link';
    const involveRequest: CreateTrackingLinkDto = {
      ...mintRequest,
      source: 'involve',
    };

    // The real shape of a definitive refusal on Involve: involve.service.ts maps
    // a permanent 500 "Something went wrong" to a 502 PROVIDER_REJECTED.
    function partnerRefusal() {
      return new BadGatewayException({
        message:
          "We couldn't start cashback tracking for this shop. Please try again later.",
        code: 'PROVIDER_REJECTED',
        upstreamStatusCode: 500,
      });
    }

    // The real shape of an OPTIMISE upstream failure: a 502 carrying the
    // upstream status, which is 0 when there was no response (a timeout).
    function optimiseFailure(upstreamStatusCode: number) {
      return new BadGatewayException({
        code: 'OPTIMISE_UPSTREAM_ERROR',
        upstreamStatusCode,
      });
    }

    it('given the partner refuses the page and the backup is off, then the member gets the default link', async () => {
      const provider = providerStub({
        readCachedTrackingLink: jest.fn().mockResolvedValue(null),
        mintTrackingLink: jest.fn(
          async ({ targetUrl }: { targetUrl?: string }) => {
            if (targetUrl) throw partnerRefusal();
            return { deeplink: DEFAULT_LINK };
          },
        ),
      });
      const { service } = build(
        { 5031: optimiseOffer({ source: 'involve' }) },
        { involve: provider },
      );

      await expect(
        service.mintForUser(involveRequest, userId),
      ).resolves.toMatchObject({ deeplink: DEFAULT_LINK });

      expect(mintedDestinations(provider)).toEqual([PAGE, DEFAULT]);
      expect(shopNowLogs()).toHaveLength(1);
      expect(shopNowLogs()[0]).toContain('PROVIDER_REJECTED');
    });

    it.each([
      ['a timeout', optimiseFailure(0)],
      ['a partner refusal', optimiseFailure(403)],
    ])(
      'given the page mint fails with %s and the default link is cached, then the cached default is served with no new mint',
      async (_label, failure) => {
        const cachedRead = jest.fn(
          async ({ targetUrl }: { targetUrl?: string }) =>
            targetUrl ? null : { deeplink: DEFAULT_LINK },
        );
        const provider = providerStub({
          readCachedDestinationLink: cachedRead,
          mintTrackingLink: jest.fn(
            async ({ targetUrl }: { targetUrl?: string }) => {
              if (targetUrl) throw failure;
              return { deeplink: DEFAULT_LINK };
            },
          ),
        });
        const { service } = build(
          { 5031: optimiseOffer() },
          { optimise: provider },
        );

        await expect(
          service.mintForUserWithinBudget(mintRequest, userId, 1500),
        ).resolves.toEqual({ status: 'ready', deeplink: DEFAULT_LINK });

        expect(mintedDestinations(provider)).toEqual([PAGE]);
        expect(
          cachedRead.mock.calls.map(([input]) => input.targetUrl ?? DEFAULT),
        ).toEqual([DEFAULT]);
      },
    );

    it('given the poll finds the page still pending and the default link cached, then the poll answers with the cached default', async () => {
      const provider = providerStub({
        readCachedTrackingLink: jest.fn(
          async ({ targetUrl }: { targetUrl?: string }) =>
            targetUrl ? null : { deeplink: DEFAULT_LINK },
        ),
        // The page mint is still running.
        mintTrackingLink: jest.fn(() => new Promise<never>(() => undefined)),
      });
      const { service } = build(
        { 5031: optimiseOffer({ source: 'involve' }) },
        { involve: provider },
      );

      await expect(
        service.mintForUserWithinBudget(involveRequest, userId, 20),
      ).resolves.toEqual({ status: 'pending' });
      await expect(
        service.readMintStatus(involveRequest, userId),
      ).resolves.toEqual({ status: 'ready', deeplink: DEFAULT_LINK });
    });

    it('given the page refusal settles after the budget, then the poll answers with the default link the late retry minted', async () => {
      let minted = false;
      let refusePage: (error: unknown) => void = () => undefined;
      const pageMint = new Promise<never>((_resolve, reject) => {
        refusePage = reject;
      });
      const provider = providerStub({
        readCachedTrackingLink: jest.fn(
          async ({ targetUrl }: { targetUrl?: string }) =>
            !targetUrl && minted ? { deeplink: DEFAULT_LINK } : null,
        ),
        mintTrackingLink: jest.fn(
          async ({ targetUrl }: { targetUrl?: string }) => {
            if (targetUrl) return pageMint;
            minted = true;
            return { deeplink: DEFAULT_LINK };
          },
        ),
      });
      const { service } = build(
        { 5031: optimiseOffer({ source: 'involve' }) },
        { involve: provider },
      );

      await expect(
        service.mintForUserWithinBudget(involveRequest, userId, 20),
      ).resolves.toEqual({ status: 'pending' });
      refusePage(partnerRefusal());
      await new Promise((resolve) => setTimeout(resolve, 0));

      await expect(
        service.readMintStatus(involveRequest, userId),
      ).resolves.toEqual({ status: 'ready', deeplink: DEFAULT_LINK });
    });

    it('given the partner refused the page today, then the next mint skips the page and the refusal is logged once with its code', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-28T10:00:00+07:00'));
      const provider = providerStub({
        mintTrackingLink: jest.fn(
          async ({ targetUrl }: { targetUrl?: string }) => {
            if (targetUrl) throw partnerRefusal();
            return { deeplink: DEFAULT_LINK };
          },
        ),
      });
      const { service } = build(
        { 5031: optimiseOffer({ source: 'involve' }) },
        { involve: provider },
      );

      await expect(
        service.mintForUser(involveRequest, userId),
      ).resolves.toMatchObject({ deeplink: DEFAULT_LINK });
      await expect(
        service.mintForUser(involveRequest, userId),
      ).resolves.toMatchObject({ deeplink: DEFAULT_LINK });
      expect(mintedDestinations(provider)).toEqual([PAGE, DEFAULT, DEFAULT]);
      expect(shopNowLogs()).toHaveLength(1);
      expect(shopNowLogs()[0]).toContain('PROVIDER_REJECTED');

      jest.setSystemTime(new Date('2026-10-29T00:30:00+07:00'));
      await expect(
        service.mintForUser(involveRequest, userId),
      ).resolves.toMatchObject({ deeplink: DEFAULT_LINK });
      expect(mintedDestinations(provider)).toEqual([
        PAGE,
        DEFAULT,
        DEFAULT,
        PAGE,
        DEFAULT,
      ]);
    });

    it('given the switch is off, then a partner refusal is answered as before: no page, no default retry, no cache read, and the backup takes over', async () => {
      restoreEnv(SWITCH, undefined);
      process.env[BACKUP_PARTNER_ENABLED_ENV] = '1';
      const cachedRead = jest
        .fn()
        .mockResolvedValue({ deeplink: DEFAULT_LINK });
      const primary = providerStub({
        readCachedTrackingLink: cachedRead,
        mintTrackingLink: jest.fn().mockRejectedValue(partnerRefusal()),
      });
      const backup = providerStub({
        mintTrackingLink: jest
          .fn()
          .mockResolvedValue({ deeplink: BACKUP_LINK }),
      });
      const backupPartners = {
        findBackup: jest.fn().mockResolvedValue({
          source: 'optimise',
          offer_id: 6001,
          merchant_id: 8001,
          deeplink: '',
        }),
      };
      const { service } = build(
        {
          5031: optimiseOffer({ source: 'involve' }),
          6001: optimiseOffer({
            offer_id: 6001,
            merchant_id: 8001,
            tracking_link: 'https://tracking.example/c/6001',
            shop_now_url: 'https://merchant.example/backup-page',
          }),
        },
        { involve: primary, optimise: backup },
        backupPartners,
      );

      await expect(
        service.mintForUserWithinBudget(involveRequest, userId, 1500),
      ).resolves.toEqual({ status: 'ready', deeplink: BACKUP_LINK });

      expect(mintedDestinations(primary)).toEqual([DEFAULT]);
      expect(cachedRead).not.toHaveBeenCalled();
      expect(mintedDestinations(backup)).toEqual([DEFAULT]);
      expect(shopNowLogs()).toHaveLength(0);
    });

    it('given a page refusal on a blocking provider that took longer than the time left, then no default retry runs and the backup keeps its window', async () => {
      process.env[BACKUP_PARTNER_ENABLED_ENV] = '1';
      // Blocking: the provider cannot be polled, so the gate is what protects the backup.
      const primary = providerStub({
        mintTrackingLink: jest.fn(({ targetUrl }: { targetUrl?: string }) =>
          targetUrl
            ? new Promise((_resolve, reject) => {
                setTimeout(() => reject(partnerRefusal()), 600);
              })
            : Promise.resolve({ deeplink: DEFAULT_LINK }),
        ),
      });
      const backup = providerStub({
        mintTrackingLink: jest
          .fn()
          .mockResolvedValue({ deeplink: BACKUP_LINK }),
      });
      const backupPartners = {
        findBackup: jest.fn().mockResolvedValue({
          source: 'optimise',
          offer_id: 6001,
          merchant_id: 8001,
          deeplink: '',
        }),
      };
      const { service } = build(
        {
          5031: optimiseOffer({ source: 'involve' }),
          6001: optimiseOffer({
            offer_id: 6001,
            merchant_id: 8001,
            tracking_link: 'https://tracking.example/c/6001',
            shop_now_url: 'https://merchant.example/backup-page',
          }),
        },
        { involve: primary, optimise: backup },
        backupPartners,
      );

      await expect(
        service.mintForUserWithinBudget(involveRequest, userId, 1000),
      ).resolves.toEqual({ status: 'ready', deeplink: BACKUP_LINK });

      expect(mintedDestinations(primary)).toEqual([PAGE]);
    });
  });

  describe('legacy default row (#3054 review round 2)', () => {
    const LEGACY_LINK = 'https://go.invol.co/legacy-member-link';
    const DEFAULT_LINK = 'https://tracking.example/default-link';
    const involveRequest: CreateTrackingLinkDto = {
      ...mintRequest,
      source: 'involve',
    };
    const involveOffer = () =>
      optimiseOffer({
        source: 'involve',
        tracking_link: 'https://invol.co/campaign',
      });
    // The real shapes: involve.service.ts maps a permanent refusal to a 502
    // PROVIDER_REJECTED, an uncertain failure to a 502 PROVIDER_UNAVAILABLE, and
    // the quota to a 422 INVOLVE_MINT_QUOTA_RATIONED.
    const pageRefusal = () =>
      new BadGatewayException({
        message:
          "We couldn't start cashback tracking for this shop. Please try again later.",
        code: 'PROVIDER_REJECTED',
        upstreamStatusCode: 500,
      });
    const pageTimeout = () =>
      new BadGatewayException({
        message:
          'Cashback tracking is temporarily unavailable for this shop. Please try again shortly.',
        code: 'PROVIDER_UNAVAILABLE',
      });
    const pageRationed = () =>
      new UnprocessableEntityException({
        message: "This month's cashback-link budget for new shops is used up.",
        code: 'INVOLVE_MINT_QUOTA_RATIONED',
      });

    let savedSecret: string | undefined;
    beforeEach(() => {
      savedSecret = process.env.INVOLVE_SECRET;
      process.env.INVOLVE_SECRET = 'test-secret';
    });
    afterEach(() => {
      restoreEnv('INVOLVE_SECRET', savedSecret);
    });

    /**
     * The real Involve provider over a stub service. The member's only default row
     * is a hashless legacy row: the exact read finds nothing, the legacy-aware read
     * finds it. A default mint reuses that row, as createAffiliateForUser does.
     */
    function legacyProvider(createAffiliate: jest.Mock) {
      const recordTap = jest.fn();
      const service = {
        createAffiliate,
        readCachedAffiliateForUser: jest.fn().mockResolvedValue(null),
        readCachedDestinationForUser: jest
          .fn()
          .mockResolvedValue({ deeplink: LEGACY_LINK, recordTap }),
      };
      const provider = new InvolveAffiliateProvider(
        service as never,
        {} as never,
      );
      return { provider, service, recordTap };
    }

    function serviceFor(
      provider: unknown,
      rows: Record<number, Record<string, unknown>>,
    ) {
      const findOne = jest.fn((query: { offer_id: number }) => ({
        select: () => ({
          lean: () => Promise.resolve(rows[query.offer_id] ?? null),
        }),
      }));
      const registry = { providerFor: jest.fn(() => provider) };
      return new AffiliateTrackingService(
        new MongoAffiliateCatalogueAdapter({ findOne } as never, {} as never),
        registry as never,
        undefined,
        undefined,
      );
    }

    it('given the page times out and the only default row is legacy, then the legacy link is served with no new mint', async () => {
      const createAffiliate = jest.fn(async (input: { deeplink: string }) => {
        if (input.deeplink) throw pageTimeout();
        return { deeplink: LEGACY_LINK };
      });
      const { provider, service } = legacyProvider(createAffiliate);
      const affiliate = serviceFor(provider, { 5031: involveOffer() });

      await expect(
        affiliate.mintForUserWithinBudget(involveRequest, userId, 1500),
      ).resolves.toEqual({ status: 'ready', deeplink: LEGACY_LINK });

      expect(createAffiliate).toHaveBeenCalledTimes(1);
      expect(service.readCachedDestinationForUser).toHaveBeenCalledWith(
        { offer_id: 5031, merchant_id: 103877, deeplink: '' },
        userId,
      );
    });

    it('given the page refusal settles after the budget and the only default row is legacy, then the poll reads the legacy link', async () => {
      let refusePage: (error: unknown) => void = () => undefined;
      const pageMint = new Promise<never>((_resolve, reject) => {
        refusePage = reject;
      });
      const createAffiliate = jest.fn((input: { deeplink: string }) =>
        input.deeplink ? pageMint : Promise.resolve({ deeplink: LEGACY_LINK }),
      );
      const { provider, recordTap } = legacyProvider(createAffiliate);
      const affiliate = serviceFor(provider, { 5031: involveOffer() });

      await expect(
        affiliate.mintForUserWithinBudget(involveRequest, userId, 20),
      ).resolves.toEqual({ status: 'pending' });
      refusePage(pageRefusal());
      await new Promise((resolve) => setTimeout(resolve, 0));

      await expect(
        affiliate.readMintStatus(involveRequest, userId),
      ).resolves.toEqual({ status: 'ready', deeplink: LEGACY_LINK });
      // The background fallback recorded the tap once; the poll records none.
      expect(recordTap).toHaveBeenCalledTimes(1);
    });

    it('given the page attempt is rationed and the only default row is legacy, then the legacy link is served without a second mint', async () => {
      const createAffiliate = jest.fn(async (input: { deeplink: string }) => {
        if (input.deeplink) throw pageRationed();
        return { deeplink: LEGACY_LINK };
      });
      const { provider } = legacyProvider(createAffiliate);
      const affiliate = serviceFor(provider, { 5031: involveOffer() });

      await expect(
        affiliate.mintForUser(involveRequest, userId),
      ).resolves.toEqual({ deeplink: LEGACY_LINK });

      // The cache-only read serves the legacy row before any full default mint.
      expect(createAffiliate).toHaveBeenCalledTimes(1);
    });

    it('given the page times out and the cached default is served, then the served row records the tap once', async () => {
      const recordTap = jest.fn();
      const provider = providerStub({
        readCachedDestinationLink: jest.fn(
          async ({ targetUrl }: { targetUrl?: string }) =>
            targetUrl ? null : { deeplink: DEFAULT_LINK, recordTap },
        ),
        mintTrackingLink: jest.fn(
          async ({ targetUrl }: { targetUrl?: string }) => {
            if (targetUrl) {
              throw new BadGatewayException({
                code: 'OPTIMISE_UPSTREAM_ERROR',
                upstreamStatusCode: 0,
              });
            }
            return { deeplink: DEFAULT_LINK };
          },
        ),
      });
      const { service } = build(
        { 5031: optimiseOffer() },
        { optimise: provider },
      );

      await expect(service.mintForUser(mintRequest, userId)).resolves.toEqual({
        deeplink: DEFAULT_LINK,
      });
      expect(recordTap).toHaveBeenCalledTimes(1);
    });
  });

  describe('backup off and the budget gate (#3054 review round 2)', () => {
    const DEFAULT_LINK = 'https://tracking.example/default-link';
    const involveRequest: CreateTrackingLinkDto = {
      ...mintRequest,
      source: 'involve',
    };
    const partnerRefusal = () =>
      new BadGatewayException({
        message:
          "We couldn't start cashback tracking for this shop. Please try again later.",
        code: 'PROVIDER_REJECTED',
        upstreamStatusCode: 500,
      });
    const optimiseFailure = (upstreamStatusCode: number) =>
      new BadGatewayException({
        code: 'OPTIMISE_UPSTREAM_ERROR',
        upstreamStatusCode,
      });

    it('given the partner refuses the page late in the budget and the backup is off, then the default link is still tried on a pollable provider', async () => {
      const provider = providerStub({
        readCachedTrackingLink: jest.fn().mockResolvedValue(null),
        mintTrackingLink: jest.fn(({ targetUrl }: { targetUrl?: string }) =>
          targetUrl
            ? new Promise((_resolve, reject) => {
                setTimeout(() => reject(partnerRefusal()), 400);
              })
            : Promise.resolve({ deeplink: DEFAULT_LINK }),
        ),
      });
      const { service } = build(
        { 5031: optimiseOffer({ source: 'involve' }) },
        { involve: provider },
      );

      await expect(
        service.mintForUserWithinBudget(involveRequest, userId, 600),
      ).resolves.toEqual({ status: 'ready', deeplink: DEFAULT_LINK });
      expect(mintedDestinations(provider)).toEqual([PAGE, DEFAULT]);
    });

    it('given the partner refuses the page late in the budget and the backup is off, then the default link is still tried on a blocking provider', async () => {
      const provider = providerStub({
        mintTrackingLink: jest.fn(({ targetUrl }: { targetUrl?: string }) =>
          targetUrl
            ? new Promise((_resolve, reject) => {
                setTimeout(() => reject(optimiseFailure(400)), 400);
              })
            : Promise.resolve({ deeplink: DEFAULT_LINK }),
        ),
      });
      const { service } = build(
        { 5031: optimiseOffer() },
        { optimise: provider },
      );

      await expect(
        service.mintForUserWithinBudget(mintRequest, userId, 600),
      ).resolves.toEqual({ status: 'ready', deeplink: DEFAULT_LINK });
      expect(mintedDestinations(provider)).toEqual([PAGE, DEFAULT]);
    });
  });

  describe('classification and log (#3054 review round 2)', () => {
    const DEFAULT_LINK = 'https://tracking.example/default-link';
    const involveRequest: CreateTrackingLinkDto = {
      ...mintRequest,
      source: 'involve',
    };
    const optimiseFailure = (upstreamStatusCode: number) =>
      new BadGatewayException({
        code: 'OPTIMISE_UPSTREAM_ERROR',
        upstreamStatusCode,
      });

    it('given the partner answers PROVIDER_PROGRAM_UNAVAILABLE for the page, then the default is served and the page is not skipped for the day', async () => {
      const provider = providerStub({
        readCachedTrackingLink: jest.fn().mockResolvedValue(null),
        mintTrackingLink: jest.fn(
          async ({ targetUrl }: { targetUrl?: string }) => {
            if (targetUrl) {
              throw new UnprocessableEntityException({
                message:
                  'This cashback program is not available right now. Please try another shop.',
                code: 'PROVIDER_PROGRAM_UNAVAILABLE',
              });
            }
            return { deeplink: DEFAULT_LINK };
          },
        ),
      });
      const { service } = build(
        { 5031: optimiseOffer({ source: 'involve' }) },
        { involve: provider },
      );

      await expect(
        service.mintForUser(involveRequest, userId),
      ).resolves.toMatchObject({ deeplink: DEFAULT_LINK });
      await expect(
        service.mintForUser(involveRequest, userId),
      ).resolves.toMatchObject({ deeplink: DEFAULT_LINK });

      expect(mintedDestinations(provider)).toEqual([
        PAGE,
        DEFAULT,
        PAGE,
        DEFAULT,
      ]);
    });

    it.each([401, 403, 429])(
      'given AccessTrade or Optimise refuses the page with upstream %i, then the page error is the answer and the page is not retried with the default',
      async (upstreamStatusCode) => {
        const provider = providerStub({
          mintTrackingLink: jest.fn(
            async ({ targetUrl }: { targetUrl?: string }) => {
              if (targetUrl) throw optimiseFailure(upstreamStatusCode);
              return { deeplink: DEFAULT_LINK };
            },
          ),
        });
        const { service } = build(
          { 5031: optimiseOffer() },
          { optimise: provider },
        );

        await expect(
          service.mintForUser(mintRequest, userId),
        ).rejects.toMatchObject({ status: 502 });
        expect(mintedDestinations(provider)).toEqual([PAGE]);
      },
    );

    it('given the partner refuses the page with upstream 400, then the refusal line names the upstream status', async () => {
      const provider = providerStub({
        mintTrackingLink: jest.fn(
          async ({ targetUrl }: { targetUrl?: string }) => {
            if (targetUrl) throw optimiseFailure(400);
            return { deeplink: DEFAULT_LINK };
          },
        ),
      });
      const { service } = build(
        { 5031: optimiseOffer() },
        { optimise: provider },
      );

      await expect(
        service.mintForUser(mintRequest, userId),
      ).resolves.toMatchObject({ deeplink: DEFAULT_LINK });
      expect(shopNowLogs()[0]).toContain('upstream 400');
    });
  });
});
