import {
  ConflictException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoInvolveTrackingLivenessAdapter } from './involve-tracking-liveness.mongo.adapter';
import { InvolveTrackingLivenessService } from './involve-tracking-liveness.service';
import * as accesstradeHop from '../accesstrade/accesstrade-tracking-hop';
import * as hop from './involve-tracking-hop';

jest.mock('./involve-tracking-hop', () => {
  const actual = jest.requireActual('./involve-tracking-hop');
  return {
    ...actual,
    probeInvolveTrackingHop: jest.fn(),
  };
});

jest.mock('../accesstrade/accesstrade-tracking-hop', () => {
  const actual = jest.requireActual('../accesstrade/accesstrade-tracking-hop');
  return {
    ...actual,
    probeAccesstradeTrackingHop: jest.fn(),
  };
});

const probeInvolveTrackingHop = hop.probeInvolveTrackingHop as jest.Mock;
const probeAccesstradeTrackingHop =
  accesstradeHop.probeAccesstradeTrackingHop as jest.Mock;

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
    programmeRules?: Record<string, unknown>;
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
    find: jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      }),
    }),
    updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, n: 1 }),
    countDocuments: jest.fn().mockResolvedValue(0),
    aggregate: jest.fn().mockResolvedValue([]),
    ...over.offerModel,
  };
  const runModel = {
    createIndexes: jest.fn().mockResolvedValue(undefined),
    create: jest.fn(),
    findById: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(null),
    }),
    findOne: jest.fn().mockReturnValue({
      sort: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(null),
        }),
      }),
      lean: jest.fn().mockResolvedValue(null),
    }),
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
  const programmeRules = {
    assertGoLiveAllowed: jest.fn().mockResolvedValue(undefined),
    ...over.programmeRules,
  };
  const port = new MongoInvolveTrackingLivenessAdapter(
    offerModel as never,
    runModel as never,
  );
  const service = new InvolveTrackingLivenessService(
    port,
    involve as never,
    adminActivity as never,
    opsAlerts as never,
    programmeRules as never,
  );
  return {
    service,
    port,
    offerModel,
    runModel,
    involve,
    adminActivity,
    opsAlerts,
    programmeRules,
  };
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

  it('shows AccessTrade source and never offers Involve relink (#4956)', () => {
    const { service } = makeService();
    const row = (
      service as unknown as {
        toRow: (
          offer: Record<string, unknown>,
          feed: unknown[],
          warm: boolean,
        ) => { source: string; can_relink: boolean };
      }
    ).toRow(
      offerDoc({
        source: 'accesstrade',
        tracking_link: 'https://atth.me/go/1',
        partner_availability: 'available',
      }),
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
    expect(row.source).toBe('accesstrade');
    expect(row.can_relink).toBe(false);
  });

  it('probes an AccessTrade soft-200 as paused and hides (#4956)', async () => {
    const offer = offerDoc({
      source: 'accesstrade',
      tracking_link: 'https://atth.me/go/1',
      partner_availability: 'available',
    });
    const { service, offerModel, adminActivity } = makeService();
    offerModel.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue(offer),
    });
    probeAccesstradeTrackingHop.mockResolvedValue({
      class: 'unknown',
      status: 200,
      host: null,
      error: null,
      remap_previous_offer_id: null,
      remap_next_offer_id: null,
    });
    await service.probeOne(String(offer._id), hq, adminReq);
    expect(probeAccesstradeTrackingHop).toHaveBeenCalledWith(
      'https://atth.me/go/1',
    );
    expect(probeInvolveTrackingHop).not.toHaveBeenCalled();
    expect(offerModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        tracking_liveness_skip_auto_hide: { $ne: true },
      }),
      expect.objectContaining({
        $set: expect.objectContaining({
          tracking_hop_class: 'paused_interstitial',
          partner_availability: 'unavailable',
        }),
      }),
    );
    expect(adminActivity.appendRequired).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'tracking_liveness.hide' }),
    );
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

  // #3825: an unhide that puts a programme live is a go-live. It needs the same
  // member rate and programme rules as the admin editor, and a refused unhide
  // writes nothing. A row that is already live is never blocked.
  describe('unhide go-live gates (#3825)', () => {
    const superAdminReq = {
      user: { sub: 'admin-1', username: 'ops', role: 'superadmin' },
    };
    const overrideBody = {
      override: true,
      reason: 'Keep serving this delisted campaign for a partner test.',
    };
    const branches = [['probe'], ['override']] as const;

    /** The row is in the feed and the hop is a merchant, so only the gates decide. */
    function arrange(
      offer: Record<string, unknown>,
      over: { programmeRules?: Record<string, unknown> } = {},
    ) {
      const made = makeService(over);
      made.offerModel.findById.mockReturnValue({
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
      made.involve.loadOfferIndex.mockResolvedValue(
        new Map([[4216, { offer_id: 4216 }]]),
      );
      return made;
    }

    function unhide(
      service: InvolveTrackingLivenessService,
      offer: { _id: Types.ObjectId },
      branch: 'probe' | 'override',
    ) {
      return branch === 'probe'
        ? service.unhide(String(offer._id), hq, adminReq, {})
        : service.unhide(String(offer._id), hq, superAdminReq, overrideBody);
    }

    /** Every write that sets the row to available. */
    const availabilityWrites = (offerModel: { updateOne: jest.Mock }) =>
      offerModel.updateOne.mock.calls.filter(
        ([, update]) => update?.$set?.partner_availability === 'available',
      );

    it.each(branches)(
      'given the %s branch on a row with no member rate > then the unhide is refused with 409 MEMBER_RATE_MISSING and nothing is written',
      async (branch) => {
        const offer = offerDoc();
        const { service, offerModel, adminActivity, programmeRules } =
          arrange(offer);

        await expect(unhide(service, offer, branch)).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'MEMBER_RATE_MISSING' }),
        });
        expect(availabilityWrites(offerModel)).toEqual([]);
        expect(adminActivity.appendRequired).not.toHaveBeenCalled();
        expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
      },
    );

    it.each(branches)(
      'given the %s branch on a row with a member rate but no programme rules record > then the unhide is refused with 409 PROGRAMME_RULES_MISSING and nothing is written',
      async (branch) => {
        const offer = offerDoc({ commission_store: 2.8 });
        const { service, offerModel, adminActivity, programmeRules } = arrange(
          offer,
          {
            programmeRules: {
              assertGoLiveAllowed: jest.fn().mockRejectedValue(
                new ConflictException({
                  statusCode: 409,
                  code: 'PROGRAMME_RULES_MISSING',
                  message: 'Record the programme rules first.',
                }),
              ),
            },
          },
        );

        await expect(unhide(service, offer, branch)).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'PROGRAMME_RULES_MISSING',
          }),
        });
        expect(programmeRules.assertGoLiveAllowed).toHaveBeenCalledWith(
          offer._id,
        );
        expect(availabilityWrites(offerModel)).toEqual([]);
        expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      },
    );

    it.each(branches)(
      'given the %s branch on a row with a member rate and rules that allow cashback > then it unhides as before',
      async (branch) => {
        const offer = offerDoc({ commission_store: 2.8 });
        const { service, offerModel, adminActivity, programmeRules } =
          arrange(offer);

        await unhide(service, offer, branch);

        expect(programmeRules.assertGoLiveAllowed).toHaveBeenCalledWith(
          offer._id,
        );
        expect(availabilityWrites(offerModel)).toHaveLength(1);
        expect(adminActivity.appendRequired).toHaveBeenCalledWith(
          expect.objectContaining({ action: 'tracking_liveness.unhide' }),
        );
      },
    );

    // #4108: an un-hide clears the saved hide reason with the hide itself, so an
    // old automatic reason cannot make a later admin hide look automatic.
    it.each(branches)(
      'given the %s branch on a row hidden with a saved reason > then the unhide clears the reason and the other hide fields (#4108)',
      async (branch) => {
        const offer = offerDoc({
          commission_store: 2.8,
          partner_hidden_reason: 'partner_dropped',
          partner_hidden_at: new Date('2026-10-01T00:00:00.000Z'),
          partner_hidden_by_type: 'system',
          partner_hidden_by_id: 'catalogue-sync:involve',
          partner_hidden_by_label: 'Involve catalogue sync',
        });
        const { service, offerModel } = arrange(offer);

        await unhide(service, offer, branch);

        const writes = availabilityWrites(offerModel);
        expect(writes).toHaveLength(1);
        expect(writes[0][1].$set).toEqual(
          expect.objectContaining({
            partner_availability: 'available',
            partner_hidden_reason: null,
            partner_hidden_at: null,
            partner_hidden_by_type: null,
            partner_hidden_by_id: null,
            partner_hidden_by_label: null,
          }),
        );
      },
    );

    // Guard: a row that is already live is not a go-live, so it unhides with no
    // member rate and no rules check.
    it.each(branches)(
      'given the %s branch on a row that is already live with no member rate > then the unhide is not blocked',
      async (branch) => {
        const offer = offerDoc({ partner_availability: 'available' });
        const { service, offerModel, programmeRules } = arrange(offer);

        await unhide(service, offer, branch);

        expect(availabilityWrites(offerModel)).toHaveLength(1);
        expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
      },
    );

    // Guard: a row that stays off (disabled) is not a go-live, so it unhides with
    // no member rate and no rules check.
    it.each(branches)(
      'given the %s branch on a row that stays off (disabled) with no member rate > then the unhide is not blocked',
      async (branch) => {
        const offer = offerDoc({ disabled: true });
        const { service, offerModel, programmeRules } = arrange(offer);

        await unhide(service, offer, branch);

        expect(availabilityWrites(offerModel)).toHaveLength(1);
        expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
      },
    );

    // #3808: a row that is not an AccessTrade programme cannot carry the member
    // tag, so an AccessTrade link it stores stops an unhide that would put it live,
    // on both branches, before the availability write.
    it.each(branches)(
      'given the %s branch on a row that stores an AccessTrade link, with a member rate and rules that allow cashback > then the unhide is refused with 422 AFFILIATE_MEMBER_TAG_UNAVAILABLE and nothing is written',
      async (branch) => {
        const offer = offerDoc({
          tracking_link: 'https://atth.me/x',
          commission_store: 2.8,
        });
        const { service, offerModel, adminActivity, programmeRules } =
          arrange(offer);

        await expect(unhide(service, offer, branch)).rejects.toMatchObject({
          status: 422,
          response: expect.objectContaining({
            code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
          }),
        });
        expect(availabilityWrites(offerModel)).toEqual([]);
        expect(adminActivity.appendRequired).not.toHaveBeenCalled();
        expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
      },
    );

    // #3808: the refusal comes before the outbound probe, so a refused row makes no
    // request and writes nothing, and the 422 replaces the hop's own refusal.
    it('given the probe branch on a row that stores an AccessTrade link and a paused hop, with a member rate and rules that allow cashback > then it is refused with 422 before the probe, with no probe and no write', async () => {
      const offer = offerDoc({
        tracking_link: 'https://atth.me/x',
        commission_store: 2.8,
      });
      const { service, offerModel, adminActivity, programmeRules } =
        arrange(offer);
      probeInvolveTrackingHop.mockResolvedValue({
        class: 'paused_interstitial',
        status: 200,
        host: 'atth.me',
        error: null,
        remap_previous_offer_id: null,
        remap_next_offer_id: null,
      });

      await expect(unhide(service, offer, 'probe')).rejects.toMatchObject({
        status: 422,
        response: expect.objectContaining({
          code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
        }),
      });
      expect(probeInvolveTrackingHop).not.toHaveBeenCalled();
      expect(offerModel.updateOne).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
    });
  });

  // #3825: a relink that puts a hidden programme live is a go-live, the same as
  // an unhide. It takes the same member rate and programme rules, and a refused
  // relink writes nothing.
  describe('relink go-live gates (#3825)', () => {
    /** A hidden row whose Involve campaign is gone; the feed holds its one replacement. */
    function arrange(
      offer: Record<string, unknown>,
      over: { programmeRules?: Record<string, unknown> } = {},
    ) {
      const made = makeService(over);
      made.offerModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue(offer),
      });
      made.involve.loadOfferIndex.mockResolvedValue(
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
      );
      probeInvolveTrackingHop.mockResolvedValue({
        class: 'merchant',
        status: 302,
        host: 'invl.app',
        error: null,
        remap_previous_offer_id: null,
        remap_next_offer_id: null,
      });
      return made;
    }

    const hiddenEnabledApproved = {
      partner_availability: 'unavailable',
      disabled: false,
      status: 'approved',
    };

    it('given a hidden, enabled, approved row with no member rate > then the relink is refused with 409 MEMBER_RATE_MISSING and nothing is written', async () => {
      const offer = offerDoc(hiddenEnabledApproved);
      const { service, offerModel, adminActivity, programmeRules } =
        arrange(offer);

      await expect(
        service.relinkOne(String(offer._id), hq, adminReq),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'MEMBER_RATE_MISSING' }),
      });
      expect(offerModel.updateOne).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
    });

    it('given a hidden, enabled, approved row with a member rate but no programme rules record > then the relink is refused with 409 PROGRAMME_RULES_MISSING and nothing is written', async () => {
      const offer = offerDoc({
        ...hiddenEnabledApproved,
        commission_store: 2.8,
      });
      const { service, offerModel, adminActivity, programmeRules } = arrange(
        offer,
        {
          programmeRules: {
            assertGoLiveAllowed: jest.fn().mockRejectedValue(
              new ConflictException({
                statusCode: 409,
                code: 'PROGRAMME_RULES_MISSING',
                message: 'Record the programme rules first.',
              }),
            ),
          },
        },
      );

      await expect(
        service.relinkOne(String(offer._id), hq, adminReq),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'PROGRAMME_RULES_MISSING' }),
      });
      expect(programmeRules.assertGoLiveAllowed).toHaveBeenCalledWith(
        offer._id,
      );
      expect(offerModel.updateOne).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('given a hidden, enabled, approved row with a member rate and rules that allow cashback > then it relinks onto the replacement', async () => {
      const offer = offerDoc({
        ...hiddenEnabledApproved,
        commission_store: 2.8,
      });
      const { service, offerModel, adminActivity, programmeRules } =
        arrange(offer);

      await service.relinkOne(String(offer._id), hq, adminReq);

      expect(programmeRules.assertGoLiveAllowed).toHaveBeenCalledWith(
        offer._id,
      );
      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { _id: offer._id },
        expect.objectContaining({
          $set: expect.objectContaining({
            partner_availability: 'available',
            provider_offer_id: 5103,
          }),
        }),
      );
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'tracking_liveness.relink' }),
      );
    });

    // #4108 L2: a relink that puts a row live clears its saved hide reason in the
    // same write, so an available row never carries a stale one.
    it('given a hidden, enabled, approved row that relinks > then the same write clears its saved hide reason', async () => {
      const offer = offerDoc({
        ...hiddenEnabledApproved,
        commission_store: 2.8,
        partner_hidden_reason: 'partner_dropped',
      });
      const { service, offerModel } = arrange(offer);

      await service.relinkOne(String(offer._id), hq, adminReq);

      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { _id: offer._id },
        expect.objectContaining({
          $set: expect.objectContaining({
            partner_availability: 'available',
            partner_hidden_reason: null,
            partner_hidden_at: null,
            partner_hidden_by_type: null,
            partner_hidden_by_id: null,
            partner_hidden_by_label: null,
          }),
        }),
      );
    });

    // Guard: a row that stays off (disabled) is not a go-live, so it relinks with
    // no member rate and no rules check.
    it('given a row that stays off (disabled) with no member rate > then the relink is not blocked', async () => {
      const offer = offerDoc({ disabled: true });
      const { service, offerModel, programmeRules } = arrange(offer);

      await service.relinkOne(String(offer._id), hq, adminReq);

      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { _id: offer._id },
        expect.objectContaining({
          $set: expect.objectContaining({ partner_availability: 'available' }),
        }),
      );
      expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
    });

    // #3808: the Involve link the relink sends is the one the AccessTrade check reads,
    // so relinking a hidden row that stored an AccessTrade link passes it.
    it('given a hidden, enabled, approved row that stores an AccessTrade link, with a member rate and rules that allow cashback > then relinking it to an Involve link is not refused by the AccessTrade check', async () => {
      const offer = offerDoc({
        ...hiddenEnabledApproved,
        commission_store: 2.8,
        tracking_link: 'https://atth.me/x',
      });
      const { service, offerModel, programmeRules } = arrange(offer);

      await service.relinkOne(String(offer._id), hq, adminReq);

      expect(programmeRules.assertGoLiveAllowed).toHaveBeenCalledWith(
        offer._id,
      );
      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { _id: offer._id },
        expect.objectContaining({
          $set: expect.objectContaining({
            partner_availability: 'available',
            provider_offer_id: 5103,
            tracking_link: 'https://invl.app/new',
          }),
        }),
      );
    });
  });

  // #3825: "Scan unique relinks" uses the same go-live gates as a one-row relink.
  // A hidden row the gates refuse gets its link repaired and stays hidden; a
  // refusal that is not a 409 fails the run.
  describe('relink scan go-live gates (#3825)', () => {
    const scanRun = {
      _id: 'run-scan-1',
      kind: 'relink_scan',
      country_set: 'all',
      actor_type: 'admin',
      actor_id: 'ops',
      actor_label: 'ops',
    };

    function arrangeScan(
      row: Record<string, unknown>,
      over: { programmeRules?: Record<string, unknown> } = {},
      replacementLink = 'https://invl.app/new',
    ) {
      const made = makeService(over);
      made.runModel.findOneAndUpdate.mockResolvedValue(scanRun);
      const select = jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([row]),
      });
      made.offerModel.find.mockReturnValue({ select });
      made.involve.loadOfferIndex.mockResolvedValue(
        new Map([
          [
            5103,
            {
              offer_id: 5103,
              merchant_id: 103949,
              offer_name: 'Trip.com',
              preview_url: 'https://www.trip.com/',
              tracking_link: replacementLink,
            },
          ],
        ]),
      );
      return { ...made, select };
    }

    it('given a hidden, enabled, approved row with no member rate > then the scan repairs its link, keeps it hidden and counts it', async () => {
      const row = offerDoc({ disabled: false, status: 'approved' });
      const { service, offerModel, runModel, programmeRules, select } =
        arrangeScan(row);

      await service.drainNextRun();

      const fields = String(select.mock.calls[0]?.[0] ?? '').split(' ');
      expect(fields).toEqual(
        expect.arrayContaining([
          'disabled',
          'status',
          'cashback_allowed',
          'commission_store',
          'product_type',
          'partner_availability',
        ]),
      );
      expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
      expect(offerModel.updateOne).toHaveBeenCalledTimes(1);
      const set = offerModel.updateOne.mock.calls[0][1].$set;
      expect(set).toMatchObject({
        provider_offer_id: 5103,
        tracking_link: 'https://invl.app/new',
      });
      expect(set).not.toHaveProperty('partner_availability');
      expect(runModel.updateOne).toHaveBeenCalledWith(
        { _id: 'run-scan-1' },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: 'succeeded',
            counts: { relinked: 1, kept_hidden: 1 },
          }),
        }),
      );
    });

    it('given a hidden, enabled, approved row with a member rate and rules that allow cashback > then the scan revives it', async () => {
      const row = offerDoc({
        disabled: false,
        status: 'approved',
        commission_store: 2.8,
      });
      const { service, offerModel, runModel, programmeRules } =
        arrangeScan(row);

      await service.drainNextRun();

      expect(programmeRules.assertGoLiveAllowed).toHaveBeenCalledWith(row._id);
      expect(offerModel.updateOne.mock.calls[0][0]).toEqual({ _id: row._id });
      expect(offerModel.updateOne.mock.calls[0][1].$set).toMatchObject({
        partner_availability: 'available',
        provider_offer_id: 5103,
      });
      expect(runModel.updateOne).toHaveBeenCalledWith(
        { _id: 'run-scan-1' },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: 'succeeded',
            counts: { relinked: 1, kept_hidden: 0 },
          }),
        }),
      );
    });

    it('given the rules check fails with something other than a 409 > then the scan run fails and the row is not written', async () => {
      const row = offerDoc({
        disabled: false,
        status: 'approved',
        commission_store: 2.8,
      });
      const { service, offerModel, runModel } = arrangeScan(row, {
        programmeRules: {
          assertGoLiveAllowed: jest
            .fn()
            .mockRejectedValue(new Error('rules store unavailable')),
        },
      });

      await service.drainNextRun();

      expect(offerModel.updateOne).not.toHaveBeenCalled();
      expect(runModel.updateOne).toHaveBeenCalledWith(
        { _id: 'run-scan-1' },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: 'failed',
            error_code: 'rules store unavailable',
          }),
        }),
      );
    });

    // #3808: a repaired link that is an AccessTrade link cannot carry the member
    // tag on this non-AccessTrade row, so the scan keeps the row hidden (as a 409
    // does), still repairs the link, and does not fail. The projection must carry
    // `source` for the check to see the row.
    it('given a hidden, enabled, approved row with a member rate and rules that allow cashback, whose replacement link is an AccessTrade link > then the scan repairs the link, keeps the row hidden, counts it and does not fail', async () => {
      const row = offerDoc({
        disabled: false,
        status: 'approved',
        commission_store: 2.8,
      });
      const { service, offerModel, runModel, programmeRules, select } =
        arrangeScan(row, {}, 'https://atth.me/new');

      await service.drainNextRun();

      const fields = String(select.mock.calls[0]?.[0] ?? '').split(' ');
      expect(fields).toEqual(
        expect.arrayContaining(['source', 'tracking_link']),
      );
      expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
      expect(offerModel.updateOne).toHaveBeenCalledTimes(1);
      const set = offerModel.updateOne.mock.calls[0][1].$set;
      expect(set).toMatchObject({
        provider_offer_id: 5103,
        tracking_link: 'https://atth.me/new',
      });
      expect(set).not.toHaveProperty('partner_availability');
      expect(runModel.updateOne).toHaveBeenCalledWith(
        { _id: 'run-scan-1' },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: 'succeeded',
            counts: { relinked: 1, kept_hidden: 1 },
          }),
        }),
      );
    });
  });
});
