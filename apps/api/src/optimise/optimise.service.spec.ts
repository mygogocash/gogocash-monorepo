import { BadGatewayException, Logger } from '@nestjs/common';
import axios from 'axios';
import { MongoOptimiseAdapter } from './optimise.mongo.adapter';
import {
  OPTIMISE_CATALOG_MAX_PAGES,
  OptimiseService,
} from './optimise.service';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

const leanExec = <T>(value: T) => ({
  lean: () => ({ exec: () => Promise.resolve(value) }),
});

function makeService(
  options: { baseline?: number | null; transitions?: unknown[] } = {},
) {
  const offerModel = {
    updateOne: jest.fn().mockResolvedValue({}),
    updateMany: jest.fn().mockResolvedValue({}),
    // #3112 S1: the sweep's "not hidden yet" lookup.
    find: jest.fn(() => ({
      lean: () => Promise.resolve(options.transitions ?? []),
    })),
    // #3982: commercial before-read on each campaign upsert.
    findOne: jest.fn(() => {
      const query = {
        select: jest.fn(() => query),
        lean: jest.fn(() => ({ exec: () => Promise.resolve(null) })),
      };
      return query;
    }),
  };
  const deeplinkModel = {
    findOne: jest.fn().mockReturnValue(leanExec(null)),
    create: jest.fn(),
    updateOne: jest.fn().mockResolvedValue({}),
  };
  // #3112 S1: the short-list guard's baseline. No good run on record by
  // default, so the sweep runs exactly as before.
  const feedBaselines = {
    findOne: jest.fn(() =>
      leanExec(
        options.baseline == null
          ? null
          : { _id: 'optimise', last_good_count: options.baseline },
      ),
    ),
    updateOne: jest.fn(() => ({ exec: () => Promise.resolve({}) })),
  };
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const opsAlerts = { dispatch: jest.fn().mockResolvedValue({}) };
  const service = new OptimiseService(
    new MongoOptimiseAdapter(
      offerModel as never,
      deeplinkModel as never,
      new MongoAffiliateCatalogueAdapter(
        offerModel as never,
        feedBaselines as never,
      ),
      undefined,
    ),
    adminActivity as never,
    opsAlerts as never,
  );
  return {
    service,
    offerModel,
    deeplinkModel,
    feedBaselines,
    adminActivity,
    opsAlerts,
  };
}

/** The campaign list a sync reads, complete unless told otherwise. */
function feed(campaigns: Record<string, unknown>[], complete = true) {
  return { campaigns, complete };
}

describe('OptimiseService', () => {
  const OLD = { ...process.env };
  beforeEach(() => {
    process.env.OPTIMISE_API_KEY = 'test-key';
    process.env.OPTIMISE_CONTACT_ID = '2442123';
    process.env.OPTIMISE_AGENCY_ID = '118';
  });
  afterEach(() => {
    process.env = { ...OLD };
    jest.clearAllMocks();
  });

  describe('syncOffers', () => {
    it('upserts each campaign scoped to source optimise and sweeps stale offers', async () => {
      const { service, offerModel } = makeService();
      jest.spyOn(service, 'fetchCampaignFeed').mockResolvedValue(
        feed([
          { productId: 1001, name: 'A', status: 'live', advertiserId: '778' },
          { productId: 1002, name: 'B', status: 'waiting' },
        ]),
      );

      await expect(service.syncOffers()).resolves.toEqual({
        upserted: 2,
        feedRows: [{ offer_id: 1001 }, { offer_id: 1002 }],
      });

      expect(offerModel.updateOne).toHaveBeenCalledTimes(2);
      expect(offerModel.updateOne).toHaveBeenNthCalledWith(
        1,
        { source: 'optimise', offer_id: 1001 },
        {
          $set: expect.objectContaining({
            source: 'optimise',
            sync_mode: 'managed',
          }),
          $setOnInsert: expect.objectContaining({
            offer_id: 1001,
            merchant_id: 778,
            provider_external_id: '1001',
            status: 'pending_review',
            disabled: true,
            partner_availability: 'available',
          }),
        },
        { upsert: true },
      );
      expect(offerModel.updateOne.mock.calls[0][1].$set).not.toHaveProperty(
        'partner_availability',
      );
      // Stale sweep records provider availability, never overrides admin disable.
      expect(offerModel.updateMany).toHaveBeenCalledWith(
        { source: 'optimise', offer_id: { $nin: [1001, 1002] } },
        {
          $set: expect.objectContaining({
            partner_availability: 'unavailable',
            partner_last_sync_state: 'succeeded',
          }),
        },
      );
    });

    it('syncOffers > given a hidden campaign listed again > then the upsert leaves it hidden', async () => {
      const { service, offerModel } = makeService();
      const stored: Record<string, unknown>[] = [
        {
          source: 'optimise',
          offer_id: 1001,
          status: 'approved',
          partner_availability: 'unavailable',
        },
      ];
      // Mongo applies $setOnInsert only when an upsert inserts, so a matched
      // row keeps whatever availability it already has.
      offerModel.updateOne.mockImplementation(
        async (
          filter: Record<string, unknown>,
          update: {
            $set?: Record<string, unknown>;
            $setOnInsert?: Record<string, unknown>;
          },
          options?: { upsert?: boolean },
        ) => {
          const row = stored.find(
            (candidate) =>
              candidate.source === filter.source &&
              candidate.offer_id === filter.offer_id,
          );
          if (row) {
            Object.assign(row, update.$set);
          } else if (options?.upsert) {
            stored.push({ ...filter, ...update.$setOnInsert, ...update.$set });
          }
          return {};
        },
      );
      jest
        .spyOn(service, 'fetchCampaignFeed')
        .mockResolvedValue(
          feed([
            { productId: 1001, name: 'A', status: 'live', advertiserId: '778' },
          ]),
        );

      await service.syncOffers();

      expect(stored[0]).toMatchObject({
        status: 'approved',
        partner_availability: 'unavailable',
        partner_last_sync_state: 'succeeded',
      });
    });

    // A source-less legacy doc is canonically an Involve offer (offer.schema.ts
    // defaults `source` to 'involve'). Involve's own sync claims `null` for that
    // reason; Optimise copying that arm would let this sweep disable the entire
    // legacy Involve catalogue on the first run after the key is provisioned,
    // and let an id collision overwrite an Involve offer's tracking link.
    it('never widens its filters to source-less legacy (Involve) documents', async () => {
      const { service, offerModel } = makeService();
      jest
        .spyOn(service, 'fetchCampaignFeed')
        .mockResolvedValue(
          feed([{ productId: 1001, name: 'A', status: 'live' }]),
        );

      await service.syncOffers();

      const upsertFilter = offerModel.updateOne.mock.calls[0][0];
      const sweepFilter = offerModel.updateMany.mock.calls[0][0];
      for (const filter of [upsertFilter, sweepFilter]) {
        expect(filter.source).toBe('optimise');
        expect(JSON.stringify(filter)).not.toContain('null');
      }
    });

    // `status` is admin curation, not upstream state. Involve's sync writes
    // `type`/`disabled` but never `status`; re-stamping it on every pass would
    // silently revert every approve/reject an admin made.
    it('seeds status only on insert, so a re-sync cannot revert admin curation', async () => {
      const { service, offerModel } = makeService();
      jest
        .spyOn(service, 'fetchCampaignFeed')
        .mockResolvedValue(
          feed([{ productId: 1001, name: 'A', status: 'live' }]),
        );

      await service.syncOffers();

      const update = offerModel.updateOne.mock.calls[0][1];
      expect(update.$set).not.toHaveProperty('status');
      expect(update.$setOnInsert).toEqual(
        expect.objectContaining({ status: 'pending_review', disabled: true }),
      );
      expect(update.$set).not.toHaveProperty('disabled');
      expect(update.$set).not.toHaveProperty('offer_name');
      expect(update.$set).not.toHaveProperty('categories');
    });

    it('skips campaigns without a usable product id', async () => {
      const { service, offerModel } = makeService();
      jest
        .spyOn(service, 'fetchCampaignFeed')
        .mockResolvedValue(feed([{ name: 'no-id', status: 'live' }]));

      await expect(service.syncOffers()).resolves.toEqual({
        upserted: 0,
        feedRows: [],
      });
      expect(offerModel.updateOne).not.toHaveBeenCalled();
    });

    it('does NOT sweep when the pull is empty (guards against wiping the catalogue)', async () => {
      const { service, offerModel } = makeService();
      jest.spyOn(service, 'fetchCampaignFeed').mockResolvedValue(feed([]));

      await expect(service.syncOffers()).resolves.toEqual({
        upserted: 0,
        feedRows: [],
      });
      expect(offerModel.updateMany).not.toHaveBeenCalled();
    });

    describe('#3112 S1 short-list guard', () => {
      const hideWrites = (offerModel: { updateMany: jest.Mock }) =>
        offerModel.updateMany.mock.calls.filter(
          (call: unknown[]) =>
            (call[1] as { $set?: { partner_availability?: string } })?.$set
              ?.partner_availability === 'unavailable',
        );

      it('hides nothing and alerts when the list is under 80% of the last good run', async () => {
        const { service, offerModel, opsAlerts } = makeService({
          baseline: 10,
        });
        jest
          .spyOn(service, 'fetchCampaignFeed')
          .mockResolvedValue(
            feed([{ productId: 1001, name: 'A', status: 'live' }]),
          );

        await expect(service.syncOffers()).resolves.toEqual({
          upserted: 1,
          feedRows: [{ offer_id: 1001 }],
        });

        expect(hideWrites(offerModel)).toHaveLength(0);
        expect(offerModel.updateOne).toHaveBeenCalledTimes(1);
        expect(opsAlerts.dispatch).toHaveBeenCalledWith(
          expect.objectContaining({
            event: 'ops.affiliate.catalogue_short_list',
            vars: expect.objectContaining({
              partner: 'Optimise',
              reason: 'short_list',
              count: '1',
              lastGoodCount: '10',
              threshold: '8',
            }),
          }),
        );
      });

      it('hides nothing from a list cut at the page budget', async () => {
        const { service, offerModel } = makeService();
        jest
          .spyOn(service, 'fetchCampaignFeed')
          .mockResolvedValue(
            feed([{ productId: 1001, name: 'A', status: 'live' }], false),
          );

        await service.syncOffers();

        expect(hideWrites(offerModel)).toHaveLength(0);
      });

      it('saves why on each programme it hides and audits it', async () => {
        const hiddenId = '64b7f0c2a1b2c3d4e5f60718';
        const { service, offerModel, adminActivity, feedBaselines } =
          makeService({
            baseline: 1,
            transitions: [
              { _id: hiddenId, offer_id: 1003, offer_name: 'Gone' },
            ],
          });
        jest
          .spyOn(service, 'fetchCampaignFeed')
          .mockResolvedValue(
            feed([{ productId: 1001, name: 'A', status: 'live' }]),
          );

        await service.syncOffers();

        // The shared hide writes the customer-live rows, then the rest, then the
        // pre-#3112 sweep (#4108 N1: each hide says whether the row was live).
        const writes = hideWrites(offerModel);
        expect(writes).toHaveLength(3);
        expect(writes[0][1].$set).toEqual(
          expect.objectContaining({
            partner_hidden_reason: 'partner_dropped',
            partner_hidden_by_id: 'catalogue-sync:optimise',
            partner_hidden_was_live: true,
          }),
        );
        expect(writes[1][1].$set).toEqual(
          expect.objectContaining({
            partner_hidden_reason: 'partner_dropped',
            partner_hidden_was_live: false,
          }),
        );
        expect(writes[2][0]).toEqual({
          source: 'optimise',
          offer_id: { $nin: [1001] },
        });
        expect(adminActivity.append).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'catalogue.brand_hidden',
            entity_id: hiddenId,
          }),
        );
        expect(feedBaselines.updateOne).toHaveBeenCalledWith(
          { _id: 'optimise' },
          { $set: { last_good_count: 1, last_good_at: expect.any(Date) } },
          { upsert: true },
        );
      });

      it('keeps a stored max_cap on the daily run (#3112 S3)', async () => {
        const { service, offerModel } = makeService();
        jest.spyOn(service, 'fetchCampaignFeed').mockResolvedValue(
          feed([
            {
              productId: 1001,
              name: 'A',
              status: 'live',
              advertiserId: '778',
            },
          ]),
        );

        await service.syncOffers({ keepPayoutCap: true });

        const update = offerModel.updateOne.mock.calls[0][1];
        expect(update.$set).not.toHaveProperty('max_cap');
      });
    });
  });

  describe('fetchCampaignFeed (#3112 S3 page budget)', () => {
    it('stops at the page budget and reports the list incomplete', async () => {
      const { service } = makeService();
      const fullPage = Array.from({ length: 50 }, (_, i) => ({
        productId: i + 1,
      }));
      const httpGet = jest
        .spyOn(service as never, 'httpGet' as never)
        .mockResolvedValue({ data: fullPage, headers: {} } as never);

      const result = await service.fetchCampaignFeed();

      expect(httpGet).toHaveBeenCalledTimes(OPTIMISE_CATALOG_MAX_PAGES);
      expect(result.complete).toBe(false);
      expect(result.campaigns).toHaveLength(50 * OPTIMISE_CATALOG_MAX_PAGES);
    });

    it('reports a list that ended on a short page as complete', async () => {
      const { service } = makeService();
      jest.spyOn(service as never, 'httpGet' as never).mockResolvedValue({
        data: [{ productId: 1 }],
        headers: {},
      } as never);

      await expect(service.fetchCampaignFeed()).resolves.toEqual({
        campaigns: [{ productId: 1 }],
        complete: true,
      });
    });
  });

  // #3111: one failed page used to throw away the whole catalogue read as a
  // bare 502. Now a transient failure (no response, 429, 5xx) is retried with
  // backoff; a refusal (other 4xx, e.g. 403 ACCESS_DENIED) fails the run at
  // once; a later page that never comes back, or a read past its time budget,
  // ends the list as incomplete, so the #3112 S1 guard hides nothing.
  describe('fetchCampaignFeed upstream failures (#3111)', () => {
    /** The contract under test: tries per page, and the read's time budget. */
    const PAGE_ATTEMPTS = 4;
    const READ_BUDGET_MS = 30 * 60_000;
    const GATEWAY_PACE_MS = 12_000;

    const rows = (count: number, from = 1) =>
      Array.from({ length: count }, (_, i) => ({
        productId: from + i,
        name: `Campaign ${from + i}`,
        status: 'live',
      }));
    const page = (data: unknown[], headers: Record<string, unknown> = {}) => ({
      data,
      headers,
    });
    const upstream = (status: number, error?: string) => ({
      config: { headers: { apikey: 'test-key' } },
      response: { status, ...(error ? { data: { error } } : {}) },
    });
    const noResponse = (code: string) => ({
      code,
      message: `${code} on https://public.api.optimisemedia.com/v1/campaigns/`,
      config: { headers: { apikey: 'test-key' } },
    });
    const offsets = () =>
      mockedAxios.get.mock.calls.map(
        (call) => (call[1] as { params: { offset: number } }).params.offset,
      );

    /** Runs the read through every gateway wait and backoff on fake timers. */
    async function settle<T>(promise: Promise<T>): Promise<T> {
      const outcome = promise.then(
        (value) => ({ kind: 'resolved' as const, value }),
        (error: unknown) => ({ kind: 'rejected' as const, error }),
      );
      await jest.runAllTimersAsync();
      const result = await outcome;
      if (result.kind === 'rejected') throw result.error;
      return result.value;
    }

    let warn: jest.SpyInstance;
    let error: jest.SpyInstance;
    beforeEach(() => {
      jest.useFakeTimers();
      mockedAxios.get.mockReset();
      jest.spyOn(Math, 'random').mockReturnValue(0.5);
      warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
    });
    afterEach(() => {
      jest.useRealTimers();
      jest.restoreAllMocks();
    });

    it.each([
      ['a timeout (no response)', noResponse('ECONNABORTED')],
      ['a dropped connection', noResponse('ECONNRESET')],
      ['429 from the gateway', upstream(429)],
      ['500', upstream(500)],
      ['502', upstream(502)],
      ['503', upstream(503)],
      ['504', upstream(504)],
    ])(
      'retries a page that failed with %s and reads on to the end',
      async (_label, failure) => {
        const { service } = makeService();
        mockedAxios.get
          .mockResolvedValueOnce(page(rows(50)))
          .mockRejectedValueOnce(failure)
          .mockResolvedValueOnce(page(rows(3, 51)));

        const result = await settle(service.fetchCampaignFeed());

        expect(result).toEqual({
          campaigns: [...rows(50), ...rows(3, 51)],
          complete: true,
        });
        expect(offsets()).toEqual([0, 50, 50]);
      },
    );

    it('retries the first page through repeated timeouts', async () => {
      const { service } = makeService();
      mockedAxios.get
        .mockRejectedValueOnce(noResponse('ECONNABORTED'))
        .mockRejectedValueOnce(noResponse('ECONNABORTED'))
        .mockResolvedValueOnce(page(rows(2)));

      await expect(settle(service.fetchCampaignFeed())).resolves.toEqual({
        campaigns: rows(2),
        complete: true,
      });
      expect(offsets()).toEqual([0, 0, 0]);
    });

    it('waits longer before each retry, never faster than the gateway pace', async () => {
      const { service } = makeService();
      const calledAt: number[] = [];
      mockedAxios.get.mockImplementation(() => {
        calledAt.push(Date.now());
        return calledAt.length < PAGE_ATTEMPTS
          ? Promise.reject(upstream(503))
          : Promise.resolve(page(rows(1)));
      });

      await settle(service.fetchCampaignFeed());

      const gaps = calledAt.slice(1).map((at, i) => at - calledAt[i]);
      expect(gaps).toHaveLength(PAGE_ATTEMPTS - 1);
      for (const gap of gaps) {
        expect(gap).toBeGreaterThanOrEqual(GATEWAY_PACE_MS);
      }
      expect(gaps[1]).toBeGreaterThan(gaps[0]);
      expect(gaps[2]).toBeGreaterThan(gaps[1]);
    });

    it.each([
      [400, undefined],
      [401, undefined],
      [403, 'ACCESS_DENIED'],
      [404, undefined],
    ])(
      'never retries a %s refusal: the run fails at once with the upstream status',
      async (status, code) => {
        const { service } = makeService();
        mockedAxios.get.mockRejectedValue(upstream(status, code));

        await expect(settle(service.fetchCampaignFeed())).rejects.toMatchObject(
          {
            response: {
              code: 'OPTIMISE_UPSTREAM_ERROR',
              upstreamStatusCode: status,
              ...(code ? { upstreamError: code } : {}),
            },
          },
        );
        expect(mockedAxios.get).toHaveBeenCalledTimes(1);
      },
    );

    it('fails the run on a refusal after the first page too, keeping no partial list', async () => {
      const { service } = makeService();
      mockedAxios.get
        .mockResolvedValueOnce(page(rows(50)))
        .mockRejectedValue(upstream(403, 'ACCESS_DENIED'));

      await expect(settle(service.fetchCampaignFeed())).rejects.toMatchObject({
        response: { upstreamStatusCode: 403, upstreamError: 'ACCESS_DENIED' },
      });
      expect(mockedAxios.get).toHaveBeenCalledTimes(2);
    });

    it('fails the run when the first page keeps failing (nothing was read)', async () => {
      const { service } = makeService();
      mockedAxios.get.mockRejectedValue(upstream(502));

      await expect(settle(service.fetchCampaignFeed())).rejects.toMatchObject({
        response: { code: 'OPTIMISE_UPSTREAM_ERROR', upstreamStatusCode: 502 },
      });
      expect(mockedAxios.get).toHaveBeenCalledTimes(PAGE_ATTEMPTS);
    });

    it('ends the list as incomplete when a later page keeps failing', async () => {
      const { service } = makeService();
      mockedAxios.get
        .mockResolvedValueOnce(page(rows(50)))
        .mockRejectedValue(upstream(503));

      await expect(settle(service.fetchCampaignFeed())).resolves.toEqual({
        campaigns: rows(50),
        complete: false,
      });
      expect(mockedAxios.get).toHaveBeenCalledTimes(1 + PAGE_ATTEMPTS);
    });

    it('stops at its time budget and ends the list as incomplete', async () => {
      const { service } = makeService();
      // Every page needs four tries, about 1.5 minutes a page: the 100-page
      // budget alone would let this run for over two hours.
      let call = 0;
      mockedAxios.get.mockImplementation(() => {
        call += 1;
        return call % PAGE_ATTEMPTS === 0
          ? Promise.resolve(page(rows(50, call)))
          : Promise.reject(upstream(503));
      });
      const startedAt = Date.now();

      const result = await settle(service.fetchCampaignFeed());

      expect(result.complete).toBe(false);
      expect(result.campaigns.length).toBeGreaterThan(0);
      expect(result.campaigns.length).toBeLessThan(
        50 * OPTIMISE_CATALOG_MAX_PAGES,
      );
      expect(Date.now() - startedAt).toBeLessThanOrEqual(
        READ_BUDGET_MS + GATEWAY_PACE_MS,
      );
    });

    it('stops at the end the partner reports (X-Total-Count)', async () => {
      const { service } = makeService();
      mockedAxios.get
        .mockResolvedValueOnce(page(rows(50), { 'x-total-count': '100' }))
        .mockResolvedValueOnce(page(rows(50, 51), { 'x-total-count': '100' }));

      await expect(settle(service.fetchCampaignFeed())).resolves.toEqual({
        campaigns: [...rows(50), ...rows(50, 51)],
        complete: true,
      });
      expect(offsets()).toEqual([0, 50]);
    });

    it('logs the page and upstream status of each failure, never the key or the URL', async () => {
      const { service } = makeService();
      mockedAxios.get
        .mockResolvedValueOnce(page(rows(50)))
        .mockRejectedValueOnce(noResponse('ECONNABORTED'))
        .mockRejectedValue(upstream(503));

      await settle(service.fetchCampaignFeed()).catch(() => undefined);

      const logged = [...warn.mock.calls, ...error.mock.calls].map((call) =>
        call.map(String).join(' '),
      );
      expect(
        logged.some(
          (line) =>
            line.includes('page 2') &&
            line.includes('upstream no response ECONNABORTED'),
        ),
      ).toBe(true);
      expect(
        logged.some(
          (line) =>
            line.includes('page 2') &&
            line.includes('upstream 503') &&
            line.includes('incomplete'),
        ),
      ).toBe(true);
      for (const line of logged) {
        expect(line).not.toContain('test-key');
        expect(line).not.toContain('apikey');
        expect(line).not.toContain('optimisemedia.com');
      }
    });

    it('a sync whose later page never comes back saves what it read and hides nothing (#3112 S1)', async () => {
      const { service, offerModel, opsAlerts } = makeService({ baseline: 50 });
      mockedAxios.get
        .mockResolvedValueOnce(page(rows(50)))
        .mockRejectedValue(noResponse('ECONNABORTED'));

      await expect(settle(service.syncOffers())).resolves.toEqual({
        upserted: 50,
        feedRows: Array.from({ length: 50 }, (_, i) => ({
          offer_id: i + 1,
        })),
      });

      expect(offerModel.updateOne).toHaveBeenCalledTimes(50);
      expect(offerModel.updateMany).not.toHaveBeenCalled();
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.affiliate.catalogue_short_list',
          vars: expect.objectContaining({
            partner: 'Optimise',
            reason: 'feed_incomplete',
            count: '50',
          }),
        }),
      );
    });
  });

  describe('findOfferByOfferId', () => {
    it('maps a live campaign lookup', async () => {
      const { service } = makeService();
      jest
        .spyOn(service as never as { httpGet: jest.Mock }, 'httpGet' as never)
        .mockResolvedValue({
          data: {
            productId: 1001,
            name: 'A',
            status: 'live',
            baseTrackingUrl: 'https://t/1001',
          },
          headers: {},
        } as never);

      const refreshed = await service.findOfferByOfferId(1001);
      expect(refreshed).toMatchObject({
        offer_id: 1001,
        tracking_link: 'https://t/1001',
      });
    });

    it('returns null on a lookup error (non-fatal)', async () => {
      const { service } = makeService();
      jest
        .spyOn(service as never as { httpGet: jest.Mock }, 'httpGet' as never)
        .mockRejectedValue(new Error('404') as never);

      await expect(service.findOfferByOfferId(9999)).resolves.toBeNull();
    });

    // #2881 gap 1 — the daily refresh must tell an outage from a delisting.
    it('given throwOnRequestError and a 404 > then returns null (not listed)', async () => {
      const { service } = makeService();
      jest
        .spyOn(service as never as { httpGet: jest.Mock }, 'httpGet' as never)
        .mockRejectedValue(
          new BadGatewayException({
            code: 'OPTIMISE_UPSTREAM_ERROR',
            upstreamStatusCode: 404,
          }) as never,
        );

      await expect(
        service.findOfferByOfferId(9999, { throwOnRequestError: true }),
      ).resolves.toBeNull();
    });

    it('given throwOnRequestError and a 503 or network error > then throws', async () => {
      const { service } = makeService();
      const httpGet = jest.spyOn(
        service as never as { httpGet: jest.Mock },
        'httpGet' as never,
      );
      httpGet.mockRejectedValueOnce(
        new BadGatewayException({
          code: 'OPTIMISE_UPSTREAM_ERROR',
          upstreamStatusCode: 503,
        }) as never,
      );
      await expect(
        service.findOfferByOfferId(9999, { throwOnRequestError: true }),
      ).rejects.toBeInstanceOf(BadGatewayException);

      httpGet.mockRejectedValueOnce(
        new BadGatewayException({
          code: 'OPTIMISE_UPSTREAM_ERROR',
          upstreamStatusCode: 0,
        }) as never,
      );
      await expect(
        service.findOfferByOfferId(9999, { throwOnRequestError: true }),
      ).rejects.toBeInstanceOf(BadGatewayException);
    });
  });

  describe('readCachedDestinationLink (#3054 review)', () => {
    const req = {
      userId: '5f9d5510aaaaaaaaaaaaaaaa',
      offerId: 1001,
      merchantId: 778,
      targetUrl: 'https://acme.example/page',
    };

    it('given the link for this identity already exists, then it is read with no mint and no tap written', async () => {
      const { service, deeplinkModel } = makeService();
      deeplinkModel.findOne.mockReturnValue(
        leanExec({ deeplink: 'https://track/opt/page?uid=x' }),
      );
      const gen = jest.spyOn(
        service as never as { generateDeeplink: jest.Mock },
        'generateDeeplink' as never,
      );

      await expect(
        service.readCachedDestinationLink(req),
      ).resolves.toMatchObject({ deeplink: 'https://track/opt/page?uid=x' });
      expect(gen).not.toHaveBeenCalled();
      expect(deeplinkModel.create).not.toHaveBeenCalled();
      expect(deeplinkModel.updateOne).not.toHaveBeenCalled();
    });

    it('given no link for this identity, then it resolves null and mints nothing', async () => {
      const { service, deeplinkModel } = makeService();
      deeplinkModel.findOne.mockReturnValue(leanExec(null));
      const gen = jest.spyOn(
        service as never as { generateDeeplink: jest.Mock },
        'generateDeeplink' as never,
      );

      await expect(service.readCachedDestinationLink(req)).resolves.toBeNull();
      expect(gen).not.toHaveBeenCalled();
      expect(deeplinkModel.create).not.toHaveBeenCalled();
    });
  });

  describe('readCachedDestinationLink tap recorder (#3054 review round 2)', () => {
    it('readCachedDestinationLink > given the link exists > then the recorder appends the tap time once, and the read writes nothing', async () => {
      const { service, deeplinkModel } = makeService();
      deeplinkModel.findOne.mockReturnValue(
        leanExec({ _id: 'dl-2', deeplink: 'https://track/opt/page?uid=x' }),
      );

      const served = await service.readCachedDestinationLink({
        userId: '5f9d5510aaaaaaaaaaaaaaaa',
        offerId: 1001,
        merchantId: 778,
        targetUrl: 'https://acme.example/page',
      });
      expect(served).not.toBeNull();
      expect(deeplinkModel.updateOne).not.toHaveBeenCalled();

      served?.recordTap?.();
      expect(deeplinkModel.updateOne).toHaveBeenCalledTimes(1);
      expect(deeplinkModel.updateOne).toHaveBeenCalledWith(
        { _id: 'dl-2' },
        { $push: { click_date: expect.any(Date) } },
      );
    });
  });

  describe('createTrackingLink', () => {
    const req = {
      userId: '5f9d5510aaaaaaaaaaaaaaaa',
      offerId: 1001,
      merchantId: 778,
      targetUrl: 'https://acme.example',
    };

    it('reuses an existing deeplink for the same identity (no mint)', async () => {
      const { service, deeplinkModel } = makeService();
      deeplinkModel.findOne.mockReturnValue(
        leanExec({ deeplink: 'https://track/opt/existing?uid=x' }),
      );
      const gen = jest.spyOn(
        service as never as { generateDeeplink: jest.Mock },
        'generateDeeplink' as never,
      );

      await expect(service.createTrackingLink(req)).resolves.toEqual({
        deeplink: 'https://track/opt/existing?uid=x',
      });
      expect(gen).not.toHaveBeenCalled();
      expect(deeplinkModel.create).not.toHaveBeenCalled();
    });

    it('mints, appends uid, and persists when no deeplink exists', async () => {
      const { service, deeplinkModel } = makeService();
      deeplinkModel.findOne.mockReturnValue(leanExec(null));
      jest
        .spyOn(
          service as never as { generateDeeplink: jest.Mock },
          'generateDeeplink' as never,
        )
        .mockResolvedValue('https://track.optimise/c/1001' as never);
      deeplinkModel.create.mockResolvedValue({
        deeplink: 'https://track.optimise/c/1001?uid=5f9d5510aaaaaaaaaaaaaaaa',
      });

      const result = await service.createTrackingLink(req);

      expect(result).toEqual({
        deeplink: 'https://track.optimise/c/1001?uid=5f9d5510aaaaaaaaaaaaaaaa',
      });
      expect(deeplinkModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'optimise',
          offer_id: 1001,
          merchant_id: 778,
          deeplink:
            'https://track.optimise/c/1001?uid=5f9d5510aaaaaaaaaaaaaaaa',
          // #2873 — the first tap is stamped, as Involve does.
          click_date: [expect.any(Date)],
        }),
      );
    });

    // #2873 — every reuse of an existing link appends the tap time, so the
    // missing-order tracer can see taps after the first.
    it('appends the tap time to an existing link on reuse', async () => {
      const { service, deeplinkModel } = makeService();
      deeplinkModel.findOne.mockReturnValue(
        leanExec({ _id: 'row-1', deeplink: 'https://track/opt/existing' }),
      );
      await service.createTrackingLink(req);
      expect(deeplinkModel.updateOne).toHaveBeenCalledWith(
        { _id: 'row-1' },
        { $push: { click_date: expect.any(Date) } },
      );
    });

    it('still returns the reused link when the tap-time write fails', async () => {
      const { service, deeplinkModel } = makeService();
      deeplinkModel.findOne.mockReturnValue(
        leanExec({ _id: 'row-1', deeplink: 'https://track/opt/existing' }),
      );
      deeplinkModel.updateOne.mockRejectedValue(new Error('mongo down'));
      await expect(service.createTrackingLink(req)).resolves.toEqual({
        deeplink: 'https://track/opt/existing',
      });
      await new Promise((r) => setImmediate(r));
    });
  });

  describe('httpGet auth + error safety', () => {
    it('sends the api key in the lowercase apikey header', async () => {
      const { service } = makeService();
      mockedAxios.get.mockResolvedValue({ data: [], headers: {} });

      await service.fetchAllCampaigns();

      expect(mockedAxios.get).toHaveBeenCalledWith(
        expect.stringContaining('/campaigns/'),
        expect.objectContaining({
          headers: { apikey: 'test-key' },
          params: expect.objectContaining({
            contactId: '2442123',
            agencyId: '118',
          }),
        }),
      );
    });

    it('maps an upstream failure to a leak-safe 502 (never rethrows the axios error)', async () => {
      const { service } = makeService();
      mockedAxios.get.mockRejectedValue({
        config: { headers: { apikey: 'test-key' } },
        response: { status: 401 },
      });

      await expect(service.fetchAllCampaigns()).rejects.toMatchObject({
        response: { code: 'OPTIMISE_UPSTREAM_ERROR', upstreamStatusCode: 401 },
      });
    });

    it("keeps Optimise's error code so a 403 ACCESS_DENIED is not just 'Bad Gateway'", async () => {
      const { service } = makeService();
      mockedAxios.get.mockRejectedValue({
        config: { headers: { apikey: 'test-key' } },
        response: { status: 403, data: { error: 'ACCESS_DENIED' } },
      });

      await expect(service.fetchAllCampaigns()).rejects.toMatchObject({
        response: {
          code: 'OPTIMISE_UPSTREAM_ERROR',
          upstreamStatusCode: 403,
          upstreamError: 'ACCESS_DENIED',
        },
      });
    });

    it('records the transport code when no response came back (timeout)', async () => {
      const { service } = makeService();
      mockedAxios.get.mockRejectedValue({
        code: 'ECONNABORTED',
        message: 'timeout of 10000ms exceeded',
        config: { headers: { apikey: 'test-key' } },
      });
      // #3111: a timeout is retried, so run the backoff waits on fake timers.
      jest.useFakeTimers();
      const read = service.fetchAllCampaigns().catch((e: unknown) => e);
      await jest.runAllTimersAsync();
      jest.useRealTimers();

      await expect(read).resolves.toMatchObject({
        response: {
          code: 'OPTIMISE_UPSTREAM_ERROR',
          upstreamStatusCode: 0,
          upstreamError: 'ECONNABORTED',
        },
      });
    });

    it('drops free-text upstream error bodies instead of copying them', async () => {
      const { service } = makeService();
      mockedAxios.get.mockRejectedValue({
        config: { headers: { apikey: 'test-key' } },
        response: {
          status: 400,
          data: { error: 'bad request for apikey test-key' },
        },
      });

      const error = await service.fetchAllCampaigns().catch((e: unknown) => e);
      expect(error).toMatchObject({
        response: { code: 'OPTIMISE_UPSTREAM_ERROR', upstreamStatusCode: 400 },
      });
      expect(
        (error as { getResponse: () => Record<string, unknown> }).getResponse(),
      ).not.toHaveProperty('upstreamError');
      expect(JSON.stringify(error)).not.toContain('test-key');
    });
  });

  // #3110: the nightly re-read must not loop on a partner that keeps
  // answering with full pages.
  describe('getConversions page cap (#3110)', () => {
    const fullPage = Array.from({ length: 50 }, (_, i) => ({
      conversionId: `OPT-${i}`,
    }));

    function unthrottled() {
      const made = makeService();
      jest
        .spyOn(
          made.service as never as { throttle: () => Promise<void> },
          'throttle',
        )
        .mockResolvedValue(undefined);
      return made;
    }

    it('fails, returning nothing, when the partner has more pages than the cap', async () => {
      const { service } = unthrottled();
      mockedAxios.get.mockResolvedValue({ data: fullPage, headers: {} });

      await expect(
        service.getConversions('2026-07-01', '2026-07-31', { maxPages: 3 }),
      ).rejects.toThrow('OPTIMISE_CONVERSIONS_PAGE_CAP');
      expect(mockedAxios.get).toHaveBeenCalledTimes(3);
    });

    it('reads every page that fits under the cap', async () => {
      const { service } = unthrottled();
      mockedAxios.get
        .mockResolvedValueOnce({ data: fullPage, headers: {} })
        .mockResolvedValueOnce({
          data: [{ conversionId: 'OPT-last' }],
          headers: {},
        });

      const rows = await service.getConversions('2026-07-01', '2026-07-31', {
        maxPages: 2,
      });

      expect(rows).toHaveLength(51);
      expect(mockedAxios.get).toHaveBeenCalledTimes(2);
    });
  });
});
