import { BadGatewayException } from '@nestjs/common';
import axios from 'axios';
import { OptimiseService } from './optimise.service';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

const leanExec = <T>(value: T) => ({
  lean: () => ({ exec: () => Promise.resolve(value) }),
});

type UpsertOp = {
  updateOne: {
    filter: Record<string, unknown>;
    update: Record<string, Record<string, unknown>>;
    upsert: boolean;
  };
};

/** Every upsert the sync sent, as [filter, update, options] like updateOne. */
function upserts(model: { bulkWrite: jest.Mock }) {
  return model.bulkWrite.mock.calls.flatMap(([ops]: [UpsertOp[]]) =>
    ops.map(({ updateOne }) => [
      updateOne.filter,
      updateOne.update,
      { upsert: updateOne.upsert },
    ]),
  );
}

/** A minimal upsert store: equality filters, $set and $setOnInsert. */
function applyUpserts(store: Array<Record<string, unknown>>, ops: UpsertOp[]) {
  for (const { updateOne } of ops) {
    const { filter, update } = updateOne;
    let doc = store.find((d) =>
      Object.entries(filter).every(([k, v]) => d[k] === v),
    );
    if (!doc) {
      if (!updateOne.upsert) continue;
      doc = { ...filter, ...update.$setOnInsert };
      store.push(doc);
    }
    Object.assign(doc, update.$set);
  }
}

function makeService() {
  const offerModel = {
    updateOne: jest.fn().mockResolvedValue({}),
    updateMany: jest.fn().mockResolvedValue({}),
    bulkWrite: jest.fn().mockResolvedValue({}),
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

      // One round trip for the whole catalogue, in pull order.
      expect(offerModel.updateOne).not.toHaveBeenCalled();
      expect(offerModel.bulkWrite).toHaveBeenCalledTimes(1);
      expect(offerModel.bulkWrite.mock.calls[0][1]).toEqual({ ordered: true });
      expect(upserts(offerModel)).toHaveLength(2);
      expect(upserts(offerModel)[0]).toEqual([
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
      ]);
      expect(upserts(offerModel)[1][0]).toEqual({
        source: 'optimise',
        offer_id: 1002,
      });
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

      const upsertFilter = upserts(offerModel)[0][0];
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

      const update = upserts(offerModel)[0][1] as Record<string, unknown>;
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
      expect(offerModel.bulkWrite).not.toHaveBeenCalled();
    });

    it('does NOT sweep when the pull is empty (guards against wiping the catalogue)', async () => {
      const { service, offerModel } = makeService();
      jest.spyOn(service, 'fetchAllCampaigns').mockResolvedValue([]);

      await expect(service.syncOffers()).resolves.toEqual({ upserted: 0 });
      expect(offerModel.updateMany).not.toHaveBeenCalled();
      expect(offerModel.bulkWrite).not.toHaveBeenCalled();
    });

    it('is idempotent: a second identical pull sends the same upserts and adds no rows', async () => {
      const { service, offerModel } = makeService();
      jest.spyOn(service, 'fetchAllCampaigns').mockResolvedValue([
        { productId: 1001, name: 'A', status: 'live', advertiserId: '778' },
        { productId: 1002, name: 'B', status: 'waiting' },
        // A repeated campaign in one pull still lands on one row.
        { productId: 1001, name: 'A', status: 'live', advertiserId: '778' },
      ]);
      const store: Array<Record<string, unknown>> = [];

      await service.syncOffers();
      applyUpserts(store, offerModel.bulkWrite.mock.calls[0][0]);
      const firstPass = store.map((d) => ({ ...d }));
      await service.syncOffers();
      applyUpserts(store, offerModel.bulkWrite.mock.calls[1][0]);

      expect(store).toHaveLength(2);
      const [first, second] = offerModel.bulkWrite.mock.calls.map(
        ([ops]: [UpsertOp[]]) => ops.map((op) => op.updateOne.filter),
      );
      expect(second).toEqual(first);
      for (const [, update, options] of upserts(offerModel)) {
        expect(options).toEqual({ upsert: true });
        expect(Object.keys(update as object).sort()).toEqual([
          '$set',
          '$setOnInsert',
        ]);
      }
      // Admin curation seeded on insert survives the second pass.
      expect(store.map((d) => d.status)).toEqual(
        firstPass.map((d) => d.status),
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

  describe('shared gateway budget', () => {
    function withGateway(service: OptimiseService, acquire: jest.Mock) {
      Object.assign(service, { gateway: { acquire } });
      return acquire;
    }
    const busy = () =>
      new BadGatewayException({
        code: 'OPTIMISE_UPSTREAM_ERROR',
        upstreamStatusCode: 429,
      });
    const mintReq = {
      userId: '5f9d5510aaaaaaaaaaaaaaaa',
      offerId: 1001,
      merchantId: 778,
      targetUrl: 'https://acme.example',
    };

    it('given a Shop Now mint > then takes an interactive slot', async () => {
      const { service, deeplinkModel } = makeService();
      const acquire = withGateway(
        service,
        jest.fn().mockResolvedValue(undefined),
      );
      mockedAxios.get.mockResolvedValue({
        data: { deeplinkUrl: 'https://track.optimise/c/1001' },
        headers: {},
      });
      deeplinkModel.create.mockImplementation(async (doc) => doc);

      await service.createTrackingLink(mintReq);

      expect(acquire).toHaveBeenCalledWith('interactive');
    });

    it('given an empty gateway bucket > then a mint fails fast with the retryable 502 and never calls Optimise', async () => {
      const { service, deeplinkModel } = makeService();
      withGateway(service, jest.fn().mockRejectedValue(busy()));

      await expect(service.createTrackingLink(mintReq)).rejects.toMatchObject({
        response: { code: 'OPTIMISE_UPSTREAM_ERROR', upstreamStatusCode: 429 },
      });
      expect(mockedAxios.get).not.toHaveBeenCalled();
      expect(deeplinkModel.create).not.toHaveBeenCalled();
    });

    it('given the catalogue sync > then pages as a background caller', async () => {
      const { service } = makeService();
      const acquire = withGateway(
        service,
        jest.fn().mockResolvedValue(undefined),
      );
      mockedAxios.get.mockResolvedValue({ data: [], headers: {} });

      await service.fetchAllCampaigns();

      expect(acquire).toHaveBeenCalledWith('background');
    });

    it('given the conversions pull > then pages as a background caller', async () => {
      const { service } = makeService();
      const acquire = withGateway(
        service,
        jest.fn().mockResolvedValue(undefined),
      );
      mockedAxios.get.mockResolvedValue({ data: [], headers: {} });

      await service.getConversions('2026-09-01', '2026-09-02');

      expect(acquire).toHaveBeenCalledWith('background');
    });

    it('given an admin single-offer lookup > then it is interactive and a busy bucket is a non-fatal miss', async () => {
      const { service } = makeService();
      const acquire = withGateway(service, jest.fn().mockRejectedValue(busy()));

      await expect(service.findOfferByOfferId(1001)).resolves.toBeNull();
      expect(acquire).toHaveBeenCalledWith('interactive');
      expect(mockedAxios.get).not.toHaveBeenCalled();
    });

    it('given a background lookup > then waits as a background caller and surfaces a give-up when asked', async () => {
      const { service } = makeService();
      const acquire = withGateway(service, jest.fn().mockRejectedValue(busy()));

      await expect(
        service.findOfferByOfferId(1001, {
          background: true,
          throwOnRequestError: true,
        }),
      ).rejects.toMatchObject({
        response: { code: 'OPTIMISE_UPSTREAM_ERROR', upstreamStatusCode: 429 },
      });
      expect(acquire).toHaveBeenCalledWith('background');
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
  });
});
