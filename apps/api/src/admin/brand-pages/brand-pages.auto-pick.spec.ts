import { Types } from 'mongoose';

import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { MongoBrandPagesAdapter } from './brand-pages.mongo.adapter';
import {
  BrandPagesService,
  MAIN_LINK_AUTO_PICK_ACTION,
  MAIN_LINK_AUTO_PICK_SET_BY,
} from './brand-pages.service';

/**
 * #3883: the system sets the Primary (the main link) of a country nobody has
 * chosen one for, with the suggestion's rule: the best member rate, or within
 * 0.1 point the shorter approval. It never chooses between partners (founder,
 * 30 Oct: Lazada TH waits for an admin) and never replaces a choice already
 * made (D13: an admin's pick stays; the daily check only suggests). The save
 * is the one "Make main link" makes, Top Brands included, and the brand
 * history says the system chose it and why.
 */

function lean<T>(value: T) {
  return {
    lean: jest.fn().mockResolvedValue(value),
    select: jest.fn().mockReturnThis(),
  };
}

const SHOPEE = new Types.ObjectId();
const LAZADA = new Types.ObjectId();
const CPS = new Types.ObjectId();
const APP = new Types.ObjectId();
const SG_CPS = new Types.ObjectId();
const SG_APP = new Types.ObjectId();
const LAZ_INV = new Types.ObjectId();
const LAZ_AT = new Types.ObjectId();

const TH = { countries_iso: ['TH'] };
const SG = { countries_iso: ['SG'] };
const TERMS = { validation_terms: 60, payment_terms: 45 };
const ANSWERED = { cashback_allowed: true };
/** #3883 review round 1: the job picks only a winner whose rate was checked. */
const CHECKED = { partner_last_sync_state: 'succeeded' };

type Row = Record<string, unknown> & { _id: Types.ObjectId };

const OFFERS: Row[] = [
  {
    _id: CPS,
    brand_id: SHOPEE,
    offer_name: 'Shopee TH - CPS',
    source: 'involve',
    commission_store: 15,
    ...ANSWERED,
    ...CHECKED,
    ...TH,
    ...TERMS,
  },
  {
    _id: APP,
    brand_id: SHOPEE,
    offer_name: 'Shopee TH - App',
    source: 'involve',
    commission_store: 3.5,
    ...ANSWERED,
    ...CHECKED,
    ...TH,
    ...TERMS,
  },
  {
    _id: SG_CPS,
    brand_id: SHOPEE,
    offer_name: 'Shopee SG - CPS',
    source: 'involve',
    commission_store: 3.2,
    ...ANSWERED,
    ...CHECKED,
    ...SG,
  },
  {
    _id: SG_APP,
    brand_id: SHOPEE,
    offer_name: 'Shopee SG - App',
    source: 'involve',
    commission_store: 4.1,
    ...ANSWERED,
    ...CHECKED,
    ...SG,
  },
  {
    _id: LAZ_INV,
    brand_id: LAZADA,
    offer_name: 'Lazada TH - CPS',
    source: 'involve',
    commission_store: 8.5,
    ...ANSWERED,
    ...CHECKED,
    ...TH,
  },
  {
    _id: LAZ_AT,
    brand_id: LAZADA,
    offer_name: 'Lazada TH - App',
    source: 'accesstrade',
    commission_store: 6,
    ...ANSWERED,
    ...CHECKED,
    ...TH,
  },
];

const NOW = new Date('2026-11-06T22:30:00.000Z');

/** The `main_links` pipeline value the service sends, applied as Mongo would. */
function applyMainLinks(
  brand: Record<string, unknown>,
  set: Record<string, any>,
): void {
  const value = set.main_links;
  const stored = (brand.main_links ?? []) as Array<Record<string, unknown>>;
  const filterBy = (
    list: Array<Record<string, unknown>>,
    filterExpr: Record<string, any>,
  ) => {
    const cond = filterExpr.cond.$not[0];
    if (cond.$in) {
      const countries = cond.$in[1];
      return list.filter((l) => !countries.includes(l.country));
    }
    const fields = cond.$and.map(
      (e: { $eq: [string, { $literal: unknown }] }) =>
        [e.$eq[0].replace('$$this.', ''), e.$eq[1].$literal] as const,
    );
    return list.filter(
      (l) =>
        !fields.every(
          ([k, v]: readonly [string, unknown]) => String(l[k]) === String(v),
        ),
    );
  };
  if (value?.$concatArrays) {
    brand.main_links = [
      ...filterBy(stored, value.$concatArrays[0].$filter),
      ...value.$concatArrays[1].$literal,
    ];
  } else if (value?.$filter) {
    brand.main_links = filterBy(stored, value.$filter);
  }
}

describe('BrandPagesService auto-pick (#3883)', () => {
  let offers: Row[];
  let brands: Array<Record<string, unknown>>;
  let offerModel: { find: jest.Mock };
  let brandModel: {
    find: jest.Mock;
    findById: jest.Mock;
    findOne: jest.Mock;
    updateOne: jest.Mock;
  };
  let activity: { append: jest.Mock };
  let adminService: { updateOffer: jest.Mock };
  let service: BrandPagesService;

  beforeEach(() => {
    offers = OFFERS.map((o) => ({ ...o }));
    brands = [
      { _id: SHOPEE, brand_name: 'Shopee', brand_slug: 'shopee' },
      { _id: LAZADA, brand_name: 'Lazada', brand_slug: 'lazada' },
    ];
    offerModel = {
      find: jest.fn((filter: { brand_id?: Types.ObjectId }) =>
        lean(
          filter?.brand_id
            ? offers.filter(
                (o) => String(o.brand_id) === String(filter.brand_id),
              )
            : offers,
        ),
      ),
    };
    brandModel = {
      find: jest.fn(() => lean(brands)),
      findById: jest.fn((id: unknown) =>
        lean(brands.find((b) => String(b._id) === String(id)) ?? null),
      ),
      findOne: jest.fn(() => lean(null)),
      // Applies the main-link write to the brand, as Mongo would, so the
      // brand read after it sees the pick.
      updateOne: jest.fn(async (filter: { _id: unknown }, pipeline: any[]) => {
        applyMainLinks(
          brands.find((b) => String(b._id) === String(filter._id))!,
          pipeline[0].$set,
        );
        return { modifiedCount: 1 };
      }),
    };
    activity = { append: jest.fn().mockResolvedValue(undefined) };
    adminService = {
      updateOffer: jest.fn(
        async (id: string, patch: Record<string, unknown>) => {
          Object.assign(
            offers.find((o) => String(o._id) === id)!,
            patch,
          );
          return {};
        },
      ),
    };
    service = new BrandPagesService(
      new MongoBrandPagesAdapter(
        offerModel as never,
        brandModel as never,
        { find: jest.fn(() => lean([])) } as never,
        {
          findOne: jest.fn(() => ({
            lean: () => ({ exec: jest.fn().mockResolvedValue({ system: 30 }) }),
          })),
        } as never,
      ),
      adminService as never,
      activity as never,
      {
        withNormalWrite: jest.fn(({ legacy }) => legacy()),
        // These cases never save Brand info, the one write in a transaction.
        withIntegrityMutationWithTx: jest.fn(),
      } as never,
    );
  });

  const brandOf = (id: Types.ObjectId) =>
    brands.find((b) => String(b._id) === String(id))!;
  const patchOffer = (id: Types.ObjectId, patch: Record<string, unknown>) => {
    Object.assign(
      offers.find((o) => String(o._id) === String(id))!,
      patch,
    );
  };

  /** One brand write: its filter and the main links it adds and clears. */
  const writeAt = (index: number) => {
    const [filter, pipeline, options] = brandModel.updateOne.mock.calls[index];
    const set = pipeline[0].$set as Record<string, any>;
    return {
      filter,
      options,
      added: set.main_links.$concatArrays[1].$literal as Array<
        Record<string, unknown>
      >,
      cleared: set.main_links.$concatArrays[0].$filter.cond.$not[0]
        .$in[1] as string[],
      setsOrders: 'program_orders' in set,
    };
  };

  describe('given Shopee TH with two live programs from one partner and no Primary', () => {
    it('then the best member rate becomes the Primary in one write, recorded as the system with the time', async () => {
      const results = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({
          country: 'TH',
          offer_id: String(CPS),
          reason: 'highest_rate',
          applied: true,
        }),
      ]);
      expect(brandModel.updateOne).toHaveBeenCalledTimes(1);
      const write = writeAt(0);
      expect(write.options).toEqual({ updatePipeline: true });
      expect(write.cleared).toEqual(['TH']);
      expect(write.added).toEqual([
        {
          country: 'TH',
          offer_id: CPS,
          set_by: MAIN_LINK_AUTO_PICK_SET_BY,
          set_at: NOW,
        },
      ]);
      expect(MAIN_LINK_AUTO_PICK_SET_BY).toBe('the system');
      // No order is saved: the country keeps today's rule, with its pick.
      expect(write.setsOrders).toBe(false);
    });

    it('then the write holds only while nobody chose for TH meanwhile: no TH pick, no TH order, no brand-wide pick of a TH program', async () => {
      await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      const { filter } = writeAt(0);
      expect(filter).toEqual({
        _id: SHOPEE,
        'main_links.country': { $ne: 'TH' },
        'program_orders.country': { $ne: 'TH' },
        $nor: [
          {
            main_links: {
              $elemMatch: {
                country: 'ALL',
                offer_id: { $in: expect.any(Array) },
              },
            },
          },
        ],
      });
      const ids = filter.$nor[0].main_links.$elemMatch.offer_id.$in.map(String);
      expect(ids.sort()).toEqual([String(CPS), String(APP)].sort());
    });

    it('then the brand history says the system chose it, where and why', async () => {
      await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(activity.append).toHaveBeenCalledTimes(1);
      expect(activity.append).toHaveBeenCalledWith({
        actor_type: 'system',
        actor_id: 'main-link-auto-pick',
        actor_label: 'Main link auto-pick',
        action: MAIN_LINK_AUTO_PICK_ACTION,
        entity_type: 'brand',
        entity_id: String(SHOPEE),
        summary:
          'Made Shopee TH - CPS primary in Thailand, where none was chosen: it has the highest member rate (15%)',
        metadata: expect.objectContaining({
          market: 'TH',
          brand_id: String(SHOPEE),
          subject_ids: [String(SHOPEE)],
          country: 'TH',
          offer_id: String(CPS),
          reason: 'highest_rate',
          member_rate: '15%',
          candidates: [String(CPS), String(APP)],
        }),
      });
      expect(MAIN_LINK_AUTO_PICK_ACTION).toBe('brand.main_link.auto_picked');
    });

    it('then the page shows it as the TH main link chosen by the system, and TH no longer waits for an admin', async () => {
      const before = await service.get(String(SHOPEE), 'TH', HQ_ACCESS);
      expect(before.countries_without_main).toEqual(['TH', 'SG']);

      await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });
      // What the write stored.
      brandOf(SHOPEE).main_links = writeAt(0).added;

      const after = await service.get(String(SHOPEE), 'TH', HQ_ACCESS);
      expect(after.main_link).toEqual({
        offer_id: String(CPS),
        set_by: 'the system',
        set_at: NOW.toISOString(),
        picked_on: 'country',
      });
      expect(after.countries_without_main).toEqual(['SG']);
    });

    it('given a dry run > then nothing is saved or logged, and the result names what it would pick', async () => {
      const results = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: false,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({
          country: 'TH',
          offer_id: String(CPS),
          applied: false,
        }),
      ]);
      expect(brandModel.updateOne).not.toHaveBeenCalled();
      expect(adminService.updateOffer).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('given Top Brands on the program not picked > then Top Brands follows the new Primary, as Make main link does', async () => {
      patchOffer(APP, { extra_store: true });

      await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(adminService.updateOffer.mock.calls).toEqual([
        [String(APP), { extra_store: false }, HQ_ACCESS],
        [String(CPS), { extra_store: true }, HQ_ACCESS],
      ]);
    });

    it('given an admin chose meanwhile (the write matches nothing) > then nothing is logged and Top Brands is never touched, so every slot keeps its place and text', async () => {
      patchOffer(APP, { extra_store: true });
      brandModel.updateOne.mockResolvedValueOnce({
        matchedCount: 0,
        modifiedCount: 0,
      });

      const results = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({ offer_id: String(CPS), applied: false }),
      ]);
      expect(activity.append).not.toHaveBeenCalled();
      expect(adminService.updateOffer).not.toHaveBeenCalled();
    });

    it('given Top Brands moves > then it moves only after the pick is saved, from the brand as stored then', async () => {
      patchOffer(APP, { extra_store: true });

      await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      const [write] = brandModel.updateOne.mock.invocationCallOrder;
      const [firstMove] = adminService.updateOffer.mock.invocationCallOrder;
      expect(write).toBeLessThan(firstMove);
    });

    it('given Top Brands cannot follow (the curated list is full) > then the pick is taken back, nothing is logged, and the error is passed on', async () => {
      brandOf(SHOPEE).main_links = [
        { country: 'SG', offer_id: SG_CPS, set_by: 'ploy.k' },
      ];
      patchOffer(SG_CPS, { extra_store: true });
      adminService.updateOffer.mockRejectedValueOnce(
        new Error('Top brands is limited to 30 offers.'),
      );

      await expect(
        service.autoPickMainLinks(String(SHOPEE), ['TH'], {
          apply: true,
          now: NOW,
        }),
      ).rejects.toThrow('Top brands is limited to 30 offers.');

      // The pick, then the guarded take-back of exactly that entry.
      expect(brandModel.updateOne).toHaveBeenCalledTimes(2);
      const [filter, pipeline] = brandModel.updateOne.mock.calls[1];
      expect(filter).toEqual({ _id: SHOPEE });
      expect(pipeline[0].$set.main_links.$filter.cond.$not[0].$and).toEqual([
        { $eq: ['$$this.country', { $literal: 'TH' }] },
        { $eq: ['$$this.offer_id', { $literal: CPS }] },
        { $eq: ['$$this.set_by', { $literal: 'the system' }] },
        { $eq: ['$$this.set_at', { $literal: NOW }] },
      ]);
      expect(brandOf(SHOPEE).main_links).toEqual([
        { country: 'SG', offer_id: SG_CPS, set_by: 'ploy.k' },
      ]);
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('given TH and SG both waiting > then each gets its own Primary, its own write and its own history line', async () => {
      const results = await service.autoPickMainLinks(
        String(SHOPEE),
        ['TH', 'SG'],
        { apply: true, now: NOW },
      );

      expect(results.map((r) => [r.country, r.offer_id, r.applied])).toEqual([
        ['TH', String(CPS), true],
        ['SG', String(SG_APP), true],
      ]);
      expect(brandModel.updateOne).toHaveBeenCalledTimes(2);
      expect(writeAt(1).cleared).toEqual(['SG']);
      expect(writeAt(1).added).toEqual([
        expect.objectContaining({ country: 'SG', offer_id: SG_APP }),
      ]);
      expect(activity.append.mock.calls.map(([row]) => row.summary)).toEqual([
        'Made Shopee TH - CPS primary in Thailand, where none was chosen: it has the highest member rate (15%)',
        'Made Shopee SG - App primary in Singapore, where none was chosen: it has the highest member rate (4.1%)',
      ]);
    });
  });

  it('given TH and SG both waiting with Top Brands on a TH program > then each step reads the brand as the last save left it', async () => {
    patchOffer(APP, { extra_store: true });

    await service.autoPickMainLinks(String(SHOPEE), ['TH', 'SG'], {
      apply: true,
      now: NOW,
    });

    // TH: the App lets go and the CPS takes it. SG: the CPS keeps it (it is
    // the TH main link now) and the SG pick takes it too.
    expect(adminService.updateOffer.mock.calls).toEqual([
      [String(APP), { extra_store: false }, HQ_ACCESS],
      [String(CPS), { extra_store: true }, HQ_ACCESS],
      [String(SG_APP), { extra_store: true }, HQ_ACCESS],
    ]);
  });

  describe('given a choice already made', () => {
    it("given an admin's Primary in TH and a better rate on another program > then nothing changes: the better one is only suggested (D13)", async () => {
      brandOf(SHOPEE).main_links = [
        { country: 'TH', offer_id: APP, set_by: 'ploy.k' },
      ];

      const results = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({ offer_id: null, skipped: 'already_chosen' }),
      ]);
      expect(brandModel.updateOne).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
      const page = await service.get(String(SHOPEE), 'TH', HQ_ACCESS);
      expect(page.main_link?.offer_id).toBe(String(APP));
      expect(page.link_suggestions[0].suggested_offer_id).toBe(String(CPS));
    });

    it('given an admin Primary that stopped working (switched off) > then Option A replaces it with the best live link and logs why', async () => {
      brandOf(SHOPEE).main_links = [
        { country: 'TH', offer_id: APP, set_by: 'ploy.k' },
      ];
      patchOffer(APP, { disabled: true });
      const mallId = new Types.ObjectId();
      offers.push({
        _id: mallId,
        brand_id: SHOPEE,
        offer_name: 'Shopee TH - Mall',
        source: 'involve',
        commission_store: 9,
        ...ANSWERED,
        ...CHECKED,
        ...TH,
      });

      const results = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({
          country: 'TH',
          offer_id: String(CPS),
          reason: 'highest_rate',
          applied: true,
          replaced: {
            offer_id: String(APP),
            name: 'Shopee TH - App',
            by: 'admin',
            reason: 'not_live',
          },
        }),
      ]);
      expect(brandModel.updateOne).toHaveBeenCalledTimes(1);
      expect(brandOf(SHOPEE).main_links).toEqual([
        {
          country: 'TH',
          offer_id: CPS,
          set_by: MAIN_LINK_AUTO_PICK_SET_BY,
          set_at: NOW,
        },
      ]);
      expect(activity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_type: 'system',
          action: MAIN_LINK_AUTO_PICK_ACTION,
          summary:
            'Made Shopee TH - CPS primary in Thailand (replaced Shopee TH - App, no longer live): it has the highest member rate (15%)',
          metadata: expect.objectContaining({
            country: 'TH',
            offer_id: String(CPS),
            previous_offer_id: String(APP),
            previous_set_by: 'admin',
            replaced_reason: 'not_live',
          }),
        }),
      );
    });

    it('given a broken (not live) admin Primary AND a working admin All-tab pick for TH > then nothing changes (customers already fall back to the working All pick)', async () => {
      const mallId = new Types.ObjectId();
      offers.push({
        _id: mallId,
        brand_id: SHOPEE,
        offer_name: 'Shopee TH - Mall',
        source: 'involve',
        commission_store: 9,
        ...ANSWERED,
        ...CHECKED,
        ...TH,
      });
      brandOf(SHOPEE).main_links = [
        { country: 'ALL', offer_id: mallId, set_by: 'ploy.k' },
        { country: 'TH', offer_id: APP, set_by: 'ploy.k' },
      ];
      patchOffer(APP, { disabled: true });

      const results = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({ offer_id: null, skipped: 'already_chosen' }),
      ]);
      expect(brandModel.updateOne).not.toHaveBeenCalled();
    });

    it('given a live-but-broken TH pick (partner_not_listing) AND a working admin All-tab pick > then TH is replaced because the live TH pick still shadows ALL', async () => {
      const mallId = new Types.ObjectId();
      offers.push({
        _id: mallId,
        brand_id: SHOPEE,
        offer_name: 'Shopee TH - Mall',
        source: 'involve',
        commission_store: 9,
        ...ANSWERED,
        ...CHECKED,
        ...TH,
      });
      brandOf(SHOPEE).main_links = [
        { country: 'ALL', offer_id: mallId, set_by: 'ploy.k' },
        { country: 'TH', offer_id: APP, set_by: 'ploy.k' },
      ];
      patchOffer(APP, {
        partner_last_sync_state: 'failed',
        partner_last_sync_error: 'provider_no_confirmed_commercial_data',
      });

      const results = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({
          offer_id: String(CPS),
          applied: true,
          replaced: {
            offer_id: String(APP),
            name: 'Shopee TH - App',
            by: 'admin',
            reason: 'partner_not_listing',
          },
        }),
      ]);
    });

    it('given a stored TH admin pick whose offer was deleted/ungrouped (gone) > then Option A replaces it', async () => {
      const deletedId = new Types.ObjectId();
      brandOf(SHOPEE).main_links = [
        { country: 'TH', offer_id: deletedId, set_by: 'ploy.k' },
      ];

      const results = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({
          offer_id: String(CPS),
          applied: true,
          replaced: {
            offer_id: String(deletedId),
            name: null,
            by: 'admin',
            reason: 'gone',
          },
        }),
      ]);
    });

    it('given an admin TH pick whose mint circuit cooldown passed (> 6h, half-open) > then it stays; within 6h > then it is replaced', async () => {
      brandOf(SHOPEE).main_links = [
        { country: 'TH', offer_id: APP, set_by: 'ploy.k' },
      ];
      patchOffer(APP, {
        consecutive_mint_failures: 10,
        mint_circuit_last_failure_at: new Date(
          NOW.getTime() - 7 * 60 * 60 * 1000,
        ),
      });

      const halfOpen = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });
      expect(halfOpen).toEqual([
        expect.objectContaining({ offer_id: null, skipped: 'already_chosen' }),
      ]);
      expect(brandModel.updateOne).not.toHaveBeenCalled();

      patchOffer(APP, {
        consecutive_mint_failures: 10,
        mint_circuit_last_failure_at: new Date(
          NOW.getTime() - 2 * 60 * 60 * 1000,
        ),
      });
      const open = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });
      expect(open).toEqual([
        expect.objectContaining({
          offer_id: String(CPS),
          applied: true,
          replaced: {
            offer_id: String(APP),
            name: 'Shopee TH - App',
            by: 'admin',
            reason: 'taps_failing',
          },
        }),
      ]);
    });

    it('given a saved program order for TH (even if its Primary stopped working) > then nothing changes', async () => {
      brandOf(SHOPEE).program_orders = [
        {
          country: 'TH',
          offer_ids: [APP, CPS],
          set_by: 'nok.s',
          set_at: new Date('2026-10-10T08:02:00.000Z'),
        },
      ];
      patchOffer(APP, { disabled: true });
      offers.push({
        _id: new Types.ObjectId(),
        brand_id: SHOPEE,
        offer_name: 'Shopee TH - Mall',
        source: 'involve',
        commission_store: 9,
        ...ANSWERED,
        ...CHECKED,
        ...TH,
      });

      const results = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({ offer_id: null, skipped: 'already_chosen' }),
      ]);
      expect(brandModel.updateOne).not.toHaveBeenCalled();
    });

    it('given a brand-wide pick on the All tab that works in TH > then nothing changes', async () => {
      brandOf(SHOPEE).main_links = [
        { country: 'ALL', offer_id: APP, set_by: 'ploy.k' },
      ];

      const results = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({ offer_id: null, skipped: 'already_chosen' }),
      ]);
      expect(brandModel.updateOne).not.toHaveBeenCalled();
    });

    it('given an older All-tab pick of a TH program superseded by a newer SG-only All pick > then TH has no active main link and IS picked (guard allows the superseded entry)', async () => {
      const olderAll = {
        country: 'ALL',
        offer_id: APP,
        set_by: 'ploy.k',
        set_at: new Date('2026-10-01T00:00:00.000Z'),
      };
      const newerAll = {
        country: 'ALL',
        offer_id: SG_CPS,
        set_by: 'nok.s',
        set_at: new Date('2026-10-20T00:00:00.000Z'),
      };
      brandOf(SHOPEE).main_links = [olderAll, newerAll];

      const results = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({
          country: 'TH',
          offer_id: String(CPS),
          applied: true,
          replaced: null,
        }),
      ]);
      expect(brandOf(SHOPEE).main_links).toEqual([
        olderAll,
        newerAll,
        {
          country: 'TH',
          offer_id: CPS,
          set_by: MAIN_LINK_AUTO_PICK_SET_BY,
          set_at: NOW,
        },
      ]);
    });

    it('given an All-tab pick of a TH program that is switched off > then Option A sets a TH country pick while leaving the All entry untouched', async () => {
      const brokenAll = { country: 'ALL', offer_id: APP, set_by: 'ploy.k' };
      brandOf(SHOPEE).main_links = [brokenAll];
      patchOffer(APP, { disabled: true });
      offers.push({
        _id: new Types.ObjectId(),
        brand_id: SHOPEE,
        offer_name: 'Shopee TH - Mall',
        source: 'involve',
        commission_store: 9,
        ...ANSWERED,
        ...CHECKED,
        ...TH,
      });

      const results = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({
          country: 'TH',
          offer_id: String(CPS),
          applied: true,
          replaced: {
            offer_id: String(APP),
            name: 'Shopee TH - App',
            by: 'admin',
            reason: 'not_live',
          },
        }),
      ]);
      expect(brandModel.updateOne).toHaveBeenCalledTimes(1);
      expect(brandOf(SHOPEE).main_links).toEqual([
        brokenAll,
        {
          country: 'TH',
          offer_id: CPS,
          set_by: MAIN_LINK_AUTO_PICK_SET_BY,
          set_at: NOW,
        },
      ]);
    });

    it('given a brand-wide pick that works only in SG > then TH is still picked by the system', async () => {
      brandOf(SHOPEE).main_links = [
        { country: 'ALL', offer_id: SG_CPS, set_by: 'ploy.k' },
      ];

      const results = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({ offer_id: String(CPS), applied: true }),
      ]);
    });
  });

  describe("given the system's own prior pick (#3883 Option A)", () => {
    const YESTERDAY = new Date('2026-11-05T22:30:00.000Z');

    it('given another link now wins outside the 0.1-point band > then the system replaces its own pick, moves Top Brands and logs the replacement', async () => {
      brandOf(SHOPEE).main_links = [
        {
          country: 'TH',
          offer_id: APP,
          set_by: MAIN_LINK_AUTO_PICK_SET_BY,
          set_at: YESTERDAY,
        },
      ];
      patchOffer(APP, { extra_store: true });

      const results = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({
          country: 'TH',
          offer_id: String(CPS),
          reason: 'highest_rate',
          applied: true,
          replaced: {
            offer_id: String(APP),
            name: 'Shopee TH - App',
            by: 'system',
            reason: 'better_link',
          },
        }),
      ]);
      expect(brandOf(SHOPEE).main_links).toEqual([
        {
          country: 'TH',
          offer_id: CPS,
          set_by: MAIN_LINK_AUTO_PICK_SET_BY,
          set_at: NOW,
        },
      ]);
      expect(adminService.updateOffer.mock.calls).toEqual([
        [String(APP), { extra_store: false }, HQ_ACCESS],
        [String(CPS), { extra_store: true }, HQ_ACCESS],
      ]);
      expect(activity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          summary:
            "Made Shopee TH - CPS primary in Thailand (replaced the system's pick Shopee TH - App): it has the highest member rate (15%)",
          metadata: expect.objectContaining({
            previous_offer_id: String(APP),
            previous_set_by: 'system',
            replaced_reason: 'better_link',
          }),
        }),
      );
    });

    it('given the system pick is still the best link > then nothing is written or logged (already_best)', async () => {
      brandOf(SHOPEE).main_links = [
        {
          country: 'TH',
          offer_id: CPS,
          set_by: MAIN_LINK_AUTO_PICK_SET_BY,
          set_at: YESTERDAY,
        },
      ];

      const results = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({ offer_id: null, skipped: 'already_best' }),
      ]);
      expect(brandModel.updateOne).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('given another link beats the system pick only within 0.1 point > then nothing changes (within_close_call)', async () => {
      patchOffer(APP, { commission_store: 14.95 });
      brandOf(SHOPEE).main_links = [
        {
          country: 'TH',
          offer_id: APP,
          set_by: MAIN_LINK_AUTO_PICK_SET_BY,
          set_at: YESTERDAY,
        },
      ];

      const results = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({
          offer_id: null,
          skipped: 'within_close_call',
        }),
      ]);
      expect(brandModel.updateOne).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('given Top Brands fails while replacing an existing TH pick > then the previous TH pick is restored and nothing is logged', async () => {
      const prevPick = {
        country: 'TH',
        offer_id: APP,
        set_by: MAIN_LINK_AUTO_PICK_SET_BY,
        set_at: YESTERDAY,
      };
      const sgPick = {
        country: 'SG',
        offer_id: SG_CPS,
        set_by: 'ploy.k',
      };
      brandOf(SHOPEE).main_links = [sgPick, prevPick];
      patchOffer(SG_CPS, { extra_store: true });
      adminService.updateOffer.mockRejectedValueOnce(
        new Error('Top brands is limited to 30 offers.'),
      );

      await expect(
        service.autoPickMainLinks(String(SHOPEE), ['TH'], {
          apply: true,
          now: NOW,
        }),
      ).rejects.toThrow('Top brands is limited to 30 offers.');

      expect(brandModel.updateOne).toHaveBeenCalledTimes(2);
      expect(brandOf(SHOPEE).main_links).toEqual([sgPick, prevPick]);
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('given a dry run on a replaceable system pick > then it reports what it would replace and saves nothing', async () => {
      brandOf(SHOPEE).main_links = [
        {
          country: 'TH',
          offer_id: APP,
          set_by: MAIN_LINK_AUTO_PICK_SET_BY,
          set_at: YESTERDAY,
        },
      ];

      const results = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: false,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({
          offer_id: String(CPS),
          applied: false,
          replaced: {
            offer_id: String(APP),
            name: 'Shopee TH - App',
            by: 'system',
            reason: 'better_link',
          },
        }),
      ]);
      expect(brandModel.updateOne).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('given a working ALL entry with set_by the system > then apply allows it in the guard just like dry-run', async () => {
      const sysAll = {
        country: 'ALL',
        offer_id: APP,
        set_by: MAIN_LINK_AUTO_PICK_SET_BY,
        set_at: YESTERDAY,
      };
      brandOf(SHOPEE).main_links = [sysAll];

      const results = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({ offer_id: String(CPS), applied: true }),
      ]);
      expect(writeAt(0).filter.$nor[0].main_links.$elemMatch.$nor).toEqual([
        {
          country: 'ALL',
          offer_id: APP,
          set_by: MAIN_LINK_AUTO_PICK_SET_BY,
          set_at: YESTERDAY,
        },
      ]);
    });

    it('given post-write reload fails after saveSystemPick > then the pick is taken back and previous pick restored', async () => {
      const prevPick = {
        country: 'TH',
        offer_id: APP,
        set_by: MAIN_LINK_AUTO_PICK_SET_BY,
        set_at: YESTERDAY,
      };
      brandOf(SHOPEE).main_links = [prevPick];
      brandModel.findById
        .mockImplementationOnce((id: unknown) =>
          lean(brands.find((b) => String(b._id) === String(id)) ?? null),
        )
        .mockImplementationOnce(() => ({
          lean: jest.fn().mockRejectedValue(new Error('transient read error')),
        }));

      await expect(
        service.autoPickMainLinks(String(SHOPEE), ['TH'], {
          apply: true,
          now: NOW,
        }),
      ).rejects.toThrow('transient read error');

      expect(brandModel.updateOne).toHaveBeenCalledTimes(2);
      expect(brandOf(SHOPEE).main_links).toEqual([prevPick]);
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('given TH loses a race in a multi-country call > then SG refreshes brand state before evaluating', async () => {
      brandModel.updateOne
        .mockResolvedValueOnce({ matchedCount: 0, modifiedCount: 0 })
        .mockImplementationOnce(
          async (filter: { _id: unknown }, pipeline: any[]) => {
            applyMainLinks(
              brands.find((b) => String(b._id) === String(filter._id))!,
              pipeline[0].$set,
            );
            return { modifiedCount: 1 };
          },
        );
      // After TH loses the race, an admin saved an SG pick before SG runs.
      const sgAdminPick = { country: 'SG', offer_id: SG_CPS, set_by: 'ploy.k' };
      brandModel.findById
        .mockImplementationOnce((id: unknown) =>
          lean(brands.find((b) => String(b._id) === String(id)) ?? null),
        )
        .mockImplementationOnce(() => {
          brandOf(SHOPEE).main_links = [sgAdminPick];
          return lean(brandOf(SHOPEE));
        });

      const results = await service.autoPickMainLinks(
        String(SHOPEE),
        ['TH', 'SG'],
        { apply: true, now: NOW },
      );

      expect(results).toEqual([
        expect.objectContaining({
          country: 'TH',
          offer_id: String(CPS),
          applied: false,
        }),
        expect.objectContaining({
          country: 'SG',
          offer_id: null,
          skipped: 'already_chosen',
          applied: false,
        }),
      ]);
      expect(brandModel.updateOne).toHaveBeenCalledTimes(1);
    });
  });

  describe('given Lazada TH (Involve and AccessTrade) with no Primary', () => {
    it('then the system sets nothing, and the brand page still says an admin must choose', async () => {
      const results = await service.autoPickMainLinks(String(LAZADA), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({
          country: 'TH',
          offer_id: null,
          skipped: 'several_partners',
          applied: false,
        }),
      ]);
      expect(brandModel.updateOne).not.toHaveBeenCalled();
      expect(adminService.updateOffer).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
      const page = await service.get(String(LAZADA), 'TH', HQ_ACCESS);
      expect(page.main_link).toBeNull();
      expect(page.countries_without_main).toEqual(['TH']);
    });

    it('given Lazada TH with two live Involve links and its AccessTrade link paused by the partner > then the system still sets nothing (review round 1)', async () => {
      patchOffer(LAZ_AT, { partner_availability: 'unavailable' });
      offers.push({
        _id: new Types.ObjectId(),
        brand_id: LAZADA,
        offer_name: 'Lazada TH - App',
        source: 'involve',
        commission_store: 4,
        ...ANSWERED,
        ...CHECKED,
        ...TH,
      });

      const results = await service.autoPickMainLinks(String(LAZADA), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({
          offer_id: null,
          skipped: 'several_partners',
        }),
      ]);
      expect(brandModel.updateOne).not.toHaveBeenCalled();
      const page = await service.get(String(LAZADA), 'TH', HQ_ACCESS);
      expect(page.countries_without_main).toEqual(['TH']);
    });
  });

  describe('given a winner whose rate was never checked (the 05:00 refresh is off)', () => {
    it('then nothing is picked, and TH keeps waiting for an admin', async () => {
      patchOffer(CPS, { partner_last_sync_state: undefined });

      const results = await service.autoPickMainLinks(String(SHOPEE), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({ offer_id: null, skipped: 'rate_unchecked' }),
      ]);
      expect(brandModel.updateOne).not.toHaveBeenCalled();
    });
  });
});
