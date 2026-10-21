import {
  BadRequestException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Mongoose, Types } from 'mongoose';

import {
  TRACKING_TAP_FLOWS,
  TRACKING_TAP_LEGACY_TTL_INDEX,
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

  it('expires a row when its expires_at passes, and never one without it (#3109)', () => {
    const ttl = byName(TRACKING_TAP_TTL_INDEX);
    expect(ttl?.[0]).toEqual({ expires_at: 1 });
    expect(ttl?.[1]?.expireAfterSeconds).toBe(0);
    expect(ttl?.[1]?.partialFilterExpression).toEqual({
      expires_at: { $exists: true },
    });
    expect(TRACKING_TAP_RETENTION_SECONDS).toBe(90 * 24 * 60 * 60);
  });

  it('no longer declares the 90-day occurred_at TTL, which ignored the order status', () => {
    expect(byName(TRACKING_TAP_LEGACY_TTL_INDEX)).toBeUndefined();
    expect(
      indexes.filter(([key, options]) => {
        return (
          options?.expireAfterSeconds !== undefined &&
          Object.keys(key).includes('occurred_at')
        );
      }),
    ).toEqual([]);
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

const SLOT_ENV = 'TRACKING_TAP_ID_SLOT_ENABLED';
const DAY_MS = 24 * 60 * 60 * 1000;

function withSlot(value: string | undefined, run: () => Promise<void> | void) {
  return async () => {
    const previous = process.env[SLOT_ENV];
    if (value === undefined) delete process.env[SLOT_ENV];
    else process.env[SLOT_ENV] = value;
    try {
      await run();
    } finally {
      if (previous === undefined) delete process.env[SLOT_ENV];
      else process.env[SLOT_ENV] = previous;
    }
  };
}

/** A query chain whose `lean()` answers `row`. */
function chainOf(row: unknown) {
  const chain = {
    sort: jest.fn(() => chain),
    select: jest.fn(() => chain),
    maxTimeMS: jest.fn(() => chain),
    lean: jest.fn(() => Promise.resolve(row)),
  };
  return chain;
}

function tapService(model: Record<string, unknown>) {
  return new TrackingTapService(
    { create: jest.fn().mockResolvedValue({}), ...model } as never,
    { findOne: jest.fn() } as never,
  );
}

describe('TrackingTapService tap ID slot (#3109 B1)', () => {
  const tapId = new Types.ObjectId();
  const context = {
    flow: 'involve_create_affiliate' as const,
    partner: 'involve',
    userId: USER,
    offerId: 4648,
    tapId,
  };
  const link = `https://invl.me/out?aff_sub=user_id%3A${USER}`;

  it(
    'writes the row under the pre-chosen id with the 90-day no-order deadline',
    withSlot(undefined, async () => {
      const { service, create } = build();
      const startedAtMs = Date.now() - 10;
      service.recordSuccess({ ...context, startedAtMs });
      await service.flush();
      const row = create.mock.calls[0][0];
      expect(row._id).toBe(tapId);
      expect(row.expires_at).toEqual(new Date(startedAtMs + 90 * DAY_MS));
    }),
  );

  it(
    'gives an unstamped context a fresh id of its own',
    withSlot(undefined, async () => {
      const { service, create } = build();
      service.recordSuccess({ flow: 'sponsor_go', partner: 'involve' });
      service.recordSuccess({ flow: 'sponsor_go', partner: 'involve' });
      await service.flush();
      const [a, b] = create.mock.calls.map((call) => String(call[0]._id));
      expect(a).toMatch(/^[0-9a-f]{24}$/);
      expect(a).not.toBe(b);
    }),
  );

  it(
    'leaves the link exactly as it was while the switch is off',
    withSlot(undefined, () => {
      const { service } = build();
      expect(service.stampLink(context, link)).toBe(link);
      const result = { deeplink: link, merchantId: 1 };
      expect(service.stampResult(context, result)).toBe(result);
    }),
  );

  it(
    'with the switch on, stamps aff_sub3=t_<row id> and changes nothing else',
    withSlot('1', () => {
      const { service } = build();
      expect(service.stampLink(context, link)).toBe(
        `${link}&aff_sub3=t_${tapId.toHexString()}`,
      );
      expect(
        service.stampResult(context, {
          deeplink: link,
          activationEventId: 'a',
        }),
      ).toEqual({
        deeplink: `${link}&aff_sub3=t_${tapId.toHexString()}`,
        activationEventId: 'a',
      });
      expect(service.stampResult(context, { deeplink: '' })).toEqual({
        deeplink: '',
      });
      expect(service.stampResult(context, 'plain')).toBe('plain');
    }),
  );

  it(
    'never stamps a partner whose links do not use aff_sub, or a context with no row id',
    withSlot('1', () => {
      const { service } = build();
      expect(service.stampLink({ ...context, partner: 'optimise' }, link)).toBe(
        link,
      );
      expect(service.stampLink({ ...context, tapId: undefined }, link)).toBe(
        link,
      );
    }),
  );

  it(
    "stamps a poll's cached link with the member's recent tap on that link, and never writes a row",
    withSlot('1', async () => {
      const recent = new Types.ObjectId();
      const findOne = jest.fn(() => chainOf({ _id: recent }));
      const create = jest.fn();
      const service = tapService({ findOne, create });
      await expect(
        service.stampCachedLink(
          {
            flow: 'affiliate_tracking_link',
            partner: 'involve',
            userId: USER,
            offerId: 4648,
          },
          link,
        ),
      ).resolves.toBe(`${link}&aff_sub3=t_${recent.toHexString()}`);
      const filter = (findOne.mock.calls[0] as unknown[])[0] as Record<
        string,
        unknown
      >;
      expect(String(filter.user_id)).toBe(USER);
      expect(filter).toMatchObject({
        offer_id: 4648,
        partner: 'involve',
        flow: 'affiliate_tracking_link',
        result: 'success',
      });
      await service.flush();
      expect(create).not.toHaveBeenCalled();
    }),
  );

  it(
    'hands out the cached link unstamped when no recent tap is found or the read fails',
    withSlot('1', async () => {
      const ctx = {
        flow: 'affiliate_tracking_link' as const,
        partner: 'involve',
        userId: USER,
        offerId: 4648,
      };
      await expect(
        tapService({ findOne: jest.fn(() => chainOf(null)) }).stampCachedLink(
          ctx,
          link,
        ),
      ).resolves.toBe(link);
      await expect(
        tapService({
          findOne: jest.fn(() => {
            throw new Error('mongo down');
          }),
        }).stampCachedLink(ctx, link),
      ).resolves.toBe(link);
    }),
  );
});

describe('TrackingTapService.linkConversion (#3109)', () => {
  const tapId = new Types.ObjectId();
  const occurredAt = new Date('2026-10-01T03:00:00.000Z');
  const tapRow = (overrides: Record<string, unknown> = {}) => ({
    _id: tapId,
    occurred_at: occurredAt,
    partner: 'involve',
    flow: 'affiliate_tracking_link',
    result: 'success',
    user_id: new Types.ObjectId(USER),
    client_platform: 'android',
    client_version: '1.0.10',
    ...overrides,
  });
  const conversion = { conversion_id: 9, user_id: new Types.ObjectId(USER) };

  it("copies the tap facts of the order's own member", async () => {
    const findById = jest.fn(() => chainOf(tapRow()));
    const service = tapService({ findById });
    await expect(
      service.linkConversion(`t_${tapId.toHexString()}`, conversion),
    ).resolves.toEqual({
      tap_id: tapId,
      tap_occurred_at: occurredAt,
      tap_partner: 'involve',
      tap_flow: 'affiliate_tracking_link',
      tap_client_platform: 'android',
      tap_client_version: '1.0.10',
    });
    expect(findById).toHaveBeenCalledWith(tapId.toHexString());
  });

  it('reads nothing for a bare ObjectId, a receipt-shaped value or no value', async () => {
    const findById = jest.fn(() => chainOf(tapRow()));
    const service = tapService({ findById });
    for (const value of [tapId.toHexString(), '', undefined, 'user_id:x']) {
      await expect(
        service.linkConversion(value, conversion),
      ).resolves.toBeUndefined();
    }
    expect(findById).not.toHaveBeenCalled();
  });

  it('links nothing for another member, a tap with no member, an order with no member, or a failed tap', async () => {
    const other = new Types.ObjectId();
    const cases: Array<[Record<string, unknown>, Record<string, unknown>]> = [
      [tapRow({ user_id: other }), conversion],
      [tapRow({ user_id: undefined }), conversion],
      [tapRow(), { conversion_id: 9 }],
      [tapRow({ result: 'failure' }), conversion],
    ];
    for (const [row, order] of cases) {
      const service = tapService({ findById: jest.fn(() => chainOf(row)) });
      await expect(
        service.linkConversion(`t_${tapId.toHexString()}`, order),
      ).resolves.toBeUndefined();
    }
  });

  it('never throws: a failed read links nothing', async () => {
    const service = tapService({
      findById: jest.fn(() => {
        throw new Error('mongo down');
      }),
    });
    await expect(
      service.linkConversion(`t_${tapId.toHexString()}`, conversion),
    ).resolves.toBeUndefined();
  });
});

describe('TrackingTapService.recordOrderState (#3109 B2)', () => {
  const tapId = new Types.ObjectId();
  const now = new Date('2026-12-01T00:00:00.000Z');

  function model(rows: unknown[], matched: number[] = [1]) {
    const findById = jest.fn(() => chainOf(rows.shift() ?? rows[rows.length]));
    const updateOne = jest.fn(() =>
      Promise.resolve({ matchedCount: matched.shift() ?? 1 }),
    );
    return { findById, updateOne };
  }

  it('first Pending order: removes the no-order deadline, compare-and-set on the version', async () => {
    const m = model([{}]);
    await tapService(m).recordOrderState(
      tapId,
      'involve:default:1',
      'open',
      now,
    );
    expect(m.updateOne).toHaveBeenCalledWith(
      { _id: tapId, retention_version: { $exists: false } },
      {
        $set: {
          retention_orders: [
            { key: 'involve:default:1', state: 'open', at: now },
          ],
        },
        $unset: { expires_at: 1 },
        $inc: { retention_version: 1 },
      },
    );
  });

  it('last order final: sets the deadline from the orders', async () => {
    const m = model([
      {
        retention_orders: [{ key: 'k', state: 'open', at: new Date(0) }],
        retention_version: 3,
      },
    ]);
    await tapService(m).recordOrderState(tapId, 'k', 'confirmed', now);
    expect(m.updateOne).toHaveBeenCalledWith(
      { _id: tapId, retention_version: 3 },
      {
        $set: {
          retention_orders: [{ key: 'k', state: 'confirmed', at: now }],
          expires_at: new Date(now.getTime() + 30 * DAY_MS),
        },
        $inc: { retention_version: 1 },
      },
    );
  });

  it('re-reads and retries when another order of the same tap wrote first', async () => {
    const m = model(
      [
        { retention_orders: [], retention_version: 1 },
        {
          retention_orders: [{ key: 'other', state: 'open', at: now }],
          retention_version: 2,
        },
      ],
      [0, 1],
    );
    await tapService(m).recordOrderState(tapId, 'k', 'confirmed', now);
    expect(m.updateOne).toHaveBeenCalledTimes(2);
    const second = m.updateOne.mock.calls[1] as unknown[] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(second[0]).toEqual({ _id: tapId, retention_version: 2 });
    // The other order is still Pending, so the tap keeps no deadline.
    expect(second[1]).toMatchObject({ $unset: { expires_at: 1 } });
  });

  it('holds the tap for good when the write keeps colliding', async () => {
    const rows = Array.from({ length: 4 }, () => ({ retention_version: 1 }));
    const m = model(rows, [0, 0, 0, 0]);
    await tapService(m).recordOrderState(tapId, 'k', 'rejected', now);
    expect(m.updateOne).toHaveBeenLastCalledWith(
      { _id: tapId },
      { $set: { retention_hold: true }, $unset: { expires_at: 1 } },
    );
  });

  it('holds the tap, and never throws, when the read fails', async () => {
    const updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
    const service = tapService({
      findById: jest.fn(() => {
        throw new Error('mongo down');
      }),
      updateOne,
    });
    await expect(
      service.recordOrderState(tapId, 'k', 'confirmed', now),
    ).resolves.toBeUndefined();
    expect(updateOne).toHaveBeenCalledWith(
      { _id: tapId },
      { $set: { retention_hold: true }, $unset: { expires_at: 1 } },
    );
  });

  it('writes nothing when the tap is gone or the state did not change', async () => {
    const gone = model([null]);
    await tapService(gone).recordOrderState(tapId, 'k', 'open', now);
    expect(gone.updateOne).not.toHaveBeenCalled();
    const same = model([
      { retention_orders: [{ key: 'k', state: 'open', at: now }] },
    ]);
    await tapService(same).recordOrderState(tapId, 'k', 'open', now);
    expect(same.updateOne).not.toHaveBeenCalled();
  });
});

describe('TrackingTapService dropped-tap count (#3109)', () => {
  it('counts taps dropped at the in-flight cap per Bangkok day, in one write', async () => {
    jest.useFakeTimers({ now: new Date('2026-10-20T18:30:00.000Z') });
    try {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const updateOne = jest.fn().mockResolvedValue({});
      const collection = jest.fn(() => ({ updateOne }));
      const service = new TrackingTapService(
        { create: jest.fn(() => gate), db: { collection } } as never,
        { findOne: jest.fn() } as never,
      );
      for (let i = 0; i < TRACKING_TAP_MAX_IN_FLIGHT + 25; i += 1) {
        service.recordSuccess({ flow: 'sponsor_go', partner: 'involve' });
      }
      expect(updateOne).not.toHaveBeenCalled();
      release();
      await service.flush();
      expect(collection).toHaveBeenCalledWith('tracking_tap_drop_counts');
      // 18:30 UTC on the 20th is 01:30 on the 21st in Bangkok.
      expect(updateOne).toHaveBeenCalledTimes(1);
      expect(updateOne).toHaveBeenCalledWith(
        { _id: '2026-10-21' },
        { $inc: { count: 25 }, $set: { updated_at: expect.any(Date) } },
        { upsert: true },
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the count for the next flush when the write fails', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const updateOne = jest
      .fn()
      .mockRejectedValueOnce(new Error('mongo down'))
      .mockResolvedValue({});
    const service = new TrackingTapService(
      {
        create: jest.fn(() => gate),
        db: { collection: () => ({ updateOne }) },
      } as never,
      { findOne: jest.fn() } as never,
    );
    for (let i = 0; i < TRACKING_TAP_MAX_IN_FLIGHT + 3; i += 1) {
      service.recordSuccess({ flow: 'sponsor_go', partner: 'involve' });
    }
    release();
    await service.flush();
    await service.flushDropCounts();
    expect(updateOne).toHaveBeenCalledTimes(2);
    expect(updateOne.mock.calls[1][1]).toMatchObject({ $inc: { count: 3 } });
  });
});

describe('Tracking tap flows (#2880)', () => {
  it('records backup-partner attempts under their own flow', () => {
    expect(TRACKING_TAP_FLOWS).toContain('affiliate_tracking_link_backup');
  });
});
