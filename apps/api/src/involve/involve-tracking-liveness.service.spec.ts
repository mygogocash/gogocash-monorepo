import { ForbiddenException, HttpException } from '@nestjs/common';
import { Types } from 'mongoose';

import { InvolveTrackingLivenessService } from './involve-tracking-liveness.service';
import * as hop from './involve-tracking-hop';

jest.mock('./involve-tracking-hop', () => {
  const actual = jest.requireActual('./involve-tracking-hop');
  return {
    ...actual,
    probeInvolveTrackingHop: jest.fn(),
  };
});

const probeInvolveTrackingHop = hop.probeInvolveTrackingHop as jest.Mock;

function offerDoc(over: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId('68ffba1ab92bdb08196e7ba1'),
    source: 'involve',
    offer_id: 4216,
    merchant_id: 103062,
    offer_name: 'Trip.com',
    preview_url: 'https://www.trip.com/',
    tracking_link: 'https://invl.me/old',
    partner_availability: 'unavailable',
    countries_iso: ['TH'],
    ...over,
  };
}

function makeService(
  over: {
    offerModel?: Record<string, unknown>;
    runModel?: Record<string, unknown>;
    involve?: Record<string, unknown>;
    env?: Record<string, string | undefined>;
  } = {},
) {
  if (over.env) {
    process.env.TRACKING_LIVENESS_PROBES_ENABLED =
      over.env.TRACKING_LIVENESS_PROBES_ENABLED;
  } else {
    delete process.env.TRACKING_LIVENESS_PROBES_ENABLED;
  }
  const offerModel = {
    findById: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(null),
    }),
    find: jest.fn(),
    updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, n: 1 }),
    countDocuments: jest.fn().mockResolvedValue(0),
    aggregate: jest.fn().mockResolvedValue([]),
    ...over.offerModel,
  };
  const leanChain = {
    sort: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(null),
  };
  const runModel = {
    createIndexes: jest.fn().mockResolvedValue(undefined),
    create: jest.fn(),
    findById: jest.fn(),
    findOne: jest.fn().mockReturnValue(leanChain),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn().mockResolvedValue({}),
    updateMany: jest.fn().mockResolvedValue({}),
    ...over.runModel,
  };
  const involve = {
    peekWarmOfferIndex: jest.fn().mockReturnValue(null),
    loadOfferIndex: jest.fn().mockResolvedValue(new Map()),
    findAll: jest.fn().mockResolvedValue([]),
    ...over.involve,
  };
  const adminActivity = {
    appendRequired: jest.fn().mockResolvedValue(undefined),
  };
  const opsAlerts = {
    dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
  };
  const service = new InvolveTrackingLivenessService(
    offerModel as never,
    runModel as never,
    involve as never,
    adminActivity as never,
    opsAlerts as never,
  );
  return { service, offerModel, runModel, involve, adminActivity, opsAlerts };
}

const hq = {
  scope: { kind: 'hq' as const },
  countrySet: 'all' as const,
};

const adminReq = {
  user: { sub: 'admin-1', username: 'ops', role: 'approver' },
};

describe('InvolveTrackingLivenessService', () => {
  afterEach(() => {
    delete process.env.TRACKING_LIVENESS_PROBES_ENABLED;
    jest.clearAllMocks();
  });

  it('returns 503 on probe when hop probes are disabled and does not GET', async () => {
    const { service } = makeService({
      env: { TRACKING_LIVENESS_PROBES_ENABLED: 'false' },
    });
    await expect(
      service.probeOne('68ffba1ab92bdb08196e7ba1', hq, adminReq),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'TRACKING_LIVENESS_PROBES_DISABLED',
      }),
    });
    expect(probeInvolveTrackingHop).not.toHaveBeenCalled();
  });

  it('returns 503 on catalog-probe enqueue when probes are disabled and does not insert', async () => {
    const { service, runModel } = makeService({
      env: { TRACKING_LIVENESS_PROBES_ENABLED: 'false' },
    });
    await expect(
      service.enqueueCatalogProbe(hq, adminReq),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'TRACKING_LIVENESS_PROBES_DISABLED',
      }),
    });
    expect(runModel.create).not.toHaveBeenCalled();
  });

  it('viewer list does not await Involve when the offer index cache is cold', async () => {
    const { service, involve, offerModel } = makeService();
    offerModel.countDocuments.mockResolvedValue(0);
    const listed = await service.listHealth({ page: 1, limit: 10 }, hq);
    expect(listed.data).toEqual([]);
    expect(involve.peekWarmOfferIndex).toHaveBeenCalled();
    expect(involve.loadOfferIndex).toHaveBeenCalledTimes(1);
  });

  it('sets can_relink only from a warm cache', async () => {
    const offer = offerDoc({ partner_availability: 'available' });
    const { service, involve } = makeService({
      involve: {
        peekWarmOfferIndex: jest.fn().mockReturnValue(
          new Map([
            [
              5103,
              {
                offer_id: 5103,
                merchant_id: 103949,
                offer_name: 'Trip.com',
                preview_url: 'https://www.trip.com/',
                tracking_link: 'https://invl.app/new',
              },
            ],
          ]),
        ),
      },
    });
    involve.loadOfferIndex.mockRejectedValue(new Error('must not load'));
    const row = (
      service as unknown as {
        toRow: (
          offer: Record<string, unknown>,
          feed: unknown[],
          warm: boolean,
        ) => { can_relink: boolean };
      }
    ).toRow(
      offer,
      [
        {
          offer_id: 5103,
          merchant_id: 103949,
          offer_name: 'Trip.com',
          preview_url: 'https://www.trip.com/',
          tracking_link: 'https://invl.app/new',
        },
      ],
      true,
    );
    expect(row.can_relink).toBe(true);
    const cold = (
      service as unknown as {
        toRow: (
          offer: Record<string, unknown>,
          feed: unknown[],
          warm: boolean,
        ) => { can_relink: boolean };
      }
    ).toRow(offer, [], false);
    expect(cold.can_relink).toBe(false);
  });

  // #3112 S1: the admin reads why, when and by whom the hide in force was made.
  it('shows the saved hide reason only while the row is hidden', () => {
    const { service } = makeService();
    const toRow = (
      service as unknown as {
        toRow: (
          offer: Record<string, unknown>,
          feed: unknown[],
          warm: boolean,
        ) => Record<string, unknown>;
      }
    ).toRow.bind(service);
    const saved = {
      partner_hidden_reason: 'partner_dropped',
      partner_hidden_at: new Date('2026-10-01T12:00:00.000Z'),
      partner_hidden_by_type: 'system',
      partner_hidden_by_label: 'Involve catalogue sync',
    };

    expect(toRow(offerDoc(saved), [], false)).toEqual(
      expect.objectContaining({
        hidden_reason: 'partner_dropped',
        hidden_at: '2026-10-01T12:00:00.000Z',
        hidden_by_type: 'system',
        hidden_by_label: 'Involve catalogue sync',
      }),
    );
    expect(
      toRow(
        offerDoc({ ...saved, partner_availability: 'available' }),
        [],
        false,
      ),
    ).toEqual(
      expect.objectContaining({
        hidden_reason: null,
        hidden_at: null,
        hidden_by_type: null,
        hidden_by_label: null,
      }),
    );
    // A row hidden before #3112 has no saved reason.
    expect(toRow(offerDoc(), [], false)).toEqual(
      expect.objectContaining({ hidden_reason: null, hidden_at: null }),
    );
  });

  it('refuses unhide unless this request sees a merchant hop', async () => {
    const offer = offerDoc();
    const { service, offerModel } = makeService();
    offerModel.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue(offer),
    });
    probeInvolveTrackingHop.mockResolvedValue({
      class: 'paused_interstitial',
      status: 200,
      host: 'invl.me',
      error: null,
      remap_previous_offer_id: null,
      remap_next_offer_id: null,
    });
    await expect(
      service.unhide(String(offer._id), hq, adminReq, {}),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'UNHIDE_HOP_NOT_MERCHANT' }),
    });
  });

  it('refuses unhide when catalog and provider ids are absent from the feed', async () => {
    const offer = offerDoc();
    const { service, offerModel, involve } = makeService();
    offerModel.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue(offer),
    });
    probeInvolveTrackingHop.mockResolvedValue({
      class: 'merchant',
      status: 302,
      host: 'www.example.com',
      error: null,
      remap_previous_offer_id: null,
      remap_next_offer_id: null,
    });
    involve.loadOfferIndex.mockResolvedValue(new Map());
    await expect(
      service.unhide(String(offer._id), hq, adminReq, {}),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'UNHIDE_NOT_IN_FEED' }),
    });
  });

  it('forbids override unhide for non-superadmin', async () => {
    const offer = offerDoc();
    const { service, offerModel } = makeService();
    offerModel.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue(offer),
    });
    await expect(
      service.unhide(String(offer._id), hq, adminReq, {
        override: true,
        reason: 'Keep serving this delisted campaign for a partner test.',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('maps duplicate-key enqueue to JOB_IN_PROGRESS', async () => {
    const { service, runModel } = makeService();
    runModel.create.mockRejectedValue({ code: 11000 });
    runModel.findOne.mockReturnValue({
      lean: jest.fn().mockResolvedValue({ _id: new Types.ObjectId() }),
    });
    await expect(
      service.enqueueCatalogProbe(hq, adminReq),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'JOB_IN_PROGRESS' }),
    });
  });

  it('maps index setup failure to TRACKING_LIVENESS_INDEX_NOT_READY', async () => {
    const { service, runModel } = makeService({
      runModel: {
        createIndexes: jest.fn().mockRejectedValue(new Error('index failed')),
      },
    });
    service.onModuleInit();
    await expect(service.ensureIndexReady()).rejects.toBeInstanceOf(
      HttpException,
    );
    await expect(service.ensureIndexReady()).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'TRACKING_LIVENESS_INDEX_NOT_READY',
      }),
    });
    expect(runModel.createIndexes).toHaveBeenCalled();
  });

  it('matches no offers for an empty country assignment', async () => {
    const { service } = makeService();
    const clause = (
      service as unknown as {
        jobGeoClause: (set: 'all' | string[]) => Record<string, unknown>;
      }
    ).jobGeoClause([]);
    expect(clause).toEqual({ _id: { $in: [] } });
  });

  it('does not treat countrySetInClause([]) as HQ inside jobGeoClause', async () => {
    const { service } = makeService();
    const all = (
      service as unknown as {
        jobGeoClause: (set: 'all' | string[]) => Record<string, unknown>;
      }
    ).jobGeoClause('all');
    expect(all).toEqual({});
  });
});
