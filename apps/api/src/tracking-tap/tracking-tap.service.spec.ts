import {
  BadRequestException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import {
  TRACKING_TAP_FLOWS,
  TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
  TRACKING_TAP_RESULT_TIME_INDEX,
  TRACKING_TAP_RETENTION_SECONDS,
  TRACKING_TAP_TTL_INDEX,
  TrackingTapSchema,
} from './schemas/tracking-tap.schema';
import {
  TRACKING_TAP_MAX_IN_FLIGHT,
  TrackingTapService,
  describeTapFailure,
} from './tracking-tap.service';

const USER = new Types.ObjectId().toHexString();

function build(
  opts: {
    create?: jest.Mock;
    countries?: string[] | null;
    offerLookup?: jest.Mock;
  } = {},
) {
  const create = opts.create ?? jest.fn().mockResolvedValue({});
  const lean = jest
    .fn()
    .mockResolvedValue(
      opts.countries === null
        ? null
        : { countries_iso: opts.countries ?? ['TH'] },
    );
  const offerLookup =
    opts.offerLookup ??
    jest.fn(() => ({
      select: () => ({ maxTimeMS: () => ({ lean }) }),
    }));
  const service = new TrackingTapService(
    { create } as never,
    { findOne: offerLookup } as never,
  );
  return { service, create, offerLookup };
}

describe('TrackingTapService (#2873)', () => {
  it('appends one success row with member, offer, partner, country and latency', async () => {
    const { service, create } = build();
    service.recordSuccess({
      flow: 'involve_xtra_click',
      partner: 'involve',
      userId: USER,
      offerId: 4648,
      merchantId: 99,
      shopId: 'shop-1',
      startedAtMs: Date.now() - 25,
    });
    await service.flush();

    expect(create).toHaveBeenCalledTimes(1);
    const row = create.mock.calls[0][0];
    expect(row).toMatchObject({
      flow: 'involve_xtra_click',
      partner: 'involve',
      offer_id: 4648,
      merchant_id: 99,
      shop_id: 'shop-1',
      countries: ['TH'],
      result: 'success',
    });
    expect(String(row.user_id)).toBe(USER);
    expect(row.occurred_at).toBeInstanceOf(Date);
    expect(row.latency_ms).toBeGreaterThanOrEqual(0);
    expect(row.failure_code).toBeUndefined();
    expect(row.http_status).toBeUndefined();
  });

  it('records a failure with its code, customer status and partner status', async () => {
    const { service, create } = build();
    service.recordFailure(
      {
        flow: 'gototrack_activate',
        partner: 'involve',
        userId: USER,
        offerId: 1,
      },
      new HttpException(
        { code: 'GOGOSENSE_UPSTREAM_UNAVAILABLE', upstreamStatusCode: 503 },
        502,
      ),
    );
    await service.flush();
    expect(create.mock.calls[0][0]).toMatchObject({
      result: 'failure',
      failure_code: 'GOGOSENSE_UPSTREAM_UNAVAILABLE',
      http_status: 502,
      upstream_status: 503,
    });
  });

  it('never stores URLs, messages or emails from the error or context', async () => {
    const { service, create } = build();
    service.recordFailure(
      {
        flow: 'affiliate_tracking_link',
        partner: 'optimise',
        userId: USER,
        offerId: 7,
      },
      new BadRequestException(
        'deeplink https://shopee.co.th/product?uid=someone@example.com rejected',
      ),
    );
    await service.flush();
    const serialized = JSON.stringify(create.mock.calls[0][0]);
    expect(serialized).not.toMatch(/https?:/);
    expect(serialized).not.toMatch(/example\.com/);
    expect(create.mock.calls[0][0].failure_code).toBe('HTTP_400');
  });

  it('observe() returns the original value and records success', async () => {
    const { service, create } = build();
    await expect(
      service.observe(
        {
          flow: 'sponsor_go',
          partner: 'accesstrade',
          userId: USER,
          offerId: 520,
        },
        Promise.resolve('value'),
      ),
    ).resolves.toBe('value');
    await service.flush();
    expect(create.mock.calls[0][0].result).toBe('success');
  });

  it('observe() rethrows the original error unchanged and records failure', async () => {
    const { service, create } = build();
    const error = new ServiceUnavailableException('down');
    await expect(
      service.observe(
        { flow: 'sponsor_go', partner: 'involve', userId: USER },
        Promise.reject(error),
      ),
    ).rejects.toBe(error);
    await service.flush();
    expect(create.mock.calls[0][0]).toMatchObject({
      result: 'failure',
      http_status: 503,
    });
  });

  it('swallows a failed insert: nothing throws and nothing rejects', async () => {
    const { service } = build({
      create: jest.fn().mockRejectedValue(new Error('mongo down')),
    });
    expect(() =>
      service.recordSuccess({ flow: 'sponsor_go', partner: 'involve' }),
    ).not.toThrow();
    await expect(service.flush()).resolves.toBeUndefined();
  });

  it('swallows a synchronously throwing model', async () => {
    const { service } = build({
      create: jest.fn(() => {
        throw new Error('boom');
      }),
    });
    expect(() =>
      service.recordSuccess({ flow: 'sponsor_go', partner: 'involve' }),
    ).not.toThrow();
    await expect(service.flush()).resolves.toBeUndefined();
  });

  it('still records the tap when the country lookup fails', async () => {
    const { service, create } = build({
      offerLookup: jest.fn(() => {
        throw new Error('lookup down');
      }),
    });
    service.recordSuccess({
      flow: 'involve_create_affiliate',
      partner: 'involve',
      offerId: 1,
    });
    await service.flush();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].countries).toBeUndefined();
  });

  it('caches the country per partner+offer so repeat taps do not re-query', async () => {
    const { service, offerLookup } = build();
    for (let i = 0; i < 3; i += 1) {
      service.recordSuccess({
        flow: 'involve_create_affiliate',
        partner: 'involve',
        offerId: 5031,
      });
      await service.flush();
    }
    expect(offerLookup).toHaveBeenCalledTimes(1);
  });

  it('drops writes beyond the in-flight cap instead of queueing unbounded work', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const create = jest.fn(() => gate);
    const { service } = build({ create });
    for (let i = 0; i < TRACKING_TAP_MAX_IN_FLIGHT + 25; i += 1) {
      service.recordSuccess({ flow: 'sponsor_go', partner: 'involve' });
    }
    // Country lookup is skipped (no offerId), so every accepted write is
    // already waiting on `create`.
    await new Promise((resolve) => setImmediate(resolve));
    expect(create).toHaveBeenCalledTimes(TRACKING_TAP_MAX_IN_FLIGHT);
    release();
    await service.flush();
  });

  it('ignores a malformed user id rather than failing the write', async () => {
    const { service, create } = build();
    service.recordSuccess({
      flow: 'involve_create_affiliate',
      partner: 'involve',
      userId: 'not-an-object-id',
    });
    await service.flush();
    expect(create.mock.calls[0][0].user_id).toBeUndefined();
  });
});

describe('describeTapFailure', () => {
  it('uses a string `code` from the HttpException body', () => {
    expect(
      describeTapFailure(
        new BadRequestException({ code: 'OFFER_NOT_AVAILABLE', message: 'x' }),
      ),
    ).toEqual({ failure_code: 'OFFER_NOT_AVAILABLE', http_status: 400 });
  });

  it('rejects a code that is not a plain token', () => {
    expect(
      describeTapFailure(new HttpException({ code: 'has spaces/and:url' }, 409))
        .failure_code,
    ).toBe('HTTP_409');
  });

  it('maps a non-HTTP error to 500 and keeps a provider status', () => {
    const error = Object.assign(new Error('socket hang up'), {
      response: { status: 429 },
    });
    expect(describeTapFailure(error)).toEqual({
      failure_code: 'UNEXPECTED_ERROR',
      http_status: 500,
      upstream_status: 429,
    });
  });
});

describe('TrackingTapSchema indexes', () => {
  const indexes = TrackingTapSchema.indexes();
  const byName = (name: string) =>
    indexes.find(([, options]) => options?.name === name);

  it('expires rows after 90 days', () => {
    const ttl = byName(TRACKING_TAP_TTL_INDEX);
    expect(ttl?.[0]).toEqual({ occurred_at: 1 });
    expect(ttl?.[1]?.expireAfterSeconds).toBe(TRACKING_TAP_RETENTION_SECONDS);
    expect(TRACKING_TAP_RETENTION_SECONDS).toBe(90 * 24 * 60 * 60);
  });

  it('serves the daily failure report and the per-member window', () => {
    expect(byName(TRACKING_TAP_RESULT_TIME_INDEX)?.[0]).toEqual({
      result: 1,
      occurred_at: 1,
    });
    expect(byName(TRACKING_TAP_MEMBER_OFFER_TIME_INDEX)?.[0]).toEqual({
      user_id: 1,
      offer_id: 1,
      occurred_at: -1,
    });
  });

  it('has no field that could hold a destination URL', () => {
    const paths = Object.keys(TrackingTapSchema.paths);
    expect(paths.filter((p) => /url|deeplink|link|email/i.test(p))).toEqual([]);
  });
});

describe('TrackingTapService.hasRecentFailure (#2880)', () => {
  function buildWith(findOne: jest.Mock) {
    return new TrackingTapService(
      { create: jest.fn(), findOne } as never,
      { findOne: jest.fn() } as never,
    );
  }

  function latestRow(row: Record<string, unknown> | null) {
    const chain = {
      sort: jest.fn(() => chain),
      select: jest.fn(() => chain),
      maxTimeMS: jest.fn(() => chain),
      lean: jest.fn(() => Promise.resolve(row)),
    };
    return chain;
  }

  it("reads the member's latest primary tap on that offer inside the window", async () => {
    const chain = latestRow({ result: 'failure' });
    const findOne = jest.fn(() => chain);
    const service = buildWith(findOne);

    await expect(
      service.hasRecentFailure(USER, 'accesstrade', 520, 30_000),
    ).resolves.toBe(true);

    const filter = (findOne.mock.calls[0] as unknown[])[0] as Record<
      string,
      unknown
    >;
    expect(String(filter.user_id)).toBe(USER);
    expect(filter).toMatchObject({
      offer_id: 520,
      partner: 'accesstrade',
      flow: 'affiliate_tracking_link',
    });
    const since = (filter.occurred_at as { $gte: Date }).$gte.getTime();
    expect(Date.now() - since).toBeGreaterThanOrEqual(30_000);
    expect(Date.now() - since).toBeLessThan(31_000);
    expect(chain.sort).toHaveBeenCalledWith({ occurred_at: -1 });
  });

  it('is false when the latest tap succeeded or there is none', async () => {
    await expect(
      buildWith(
        jest.fn(() => latestRow({ result: 'success' })),
      ).hasRecentFailure(USER, 'involve', 4648, 30_000),
    ).resolves.toBe(false);
    await expect(
      buildWith(jest.fn(() => latestRow(null))).hasRecentFailure(
        USER,
        'involve',
        4648,
        30_000,
      ),
    ).resolves.toBe(false);
  });

  it('is false, never a throw, for a bad member id or a failed read', async () => {
    const findOne = jest.fn(() => {
      throw new Error('mongo down');
    });
    await expect(
      buildWith(findOne).hasRecentFailure(USER, 'involve', 4648, 30_000),
    ).resolves.toBe(false);
    await expect(
      buildWith(findOne).hasRecentFailure('not-an-id', 'involve', 4648, 30_000),
    ).resolves.toBe(false);
  });
});

describe('Tracking tap flows (#2880)', () => {
  it('records backup-partner attempts under their own flow', () => {
    expect(TRACKING_TAP_FLOWS).toContain('affiliate_tracking_link_backup');
  });
});
