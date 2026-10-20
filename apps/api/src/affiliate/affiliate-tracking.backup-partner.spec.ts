import {
  BadGatewayException,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { AffiliateTrackingService } from './affiliate-tracking.service';
import { BACKUP_PARTNER_ENABLED_ENV } from './backup-partner';

/**
 * #2880 — same-tap backup partner on `/affiliate/tracking-link`.
 *
 * When the primary partner cannot make the link at all (partner error, timeout,
 * programme paused), the SAME request tries the backup link of the same brand
 * and country once, inside the member's redirect budget. Never after a success
 * or a pending mint, never twice for one tap.
 */
describe('AffiliateTrackingService backup partner (#2880)', () => {
  const userId = '68bf99fed9667685c1637607';
  const primaryRequest = {
    source: 'involve' as const,
    offer_id: 4648,
    merchant_id: 11,
    deeplink: '',
  };
  const backupTarget = {
    source: 'accesstrade' as const,
    offer_id: 520,
    merchant_id: 22,
    deeplink: '',
  };
  const PRIMARY_LINK = 'https://invol.co/primary';
  const BACKUP_LINK = 'https://atsrv.example/backup';

  const previousFlag = process.env[BACKUP_PARTNER_ENABLED_ENV];
  beforeEach(() => {
    process.env[BACKUP_PARTNER_ENABLED_ENV] = '1';
  });
  afterAll(() => {
    if (previousFlag === undefined)
      delete process.env[BACKUP_PARTNER_ENABLED_ENV];
    else process.env[BACKUP_PARTNER_ENABLED_ENV] = previousFlag;
  });

  type ProviderStub = {
    isEnabled: () => boolean;
    mintTrackingLink: jest.Mock;
    isTrustedTrackingLink: () => boolean;
    readCachedTrackingLink?: jest.Mock;
  };

  function provider(
    mint: () => Promise<{ deeplink: string }>,
    opts: { pollable?: boolean; cached?: string | null } = {},
  ): ProviderStub {
    const stub: ProviderStub = {
      isEnabled: () => true,
      mintTrackingLink: jest.fn(mint),
      isTrustedTrackingLink: () => true,
    };
    if (opts.pollable ?? false) {
      stub.readCachedTrackingLink = jest
        .fn()
        .mockResolvedValue(opts.cached ? { deeplink: opts.cached } : null);
    }
    return stub;
  }

  function build(opts: {
    primary?: ProviderStub;
    backup?: ProviderStub;
    primaryInactive?: boolean;
    backupFound?: boolean;
    recentFailure?: boolean;
  }) {
    const primary =
      opts.primary ??
      provider(() => Promise.resolve({ deeplink: PRIMARY_LINK }), {
        pollable: true,
      });
    const backup =
      opts.backup ?? provider(() => Promise.resolve({ deeplink: BACKUP_LINK }));
    const rows: Record<number, Record<string, unknown>> = {
      4648: {
        source: 'involve',
        offer_id: 4648,
        merchant_id: 11,
        tracking_link: 'https://invol.co/lazada',
        merchant_domains: ['lazada.co.th'],
      },
      520: {
        source: 'accesstrade',
        offer_id: 520,
        merchant_id: 22,
        tracking_link: 'https://atsrv.example/c/520',
        merchant_domains: ['lazada.co.th'],
      },
    };
    const offerModel = {
      findOne: jest.fn((filter: Record<string, unknown>) => {
        const row = rows[filter.offer_id as number] ?? null;
        const activeQuery = 'disabled' in filter;
        const hidden =
          activeQuery && opts.primaryInactive && filter.offer_id === 4648;
        return {
          select: () => ({ lean: () => Promise.resolve(hidden ? null : row) }),
        };
      }),
    };
    const providers = {
      providerFor: (source: string) =>
        source === 'involve'
          ? primary
          : source === 'accesstrade'
            ? backup
            : undefined,
    };
    const taps = {
      recordSuccess: jest.fn(),
      recordFailure: jest.fn(),
      observe: jest.fn((ctx: unknown, work: Promise<unknown>) =>
        Promise.resolve(work).then(
          (v) => {
            taps.recordSuccess(ctx);
            return v;
          },
          (e) => {
            taps.recordFailure(ctx, e);
            throw e;
          },
        ),
      ),
      hasRecentFailure: jest.fn().mockResolvedValue(opts.recentFailure ?? true),
    };
    const resolver = {
      findBackup: jest
        .fn()
        .mockResolvedValue(opts.backupFound === false ? null : backupTarget),
    };
    const service = new AffiliateTrackingService(
      offerModel as never,
      providers as never,
      taps as never,
      resolver as never,
    );
    return { service, primary, backup, taps, resolver };
  }

  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it('sends the member through the backup partner when the primary partner errors', async () => {
    const primary = provider(
      () =>
        Promise.reject(
          new BadGatewayException({ code: 'PROVIDER_UNAVAILABLE' }),
        ),
      { pollable: true },
    );
    const { service, backup, taps, resolver } = build({ primary });

    await expect(
      service.mintForUserWithinBudget(primaryRequest, userId, 1_500),
    ).resolves.toEqual({ status: 'ready', deeplink: BACKUP_LINK });
    await settle();

    expect(resolver.findBackup).toHaveBeenCalledWith(
      primaryRequest,
      expect.any(Number),
    );
    expect(backup.mintTrackingLink).toHaveBeenCalledTimes(1);
    expect(backup.mintTrackingLink).toHaveBeenCalledWith({
      userId,
      offerId: 520,
      merchantId: 22,
      targetUrl: undefined,
    });
    // Both attempts are recorded, each under its own partner and flow.
    expect(taps.recordFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        flow: 'affiliate_tracking_link',
        partner: 'involve',
        offerId: 4648,
      }),
      expect.any(BadGatewayException),
    );
    expect(taps.recordSuccess).toHaveBeenCalledWith(
      expect.objectContaining({
        flow: 'affiliate_tracking_link_backup',
        partner: 'accesstrade',
        offerId: 520,
        merchantId: 22,
      }),
    );
  });

  it('does nothing new while the flag is off', async () => {
    delete process.env[BACKUP_PARTNER_ENABLED_ENV];
    const error = new BadGatewayException({ code: 'PROVIDER_UNAVAILABLE' });
    const primary = provider(() => Promise.reject(error), { pollable: true });
    const { service, backup, resolver } = build({ primary });

    await expect(
      service.mintForUserWithinBudget(primaryRequest, userId, 1_500),
    ).rejects.toBe(error);
    expect(resolver.findBackup).not.toHaveBeenCalled();
    expect(backup.mintTrackingLink).not.toHaveBeenCalled();
  });

  it('never retries a success', async () => {
    const { service, backup, resolver } = build({});
    await expect(
      service.mintForUserWithinBudget(primaryRequest, userId, 1_500),
    ).resolves.toEqual({ status: 'ready', deeplink: PRIMARY_LINK });
    expect(resolver.findBackup).not.toHaveBeenCalled();
    expect(backup.mintTrackingLink).not.toHaveBeenCalled();
  });

  it('never starts a backup while the primary mint is still pending, even if it fails later', async () => {
    let failPrimary!: (e: unknown) => void;
    const primary = provider(
      () =>
        new Promise((_resolve, reject) => {
          failPrimary = reject;
        }),
      { pollable: true },
    );
    const { service, backup, resolver } = build({ primary });

    await expect(
      service.mintForUserWithinBudget(primaryRequest, userId, 20),
    ).resolves.toEqual({ status: 'pending' });
    failPrimary(new BadGatewayException({ code: 'PROVIDER_UNAVAILABLE' }));
    await settle();

    expect(resolver.findBackup).not.toHaveBeenCalled();
    expect(backup.mintTrackingLink).not.toHaveBeenCalled();
  });

  it('keeps the original answer for a failure that is not the partner (e.g. a ledger conflict)', async () => {
    const error = new ServiceUnavailableException(
      'Affiliate mint is still pending; retry later',
    );
    const primary = provider(() => Promise.reject(error), { pollable: true });
    const { service, backup, resolver } = build({ primary });

    await expect(
      service.mintForUserWithinBudget(primaryRequest, userId, 1_500),
    ).rejects.toBe(error);
    expect(resolver.findBackup).not.toHaveBeenCalled();
    expect(backup.mintTrackingLink).not.toHaveBeenCalled();
  });

  it('answers with the primary error when there is no backup link', async () => {
    const error = new BadGatewayException({ code: 'PROVIDER_UNAVAILABLE' });
    const primary = provider(() => Promise.reject(error), { pollable: true });
    const { service, backup } = build({ primary, backupFound: false });

    await expect(
      service.mintForUserWithinBudget(primaryRequest, userId, 1_500),
    ).rejects.toBe(error);
    expect(backup.mintTrackingLink).not.toHaveBeenCalled();
  });

  it('answers with the primary error, and records both failures, when the backup fails too', async () => {
    const error = new BadGatewayException({ code: 'PROVIDER_UNAVAILABLE' });
    const backupError = new BadGatewayException({
      code: 'ACCESSTRADE_UPSTREAM_ERROR',
    });
    const primary = provider(() => Promise.reject(error), { pollable: true });
    const backup = provider(() => Promise.reject(backupError));
    const { service, taps } = build({ primary, backup });

    await expect(
      service.mintForUserWithinBudget(primaryRequest, userId, 1_500),
    ).rejects.toBe(error);
    await settle();

    expect(backup.mintTrackingLink).toHaveBeenCalledTimes(1);
    expect(taps.recordFailure).toHaveBeenCalledWith(
      expect.objectContaining({ flow: 'affiliate_tracking_link' }),
      error,
    );
    expect(taps.recordFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        flow: 'affiliate_tracking_link_backup',
        partner: 'accesstrade',
      }),
      backupError,
    );
  });

  it('uses the backup when the primary programme is paused in the catalogue', async () => {
    const { service, primary, backup, taps } = build({ primaryInactive: true });

    await expect(
      service.mintForUserWithinBudget(primaryRequest, userId, 1_500),
    ).resolves.toEqual({ status: 'ready', deeplink: BACKUP_LINK });
    expect(primary.mintTrackingLink).not.toHaveBeenCalled();
    expect(backup.mintTrackingLink).toHaveBeenCalledTimes(1);
    expect(taps.recordFailure).toHaveBeenCalledWith(
      expect.objectContaining({ flow: 'affiliate_tracking_link' }),
      expect.any(BadRequestException),
    );
  });

  it('does not start a backup once the redirect budget is spent', async () => {
    const error = new BadGatewayException({ code: 'PROVIDER_UNAVAILABLE' });
    // A blocking (non-pollable) primary that fails only after the budget.
    const primary = provider(
      () =>
        new Promise((_resolve, reject) => setTimeout(() => reject(error), 60)),
    );
    const { service, backup, resolver } = build({ primary });

    await expect(
      service.mintForUserWithinBudget(primaryRequest, userId, 50),
    ).rejects.toBe(error);
    expect(resolver.findBackup).not.toHaveBeenCalled();
    expect(backup.mintTrackingLink).not.toHaveBeenCalled();
  });

  it('answers pending when a pollable backup outlives the remaining budget', async () => {
    const primary = provider(() =>
      Promise.reject(new BadGatewayException({ code: 'PROVIDER_UNAVAILABLE' })),
    );
    const backup = provider(() => new Promise(() => undefined), {
      pollable: true,
    });
    const { service } = build({ primary, backup });

    await expect(
      service.mintForUserWithinBudget(primaryRequest, userId, 400),
    ).resolves.toEqual({ status: 'pending' });
  });

  it('answers with the primary error when a blocking backup outlives the remaining budget', async () => {
    const error = new BadGatewayException({ code: 'PROVIDER_UNAVAILABLE' });
    const primary = provider(() => Promise.reject(error));
    const backup = provider(() => new Promise(() => undefined));
    const { service } = build({ primary, backup });

    const started = Date.now();
    await expect(
      service.mintForUserWithinBudget(primaryRequest, userId, 400),
    ).rejects.toBe(error);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('mints the backup once for concurrent requests of the same tap', async () => {
    const primary = provider(
      () =>
        Promise.reject(
          new BadGatewayException({ code: 'PROVIDER_UNAVAILABLE' }),
        ),
      { pollable: true },
    );
    let finish!: (v: { deeplink: string }) => void;
    const backup = provider(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { service } = build({ primary, backup });

    const a = service.mintForUserWithinBudget(primaryRequest, userId, 1_500);
    const b = service.mintForUserWithinBudget(primaryRequest, userId, 1_500);
    await settle();
    await settle();
    finish({ deeplink: BACKUP_LINK });

    await expect(a).resolves.toEqual({
      status: 'ready',
      deeplink: BACKUP_LINK,
    });
    await expect(b).resolves.toEqual({
      status: 'ready',
      deeplink: BACKUP_LINK,
    });
    expect(backup.mintTrackingLink).toHaveBeenCalledTimes(1);
  });

  it("records the member's app build on the backup tap too (#3096)", async () => {
    const primary = provider(
      () =>
        Promise.reject(
          new BadGatewayException({ code: 'PROVIDER_UNAVAILABLE' }),
        ),
      { pollable: true },
    );
    const { service, taps } = build({ primary });
    const client = { platform: 'ios' as const, version: '1.0.10' };

    await expect(
      service.mintForUserWithinBudget(primaryRequest, userId, 1_500, client),
    ).resolves.toEqual({ status: 'ready', deeplink: BACKUP_LINK });
    await settle();

    expect(taps.recordFailure).toHaveBeenCalledWith(
      expect.objectContaining({ flow: 'affiliate_tracking_link', client }),
      expect.any(BadGatewayException),
    );
    expect(taps.recordSuccess).toHaveBeenCalledWith(
      expect.objectContaining({
        flow: 'affiliate_tracking_link_backup',
        client,
      }),
    );
  });

  it('answers with the primary error by the deadline when the backup lookup hangs', async () => {
    const error = new BadGatewayException({ code: 'PROVIDER_UNAVAILABLE' });
    const primary = provider(() => Promise.reject(error));
    const { service, backup, resolver } = build({ primary });
    resolver.findBackup.mockReturnValue(new Promise(() => undefined));

    const started = Date.now();
    await expect(
      service.mintForUserWithinBudget(primaryRequest, userId, 400),
    ).rejects.toBe(error);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(backup.mintTrackingLink).not.toHaveBeenCalled();
  });

  it('never mints a backup link without the member id that tags it', async () => {
    const error = new BadGatewayException({ code: 'PROVIDER_UNAVAILABLE' });
    const primary = provider(() => Promise.reject(error));
    const { service, backup, resolver } = build({ primary });

    for (const missing of ['', '   ', undefined]) {
      await expect(
        service.mintForUserWithinBudget(
          primaryRequest,
          missing as unknown as string,
          1_500,
        ),
      ).rejects.toBe(error);
    }
    expect(resolver.findBackup).not.toHaveBeenCalled();
    expect(backup.mintTrackingLink).not.toHaveBeenCalled();
  });

  describe('with the flag off (unset, or anything but "1")', () => {
    it.each([undefined, '0', 'true', ' 1 '])(
      'BACKUP_PARTNER_ENABLED=%p: a partner failure answers exactly as before',
      async (value) => {
        if (value === undefined) delete process.env[BACKUP_PARTNER_ENABLED_ENV];
        else process.env[BACKUP_PARTNER_ENABLED_ENV] = value;
        const error = new BadGatewayException({
          code: 'PROVIDER_UNAVAILABLE',
        });
        const primary = provider(() => Promise.reject(error));
        const { service, backup, resolver, taps } = build({ primary });

        await expect(
          service.mintForUserWithinBudget(primaryRequest, userId, 1_500),
        ).rejects.toBe(error);
        await settle();

        expect(resolver.findBackup).not.toHaveBeenCalled();
        expect(backup.mintTrackingLink).not.toHaveBeenCalled();
        // One tap row, the primary's, as before #2880.
        expect(taps.recordFailure).toHaveBeenCalledTimes(1);
        expect(taps.recordSuccess).not.toHaveBeenCalled();
        expect(taps.hasRecentFailure).not.toHaveBeenCalled();
      },
    );

    it('a programme paused in the catalogue answers exactly as before', async () => {
      delete process.env[BACKUP_PARTNER_ENABLED_ENV];
      const { service, primary, backup, resolver, taps } = build({
        primaryInactive: true,
      });

      await expect(
        service.mintForUserWithinBudget(primaryRequest, userId, 1_500),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(primary.mintTrackingLink).not.toHaveBeenCalled();
      expect(resolver.findBackup).not.toHaveBeenCalled();
      expect(backup.mintTrackingLink).not.toHaveBeenCalled();
      expect(taps.recordFailure).toHaveBeenCalledTimes(1);
    });

    it('a pending primary still answers pending', async () => {
      delete process.env[BACKUP_PARTNER_ENABLED_ENV];
      const primary = provider(() => new Promise(() => undefined), {
        pollable: true,
      });
      const { service, backup, resolver } = build({ primary });

      await expect(
        service.mintForUserWithinBudget(primaryRequest, userId, 20),
      ).resolves.toEqual({ status: 'pending' });
      expect(resolver.findBackup).not.toHaveBeenCalled();
      expect(backup.mintTrackingLink).not.toHaveBeenCalled();
    });

    it("a status poll on a paused primary throws the primary's error", async () => {
      delete process.env[BACKUP_PARTNER_ENABLED_ENV];
      const { service, resolver, taps } = build({ primaryInactive: true });

      await expect(
        service.readMintStatus(primaryRequest, userId),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(resolver.findBackup).not.toHaveBeenCalled();
      expect(taps.hasRecentFailure).not.toHaveBeenCalled();
    });
  });

  describe('status poll', () => {
    it("returns the backup's link when the primary just failed and the backup has minted", async () => {
      const primary = provider(() => Promise.resolve({ deeplink: 'x' }), {
        pollable: true,
        cached: null,
      });
      const backup = provider(() => Promise.resolve({ deeplink: 'y' }), {
        pollable: true,
        cached: BACKUP_LINK,
      });
      const { service, taps } = build({ primary, backup });

      await expect(
        service.readMintStatus(primaryRequest, userId),
      ).resolves.toEqual({
        status: 'ready',
        deeplink: BACKUP_LINK,
      });
      expect(taps.hasRecentFailure).toHaveBeenCalledWith(
        userId,
        'involve',
        4648,
        expect.any(Number),
      );
      expect(backup.mintTrackingLink).not.toHaveBeenCalled();
    });

    it('still reads the backup when the primary programme is paused', async () => {
      const backup = provider(() => Promise.resolve({ deeplink: 'y' }), {
        pollable: true,
        cached: BACKUP_LINK,
      });
      const { service } = build({ backup, primaryInactive: true });

      await expect(
        service.readMintStatus(primaryRequest, userId),
      ).resolves.toEqual({
        status: 'ready',
        deeplink: BACKUP_LINK,
      });
    });

    it('stays on the primary when it did not fail recently', async () => {
      const primary = provider(() => Promise.resolve({ deeplink: 'x' }), {
        pollable: true,
        cached: null,
      });
      const backup = provider(() => Promise.resolve({ deeplink: 'y' }), {
        pollable: true,
        cached: BACKUP_LINK,
      });
      const { service } = build({ primary, backup, recentFailure: false });

      await expect(
        service.readMintStatus(primaryRequest, userId),
      ).resolves.toEqual({
        status: 'pending',
      });
    });

    it('stays on the primary while the flag is off', async () => {
      delete process.env[BACKUP_PARTNER_ENABLED_ENV];
      const primary = provider(() => Promise.resolve({ deeplink: 'x' }), {
        pollable: true,
        cached: null,
      });
      const backup = provider(() => Promise.resolve({ deeplink: 'y' }), {
        pollable: true,
        cached: BACKUP_LINK,
      });
      const { service, resolver } = build({ primary, backup });

      await expect(
        service.readMintStatus(primaryRequest, userId),
      ).resolves.toEqual({
        status: 'pending',
      });
      expect(resolver.findBackup).not.toHaveBeenCalled();
    });
  });
});
