import { Types } from 'mongoose';

import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';

import {
  AUTO_RETURN_HIDDEN_REASONS,
  auditCatalogueVisibility,
  catalogueSyncActor,
  hideProgrammesMissingFromFeed,
  PARTNER_HIDDEN_CLEARED,
  partnerHiddenFields,
  readFeedBaseline,
  recordFeedVerdict,
  shortListMinimum,
  shortListVerdict,
} from './catalogue-visibility';
import { MongoAffiliateCatalogueAdapter } from './affiliate-catalogue.mongo.adapter';
import type { AffiliateCataloguePort } from './affiliate-catalogue.port';

/**
 * #6398 Part 7a: the helpers make their store calls through the catalogue
 * port. This spec builds the real MongoDB adapter on its own model doubles,
 * so every call it pins still reaches the double as before.
 */
const catalogueOf = (offers: unknown): AffiliateCataloguePort =>
  new MongoAffiliateCatalogueAdapter(offers as never, {} as never);
const baselineCatalogueOf = (baselines: unknown): AffiliateCataloguePort =>
  new MongoAffiliateCatalogueAdapter({} as never, baselines as never);

const now = new Date('2026-10-21T22:00:00.000Z');

describe('#3112 S1 short-list guard: shortListVerdict', () => {
  it('hides as before when no good run is on record yet', () => {
    expect(
      shortListVerdict({
        feedCount: 3,
        feedComplete: true,
        baselineCount: null,
      }),
    ).toEqual({ hide: true, feedCount: 3, baselineCount: null });
  });

  it('hides when the list is at least 80% of the last good run', () => {
    expect(
      shortListVerdict({
        feedCount: 80,
        feedComplete: true,
        baselineCount: 100,
      }),
    ).toEqual({ hide: true, feedCount: 80, baselineCount: 100 });
  });

  it('refuses when the list is under 80% of the last good run', () => {
    expect(
      shortListVerdict({
        feedCount: 79,
        feedComplete: true,
        baselineCount: 100,
      }),
    ).toEqual({
      hide: false,
      why: 'short_list',
      feedCount: 79,
      baselineCount: 100,
      minimumCount: 80,
    });
  });

  it('rounds the minimum up, with no floating-point drift', () => {
    expect(shortListMinimum(3)).toBe(3);
    expect(shortListMinimum(15)).toBe(12);
    expect(shortListMinimum(141)).toBe(113);
    expect(
      shortListVerdict({ feedCount: 2, feedComplete: true, baselineCount: 3 })
        .hide,
    ).toBe(false);
  });

  it('refuses a list the sync knows stopped before its last page', () => {
    expect(
      shortListVerdict({
        feedCount: 1000,
        feedComplete: false,
        baselineCount: null,
      }),
    ).toEqual(expect.objectContaining({ hide: false, why: 'feed_incomplete' }));
  });

  it('fails closed when the baseline cannot be read', () => {
    expect(
      shortListVerdict({
        feedCount: 100,
        feedComplete: true,
        baselineCount: null,
        baselineUnavailable: true,
      }),
    ).toEqual(
      expect.objectContaining({ hide: false, why: 'baseline_unavailable' }),
    );
  });

  it('refuses an empty list once a good run is on record', () => {
    expect(
      shortListVerdict({ feedCount: 0, feedComplete: true, baselineCount: 50 }),
    ).toEqual(expect.objectContaining({ hide: false, why: 'short_list' }));
  });
});

describe('#3112 S1 baseline store', () => {
  function baselineModel(doc: unknown, error?: Error) {
    return {
      findOne: jest.fn(() => ({
        lean: () => ({
          exec: () => (error ? Promise.reject(error) : Promise.resolve(doc)),
        }),
      })),
      updateOne: jest.fn(() => ({ exec: () => Promise.resolve({}) })),
    };
  }

  it('reads the last good count by partner', async () => {
    const model = baselineModel({ _id: 'involve', last_good_count: 141 });
    await expect(
      readFeedBaseline(baselineCatalogueOf(model as never), 'involve'),
    ).resolves.toEqual({
      count: 141,
      unavailable: false,
    });
    expect(model.findOne).toHaveBeenCalledWith({ _id: 'involve' });
  });

  it('reports no baseline when none is saved', async () => {
    await expect(
      readFeedBaseline(
        baselineCatalogueOf(baselineModel(null) as never),
        'optimise',
      ),
    ).resolves.toEqual({ count: null, unavailable: false });
  });

  it('reports the store unavailable when it is missing or the read fails', async () => {
    await expect(readFeedBaseline(undefined, 'involve')).resolves.toEqual({
      count: null,
      unavailable: true,
    });
    await expect(
      readFeedBaseline(
        baselineCatalogueOf(baselineModel(null, new Error('down')) as never),
        'involve',
      ),
    ).resolves.toEqual({ count: null, unavailable: true });
  });

  it('saves a good run as the new baseline', async () => {
    const model = baselineModel(null);
    await recordFeedVerdict(
      baselineCatalogueOf(model as never),
      'involve',
      { hide: true, feedCount: 120, baselineCount: 100 },
      now,
    );
    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: 'involve' },
      { $set: { last_good_count: 120, last_good_at: now } },
      { upsert: true },
    );
  });

  it('records a refused run beside the baseline without replacing it', async () => {
    const model = baselineModel(null);
    await recordFeedVerdict(
      baselineCatalogueOf(model as never),
      'involve',
      {
        hide: false,
        why: 'short_list',
        feedCount: 2,
        baselineCount: 100,
        minimumCount: 80,
      },
      now,
    );
    const [, update] = (model.updateOne.mock.calls as unknown[][])[0] as [
      unknown,
      { $set: Record<string, unknown> },
    ];
    expect(update.$set).toEqual({
      last_refused_count: 2,
      last_refused_at: now,
      last_refused_why: 'short_list',
    });
    expect(update.$set).not.toHaveProperty('last_good_count');
  });
});

describe('#3112 S1 hideProgrammesMissingFromFeed', () => {
  const filter = { source: 'optimise', offer_id: { $nin: [1, 2] } };
  const patch = { partner_availability: 'unavailable' };
  const actor = catalogueSyncActor('optimise');

  function offerModel(rows: unknown[]) {
    return {
      find: jest.fn(() => ({ lean: () => Promise.resolve(rows) })),
      updateMany: jest.fn().mockResolvedValue({}),
    };
  }

  it('saves why, who, when and whether it was live on the programmes this run hides, then keeps the old sweep', async () => {
    const live = new Types.ObjectId();
    const off = new Types.ObjectId();
    const model = offerModel([
      { _id: live, offer_id: 3, offer_name: 'Shop A', source: 'optimise' },
      { _id: off, offer_id: 4, disabled: true, source: 'optimise' },
    ]);

    const hidden = await hideProgrammesMissingFromFeed({
      catalogue: catalogueOf(model as never),
      filter,
      patch,
      actor,
      now,
    });

    expect(model.find).toHaveBeenCalledWith(
      { ...filter, partner_availability: { $ne: 'unavailable' } },
      expect.any(String),
    );
    expect(model.updateMany).toHaveBeenCalledTimes(3);
    // First write: a row still listed that is customer-live when this write
    // lands (ACTIVE_OFFER_FILTER) is hidden with `partner_hidden_was_live: true`.
    expect(model.updateMany.mock.calls[0]).toEqual([
      { _id: { $in: [live, off] }, ...ACTIVE_OFFER_FILTER },
      {
        $set: {
          ...patch,
          partner_hidden_reason: 'partner_dropped',
          partner_hidden_at: now,
          partner_hidden_by_type: 'system',
          partner_hidden_by_id: 'catalogue-sync:optimise',
          partner_hidden_by_label: 'Optimise catalogue sync',
          partner_hidden_was_live: true,
        },
      },
    ]);
    // Second write: only the rows the first write did not hide (still listed,
    // so not live when it landed) get `partner_hidden_was_live: false`.
    expect(model.updateMany.mock.calls[1]).toEqual([
      {
        _id: { $in: [live, off] },
        partner_availability: { $ne: 'unavailable' },
      },
      {
        $set: {
          ...patch,
          partner_hidden_reason: 'partner_dropped',
          partner_hidden_at: now,
          partner_hidden_by_type: 'system',
          partner_hidden_by_id: 'catalogue-sync:optimise',
          partner_hidden_by_label: 'Optimise catalogue sync',
          partner_hidden_was_live: false,
        },
      },
    ]);
    expect(model.updateMany.mock.calls[2]).toEqual([filter, { $set: patch }]);
    expect(hidden).toEqual([
      expect.objectContaining({ _id: live, name: 'Shop A', live: true }),
      expect.objectContaining({ _id: off, name: '4', live: false }),
    ]);
  });

  it('writes only the old sweep when every missing programme is hidden already', async () => {
    const model = offerModel([]);
    const session = { id: 's' } as never;

    const hidden = await hideProgrammesMissingFromFeed({
      catalogue: catalogueOf(model as never),
      filter,
      patch,
      actor,
      now,
      session,
    });

    expect(hidden).toEqual([]);
    expect(model.updateMany).toHaveBeenCalledTimes(1);
    expect(model.updateMany).toHaveBeenCalledWith(
      filter,
      { $set: patch },
      { session },
    );
  });
});

describe('#3112 S1 saved reason and audit', () => {
  it('builds the saved-reason fields, with whether the row was customer-live before the hide', () => {
    expect(
      partnerHiddenFields(
        'link_paused',
        { type: 'admin', id: 'a1', label: 'ops@example.test' },
        now,
        true,
      ),
    ).toEqual({
      partner_hidden_reason: 'link_paused',
      partner_hidden_at: now,
      partner_hidden_by_type: 'admin',
      partner_hidden_by_id: 'a1',
      partner_hidden_by_label: 'ops@example.test',
      partner_hidden_was_live: true,
    });
  });

  // #4108 N1: the saved marker is cleared by every un-hide, with the other fields.
  it('clears the was-live marker with the other saved-reason fields', () => {
    expect(PARTNER_HIDDEN_CLEARED).toEqual(
      expect.objectContaining({
        partner_hidden_reason: null,
        partner_hidden_was_live: null,
      }),
    );
  });

  // #4108 N2: a return is reason-neutral; a return that used the was-live
  // tolerance is marked unreviewed in its audit metadata.
  it('words a return without a reason, and marks a return that used the was-live tolerance', async () => {
    const append = jest.fn().mockResolvedValue(undefined);
    const a = new Types.ObjectId();
    const b = new Types.ObjectId();

    await auditCatalogueVisibility(
      { append },
      {
        kind: 'returned',
        reason: 'mint_failures',
        actor: catalogueSyncActor('involve'),
        rows: [
          {
            _id: a,
            name: 'A',
            offer_id: 1,
            source: 'involve',
            live: true,
            unreviewed: true,
          },
          { _id: b, name: 'B', offer_id: 2, source: 'involve', live: true },
        ],
        now,
      },
    );

    expect(append.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        action: 'catalogue.brand_returned',
        summary: 'Involve Asia brought A back · Partner sync',
        metadata: expect.objectContaining({ unreviewed: true }),
      }),
    );
    expect(append.mock.calls[1][0]).toEqual(
      expect.objectContaining({
        summary: 'Involve Asia brought B back · Partner sync',
        metadata: expect.objectContaining({ unreviewed: false }),
      }),
    );
  });

  it('only returns hides the partner can answer', () => {
    expect(AUTO_RETURN_HIDDEN_REASONS).toEqual([
      'partner_dropped',
      'link_paused',
    ]);
  });

  it('appends one activity row per programme and survives a failed append', async () => {
    const append = jest
      .fn()
      .mockRejectedValueOnce(new Error('audit down'))
      .mockResolvedValue(undefined);
    const a = new Types.ObjectId();
    const b = new Types.ObjectId();

    await expect(
      auditCatalogueVisibility(
        { append },
        {
          kind: 'hidden',
          reason: 'partner_dropped',
          actor: catalogueSyncActor('involve'),
          rows: [
            { _id: a, name: 'A', offer_id: 1, source: 'involve', live: true },
            { _id: b, name: 'B', offer_id: 2, source: 'involve' },
          ],
          now,
        },
      ),
    ).resolves.toBeUndefined();

    expect(append).toHaveBeenCalledTimes(2);
    expect(append.mock.calls[1][0]).toEqual({
      actor_type: 'system',
      actor_id: 'catalogue-sync:involve',
      actor_label: 'Involve catalogue sync',
      action: 'catalogue.brand_hidden',
      entity_type: 'offer',
      entity_id: String(b),
      summary: 'Involve Asia hid B · Partner sync',
      occurred_at: now,
      metadata: {
        reason: 'partner_dropped',
        reason_label: 'the partner no longer lists it',
        source: 'involve',
        offer_id: 2,
        was_live: null,
      },
    });
  });
});
