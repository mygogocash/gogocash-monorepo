import { BadGatewayException } from '@nestjs/common';
import axios from 'axios';
import { OptimiseService } from './optimise.service';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

const leanExec = <T>(value: T) => ({
  lean: () => ({ exec: () => Promise.resolve(value) }),
});

function makeService() {
  const offerModel = {
    updateOne: jest.fn().mockResolvedValue({}),
    updateMany: jest.fn().mockResolvedValue({}),
  };
  const deeplinkModel = {
    findOne: jest.fn().mockReturnValue(leanExec(null)),
    create: jest.fn(),
    updateOne: jest.fn().mockResolvedValue({}),
  };
  const service = new OptimiseService(
    offerModel as never,
    deeplinkModel as never,
  );
  return { service, offerModel, deeplinkModel };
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
      jest.spyOn(service, 'fetchAllCampaigns').mockResolvedValue([
        { productId: 1001, name: 'A', status: 'live', advertiserId: '778' },
        { productId: 1002, name: 'B', status: 'waiting' },
      ]);

      await expect(service.syncOffers()).resolves.toEqual({ upserted: 2 });

      expect(offerModel.updateOne).toHaveBeenCalledTimes(2);
      expect(offerModel.updateOne).toHaveBeenNthCalledWith(
        1,
        { source: 'optimise', offer_id: 1001 },
        {
          $set: expect.objectContaining({
            source: 'optimise',
            sync_mode: 'managed',
            partner_availability: 'available',
          }),
          $setOnInsert: expect.objectContaining({
            offer_id: 1001,
            merchant_id: 778,
            provider_external_id: '1001',
            status: 'pending_review',
            disabled: true,
          }),
        },
        { upsert: true },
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

    // A source-less legacy doc is canonically an Involve offer (offer.schema.ts
    // defaults `source` to 'involve'). Involve's own sync claims `null` for that
    // reason; Optimise copying that arm would let this sweep disable the entire
    // legacy Involve catalogue on the first run after the key is provisioned,
    // and let an id collision overwrite an Involve offer's tracking link.
    it('never widens its filters to source-less legacy (Involve) documents', async () => {
      const { service, offerModel } = makeService();
      jest
        .spyOn(service, 'fetchAllCampaigns')
        .mockResolvedValue([{ productId: 1001, name: 'A', status: 'live' }]);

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
        .spyOn(service, 'fetchAllCampaigns')
        .mockResolvedValue([{ productId: 1001, name: 'A', status: 'live' }]);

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
        .spyOn(service, 'fetchAllCampaigns')
        .mockResolvedValue([{ name: 'no-id', status: 'live' }]);

      await expect(service.syncOffers()).resolves.toEqual({ upserted: 0 });
      expect(offerModel.updateOne).not.toHaveBeenCalled();
    });

    it('does NOT sweep when the pull is empty (guards against wiping the catalogue)', async () => {
      const { service, offerModel } = makeService();
      jest.spyOn(service, 'fetchAllCampaigns').mockResolvedValue([]);

      await expect(service.syncOffers()).resolves.toEqual({ upserted: 0 });
      expect(offerModel.updateMany).not.toHaveBeenCalled();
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

      await expect(service.fetchAllCampaigns()).rejects.toMatchObject({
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
