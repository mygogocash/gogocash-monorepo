import {
  BadRequestException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Mongoose, Types } from 'mongoose';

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
import { readTapClient } from './tap-client';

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
  const dropUpdate = jest.fn().mockResolvedValue({});
  const service = new TrackingTapService(
    { create } as never,
    { findOne: offerLookup } as never,
    { updateOne: dropUpdate } as never,
  );
  return { service, create, offerLookup, dropUpdate };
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
    // #3109 — preallocated _id + no-order expiry
    expect(row._id).toBeDefined();
    expect(row.expires_at).toBeInstanceOf(Date);
  });

  it('deliverDeeplink stamps aff_sub3=t_<id> matching the tap row (#3109)', async () => {
    const { service, create } = build();
    const stamped = await service.deliverDeeplink(
      {
        flow: 'involve_create_affiliate',
        partner: 'involve',
        userId: USER,
        offerId: 1,
      },
      'https://invl.me/out?aff_sub=user_id%3Ax&aff_sub2=aaaaaaaaaaaaaaaaaaaaaaaa',
    );
    await service.flush();
    const url = new URL(stamped);
    expect(url.searchParams.get('aff_sub2')).toBe('aaaaaaaaaaaaaaaaaaaaaaaa');
    const tapParam = url.searchParams.get('aff_sub3');
    expect(tapParam).toMatch(/^t_[0-9a-f]{24}$/);
    expect(String(create.mock.calls[0][0]._id)).toBe(tapParam!.slice(2));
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

describe('TrackingTapService client build (#3096)', () => {
  const base = {
    flow: 'affiliate_tracking_link' as const,
    partner: 'involve',
    userId: USER,
    offerId: 5031,
  };

  it('given X-GoGoCash-Client: android/1.0.10 > then the tap stores the platform and version', async () => {
    const { service, create } = build();
    service.recordSuccess({
      ...base,
      client: readTapClient({
        headers: { 'x-gogocash-client': 'android/1.0.10' },
      }),
    });
    await service.flush();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).toMatchObject({
      result: 'success',
      client_platform: 'android',
      client_version: '1.0.10',
    });
  });

  it('stores the build on a failed tap too', async () => {
    const { service, create } = build();
    service.recordFailure(
      {
        ...base,
        client: readTapClient({
          headers: { 'x-gogocash-client': 'ios/1.0.9' },
        }),
      },
      new ServiceUnavailableException(),
    );
    await service.flush();
    expect(create.mock.calls[0][0]).toMatchObject({
      result: 'failure',
      client_platform: 'ios',
      client_version: '1.0.9',
    });
  });

  it.each([
    ['malformed', 'android/latest'],
    ['oversized', `android/${'1'.repeat(500)}`],
    ['unknown platform', 'windows/1.0.10'],
  ])(
    'given a %s header > then drops it and still writes the tap',
    async (_label, header) => {
      const { service, create } = build();
      service.recordSuccess({
        ...base,
        client: readTapClient({ headers: { 'x-gogocash-client': header } }),
      });
      await service.flush();
      expect(create).toHaveBeenCalledTimes(1);
      const row = create.mock.calls[0][0];
      expect(row.result).toBe('success');
      expect(row).not.toHaveProperty('client_platform');
      expect(row).not.toHaveProperty('client_version');
    },
  );

  it('re-checks a client that did not come from the parser, and still writes the tap', async () => {
    const { service, create } = build();
    service.recordSuccess({
      ...base,
      client: { platform: 'windows', version: '1.0.10<script>' } as never,
    });
    await service.flush();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).not.toHaveProperty('client_platform');
    expect(create.mock.calls[0][0]).not.toHaveProperty('client_version');
  });

  it('writes no client fields when no build header was sent', async () => {
    const { service, create } = build();
    service.recordSuccess({ ...base, client: readTapClient({ headers: {} }) });
    await service.flush();
    expect(create.mock.calls[0][0]).not.toHaveProperty('client_platform');
    expect(create.mock.calls[0][0]).not.toHaveProperty('client_version');
  });

  it('never stores the raw User-Agent', async () => {
    const userAgent = 'GoGoCash/1.0.10 (Linux; Android 14; Pixel 8)';
    const { service, create } = build();
    service.recordSuccess({
      ...base,
      client: readTapClient({
        headers: {
          'user-agent': userAgent,
          'x-gogocash-client': 'android/1.0.10',
        },
      }),
    });
    await service.flush();
    const serialized = JSON.stringify(create.mock.calls[0][0]);
    expect(serialized).not.toContain('Pixel');
    expect(serialized).not.toContain('Linux');
    expect(serialized).not.toContain(userAgent);
  });
});

describe('TrackingTapSchema client build fields (#3096)', () => {
  const mongoose = new Mongoose();
  const Tap = mongoose.model('TrackingTapClientBuildSpec', TrackingTapSchema);
  const valid = {
    occurred_at: new Date(),
    flow: 'sponsor_go',
    partner: 'involve',
    result: 'success',
  };

  it('accepts a listed platform and a dotted numeric version', () => {
    expect(
      new Tap({
        ...valid,
        client_platform: 'miniapp',
        client_version: '1.0.10',
      }).validateSync(),
    ).toBeUndefined();
  });

  it('rejects an unlisted platform', () => {
    const error = new Tap({
      ...valid,
      client_platform: 'windows',
    }).validateSync();
    expect(error?.errors.client_platform).toBeDefined();
  });

  it.each([['1.0.10-beta'], ['1.' + '0'.repeat(19)], ['1.2.3.4.5']])(
    'rejects the version %j',
    (version) => {
      const error = new Tap({
        ...valid,
        client_version: version,
      }).validateSync();
      expect(error?.errors.client_version).toBeDefined();
    },
  );

  it('keeps both fields optional so older rows stay valid', () => {
    expect(new Tap(valid).validateSync()).toBeUndefined();
  });

  it('has no field that could hold a raw User-Agent', () => {
    const paths = Object.keys(TrackingTapSchema.paths);
    expect(paths).toEqual(
      expect.arrayContaining(['client_platform', 'client_version']),
    );
    expect(
      paths.filter((p) => /agent|^ua$|_ua$|device|model/i.test(p)),
    ).toEqual([]);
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

  it('expires rows on expires_at (status retention, #3109)', () => {
    const ttl = byName(TRACKING_TAP_TTL_INDEX);
    expect(ttl?.[0]).toEqual({ expires_at: 1 });
    expect(ttl?.[1]?.expireAfterSeconds).toBe(0);
    expect(ttl?.[1]?.partialFilterExpression).toEqual({
      expires_at: { $exists: true },
    });
    // Legacy constant kept for migration/read of the old index name only.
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
    // #3109 `linked_*` are ObjectId refs, not URLs — exclude them from the scan.
    expect(
      paths.filter(
        (p) =>
          !p.startsWith('linked_') && /url|deeplink|link|email/i.test(p),
      ),
    ).toEqual([]);
  });
});

describe('TrackingTapService.hasRecentFailure (#2880)', () => {
  function buildWith(findOne: jest.Mock) {
    return new TrackingTapService(
      { create: jest.fn(), findOne } as never,
      { findOne: jest.fn() } as never,
      { updateOne: jest.fn() } as never,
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
