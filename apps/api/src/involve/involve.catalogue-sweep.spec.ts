import { Types } from 'mongoose';

import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';

import {
  BRAND_MINT_CIRCUIT_COOLDOWN_MS,
  BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
} from './brand-mint-circuit';
import { InvolveService } from './involve.service';
import { MongoInvolveStorageIndexAdapter } from './involve-storage-index.mongo.adapter';
import { MongoInvolveClickWriteAdapter } from './involve-click-write.mongo.adapter';
import { MongoInvolveReadAdapter } from './involve-read.mongo.adapter';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';
import { MongoInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.mongo.adapter';

/**
 * #3112 S1: the Involve catalogue sync's missing-from-feed sweep, behind the
 * short-list guard, with the saved reason, the audit trail and the emails.
 *
 * Owner decision (2 Oct 2026): "Short-list guard: refuse to hide anything when
 * the list is under ~80% of the last good run; alert instead." and "Save why a
 * brand was hidden".
 */

type Row = Record<string, unknown>;

function feedPage(rows: Row[], nextPage: number | null = null) {
  return { data: { data: rows, nextPage } };
}

function setup(input: {
  baseline?: number | null;
  transitions?: Row[];
  feed?: Row[];
  nextPage?: number | null;
}) {
  const transitions = input.transitions ?? [];
  const offerModel = {
    // Catalogue query and pause-check query use `.select().lean()`; the
    // sweep's "not hidden yet" lookup passes a projection string.
    find: jest.fn((_filter: unknown, projection?: unknown) => {
      const rows = typeof projection === 'string' ? transitions : [];
      const query = {
        select: jest.fn(() => query),
        lean: jest.fn().mockResolvedValue(rows),
      };
      return query;
    }),
    // #3982: commercial before-read on each upsert (select → lean → exec).
    findOne: jest.fn(() => {
      const query = {
        select: jest.fn(() => query),
        session: jest.fn(() => query),
        lean: jest.fn(() => ({ exec: () => Promise.resolve(null) })),
      };
      return query;
    }),
    updateOne: jest.fn().mockResolvedValue({}),
    updateMany: jest.fn().mockResolvedValue({}),
    // The #3118 flag read in the in-mint relink (involveProgrammeForbidsCashback).
    exists: jest.fn().mockResolvedValue(null),
  };
  const feedBaselines = {
    findOne: jest.fn(() => ({
      lean: () => ({
        exec: () =>
          Promise.resolve(
            input.baseline == null
              ? null
              : { _id: 'involve', last_good_count: input.baseline },
          ),
      }),
    })),
    updateOne: jest.fn(() => ({ exec: () => Promise.resolve({}) })),
  };
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const opsAlerts = {
    dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
  };
  const categoryIntegrity = {
    withNormalWrite: jest.fn(({ legacy }: { legacy: () => unknown }) =>
      legacy(),
    ),
    withIntegrityMutationWithTx: jest.fn(),
  };
  const service = new InvolveService(
    { get: jest.fn(), set: jest.fn() } as never,
    offerModel as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    categoryIntegrity as never,
    new MongoInvolveStorageIndexAdapter(offerModel as never, {} as never),
    new MongoInvolveReadAdapter(
      offerModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    ),
    new MongoUserReadAdapter({} as never),
    new MongoInvolveClickWriteAdapter(
      offerModel as never,
      {} as never,
      {} as never,
    ),
    new MongoAffiliateCatalogueAdapter(
      offerModel as never,
      feedBaselines as never,
    ),
    new MongoInvolveMintReservationAdapter({} as never),
    new MongoInvolveCatalogueSyncAdapter(offerModel as never, {} as never),
    opsAlerts as never,
    undefined,
    adminActivity as never,
  );
  jest.spyOn(service, 'getOfferAll').mockResolvedValue(
    feedPage(
      input.feed ?? [
        { offer_id: 1, merchant_id: 11, offer_name: 'A', max_cap: 500 },
        { offer_id: 2, merchant_id: 22, offer_name: 'B' },
      ],
      input.nextPage ?? null,
    ) as never,
  );
  return { service, offerModel, feedBaselines, adminActivity, opsAlerts };
}

/** The availability writes the sweep made (not the per-row upserts). */
function hideWrites(offerModel: { updateMany: jest.Mock }) {
  return offerModel.updateMany.mock.calls.filter(
    (call: unknown[]) =>
      (call[1] as { $set?: { partner_availability?: string } })?.$set
        ?.partner_availability === 'unavailable',
  );
}

describe('InvolveService.findAll: #3112 S1 short-list guard', () => {
  const OLD = { ...process.env };
  beforeEach(() => {
    process.env.TRACKING_LIVENESS_PROBES_ENABLED = 'false';
  });
  afterEach(() => {
    process.env = { ...OLD };
    jest.clearAllMocks();
  });

  it('hides nothing and alerts when the list is under 80% of the last good run', async () => {
    const { service, offerModel, feedBaselines, opsAlerts } = setup({
      baseline: 100,
    });

    await service.findAll();

    expect(hideWrites(offerModel)).toHaveLength(0);
    expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
    expect(opsAlerts.dispatch.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        event: 'ops.affiliate.catalogue_short_list',
        vars: expect.objectContaining({
          partner: 'Involve',
          reason: 'short_list',
          count: '2',
          lastGoodCount: '100',
          threshold: '80',
        }),
      }),
    );
    // Recorded beside the baseline, never as the new one.
    const [, update] = feedBaselines.updateOne.mock.calls[0] as unknown as [
      unknown,
      { $set: Record<string, unknown> },
    ];
    expect(update.$set).toEqual(
      expect.objectContaining({
        last_refused_count: 2,
        last_refused_why: 'short_list',
      }),
    );
    expect(update.$set).not.toHaveProperty('last_good_count');
  });

  it('still saves the rates and new programmes from a refused list', async () => {
    const { service, offerModel } = setup({ baseline: 100 });

    await service.findAll();

    const upserts = offerModel.updateOne.mock.calls.filter(
      (call: unknown[]) =>
        (call[2] as { upsert?: boolean } | undefined)?.upsert === true,
    );
    expect(upserts).toHaveLength(2);
  });

  it('hides nothing from a list that stopped at the page budget', async () => {
    const { service, offerModel, opsAlerts } = setup({
      baseline: null,
      nextPage: 2,
    });

    await service.findAll();

    expect(hideWrites(offerModel)).toHaveLength(0);
    expect(opsAlerts.dispatch.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        event: 'ops.affiliate.catalogue_short_list',
        vars: expect.objectContaining({ reason: 'feed_incomplete' }),
      }),
    );
  });

  it('hides nothing when the baseline store is missing', async () => {
    const { service, offerModel } = setup({ baseline: 100 });
    // A hand-built service without the store: the guard fails closed.
    (service as unknown as { feedBaselines?: unknown }).feedBaselines =
      undefined;

    await service.findAll();

    expect(hideWrites(offerModel)).toHaveLength(0);
  });

  it('hides programmes missing from a good list, saving why, and makes it the baseline', async () => {
    const hiddenId = new Types.ObjectId();
    const { service, offerModel, feedBaselines, adminActivity, opsAlerts } =
      setup({
        baseline: 2,
        transitions: [
          {
            _id: hiddenId,
            offer_id: 3,
            offer_name: 'Dropped Shop',
            source: 'involve',
            status: 'approved',
          },
        ],
      });

    await service.findAll();

    // Three writes: the customer-live rows are hidden first (marked live), the
    // rest of the rows the sweep matched are hidden next (marked not live), and
    // the pre-#3112 sweep then runs as before. #4108 N1.
    const writes = hideWrites(offerModel);
    expect(writes).toHaveLength(3);
    expect(writes[0][0]).toEqual({
      _id: { $in: [hiddenId] },
      ...ACTIVE_OFFER_FILTER,
    });
    expect(writes[0][1].$set).toEqual(
      expect.objectContaining({
        partner_availability: 'unavailable',
        partner_hidden_reason: 'partner_dropped',
        partner_hidden_at: expect.any(Date),
        partner_hidden_by_type: 'system',
        partner_hidden_by_id: 'catalogue-sync:involve',
        partner_hidden_was_live: true,
      }),
    );
    expect(writes[1][0]).toEqual({
      _id: { $in: [hiddenId] },
      partner_availability: { $ne: 'unavailable' },
    });
    expect(writes[1][1].$set).toEqual(
      expect.objectContaining({
        partner_hidden_reason: 'partner_dropped',
        partner_hidden_was_live: false,
      }),
    );
    // The pre-#3112 sweep is unchanged for every row it matches.
    expect(writes[2][0]).toEqual({
      source: { $in: ['involve', null] },
      offer_id: { $nin: [1, 2] },
      $nor: [{ provider_offer_id: { $in: [1, 2] } }],
      tracking_liveness_skip_auto_hide: { $ne: true },
    });
    expect(writes[2][1].$set).not.toHaveProperty('partner_hidden_reason');

    expect(feedBaselines.updateOne).toHaveBeenCalledWith(
      { _id: 'involve' },
      { $set: { last_good_count: 2, last_good_at: expect.any(Date) } },
      { upsert: true },
    );
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_type: 'system',
        action: 'catalogue.brand_hidden',
        entity_id: String(hiddenId),
        metadata: expect.objectContaining({
          reason: 'partner_dropped',
          was_live: true,
        }),
      }),
    );
    // The hidden email is behind CATALOGUE_VISIBILITY_EMAILS_ENABLED (off).
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  it('emails the live brands it hid when the email switch is on', async () => {
    process.env.CATALOGUE_VISIBILITY_EMAILS_ENABLED = '1';
    const hiddenId = new Types.ObjectId();
    const { service, opsAlerts } = setup({
      baseline: null,
      transitions: [
        { _id: hiddenId, offer_id: 3, offer_name: 'Dropped Shop' },
        { _id: new Types.ObjectId(), offer_id: 4, disabled: true },
      ],
    });

    await service.findAll();

    expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
    expect(opsAlerts.dispatch.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        event: 'ops.affiliate.catalogue_brands_hidden',
        batchSize: 1,
        vars: expect.objectContaining({
          count: '1',
          items: 'Dropped Shop',
          partner: 'Involve',
        }),
      }),
    );
  });

  it('never records an empty list as a good run', async () => {
    const { service, offerModel, feedBaselines, opsAlerts } = setup({
      baseline: null,
      feed: [],
    });

    await service.findAll();

    expect(offerModel.updateMany).not.toHaveBeenCalled();
    expect(feedBaselines.updateOne).not.toHaveBeenCalled();
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
  });
});

describe('InvolveService.findAll: #3112 S3 keepPayoutCap', () => {
  const OLD = { ...process.env };
  beforeEach(() => {
    process.env.TRACKING_LIVENESS_PROBES_ENABLED = 'false';
  });
  afterEach(() => {
    process.env = { ...OLD };
    jest.clearAllMocks();
  });

  function upsertFor(offerModel: { updateOne: jest.Mock }, offerId: number) {
    return offerModel.updateOne.mock.calls.find(
      (call: unknown[]) =>
        (call[0] as { offer_id?: number }).offer_id === offerId,
    )?.[1] as { $set: Row; $setOnInsert: Row };
  }

  it('keeps a stored programme max_cap on the daily run and seeds it on insert', async () => {
    const { service, offerModel } = setup({ baseline: null });

    await service.findAll({ keepPayoutCap: true });

    const update = upsertFor(offerModel, 1);
    expect(update.$set).not.toHaveProperty('max_cap');
    expect(update.$setOnInsert).toHaveProperty('max_cap', 500);
  });

  it('refreshes max_cap on the monthly sync as before', async () => {
    const { service, offerModel } = setup({ baseline: null });

    await service.findAll();

    const update = upsertFor(offerModel, 1);
    expect(update.$set).toHaveProperty('max_cap', 500);
  });
});

describe('InvolveService mint circuit hide: #3112 S1 saved reason', () => {
  afterEach(() => {
    jest.clearAllMocks();
    delete process.env.CATALOGUE_VISIBILITY_EMAILS_ENABLED;
  });

  /**
   * `snapshot` is the programme as the circuit's own counter write reads it back.
   * The hide makes up to three writes, in order: the live-only hide (#4108 N1),
   * the not-unavailable hide, then the patch-only write. The first two report
   * the match counts given here.
   */
  function circuitSetup(
    liveHideMatched: number,
    snapshot: Row = {},
    freshHideMatched = 0,
  ) {
    const { service, offerModel, adminActivity, opsAlerts } = setup({});
    (offerModel as Record<string, unknown>).findOneAndUpdate = jest.fn(() => ({
      lean: () =>
        Promise.resolve({
          consecutive_mint_failures: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
          ...snapshot,
        }),
    }));
    offerModel.updateOne
      .mockResolvedValueOnce({ matchedCount: liveHideMatched })
      .mockResolvedValueOnce({ matchedCount: freshHideMatched });
    const record = (
      service as unknown as {
        recordBrandMintCircuitFailure(id: Types.ObjectId): Promise<void>;
      }
    ).recordBrandMintCircuitFailure.bind(service);
    return { record, offerModel, adminActivity, opsAlerts };
  }

  it('saves why on the hide that trips the circuit, and audits it', async () => {
    const id = new Types.ObjectId();
    const { record, offerModel, adminActivity } = circuitSetup(1);

    await record(id);

    expect(offerModel.updateOne).toHaveBeenCalledTimes(1);
    const [filter, update] = offerModel.updateOne.mock.calls[0];
    // #4108 N1: the first write is the live-only hide, so it sets the marker itself.
    expect(filter).toEqual({
      _id: id,
      tracking_liveness_skip_auto_hide: { $ne: true },
      ...ACTIVE_OFFER_FILTER,
    });
    expect(update.$set).toEqual(
      expect.objectContaining({
        partner_availability: 'unavailable',
        partner_hidden_reason: 'mint_failures',
        partner_hidden_by_id: 'mint-circuit:involve',
        partner_hidden_was_live: true,
      }),
    );
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'catalogue.brand_hidden',
        entity_id: String(id),
        metadata: expect.objectContaining({ reason: 'mint_failures' }),
      }),
    );
  });

  // #4108 N1: a row switched off after the counter write misses the live-only
  // hide, so the hide that follows marks it not live. The audit says so, and ops
  // is not emailed about a programme that was not serving. The audit names the
  // programme, not its ObjectId (#4108 N2).
  it('marks a row switched off just before the hide as not live, audits it so, and does not email ops', async () => {
    process.env.CATALOGUE_VISIBILITY_EMAILS_ENABLED = '1';
    const id = new Types.ObjectId();
    const { record, offerModel, adminActivity, opsAlerts } = circuitSetup(
      0,
      { offer_name_display: 'Shop X' },
      1,
    );

    await record(id);

    expect(offerModel.updateOne).toHaveBeenCalledTimes(2);
    const [filter, update] = offerModel.updateOne.mock.calls[1];
    expect(filter).toEqual({
      _id: id,
      tracking_liveness_skip_auto_hide: { $ne: true },
      partner_availability: { $ne: 'unavailable' },
    });
    expect(update.$set.partner_hidden_was_live).toBe(false);
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_id: String(id),
        summary: 'Involve mint circuit hid Shop X · Partner sync',
        metadata: expect.objectContaining({ was_live: false }),
      }),
    );
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  it('keeps the older reason on a programme that was hidden already', async () => {
    const id = new Types.ObjectId();
    const { record, offerModel, adminActivity } = circuitSetup(0);

    await record(id);

    expect(offerModel.updateOne).toHaveBeenCalledTimes(3);
    const [filter, update] = offerModel.updateOne.mock.calls[2];
    expect(filter).toEqual({
      _id: id,
      tracking_liveness_skip_auto_hide: { $ne: true },
    });
    expect(update.$set.partner_availability).toBe('unavailable');
    expect(update.$set).not.toHaveProperty('partner_hidden_reason');
    expect(adminActivity.append).not.toHaveBeenCalled();
  });

  // #4108 M1: a circuit hide is an ops event as a sweep hide is. The email goes out
  // only for a programme that was serving before the hide, and it never fails a mint.
  it('emails ops about a serving programme the circuit hides, when the email switch is on', async () => {
    process.env.CATALOGUE_VISIBILITY_EMAILS_ENABLED = '1';
    const { record, opsAlerts } = circuitSetup(1, {
      offer_name_display: 'Shop X',
      status: 'approved',
      disabled: false,
      cashback_allowed: true,
    });

    await record(new Types.ObjectId());

    expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
    expect(opsAlerts.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.affiliate.catalogue_brands_hidden',
        batchSize: 1,
        vars: expect.objectContaining({
          count: '1',
          items: 'Shop X',
          partner: 'Involve',
          reason: 'mint_failures',
        }),
      }),
    );
  });

  it('does not email ops again about a programme that was hidden already', async () => {
    process.env.CATALOGUE_VISIBILITY_EMAILS_ENABLED = '1';
    const { record, opsAlerts } = circuitSetup(0, {
      offer_name: 'Shop X',
      status: 'approved',
    });

    await record(new Types.ObjectId());

    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  // A member's mint must not wait on an ops email: a slow mail provider would
  // otherwise hold the member's (already failed) request open.
  it('does not wait for the ops email before the mint path returns', async () => {
    process.env.CATALOGUE_VISIBILITY_EMAILS_ENABLED = '1';
    const { record, opsAlerts } = circuitSetup(1, {
      offer_name: 'Shop X',
      status: 'approved',
    });
    opsAlerts.dispatch.mockImplementationOnce(() => new Promise(() => {}));

    await expect(record(new Types.ObjectId())).resolves.toBeUndefined();

    expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
  });

  it('never fails the mint path when the ops email cannot be sent', async () => {
    process.env.CATALOGUE_VISIBILITY_EMAILS_ENABLED = '1';
    const { record, offerModel, adminActivity, opsAlerts } = circuitSetup(1, {
      offer_name: 'Shop X',
      status: 'approved',
    });
    opsAlerts.dispatch.mockRejectedValueOnce(new Error('smtp down'));

    await expect(record(new Types.ObjectId())).resolves.toBeUndefined();

    expect(offerModel.updateOne).toHaveBeenCalledTimes(1);
    expect(adminActivity.append).toHaveBeenCalledTimes(1);
  });
});

describe('InvolveService mint on a circuit-hidden row: #4108 S2', () => {
  afterEach(() => jest.clearAllMocks());

  /** The private mint steps this block stubs or drives. */
  type MintInternals = {
    runOwnedMintAttempt(...args: unknown[]): Promise<unknown>;
    prepareInvolveAccessToken(): Promise<string>;
    markProviderStarted(...args: unknown[]): Promise<boolean>;
    createDeeplinkInvolveWithToken(...args: unknown[]): Promise<unknown>;
    persistProviderResult(...args: unknown[]): Promise<unknown>;
    finalizePersistedProviderResult(...args: unknown[]): Promise<unknown>;
  };

  const USER_ID = new Types.ObjectId().toHexString();
  const DTO = {
    offer_id: 1,
    merchant_id: 11,
    deeplink: 'https://merchant.example/item',
  };
  const IDENTITY = {
    source: 'involve',
    user_id: new Types.ObjectId(USER_ID),
    offer_id: 1,
    merchant_id: 11,
    destination_hash: 'destination-hash',
    destination_url: 'https://merchant.example/item',
  };
  /** Live on every mint-lookup clause except the availability hide under test. */
  const LIVE_FIELDS = {
    offer_id: 1,
    merchant_id: 11,
    offer_name: 'Shop',
    preview_url: 'https://shop.example/',
    source: 'involve',
    status: 'approved',
    cashback_allowed: true,
  };

  /** Past the cooldown, so the circuit is half-open. */
  const halfOpenLastFailure = () =>
    new Date(Date.now() - BRAND_MINT_CIRCUIT_COOLDOWN_MS - 60_000);

  /** A filter evaluated like Mongo, for the operators the mint lookup uses. */
  function rowMatches(row: Row, filter: Row): boolean {
    return Object.entries(filter).every(([field, expected]) => {
      if (field === '$or') {
        return (expected as Row[]).some((clause) => rowMatches(row, clause));
      }
      const actual = row[field];
      const op: Row =
        expected && typeof expected === 'object' ? (expected as Row) : {};
      if ('$ne' in op) return actual !== op.$ne;
      if ('$nin' in op) return !(op.$nin as unknown[]).includes(actual);
      if ('$in' in op) return (op.$in as unknown[]).includes(actual);
      if ('$gte' in op) return Number(actual ?? 0) >= Number(op.$gte);
      return actual === expected;
    });
  }

  const setOf = (call: unknown[]): Row =>
    (call[1] as { $set?: Row } | undefined)?.$set ?? {};

  /** Every write that sets partner_availability, whichever call made it. */
  function availabilityWrites(offerModel: {
    updateOne: jest.Mock;
    updateMany: jest.Mock;
  }) {
    return [
      ...offerModel.updateOne.mock.calls,
      ...offerModel.updateMany.mock.calls,
    ].filter((call: unknown[]) => 'partner_availability' in setOf(call));
  }

  /**
   * A service whose mint lookup returns `stored` only when the Mongo-like
   * filter matches it. The provider returns a tracked link unless a test
   * overrides `deeplink`.
   */
  function mintSetup(stored: Row) {
    const { service, offerModel } = setup({});
    (offerModel as Record<string, unknown>).findOne = jest.fn(
      (filter: Row) => ({
        lean: () => Promise.resolve(rowMatches(stored, filter) ? stored : null),
      }),
    );
    const internals = service as unknown as MintInternals;
    jest
      .spyOn(internals, 'prepareInvolveAccessToken')
      .mockResolvedValue('provider-token');
    jest.spyOn(internals, 'markProviderStarted').mockResolvedValue(true);
    jest
      .spyOn(internals, 'persistProviderResult')
      .mockResolvedValue({ status: 'provider_succeeded' });
    jest
      .spyOn(internals, 'finalizePersistedProviderResult')
      .mockResolvedValue({ _id: 'deeplink-1' });
    const deeplink = jest
      .spyOn(internals, 'createDeeplinkInvolveWithToken')
      .mockResolvedValue({
        data: { tracking_link: 'https://invl.me/tracked-1' },
      });
    const attempt = () =>
      internals.runOwnedMintAttempt(
        DTO,
        USER_ID,
        IDENTITY,
        'owner-token',
        'attempt-token',
      );
    return { service, offerModel, deeplink, attempt };
  }

  it('a half-open trial on a mint_failures hide mints, and no write sets partner_availability', async () => {
    const id = new Types.ObjectId();
    const { offerModel, deeplink, attempt } = mintSetup({
      _id: id,
      ...LIVE_FIELDS,
      partner_availability: 'unavailable',
      partner_hidden_reason: 'mint_failures',
      consecutive_mint_failures: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
      mint_circuit_last_failure_at: halfOpenLastFailure(),
    });

    await attempt();

    expect(deeplink).toHaveBeenCalledTimes(1);
    expect(availabilityWrites(offerModel)).toEqual([]);
    expect(offerModel.updateOne).toHaveBeenCalledWith(
      { _id: id },
      {
        $set: expect.objectContaining({
          consecutive_mint_failures: 0,
          mint_circuit_last_failure_at: null,
        }),
      },
    );
  });

  it.each([
    ['partner_dropped', 'partner_dropped'],
    ['no saved reason', undefined],
  ])(
    'a row hidden for %s with 10+ failures is not loaded, so the mint is refused',
    async (_label, reason) => {
      const { offerModel, deeplink, attempt } = mintSetup({
        _id: new Types.ObjectId(),
        ...LIVE_FIELDS,
        partner_availability: 'unavailable',
        partner_hidden_reason: reason,
        consecutive_mint_failures: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
        mint_circuit_last_failure_at: halfOpenLastFailure(),
      });

      await expect(attempt()).rejects.toMatchObject({
        status: 422,
        response: expect.objectContaining({
          code: 'PROVIDER_PROGRAM_UNAVAILABLE',
        }),
      });
      expect(deeplink).not.toHaveBeenCalled();
      expect(availabilityWrites(offerModel)).toEqual([]);
    },
  );

  it('a 422 relink during a half-open trial on a mint_failures hide repairs the link without writing availability', async () => {
    const { service, offerModel, deeplink, attempt } = mintSetup({
      _id: new Types.ObjectId(),
      ...LIVE_FIELDS,
      partner_availability: 'unavailable',
      partner_hidden_reason: 'mint_failures',
      consecutive_mint_failures: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
      mint_circuit_last_failure_at: halfOpenLastFailure(),
    });
    jest.spyOn(service, 'loadOfferIndex').mockResolvedValue(
      new Map([
        [
          2001,
          {
            offer_id: 2001,
            merchant_id: 2002,
            offer_name: 'Shop',
            preview_url: 'https://shop.example/',
            tracking_link: 'https://invl.me/relinked',
          },
        ],
      ]),
    );
    deeplink.mockRejectedValueOnce(
      Object.assign(new Error('Request failed with status code 422'), {
        response: {
          status: 422,
          data: {
            status: 'error',
            message: 'Program is not available in Involve Asia',
          },
        },
      }),
    );

    await attempt();

    expect(deeplink).toHaveBeenCalledTimes(2);
    const relink = offerModel.updateOne.mock.calls.find(
      (call: unknown[]) => 'provider_offer_id' in setOf(call),
    );
    expect(relink?.[1].$set).toEqual(
      expect.objectContaining({
        tracking_link: 'https://invl.me/relinked',
        provider_offer_id: 2001,
        provider_merchant_id: 2002,
      }),
    );
    expect(relink?.[1].$set).not.toHaveProperty('partner_availability');
    expect(availabilityWrites(offerModel)).toEqual([]);
  });
});
