import { BadGatewayException } from '@nestjs/common';
import axios from 'axios';
import { Types } from 'mongoose';
import { createHash } from 'node:crypto';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { MongoAccesstradeAdapter } from './accesstrade.mongo.adapter';
import { AccesstradeService } from './accesstrade.service';
import { buildAccesstradeProvisioningAuth } from './accesstrade.auth';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

const leanExec = <T>(value: T) => ({
  lean: () => ({ exec: () => Promise.resolve(value) }),
});

function makeService() {
  const offerModel = {
    updateOne: jest.fn().mockResolvedValue({}),
    updateMany: jest.fn().mockResolvedValue({}),
    find: jest.fn().mockReturnValue({
      limit: () => ({
        lean: () => Promise.resolve([]),
      }),
      lean: () => Promise.resolve([]),
    }),
  };
  const deeplinkModel = {
    findOne: jest.fn().mockReturnValue(leanExec(null)),
    create: jest.fn(),
    updateOne: jest.fn().mockResolvedValue({}),
  };
  const service = new AccesstradeService(
    new MongoAccesstradeAdapter(
      offerModel as never,
      deeplinkModel as never,
      new MongoAffiliateCatalogueAdapter(offerModel as never, {} as never),
      undefined,
    ),
  );
  return { service, offerModel, deeplinkModel };
}

const spyPrivate = (service: AccesstradeService, name: string) =>
  jest.spyOn(service as never as Record<string, jest.Mock>, name as never);

describe('AccesstradeService', () => {
  const OLD = { ...process.env };
  beforeEach(() => {
    process.env.ACCESSTRADE_USERNAME = 'pub@gogocash.co';
    process.env.ACCESSTRADE_PASSWORD = 'secret123';
    process.env.ACCESSTRADE_SITE_ID = '555';
    process.env.ACCESSTRADE_API_BASE = 'https://gurkha.accesstrade.in.th';
  });
  afterEach(() => {
    process.env = { ...OLD };
    mockedAxios.get.mockReset();
    jest.clearAllMocks();
  });

  describe('syncOffers', () => {
    it('upserts each campaign scoped to source accesstrade', async () => {
      const { service, offerModel } = makeService();
      spyPrivate(service, 'fetchAllCampaigns').mockResolvedValue([
        { id: 42, name: 'Shopee', status: 'RUNNING' },
        { id: 43, name: 'Lazada', status: 'PAUSED' },
      ] as never);

      await expect(service.syncOffers()).resolves.toEqual({ upserted: 2 });

      expect(offerModel.updateOne).toHaveBeenNthCalledWith(
        1,
        { source: 'accesstrade', offer_id: 42 },
        {
          $set: expect.objectContaining({
            source: 'accesstrade',
            sync_mode: 'managed',
          }),
          $setOnInsert: expect.objectContaining({
            offer_id: 42,
            merchant_id: 42,
            provider_external_id: '42',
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
    });

    it('syncOffers > given a hidden campaign listed again > then the upsert leaves it hidden', async () => {
      const { service, offerModel } = makeService();
      const stored: Record<string, unknown>[] = [
        {
          source: 'accesstrade',
          offer_id: 42,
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
      spyPrivate(service, 'fetchAllCampaigns').mockResolvedValue([
        { id: 42, name: 'Shopee', status: 'RUNNING' },
      ] as never);

      await service.syncOffers();

      expect(stored[0]).toMatchObject({
        status: 'approved',
        partner_availability: 'unavailable',
        partner_last_sync_state: 'succeeded',
      });
    });

    // A source-less legacy doc is canonically an Involve offer (offer.schema.ts
    // defaults `source` to 'involve'). Involve's sync claims `null` for that
    // reason; Accesstrade must not, or an `offer_id` collision would overwrite
    // an Involve offer's tracking link with an Accesstrade one.
    it('never widens its filter to source-less legacy (Involve) documents', async () => {
      const { service, offerModel } = makeService();
      spyPrivate(service, 'fetchAllCampaigns').mockResolvedValue([
        { id: 42, name: 'Shopee', status: 'RUNNING' },
      ] as never);

      await service.syncOffers();

      const upsertFilter = offerModel.updateOne.mock.calls[0][0];
      expect(upsertFilter.source).toBe('accesstrade');
      expect(JSON.stringify(upsertFilter)).not.toContain('null');
    });

    // #5541: the sync writes what the mapper stores, so a THB campaign's
    // CPA_FIXED reward reaches the stored row as a THB amount.
    it('syncOffers > given a THB campaign with a CPA_FIXED reward > then it stores the reward as a THB amount and CPC as sent', async () => {
      const { service, offerModel } = makeService();
      spyPrivate(service, 'fetchAllCampaigns').mockResolvedValue([
        {
          id: 2201,
          name: 'Fixed Cash TH',
          currency: 'THB',
          highestRewardSummaries: [
            { type: 'CPA_FIXED', reward: 50 },
            { type: 'CPC', reward: 100 },
          ],
        },
      ] as never);

      await service.syncOffers();

      const write = offerModel.updateOne.mock.calls[0][1].$set;
      expect(write.commissions).toEqual([
        { CPA_FIXED: 'THB 50.00' },
        { CPC: '100' },
      ]);
      expect(write.currency).toBe('THB');
    });

    // `status` is admin curation, not upstream state. Re-stamping it on every
    // pass would revert every approve an admin made.
    it('seeds status only on insert, so a re-sync cannot revert admin curation', async () => {
      const { service, offerModel } = makeService();
      spyPrivate(service, 'fetchAllCampaigns').mockResolvedValue([
        { id: 42, name: 'Shopee', status: 'RUNNING' },
      ] as never);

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

    // Affiliated + unaffiliated is still a partial catalogue (applied/rejected
    // live elsewhere). With the ended-programme switch off (default), absence
    // from the list never hides — that would treat "on another list" as ended.
    it('never hides from list absence alone while the ended-programme switch is off', async () => {
      const { service, offerModel } = makeService();
      delete process.env.ACCESSTRADE_ENDED_PROGRAMME_HIDE_ENABLED;
      spyPrivate(service, 'fetchAllCampaigns').mockResolvedValue([
        { id: 42, name: 'Shopee', status: 'RUNNING' },
        { id: 43, name: 'Lazada', status: 'PAUSED' },
      ] as never);

      await service.syncOffers();

      expect(offerModel.find).not.toHaveBeenCalled();
      expect(offerModel.updateMany).not.toHaveBeenCalled();
    });

    describe('ended-programme check (#3111)', () => {
      const liveMissing = {
        _id: new Types.ObjectId('aaaaaaaaaaaaaaaaaaaaaaaa'),
        offer_id: 99,
        source: 'accesstrade',
        offer_name: 'Gone Shop',
        status: 'approved',
        disabled: false,
        cashback_allowed: true,
      };

      function mockCandidateFind(
        offerModel: ReturnType<typeof makeService>['offerModel'],
        candidates: unknown[],
        hideRows: unknown[] = candidates,
      ) {
        offerModel.find
          .mockReturnValueOnce({
            limit: () => ({
              lean: () => Promise.resolve(candidates),
            }),
          })
          .mockReturnValueOnce({
            lean: () => Promise.resolve(hideRows),
          });
      }

      it('hides a live programme only when the single-programme lookup answers not found', async () => {
        process.env.ACCESSTRADE_ENDED_PROGRAMME_HIDE_ENABLED = '1';
        const { service, offerModel } = makeService();
        spyPrivate(service, 'fetchAllCampaigns').mockResolvedValue([
          { id: 42, name: 'Shopee', status: 'RUNNING' },
        ] as never);
        mockCandidateFind(offerModel, [liveMissing]);
        const lookup = spyPrivate(
          service,
          'findOfferByOfferId',
        ).mockResolvedValueOnce(null as never);

        await expect(service.syncOffers()).resolves.toEqual({ upserted: 1 });

        expect(lookup).toHaveBeenCalledWith(99, { throwOnRequestError: true });
        expect(offerModel.updateMany).toHaveBeenCalled();
        const hideFilter = offerModel.find.mock.calls[1][0];
        expect(hideFilter).toEqual(
          expect.objectContaining({
            source: 'accesstrade',
            offer_id: { $in: [99] },
          }),
        );
        expect(
          offerModel.updateMany.mock.calls.some(
            (call) => call[1]?.$set?.partner_availability === 'unavailable',
          ),
        ).toBe(true);
      });

      it('does not hide when the single-programme lookup still finds the campaign', async () => {
        process.env.ACCESSTRADE_ENDED_PROGRAMME_HIDE_ENABLED = '1';
        const { service, offerModel } = makeService();
        spyPrivate(service, 'fetchAllCampaigns').mockResolvedValue([
          { id: 42, name: 'Shopee', status: 'RUNNING' },
        ] as never);
        mockCandidateFind(offerModel, [liveMissing]);
        spyPrivate(service, 'findOfferByOfferId').mockResolvedValueOnce({
          offer_id: 99,
        } as never);

        await service.syncOffers();

        expect(offerModel.updateMany).not.toHaveBeenCalled();
      });

      it('does not hide when the single-programme lookup fails (outage)', async () => {
        process.env.ACCESSTRADE_ENDED_PROGRAMME_HIDE_ENABLED = '1';
        const { service, offerModel } = makeService();
        spyPrivate(service, 'fetchAllCampaigns').mockResolvedValue([
          { id: 42, name: 'Shopee', status: 'RUNNING' },
        ] as never);
        mockCandidateFind(offerModel, [liveMissing]);
        spyPrivate(service, 'findOfferByOfferId').mockRejectedValueOnce(
          new BadGatewayException({
            code: 'ACCESSTRADE_UPSTREAM_ERROR',
            upstreamStatusCode: 502,
          }) as never,
        );

        await service.syncOffers();

        expect(offerModel.updateMany).not.toHaveBeenCalled();
      });

      it('skips the check entirely when this run saw no campaigns', async () => {
        process.env.ACCESSTRADE_ENDED_PROGRAMME_HIDE_ENABLED = '1';
        const { service, offerModel } = makeService();
        spyPrivate(service, 'fetchAllCampaigns').mockResolvedValue([] as never);
        const lookup = spyPrivate(service, 'findOfferByOfferId');

        await service.syncOffers();

        expect(offerModel.find).not.toHaveBeenCalled();
        expect(lookup).not.toHaveBeenCalled();
        expect(offerModel.updateMany).not.toHaveBeenCalled();
      });

      it('treats values other than the literal 1 as off', async () => {
        process.env.ACCESSTRADE_ENDED_PROGRAMME_HIDE_ENABLED = 'true';
        const { service, offerModel } = makeService();
        spyPrivate(service, 'fetchAllCampaigns').mockResolvedValue([
          { id: 42, name: 'Shopee', status: 'RUNNING' },
        ] as never);

        await service.syncOffers();

        expect(offerModel.find).not.toHaveBeenCalled();
      });
    });

    it('does NOT sweep on an empty pull', async () => {
      const { service, offerModel } = makeService();
      spyPrivate(service, 'fetchAllCampaigns').mockResolvedValue([] as never);
      await expect(service.syncOffers()).resolves.toEqual({ upserted: 0 });
      expect(offerModel.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('syncOffers intake rules (#3884)', () => {
    const provision = { data: { userUid: 'uid-1', secretKey: 'sk-1' } };
    afterEach(() => {
      delete process.env.PROGRAMME_INTAKE_RULES_ENABLED;
    });

    it('#3884 > with the rules on, a campaign only on the unaffiliated list is not brought in', async () => {
      process.env.PROGRAMME_INTAKE_RULES_ENABLED = '1';
      const { service, offerModel } = makeService();
      mockedAxios.get
        .mockResolvedValueOnce(provision)
        .mockResolvedValueOnce({
          data: [{ id: 10, name: 'Approved Shop', url: 'https://atth.me/10' }],
        })
        .mockResolvedValueOnce({
          data: [{ id: 20, name: 'Not Applied Shop' }],
        });

      await service.syncOffers();

      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { source: 'accesstrade', offer_id: 10 },
        expect.anything(),
        { upsert: true },
      );
      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { source: 'accesstrade', offer_id: 20 },
        expect.anything(),
        { upsert: false },
      );
    });

    it('#3884 > with the rules off, both lists are upserted as before', async () => {
      delete process.env.PROGRAMME_INTAKE_RULES_ENABLED;
      const { service, offerModel } = makeService();
      mockedAxios.get
        .mockResolvedValueOnce(provision)
        .mockResolvedValueOnce({
          data: [{ id: 10, name: 'Approved Shop', url: 'https://atth.me/10' }],
        })
        .mockResolvedValueOnce({
          data: [{ id: 20, name: 'Not Applied Shop' }],
        });

      await service.syncOffers();

      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { source: 'accesstrade', offer_id: 10 },
        expect.anything(),
        { upsert: true },
      );
      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { source: 'accesstrade', offer_id: 20 },
        expect.anything(),
        { upsert: true },
      );
    });

    it('#3884 > the switch is read on every run, not once when the service is built', async () => {
      delete process.env.PROGRAMME_INTAKE_RULES_ENABLED;
      const { service, offerModel } = makeService();
      mockedAxios.get
        .mockResolvedValueOnce(provision)
        .mockResolvedValueOnce({
          data: [{ id: 10, name: 'Approved Shop', url: 'https://atth.me/10' }],
        })
        .mockResolvedValueOnce({
          data: [{ id: 20, name: 'Not Applied Shop' }],
        });

      await service.syncOffers();
      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { source: 'accesstrade', offer_id: 20 },
        expect.anything(),
        { upsert: true },
      );

      // The provisioned session is cached on the service, so the second run
      // makes only the two list requests.
      offerModel.updateOne.mockClear();
      process.env.PROGRAMME_INTAKE_RULES_ENABLED = '1';
      mockedAxios.get
        .mockResolvedValueOnce({
          data: [{ id: 10, name: 'Approved Shop', url: 'https://atth.me/10' }],
        })
        .mockResolvedValueOnce({
          data: [{ id: 20, name: 'Not Applied Shop' }],
        });

      await service.syncOffers();
      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { source: 'accesstrade', offer_id: 20 },
        expect.anything(),
        { upsert: false },
      );
    });

    it('#3884 > fetchCampaignsWithAffiliation marks each row and keeps the affiliated one for an id on both lists', async () => {
      const { service } = makeService();
      mockedAxios.get
        .mockResolvedValueOnce(provision)
        .mockResolvedValueOnce({
          data: [{ id: 42, name: 'Aff', url: 'https://atth.me/a' }],
        })
        .mockResolvedValueOnce({
          data: [
            { id: 42, name: 'Unaff' },
            { id: 43, name: 'Other' },
          ],
        });

      await expect(service.fetchCampaignsWithAffiliation()).resolves.toEqual([
        {
          item: { id: 42, name: 'Aff', url: 'https://atth.me/a' },
          affiliated: true,
        },
        { item: { id: 43, name: 'Other' }, affiliated: false },
      ]);
    });
  });

  describe('findOfferByOfferId', () => {
    it('maps a live campaign lookup and returns null on error', async () => {
      const { service } = makeService();
      const httpGet = spyPrivate(service, 'httpGet');

      httpGet.mockResolvedValueOnce({
        id: 42,
        name: 'Shopee',
        url: 'https://at/42',
      } as never);
      await expect(service.findOfferByOfferId(42)).resolves.toMatchObject({
        offer_id: 42,
        tracking_link: 'https://at/42',
      });

      httpGet.mockRejectedValueOnce(new Error('boom') as never);
      await expect(service.findOfferByOfferId(99)).resolves.toBeNull();
    });

    // #2881 gap 1 — the daily refresh must tell an outage from a delisting.
    it('given throwOnRequestError > then a 404 is null and any other failure throws', async () => {
      const { service } = makeService();
      const httpGet = spyPrivate(service, 'httpGet');

      httpGet.mockRejectedValueOnce(
        new BadGatewayException({
          code: 'ACCESSTRADE_UPSTREAM_ERROR',
          upstreamStatusCode: 404,
        }) as never,
      );
      await expect(
        service.findOfferByOfferId(99, { throwOnRequestError: true }),
      ).resolves.toBeNull();

      httpGet.mockRejectedValueOnce(
        new BadGatewayException({
          code: 'ACCESSTRADE_UPSTREAM_ERROR',
          upstreamStatusCode: 502,
        }) as never,
      );
      await expect(
        service.findOfferByOfferId(99, { throwOnRequestError: true }),
      ).rejects.toBeInstanceOf(BadGatewayException);
    });
  });

  describe('readCachedDestinationLink (#3054 review)', () => {
    const req = {
      userId: '5f9d5510aaaaaaaaaaaaaaaa',
      offerId: 42,
      merchantId: 42,
      targetUrl: 'https://shop.example/',
    };

    it('given the creative for this member and landing page already exists, then it is read with no creative and no tap written', async () => {
      const { service, deeplinkModel } = makeService();
      deeplinkModel.findOne.mockReturnValue(
        leanExec({
          deeplink: 'http://click.at/adv.php?rk=home',
          destination_url: req.targetUrl,
        }),
      );
      const creative = spyPrivate(service, 'createCustomCreative');

      await expect(
        service.readCachedDestinationLink(req),
      ).resolves.toMatchObject({ deeplink: 'http://click.at/adv.php?rk=home' });
      expect(creative).not.toHaveBeenCalled();
      expect(deeplinkModel.create).not.toHaveBeenCalled();
      expect(deeplinkModel.updateOne).not.toHaveBeenCalled();
    });

    it('given no creative for this landing page, then it resolves null and creates nothing', async () => {
      const { service, deeplinkModel } = makeService();
      const creative = spyPrivate(service, 'createCustomCreative');

      await expect(service.readCachedDestinationLink(req)).resolves.toBeNull();
      expect(creative).not.toHaveBeenCalled();
      expect(deeplinkModel.create).not.toHaveBeenCalled();
    });

    it('given a creative made for another landing page, then it resolves null rather than handing that link out', async () => {
      const { service, deeplinkModel } = makeService();
      deeplinkModel.findOne.mockReturnValue(
        leanExec({
          deeplink: 'http://click.at/adv.php?rk=other',
          destination_url: 'https://shop.example/other',
        }),
      );

      await expect(service.readCachedDestinationLink(req)).resolves.toBeNull();
    });
  });

  describe('readCachedDestinationLink tap recorder (#3054 review round 2)', () => {
    it('readCachedDestinationLink > given the creative exists > then the recorder appends the tap time once, and the read writes nothing', async () => {
      const { service, deeplinkModel } = makeService();
      deeplinkModel.findOne.mockReturnValue(
        leanExec({
          _id: 'dl-1',
          deeplink: 'http://click.at/adv.php?rk=home',
          destination_url: 'https://shop.example/',
        }),
      );

      const served = await service.readCachedDestinationLink({
        userId: '5f9d5510aaaaaaaaaaaaaaaa',
        offerId: 42,
        merchantId: 42,
        targetUrl: 'https://shop.example/',
      });
      expect(served).not.toBeNull();
      expect(deeplinkModel.updateOne).not.toHaveBeenCalled();

      served?.recordTap?.();
      expect(deeplinkModel.updateOne).toHaveBeenCalledTimes(1);
      expect(deeplinkModel.updateOne).toHaveBeenCalledWith(
        { _id: 'dl-1' },
        { $push: { click_date: expect.any(Date) } },
      );
    });
  });

  describe('createTrackingLink', () => {
    const req = {
      userId: '5f9d5510aaaaaaaaaaaaaaaa',
      offerId: 42,
      merchantId: 42,
      targetUrl: 'https://shopee.co.th/x',
    };

    it('reuses an existing deeplink (no creative created)', async () => {
      const { service, deeplinkModel } = makeService();
      deeplinkModel.findOne.mockReturnValue(
        leanExec({
          deeplink: 'http://click.at/adv.php?rk=abc',
          destination_url: req.targetUrl,
        }),
      );
      const creative = spyPrivate(service, 'createCustomCreative');

      await expect(service.createTrackingLink(req)).resolves.toEqual({
        deeplink: 'http://click.at/adv.php?rk=abc',
      });
      expect(creative).not.toHaveBeenCalled();
    });

    // #3111 — the identity of a product-page link is unchanged (SHA-256 of the
    // URL as minted), so links members already hold are still found and reused.
    it('looks a product-page link up by the SHA-256 of its URL, as before', async () => {
      const { service, deeplinkModel } = makeService();
      deeplinkModel.findOne.mockReturnValue(
        leanExec({
          deeplink: 'http://click.at/adv.php?rk=abc',
          destination_url: req.targetUrl,
        }),
      );

      await service.createTrackingLink(req);

      expect(deeplinkModel.findOne).toHaveBeenCalledWith({
        source: 'accesstrade',
        user_id: new Types.ObjectId(req.userId),
        offer_id: 42,
        merchant_id: 42,
        destination_hash: createHash('sha256')
          .update(req.targetUrl, 'utf8')
          .digest('hex'),
      });
    });

    it('creates a custom creative and persists the affiliateLink when none exists', async () => {
      const { service, deeplinkModel } = makeService();
      spyPrivate(service, 'createCustomCreative').mockResolvedValue(
        'http://click.at/adv.php?rk=xyz' as never,
      );
      deeplinkModel.create.mockResolvedValue({
        deeplink: 'http://click.at/adv.php?rk=xyz',
      });

      await expect(service.createTrackingLink(req)).resolves.toEqual({
        deeplink: 'http://click.at/adv.php?rk=xyz',
      });
      expect(deeplinkModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'accesstrade',
          offer_id: 42,
          deeplink: 'http://click.at/adv.php?rk=xyz',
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
        leanExec({
          _id: 'row-1',
          deeplink: 'http://click.at/adv.php?rk=abc',
          destination_url: req.targetUrl,
        }),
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
        leanExec({
          _id: 'row-1',
          deeplink: 'http://click.at/adv.php?rk=abc',
          destination_url: req.targetUrl,
        }),
      );
      deeplinkModel.updateOne.mockImplementation(() => {
        throw new Error('mongo down');
      });
      await expect(service.createTrackingLink(req)).resolves.toEqual({
        deeplink: 'http://click.at/adv.php?rk=abc',
      });
    });

    it('reuses the winning deeplink and appends tap time when concurrent insert hits Mongo 11000 (#6709)', async () => {
      const { service, deeplinkModel } = makeService();
      spyPrivate(service, 'createCustomCreative').mockResolvedValue(
        'http://click.at/adv.php?rk=loser' as never,
      );
      deeplinkModel.findOne
        .mockReturnValueOnce(leanExec(null))
        .mockReturnValueOnce(
          leanExec({
            _id: 'winner-1',
            deeplink: 'http://click.at/adv.php?rk=winner',
            destination_url: req.targetUrl,
          }),
        );
      deeplinkModel.create.mockRejectedValueOnce(
        Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
      );

      await expect(service.createTrackingLink(req)).resolves.toEqual({
        deeplink: 'http://click.at/adv.php?rk=winner',
      });
      expect(deeplinkModel.updateOne).toHaveBeenCalledWith(
        { _id: 'winner-1' },
        { $push: { click_date: expect.any(Date) } },
      );
    });

    it('reuses the winning deeplink when the port throws DuplicateKeyError (#6709)', async () => {
      const { service, deeplinkModel } = makeService();
      spyPrivate(service, 'createCustomCreative').mockResolvedValue(
        'http://click.at/adv.php?rk=loser' as never,
      );
      deeplinkModel.findOne
        .mockReturnValueOnce(leanExec(null))
        .mockReturnValueOnce(
          leanExec({
            _id: 'winner-2',
            deeplink: 'http://click.at/adv.php?rk=winner2',
            destination_url: req.targetUrl,
          }),
        );
      deeplinkModel.create.mockRejectedValueOnce(
        new DuplicateKeyError('duplicate identity'),
      );

      await expect(service.createTrackingLink(req)).resolves.toEqual({
        deeplink: 'http://click.at/adv.php?rk=winner2',
      });
      expect(deeplinkModel.updateOne).toHaveBeenCalledWith(
        { _id: 'winner-2' },
        { $push: { click_date: expect.any(Date) } },
      );
    });

    it('refuses with AFFILIATE_MEMBER_TAG_UNAVAILABLE when duplicate winner has a mismatched or missing destinationUrl (#6709)', async () => {
      const { service, deeplinkModel } = makeService();
      spyPrivate(service, 'createCustomCreative').mockResolvedValue(
        'http://click.at/adv.php?rk=loser' as never,
      );
      deeplinkModel.findOne
        .mockReturnValueOnce(leanExec(null))
        .mockReturnValueOnce(
          leanExec({
            _id: 'winner-q',
            deeplink: 'https://atth.me/untagged',
          }),
        );
      deeplinkModel.create.mockRejectedValueOnce(
        Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
      );

      await expect(service.createTrackingLink(req)).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
        }),
        status: 422,
      });
      expect(deeplinkModel.updateOne).not.toHaveBeenCalled();
    });

    it('rethrows non-duplicate insert errors instead of masking them as duplicates (#6709)', async () => {
      const { service, deeplinkModel } = makeService();
      spyPrivate(service, 'createCustomCreative').mockResolvedValue(
        'http://click.at/adv.php?rk=xyz' as never,
      );
      deeplinkModel.create.mockRejectedValueOnce(
        new Error('mongo connection lost'),
      );

      await expect(service.createTrackingLink(req)).rejects.toThrow(
        'mongo connection lost',
      );
      expect(deeplinkModel.findOne).toHaveBeenCalledTimes(1);
    });

    /*
     * #3111 — AccessTrade's quicklink carries no member tag, so an order made
     * through it can never reach the member. The custom creative is the only
     * mint that carries one (`subIds` uid), and it needs a landing page: the
     * general Shop Now tap now arrives with the shop's home page. Without one
     * there is no link at all, never an untagged one.
     */
    describe('member tag (#3111)', () => {
      const MEMBER_TAG_UNAVAILABLE = {
        response: expect.objectContaining({
          code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
        }),
        status: 422,
      };

      function mockAccesstradeHttp(): void {
        mockedAxios.get.mockImplementation((url: string) =>
          Promise.resolve(
            String(url).includes('/publishers/auth/')
              ? { data: { userUid: 'uid-1', secretKey: 'sk-1' } }
              : { data: { affiliateLink: 'https://atth.me/untagged' } },
          ),
        );
        mockedAxios.post = jest.fn().mockResolvedValue({
          data: { affiliateLink: 'https://atth.me/tagged' },
        }) as never;
      }

      it('given no landing page > then it refuses and never calls AccessTrade', async () => {
        const { service, deeplinkModel } = makeService();
        mockAccesstradeHttp();

        await expect(
          service.createTrackingLink({ ...req, targetUrl: '' }),
        ).rejects.toMatchObject(MEMBER_TAG_UNAVAILABLE);

        expect(mockedAxios.get).not.toHaveBeenCalled();
        expect(mockedAxios.post).not.toHaveBeenCalled();
        expect(deeplinkModel.findOne).not.toHaveBeenCalled();
        expect(deeplinkModel.create).not.toHaveBeenCalled();
      });

      it('given a stored quicklink row (no landing page) > then that untagged link is never handed out', async () => {
        const { service, deeplinkModel } = makeService();
        mockAccesstradeHttp();
        deeplinkModel.findOne.mockReturnValue(
          leanExec({ _id: 'row-q', deeplink: 'https://atth.me/untagged' }),
        );

        await expect(service.createTrackingLink(req)).rejects.toMatchObject(
          MEMBER_TAG_UNAVAILABLE,
        );
        expect(deeplinkModel.updateOne).not.toHaveBeenCalled();
      });

      it('given the shop home page > then it mints a custom creative tagged with the member uid', async () => {
        const { service, deeplinkModel } = makeService();
        mockAccesstradeHttp();
        deeplinkModel.create.mockImplementation((row: { deeplink: string }) =>
          Promise.resolve(row),
        );
        const home = 'https://lazada.co.th/';

        await expect(
          service.createTrackingLink({ ...req, targetUrl: home }),
        ).resolves.toEqual({ deeplink: 'https://atth.me/tagged' });

        expect(mockedAxios.post).toHaveBeenCalledTimes(1);
        const [url, body] = (mockedAxios.post as jest.Mock).mock.calls[0];
        expect(String(url)).toMatch(/\/campaigns\/42\/creatives\/custom$/);
        expect(body).toMatchObject({
          landingUrl: home,
          subIds: [{ label: 'uid', value: req.userId, name: 'uid' }],
        });
        // The only GET is provisioning; the quicklink is never asked for.
        for (const [getUrl] of mockedAxios.get.mock.calls) {
          expect(String(getUrl)).toContain('/publishers/auth/');
        }
        expect(deeplinkModel.create).toHaveBeenCalledWith(
          expect.objectContaining({ destination_url: home }),
        );
      });

      it('given a member id that is not a user id > then it refuses and never calls AccessTrade', async () => {
        const { service, deeplinkModel } = makeService();
        mockAccesstradeHttp();

        await expect(
          service.createTrackingLink({ ...req, userId: 'not-a-member' }),
        ).rejects.toMatchObject(MEMBER_TAG_UNAVAILABLE);
        expect(mockedAxios.get).not.toHaveBeenCalled();
        expect(mockedAxios.post).not.toHaveBeenCalled();
        expect(deeplinkModel.create).not.toHaveBeenCalled();
      });
    });
  });

  describe('provisioning + JWT auth', () => {
    it('provisions with the SHA256(user:md5(pw)) header, then sends a Bearer JWT + user-type header', async () => {
      const { service } = makeService();
      // Provisioning call (GET /publishers/auth/{email}) then affiliated +
      // unaffiliated campaign lists (live gurkha returns a raw array).
      mockedAxios.get
        .mockResolvedValueOnce({
          data: { userUid: 'uid-1', secretKey: 'sk-1' },
        })
        .mockResolvedValueOnce({ data: [] })
        .mockResolvedValueOnce({ data: [] });

      await service.fetchAllCampaigns();

      // First call = provisioning, authorized by the derived hash (NOT a JWT).
      expect(mockedAxios.get).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining('/publishers/auth/pub%40gogocash.co'),
        expect.objectContaining({
          headers: {
            Authorization: buildAccesstradeProvisioningAuth(
              'pub@gogocash.co',
              'secret123',
            ),
          },
        }),
      );
      // Second call = campaigns, authorized by a Bearer JWT + publisher header.
      const secondArgs = mockedAxios.get.mock.calls[1][1] as {
        headers: Record<string, string>;
      };
      expect(secondArgs.headers.Authorization).toMatch(/^Bearer eyJ/);
      expect(secondArgs.headers['X-Accesstrade-User-Type']).toBe('publisher');
    });

    it('maps a provisioning failure to a leak-safe error (never echoes the password header)', async () => {
      const { service } = makeService();
      mockedAxios.get.mockRejectedValueOnce({ response: { status: 401 } });

      await expect(service.fetchAllCampaigns()).rejects.toMatchObject({
        response: {
          code: 'ACCESSTRADE_PROVISION_FAILED',
          upstreamStatusCode: 401,
        },
      });
    });
  });

  describe('fetchAllCampaigns live catalogue', () => {
    const provision = { data: { userUid: 'uid-1', secretKey: 'sk-1' } };

    it('reads a raw array body (live gurkha), not only {content}', async () => {
      const { service } = makeService();
      mockedAxios.get
        .mockResolvedValueOnce(provision)
        .mockResolvedValueOnce({
          data: [
            { id: 1115, name: 'DMM Point Shop', url: 'https://atth.me/a' },
          ],
        })
        .mockResolvedValueOnce({
          data: [{ id: 1119, name: "Lotus's Money Plus" }],
        });

      const rows = await service.fetchAllCampaigns();

      expect(rows.map((r) => r.id)).toEqual([1115, 1119]);
      expect(String(mockedAxios.get.mock.calls[1][0])).toContain(
        '/campaigns/affiliated',
      );
      expect(String(mockedAxios.get.mock.calls[2][0])).toContain(
        '/campaigns/unaffiliated',
      );
    });

    it('still accepts the documented {content} envelope', async () => {
      const { service } = makeService();
      mockedAxios.get
        .mockResolvedValueOnce(provision)
        .mockResolvedValueOnce({
          data: {
            content: [{ id: 42, name: 'Affiliated', url: 'https://at/42' }],
          },
        })
        .mockResolvedValueOnce({
          data: { content: [{ id: 43, name: 'Unaffiliated' }] },
        });

      await expect(service.fetchAllCampaigns()).resolves.toEqual([
        { id: 42, name: 'Affiliated', url: 'https://at/42' },
        { id: 43, name: 'Unaffiliated' },
      ]);
    });

    it('keeps the affiliated row when the same id also appears unaffiliated', async () => {
      const { service } = makeService();
      mockedAxios.get
        .mockResolvedValueOnce(provision)
        .mockResolvedValueOnce({
          data: [{ id: 42, name: 'Aff', url: 'https://atth.me/a' }],
        })
        .mockResolvedValueOnce({
          data: [{ id: 42, name: 'Unaff' }],
        });

      const rows = await service.fetchAllCampaigns();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual({
        id: 42,
        name: 'Aff',
        url: 'https://atth.me/a',
      });
    });

    it('pages affiliated until a short page', async () => {
      const { service } = makeService();
      const page1 = Array.from({ length: 20 }, (_, i) => ({ id: i + 1 }));
      mockedAxios.get
        .mockResolvedValueOnce(provision)
        .mockResolvedValueOnce({ data: page1 })
        .mockResolvedValueOnce({ data: [{ id: 21 }] })
        .mockResolvedValueOnce({ data: [] });

      const rows = await service.fetchAllCampaigns();
      expect(rows).toHaveLength(21);
      expect(String(mockedAxios.get.mock.calls[1][0])).toContain(
        '/campaigns/affiliated',
      );
      expect(String(mockedAxios.get.mock.calls[2][0])).toContain(
        '/campaigns/affiliated',
      );
      expect(String(mockedAxios.get.mock.calls[3][0])).toContain(
        '/campaigns/unaffiliated',
      );
    });

    it('stops paging when a full page repeats the first id', async () => {
      const { service } = makeService();
      const page = Array.from({ length: 20 }, (_, i) => ({ id: i + 1 }));
      mockedAxios.get
        .mockResolvedValueOnce(provision)
        .mockResolvedValueOnce({ data: page })
        .mockResolvedValueOnce({ data: page })
        .mockResolvedValueOnce({ data: [] });

      const rows = await service.fetchAllCampaigns();
      expect(rows).toHaveLength(20);
      const affCalls = mockedAxios.get.mock.calls.filter((c) =>
        String(c[0]).includes('/campaigns/affiliated'),
      );
      expect(affCalls).toHaveLength(2);
    });

    it('stops affiliated paging after the page cap even if every page is full', async () => {
      const { service } = makeService();
      mockedAxios.get.mockImplementation(async (url: string) => {
        if (String(url).includes('/publishers/auth/')) {
          return { data: { userUid: 'uid-1', secretKey: 'sk-1' } };
        }
        if (String(url).includes('unaffiliated')) {
          return { data: [] };
        }
        const affCallsSoFar = mockedAxios.get.mock.calls.filter((c) =>
          String(c[0]).includes('/campaigns/affiliated'),
        ).length;
        const start = (affCallsSoFar - 1) * 20 + 1;
        return {
          data: Array.from({ length: 20 }, (_, i) => ({ id: start + i })),
        };
      });

      const rows = await service.fetchAllCampaigns();
      const affCalls = mockedAxios.get.mock.calls.filter((c) =>
        String(c[0]).includes('/campaigns/affiliated'),
      );
      expect(affCalls).toHaveLength(25);
      expect(rows).toHaveLength(500);
    });
  });

  // #3110: the nightly re-read must not loop on a partner that keeps
  // answering with full pages.
  describe('getConversions page cap (#3110)', () => {
    const provision = { data: { userUid: 'uid-1', secretKey: 'sk-1' } };
    const fullPage = {
      data: {
        content: Array.from({ length: 20 }, (_, i) => ({
          conversionId: `AT-${i}`,
        })),
      },
    };

    it('fails, returning nothing, when the partner has more pages than the cap', async () => {
      const { service } = makeService();
      mockedAxios.get
        .mockResolvedValueOnce(provision)
        .mockResolvedValue(fullPage);

      await expect(
        service.getConversions('2026-07-01', '2026-07-31', { maxPages: 2 }),
      ).rejects.toThrow('ACCESSTRADE_CONVERSIONS_PAGE_CAP');
      // One provisioning call, then exactly two report pages.
      expect(mockedAxios.get).toHaveBeenCalledTimes(3);
    });

    it('reads every page that fits under the cap', async () => {
      const { service } = makeService();
      mockedAxios.get
        .mockResolvedValueOnce(provision)
        .mockResolvedValueOnce(fullPage)
        .mockResolvedValueOnce({
          data: { content: [{ conversionId: 'AT-last' }] },
        });

      const rows = await service.getConversions('2026-07-01', '2026-07-31', {
        maxPages: 2,
      });

      expect(rows).toHaveLength(21);
    });
  });
});
