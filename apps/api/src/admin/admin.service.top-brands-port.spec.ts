import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { AdminActivityService } from './activity/admin-activity.service';
import {
  AdminCuratedListsPort,
  type CuratableOfferRow,
} from './admin-curated-lists.port';
import { MongoAdminTopBrandsAdapter } from './admin-top-brands.mongo.adapter';
import {
  AdminTopBrandsPort,
  type ActivityBrandRow,
  type ActivityOfferRow,
  type ListedBrandRow,
  type ListedOfferRow,
  type OfferBrandLinkRow,
  type TopBrandConfigRow,
  type TopBrandListEntry,
  type TopBrandScope,
} from './admin-top-brands.port';
import { AdminService } from './admin.service';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from './scope/admin-geo-scope';
import { FakeTopBrandStore } from './testing/fake-admin-top-brands-models';

/**
 * #6402 Part 27c: the Top brands routes of `AdminService` (`getTopBrands`,
 * `saveTopBrands` and their helpers) on `AdminTopBrandsPort`, in CI. The
 * service runs on a port that logs every call, in order, with the real flag
 * mirror running over a stand-in offer model. The log pins the audit append
 * and the sequence of calls: which
 * scope a caller's market means, that the offer read comes before the brand
 * read, that the offer check and the brand link read come before the refusal
 * of a market outside the caller's, the activity names before the write and
 * the previous lists' names after the mirror, the previous lists taken from
 * the write's answer, and every failure on its own stopping what came after
 * it. The stub answers each read by the ids it is asked for, in stored order
 * (not the order asked), as a store does. The recorded suite
 * (`admin-top-brands.recorded.mongo.spec.ts`) pins the same routes on a real
 * replica set, byte for byte, but skips in CI.
 */
const THAILAND: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const NOWHERE: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['nowhere'] },
  countrySet: [],
};
const ACTOR = { id: 'synthetic-admin', label: 'ops@example.invalid' };

const hexOf = (n: number) => `6427fb${String(n).padStart(18, '0')}`;
const brandHex = (n: number) => `6427fc${String(n).padStart(18, '0')}`;
const entry = (n: number): TopBrandListEntry => ({
  offerId: hexOf(n),
  cashback: '',
});

type Failure = { error: Error; at: number };

type Stub = {
  top: AdminTopBrandsPort;
  curated: AdminCuratedListsPort;
  flagStore: FakeTopBrandStore;
  log: string[];
  /** The arguments of every write the service sent. */
  writes: Array<{
    scope: TopBrandScope;
    desktop: TopBrandListEntry[];
    mobile: TopBrandListEntry[];
  }>;
  answers: {
    config: TopBrandConfigRow | null;
    offers: ListedOfferRow[];
    brands: ListedBrandRow[];
    links: OfferBrandLinkRow[];
    activityOffers: ActivityOfferRow[];
    activityBrands: ActivityBrandRow[];
    curatable: CuratableOfferRow[];
    previous: TopBrandConfigRow | null;
  };
  /** Fails the `at`-th call (1 is the first) of a named method. */
  fail: Partial<Record<string, Failure>>;
};

const scopeText = (scope: TopBrandScope) =>
  scope.by === 'market' ? `market ${scope.market}` : 'any market';

/** The stored rows whose ids were asked for, in stored order. */
const asked = <T extends { readonly _id: string }>(
  rows: readonly T[],
  ids: readonly string[],
): T[] => rows.filter((row) => ids.includes(row._id));

function stubPort(): Stub {
  const log: string[] = [];
  const writes: Stub['writes'] = [];
  const counts: Record<string, number> = {};
  const answers: Stub['answers'] = {
    config: null,
    offers: [],
    brands: [],
    links: [],
    activityOffers: [],
    activityBrands: [],
    curatable: [],
    previous: null,
  };
  const fail: Stub['fail'] = {};
  const run = async <T>(method: string, line: string, answer: () => T) => {
    log.push(line);
    counts[method] = (counts[method] ?? 0) + 1;
    const failure = fail[method];
    if (failure && failure.at === counts[method]) throw failure.error;
    return answer();
  };
  const flagStore = FakeTopBrandStore.working();
  const offerModel = {
    updateMany: (
      ...args: Parameters<typeof flagStore.offerModel.updateMany>
    ) => ({
      exec: () =>
        run('extraStore', `extra_store ${JSON.stringify(args)}`, () =>
          flagStore.offerModel.updateMany(...args).exec(),
        ),
    }),
  };
  const adapter = new MongoAdminTopBrandsAdapter(
    {} as never,
    offerModel as never,
    {} as never,
  );
  const top: AdminTopBrandsPort = {
    syncOfferTopBrandMembership:
      adapter.syncOfferTopBrandMembership.bind(adapter),
    mirrorTopBrandExtraStoreFlags:
      adapter.mirrorTopBrandExtraStoreFlags.bind(adapter),
    topBrandConfig: (scope) =>
      run(
        'topBrandConfig',
        `topBrandConfig ${scopeText(scope)}`,
        () => answers.config,
      ),
    writeTopBrandLists: (scope, desktop, mobile) =>
      run(
        'writeTopBrandLists',
        `write ${scopeText(scope)} desktop ${JSON.stringify(desktop)} mobile ${JSON.stringify(mobile)}`,
        () => {
          writes.push({ scope, desktop, mobile });
          return answers.previous;
        },
      ),
    listedOffers: (ids) =>
      run('listedOffers', `listedOffers ${JSON.stringify(ids)}`, () =>
        asked(answers.offers, ids),
      ),
    listedBrands: (ids) =>
      run('listedBrands', `listedBrands ${JSON.stringify(ids)}`, () =>
        asked(answers.brands, ids),
      ),
    offerBrandLinks: (ids) =>
      run('offerBrandLinks', `offerBrandLinks ${JSON.stringify(ids)}`, () =>
        asked(answers.links, ids),
      ),
    activityOffers: (ids) =>
      run('activityOffers', `activityOffers ${JSON.stringify(ids)}`, () =>
        asked(answers.activityOffers, ids),
      ),
    activityBrands: (ids) =>
      run('activityBrands', `activityBrands ${JSON.stringify(ids)}`, () =>
        asked(answers.activityBrands, ids),
      ),
  };
  const curated = {
    curatableOffers: (ids: readonly string[]) =>
      run('curatableOffers', `curatableOffers ${JSON.stringify(ids)}`, () =>
        asked(answers.curatable, ids),
      ),
  } as unknown as AdminCuratedListsPort;
  return { top, curated, flagStore, log, writes, answers, fail };
}

/**
 * The service as a route reaches it once the request is validated, with
 * `saveTopBrands` taking any body. This spec sends bodies as they arrive: an
 * entry may carry no cashback or a brand id of its own, which the route's DTO
 * validation (not run here) refuses before the typed signature is reached.
 */
type TopBrandsService = Omit<AdminService, 'saveTopBrands'> & {
  saveTopBrands(
    input: unknown,
    market: string | undefined,
    access: AdminGeoAccess,
    actor?: { id: string; label: string },
  ): ReturnType<AdminService['saveTopBrands']>;
};

async function serviceOn(stub: Stub) {
  const append = jest.fn(async (_row: unknown) => {
    stub.log.push('audit append');
  });
  const moduleRef = await Test.createTestingModule({
    providers: [
      AdminService,
      { provide: AdminTopBrandsPort, useValue: stub.top },
      { provide: AdminCuratedListsPort, useValue: stub.curated },
      { provide: AdminActivityService, useValue: { append } },
    ],
  })
    .useMocker(() => ({}))
    .compile();
  return {
    service: moduleRef.get(AdminService) as unknown as TopBrandsService,
    append,
  };
}

const eligible = (...ns: number[]): CuratableOfferRow[] =>
  ns.map((n) => ({ _id: hexOf(n), status: 'approved', countries_iso: ['TH'] }));

const ids = (...ns: number[]) => JSON.stringify(ns.map(hexOf));
const brandIds = (...ns: number[]) => JSON.stringify(ns.map(brandHex));

describe('AdminService on AdminTopBrandsPort: getTopBrands and saveTopBrands (#6402 Part 27c)', () => {
  describe('getTopBrands', () => {
    /** Offers 1 and 3 share brand 71; offer 2 has brand 72; offer 4 has none. */
    function seeded(stub: Stub) {
      stub.answers.config = {
        _id: hexOf(90),
        market: 'VN',
        brandsDesktop: [entry(2), entry(1), entry(2)],
        brandsMobile: [entry(3), entry(2), entry(4)],
      };
      stub.answers.offers = [
        {
          _id: hexOf(1),
          brand_id: brandHex(71),
          offer_name: 'One',
          commission_store: 5,
          partner_display_name: 'never shown',
        },
        {
          _id: hexOf(2),
          brand_id: brandHex(72),
          offer_name: 'Two',
          commission_store: 0,
        },
        {
          _id: hexOf(3),
          brand_id: brandHex(71),
          offer_name: 'Three',
          commission_store: 8,
        },
        { _id: hexOf(4), offer_name: 'Four', commission_store: 3 },
      ];
      stub.answers.brands = [
        { _id: brandHex(71), brand_name: 'Seventy-one' },
        { _id: brandHex(72), brand_name: 'Seventy-two' },
      ];
    }

    it('head office with no market reads the first config, then the offers its lists name, once each in first-named order, then the brands those offers have, once each', async () => {
      const stub = stubPort();
      seeded(stub);
      const { service } = await serviceOn(stub);

      const read = await service.getTopBrands(undefined, HQ_ACCESS);

      expect(stub.log).toEqual([
        'topBrandConfig any market',
        `listedOffers ${ids(2, 1, 3, 4)}`,
        `listedBrands ${brandIds(71, 72)}`,
      ]);
      expect(read.orderDesktop).toEqual([hexOf(2), hexOf(1)]);
      expect(read.orderMobile).toEqual([hexOf(3), hexOf(2), hexOf(4)]);
      expect(read.order).toEqual(read.orderDesktop);
      expect(read.maxBrands).toBe(30);
    });

    it("answers each entry with the offer's live cashback label and canonical brand id, never a stored cashback", async () => {
      const stub = stubPort();
      seeded(stub);
      const { service } = await serviceOn(stub);

      const read = await service.getTopBrands(undefined, HQ_ACCESS);

      expect(read.brandsDesktop).toEqual([
        { offerId: hexOf(2), brandId: brandHex(72), cashback: '' },
        { offerId: hexOf(1), brandId: brandHex(71), cashback: '5%' },
      ]);
      expect(read.brandsMobile).toEqual([
        { offerId: hexOf(3), brandId: brandHex(71), cashback: '8%' },
        { offerId: hexOf(2), brandId: brandHex(72), cashback: '' },
        { offerId: hexOf(4), cashback: '3%' },
      ]);
      expect(read.brands).toEqual(read.brandsDesktop);
    });

    it('answers the offers of the union in first-named order, whatever order the port answers them, each as its row with the brand presentation applied and the partner fields removed', async () => {
      const stub = stubPort();
      seeded(stub);
      const { service } = await serviceOn(stub);

      const read = await service.getTopBrands(undefined, HQ_ACCESS);

      expect(read.items.map((item) => item._id)).toEqual([
        hexOf(2),
        hexOf(1),
        hexOf(3),
        hexOf(4),
      ]);
      expect(read.items[1]).toMatchObject({
        _id: hexOf(1),
        brand_id: brandHex(71),
        offer_name: 'One',
        commission_store: 5,
        logo: '',
        banner: '',
      });
      expect(read.items[1]).not.toHaveProperty('partner_display_name');
    });

    it.each([
      ['head office naming a market', 'VN', HQ_ACCESS, 'market VN'],
      ['a country team with no market', undefined, THAILAND, 'market TH'],
    ])('%s reads that market only', async (_label, market, access, scope) => {
      const stub = stubPort();
      const { service } = await serviceOn(stub);

      await service.getTopBrands(market, access);

      expect(stub.log).toEqual([`topBrandConfig ${scope}`]);
    });

    it('a caller with no market of its own reads nothing', async () => {
      const stub = stubPort();
      const { service } = await serviceOn(stub);

      await expect(service.getTopBrands(undefined, NOWHERE)).resolves.toEqual({
        order: [],
        orderDesktop: [],
        orderMobile: [],
        brands: [],
        brandsDesktop: [],
        brandsMobile: [],
        items: [],
        maxBrands: 30,
      });
      expect(stub.log).toEqual([]);
    });

    it.each([
      ['no config', null],
      [
        'a config with empty lists',
        { _id: hexOf(90), brandsDesktop: [], brandsMobile: [] },
      ],
    ])('%s reads no offer and answers empty lists', async (_label, config) => {
      const stub = stubPort();
      stub.answers.config = config as TopBrandConfigRow | null;
      const { service } = await serviceOn(stub);

      const read = await service.getTopBrands(undefined, HQ_ACCESS);

      expect(stub.log).toEqual(['topBrandConfig any market']);
      expect(read.items).toEqual([]);
      expect(read.orderDesktop).toEqual([]);
    });

    it('reads no brand when no offer has one', async () => {
      const stub = stubPort();
      stub.answers.config = {
        _id: hexOf(90),
        brandsDesktop: [entry(4)],
        brandsMobile: [],
      };
      stub.answers.offers = [
        { _id: hexOf(4), offer_name: 'Four', commission_store: 3 },
      ];
      const { service } = await serviceOn(stub);

      const read = await service.getTopBrands(undefined, HQ_ACCESS);

      expect(stub.log).toEqual([
        'topBrandConfig any market',
        `listedOffers ${ids(4)}`,
      ]);
      expect(read.brandsDesktop).toEqual([
        { offerId: hexOf(4), cashback: '3%' },
      ]);
    });

    it('an entry whose offer the port did not answer stays in the order with no item, no brand id and no cashback', async () => {
      const stub = stubPort();
      stub.answers.config = {
        _id: hexOf(90),
        brandsDesktop: [entry(7), entry(1)],
        brandsMobile: [],
      };
      stub.answers.offers = [
        { _id: hexOf(1), brand_id: brandHex(71), commission_store: 5 },
      ];
      stub.answers.brands = [{ _id: brandHex(71), brand_name: 'Seventy-one' }];
      const { service } = await serviceOn(stub);

      const read = await service.getTopBrands(undefined, HQ_ACCESS);

      expect(read.orderDesktop).toEqual([hexOf(7), hexOf(1)]);
      expect(read.brandsDesktop).toEqual([
        { offerId: hexOf(7), cashback: '' },
        { offerId: hexOf(1), brandId: brandHex(71), cashback: '5%' },
      ]);
      expect(read.items.map((item) => item._id)).toEqual([hexOf(1)]);
    });

    it('a device list stored empty stays empty, and a null one falls back to the legacy list', async () => {
      const stub = stubPort();
      stub.answers.config = {
        _id: hexOf(90),
        brands: [entry(1)],
        brandsDesktop: null,
        brandsMobile: [],
      };
      stub.answers.offers = [{ _id: hexOf(1), commission_store: 5 }];
      const { service } = await serviceOn(stub);

      const read = await service.getTopBrands(undefined, HQ_ACCESS);

      expect(read.orderDesktop).toEqual([hexOf(1)]);
      expect(read.orderMobile).toEqual([]);
    });

    it.each([
      ['the config read', 'topBrandConfig', 1],
      ['the offer read', 'listedOffers', 2],
      ['the brand read', 'listedBrands', 3],
    ])(
      'a failing %s rejects with its own error and nothing after it runs',
      async (_label, method, calls) => {
        const stub = stubPort();
        seeded(stub);
        const down = new Error('mongo down');
        stub.fail[method] = { error: down, at: 1 };
        const { service } = await serviceOn(stub);

        await expect(service.getTopBrands(undefined, HQ_ACCESS)).rejects.toBe(
          down,
        );
        expect(stub.log).toHaveLength(calls);
      },
    );
  });

  describe('saveTopBrands', () => {
    /**
     * Offer 1 has brand 71, offer 2 none, offer 3 brand 73, offer 9 brand 79.
     * The config the write replaces held offer 9 on desktop and offer 2 on
     * mobile.
     */
    function seeded(stub: Stub) {
      stub.answers.curatable = eligible(1, 2, 3);
      stub.answers.links = [
        { _id: hexOf(1), brand_id: brandHex(71) },
        { _id: hexOf(2) },
        { _id: hexOf(3), brand_id: brandHex(73) },
      ];
      stub.answers.activityOffers = [
        { _id: hexOf(1), offer_name: 'One', brand_id: brandHex(71) },
        { _id: hexOf(2), offer_name: 'Two' },
        { _id: hexOf(3), offer_name: 'Three', brand_id: brandHex(73) },
        { _id: hexOf(9), offer_name: 'Nine', brand_id: brandHex(79) },
      ];
      stub.answers.activityBrands = [
        { _id: brandHex(71), brand_name: 'Seventy-one' },
        { _id: brandHex(73), brand_name: 'Seventy-three' },
        { _id: brandHex(79), brand_name: 'Seventy-nine' },
      ];
      stub.answers.previous = {
        _id: hexOf(90),
        market: 'VN',
        brandsDesktop: [entry(9)],
        brandsMobile: [entry(2)],
      };
    }

    /** What a save sends: padding, a repeat, a sent cashback and a sent brand id. */
    const BODY = {
      brandsDesktop: [
        { offerId: ` ${hexOf(1)} `, cashback: '99%' },
        { offerId: hexOf(2), brandId: 'attacker' },
        { offerId: hexOf(1) },
      ],
      brandsMobile: [{ offerId: hexOf(2) }, { offerId: hexOf(3) }],
    };
    /** The lists it stores: trimmed, each id once, cashback emptied, the brand id the offer's own. */
    const DESKTOP = [
      { offerId: hexOf(1), brandId: brandHex(71), cashback: '' },
      { offerId: hexOf(2), cashback: '' },
    ];
    const MOBILE = [
      { offerId: hexOf(2), cashback: '' },
      { offerId: hexOf(3), brandId: brandHex(73), cashback: '' },
    ];
    const WRITE_ANY = `write any market desktop ${JSON.stringify(DESKTOP)} mobile ${JSON.stringify(MOBILE)}`;

    function seedFlags(stub: Stub) {
      stub.flagStore.insert(
        'offers',
        [1, 2, 3, 4].map((n) => ({
          _id: new Types.ObjectId(hexOf(n)),
          offer_id: 7000 + n,
          extra_store: n === 4,
        })),
      );
    }

    it('device lists, head office with no market, with an actor: the check, the brand links, the names, the write on any market, the flag mirror, the previous lists names, then the audit', async () => {
      const stub = stubPort();
      seeded(stub);
      seedFlags(stub);
      const { service, append } = await serviceOn(stub);

      await expect(
        service.saveTopBrands(BODY, undefined, HQ_ACCESS, ACTOR),
      ).resolves.toEqual({
        success: true,
        brands: DESKTOP,
        brandsDesktop: DESKTOP,
        brandsMobile: MOBILE,
      });

      expect(stub.flagStore.offers.map((row) => row.extra_store)).toEqual([
        true,
        true,
        true,
        false,
      ]);
      expect(stub.log).toHaveLength(10);
      expect(stub.log.slice(0, 5)).toEqual([
        `curatableOffers ${ids(1, 2, 3)}`,
        `offerBrandLinks ${ids(1, 2, 3)}`,
        `activityOffers ${ids(1, 2, 3)}`,
        `activityBrands ${brandIds(71, 73)}`,
        WRITE_ANY,
      ]);
      expect(stub.log[5]).toBe(
        `extra_store ${JSON.stringify([{ _id: { $in: [hexOf(1), hexOf(2), hexOf(3)] } }, { $set: { extra_store: true } }])}`,
      );
      expect(stub.log[6]).toBe(
        `extra_store ${JSON.stringify([{ extra_store: true, _id: { $nin: [hexOf(1), hexOf(2), hexOf(3)] } }, { $set: { extra_store: false } }])}`,
      );
      expect(stub.log.slice(7)).toEqual([
        `activityOffers ${ids(1, 2, 3, 9)}`,
        `activityBrands ${brandIds(71, 73, 79)}`,
        'audit append',
      ]);
      expect(append).toHaveBeenCalledTimes(1);
    });

    it('the audit row names each list entry by its brand, else its offer, else nothing, for the lists it stores and the lists it replaces', async () => {
      const stub = stubPort();
      seeded(stub);
      stub.answers.activityOffers = stub.answers.activityOffers.filter(
        (row) => row._id !== hexOf(3),
      );
      const { service, append } = await serviceOn(stub);

      await service.saveTopBrands(BODY, undefined, HQ_ACCESS, ACTOR);

      const row = append.mock.calls[0][0] as {
        metadata: Record<string, unknown>;
      };
      expect(row).toMatchObject({
        actor_type: 'admin',
        actor_id: ACTOR.id,
        actor_label: ACTOR.label,
        action: 'top_brands.saved',
        entity_type: 'top_brands',
        summary: 'Saved top brands',
      });
      expect(row.metadata).toMatchObject({
        brands_desktop: [
          { offer_id: hexOf(1), brand_id: brandHex(71), name: 'Seventy-one' },
          { offer_id: hexOf(2), name: 'Two' },
        ],
        brands_mobile: [
          { offer_id: hexOf(2), name: 'Two' },
          { offer_id: hexOf(3), name: '' },
        ],
        previous_brands_desktop: [
          { offer_id: hexOf(9), brand_id: brandHex(79), name: 'Seventy-nine' },
        ],
        previous_brands_mobile: [{ offer_id: hexOf(2), name: 'Two' }],
      });
    });

    it('the one legacy list: the same array for the desktop and mobile lists of the write and of the answer, after the check, the links and the names', async () => {
      const stub = stubPort();
      seeded(stub);
      seedFlags(stub);
      const { service } = await serviceOn(stub);

      const saved = await service.saveTopBrands(
        { brands: [{ offerId: hexOf(1) }, { offerId: hexOf(2) }] },
        undefined,
        HQ_ACCESS,
        ACTOR,
      );

      const both = [
        { offerId: hexOf(1), brandId: brandHex(71), cashback: '' },
        { offerId: hexOf(2), cashback: '' },
      ];
      expect(stub.flagStore.offers.map((row) => row.extra_store)).toEqual([
        true,
        true,
        false,
        false,
      ]);
      expect(stub.log.slice(0, 5)).toEqual([
        `curatableOffers ${ids(1, 2)}`,
        `offerBrandLinks ${ids(1, 2)}`,
        `activityOffers ${ids(1, 2)}`,
        `activityBrands ${brandIds(71)}`,
        `write any market desktop ${JSON.stringify(both)} mobile ${JSON.stringify(both)}`,
      ]);
      expect(stub.writes[0].desktop).toBe(stub.writes[0].mobile);
      expect(saved).toEqual({
        success: true,
        brands: both,
        brandsDesktop: both,
        brandsMobile: both,
      });
      expect(
        stub.log.slice(5, 7).every((line) => line.startsWith('extra_store')),
      ).toBe(true);
      expect(stub.log.slice(7)).toEqual([
        `activityOffers ${ids(1, 2, 9)}`,
        `activityBrands ${brandIds(71, 79)}`,
        'audit append',
      ]);
    });

    it.each([
      ['head office naming a market', 'VN', HQ_ACCESS, 'market VN'],
      ['a country team with no market', undefined, THAILAND, 'market TH'],
    ])(
      'the one legacy list, %s: writes that market only',
      async (_label, market, access, scope) => {
        const stub = stubPort();
        seeded(stub);
        const { service } = await serviceOn(stub);

        await service.saveTopBrands(
          { brands: [{ offerId: hexOf(1) }, { offerId: hexOf(2) }] },
          market,
          access,
          ACTOR,
        );

        const both = JSON.stringify([
          { offerId: hexOf(1), brandId: brandHex(71), cashback: '' },
          { offerId: hexOf(2), cashback: '' },
        ]);
        expect(stub.log[4]).toBe(
          `write ${scope} desktop ${both} mobile ${both}`,
        );
        expect(stub.writes[0].scope).toEqual({
          by: 'market',
          market: scope === 'market VN' ? 'VN' : 'TH',
        });
      },
    );

    it('a missing body (undefined or null) is an empty legacy list: two empty lists written as one array, and the flags cleared', async () => {
      const stub = stubPort();
      seeded(stub);
      const { service } = await serviceOn(stub);

      await service.saveTopBrands(undefined, undefined, HQ_ACCESS, ACTOR);
      await service.saveTopBrands(null, undefined, HQ_ACCESS, ACTOR);

      expect(stub.writes).toHaveLength(2);
      for (const write of stub.writes) {
        expect(write.desktop).toEqual([]);
        expect(write.desktop).toBe(write.mobile);
      }
      expect(
        stub.log.filter((line) => line.startsWith('curatableOffers')),
      ).toEqual([]);
    });

    it('the one legacy list with no actor reads no name, keeps no audit and still mirrors the flags', async () => {
      const stub = stubPort();
      seeded(stub);
      const { service, append } = await serviceOn(stub);

      await service.saveTopBrands(
        { brands: [{ offerId: hexOf(1) }, { offerId: hexOf(2) }] },
        undefined,
        HQ_ACCESS,
      );

      const both = JSON.stringify([
        { offerId: hexOf(1), brandId: brandHex(71), cashback: '' },
        { offerId: hexOf(2), cashback: '' },
      ]);
      expect(stub.log).toHaveLength(5);
      expect(stub.log.slice(0, 3)).toEqual([
        `curatableOffers ${ids(1, 2)}`,
        `offerBrandLinks ${ids(1, 2)}`,
        `write any market desktop ${both} mobile ${both}`,
      ]);
      expect(
        stub.log.slice(3).every((line) => line.startsWith('extra_store')),
      ).toBe(true);
      expect(append).not.toHaveBeenCalled();
    });

    it('a list sent bare (not in an object) is the legacy list', async () => {
      const stub = stubPort();
      seeded(stub);
      const { service } = await serviceOn(stub);

      await service.saveTopBrands(
        [
          { offerId: hexOf(1), cashback: '' },
          { offerId: hexOf(2), cashback: '' },
        ],
        undefined,
        HQ_ACCESS,
        ACTOR,
      );

      expect(stub.writes).toHaveLength(1);
      expect(stub.writes[0].desktop).toBe(stub.writes[0].mobile);
    });

    it.each([
      ['head office naming a market', 'VN', HQ_ACCESS, 'market VN'],
      ['a country team with no market', undefined, THAILAND, 'market TH'],
    ])('%s writes that market only', async (_label, market, access, scope) => {
      const stub = stubPort();
      seeded(stub);
      const { service } = await serviceOn(stub);

      await service.saveTopBrands(BODY, market, access, ACTOR);

      expect(stub.log[4]).toBe(
        `write ${scope} desktop ${JSON.stringify(DESKTOP)} mobile ${JSON.stringify(MOBILE)}`,
      );
      expect(stub.writes[0].scope).toEqual(
        scope === 'market VN'
          ? { by: 'market', market: 'VN' }
          : { by: 'market', market: 'TH' },
      );
    });

    it('with no actor, it reads no name, keeps no audit and still mirrors the flags', async () => {
      const stub = stubPort();
      seeded(stub);
      const { service, append } = await serviceOn(stub);

      await service.saveTopBrands(BODY, undefined, HQ_ACCESS);

      expect(stub.log).toHaveLength(5);
      expect(stub.log.slice(0, 3)).toEqual([
        `curatableOffers ${ids(1, 2, 3)}`,
        `offerBrandLinks ${ids(1, 2, 3)}`,
        WRITE_ANY,
      ]);
      expect(
        stub.log.slice(3).every((line) => line.startsWith('extra_store')),
      ).toBe(true);
      expect(append).not.toHaveBeenCalled();
    });

    it('an empty save reads no offer check, no brand link and no saved name, writes two empty lists, clears the flags with one write, and names only the lists it replaced', async () => {
      const stub = stubPort();
      seeded(stub);
      const { service, append } = await serviceOn(stub);

      await expect(
        service.saveTopBrands(
          { brandsDesktop: [], brandsMobile: [] },
          undefined,
          HQ_ACCESS,
          ACTOR,
        ),
      ).resolves.toEqual({
        success: true,
        brands: [],
        brandsDesktop: [],
        brandsMobile: [],
      });

      expect(stub.log).toEqual([
        'write any market desktop [] mobile []',
        `extra_store ${JSON.stringify([{ extra_store: true }, { $set: { extra_store: false } }])}`,
        `activityOffers ${ids(9, 2)}`,
        `activityBrands ${brandIds(79)}`,
        'audit append',
      ]);
      expect(append).toHaveBeenCalledTimes(1);
    });

    it('a desktop list alone clears the mobile list, and the legacy list stands in for a device list that is missing', async () => {
      const stub = stubPort();
      seeded(stub);
      const { service } = await serviceOn(stub);

      await service.saveTopBrands(
        { brandsDesktop: [{ offerId: hexOf(1) }] },
        undefined,
        HQ_ACCESS,
      );
      await service.saveTopBrands(
        {
          brandsMobile: [{ offerId: hexOf(3) }],
          brands: [{ offerId: hexOf(2) }],
        },
        undefined,
        HQ_ACCESS,
      );

      expect(
        stub.writes.map(({ desktop, mobile }) => ({ desktop, mobile })),
      ).toEqual([
        {
          desktop: [{ offerId: hexOf(1), brandId: brandHex(71), cashback: '' }],
          mobile: [],
        },
        {
          desktop: [{ offerId: hexOf(2), cashback: '' }],
          mobile: [{ offerId: hexOf(3), brandId: brandHex(73), cashback: '' }],
        },
      ]);
    });

    it('sent cashback and sent brand ids are ignored: the write holds an empty cashback and the offer-derived brand id only', async () => {
      const stub = stubPort();
      seeded(stub);
      const { service } = await serviceOn(stub);

      await service.saveTopBrands(BODY, undefined, HQ_ACCESS, ACTOR);

      expect(stub.writes[0].desktop).toEqual(DESKTOP);
      expect(JSON.stringify(stub.writes[0])).not.toContain('99%');
      expect(JSON.stringify(stub.writes[0])).not.toContain('attacker');
    });

    it('a caller outside the market it names is refused AFTER the offer check and the brand links, and before any write', async () => {
      const stub = stubPort();
      seeded(stub);
      const { service, append } = await serviceOn(stub);

      await expect(
        service.saveTopBrands(BODY, 'VN', THAILAND, ACTOR),
      ).rejects.toThrow(new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE));
      expect(stub.log).toEqual([
        `curatableOffers ${ids(1, 2, 3)}`,
        `offerBrandLinks ${ids(1, 2, 3)}`,
      ]);
      expect(append).not.toHaveBeenCalled();
    });

    it('the one legacy list: a caller outside the market it names is refused AFTER the offer check and the brand links, and before any write', async () => {
      const stub = stubPort();
      seeded(stub);
      const { service, append } = await serviceOn(stub);

      await expect(
        service.saveTopBrands(
          { brands: [{ offerId: hexOf(1) }, { offerId: hexOf(2) }] },
          'VN',
          THAILAND,
          ACTOR,
        ),
      ).rejects.toThrow(new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE));
      expect(stub.log).toEqual([
        `curatableOffers ${ids(1, 2)}`,
        `offerBrandLinks ${ids(1, 2)}`,
      ]);
      expect(append).not.toHaveBeenCalled();
    });

    it('more offers than the limit are refused before any call', async () => {
      const stub = stubPort();
      const { service } = await serviceOn(stub);
      const many = Array.from({ length: 31 }, (_, index) => ({
        offerId: hexOf(index + 1),
      }));

      await expect(
        service.saveTopBrands(
          { brandsDesktop: many },
          undefined,
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow(
        new BadRequestException('Top brands is limited to 30 offers.'),
      );
      await expect(
        service.saveTopBrands({ brands: many }, undefined, HQ_ACCESS, ACTOR),
      ).rejects.toThrow(
        new BadRequestException('Top brands is limited to 30 offers.'),
      );
      expect(stub.log).toEqual([]);
    });

    it('an offer the check refuses stops the save before the brand links and the write', async () => {
      const stub = stubPort();
      seeded(stub);
      stub.answers.curatable = [
        { _id: hexOf(1), status: 'approved' },
        { _id: hexOf(2), disabled: true },
      ];
      const { service } = await serviceOn(stub);

      await expect(
        service.saveTopBrands(BODY, undefined, HQ_ACCESS, ACTOR),
      ).rejects.toThrow(
        new BadRequestException(
          `Disabled or missing offers cannot be top brands: ${hexOf(2)}, ${hexOf(3)}`,
        ),
      );
      expect(stub.log).toEqual([`curatableOffers ${ids(1, 2, 3)}`]);
    });

    it.each([
      ['the offer check', 'curatableOffers', 1, 1],
      ['the brand link read', 'offerBrandLinks', 1, 2],
      ['the name read of the saved offers', 'activityOffers', 1, 3],
      ['the name read of the saved brands', 'activityBrands', 1, 4],
      ['the config write', 'writeTopBrandLists', 1, 5],
      ['the first flag write', 'extraStore', 1, 6],
      ['the second flag write', 'extraStore', 2, 7],
      ['the name read of the previous offers', 'activityOffers', 2, 8],
      ['the name read of the previous brands', 'activityBrands', 2, 9],
    ])(
      'a failing %s rejects with its own error, and nothing after it runs',
      async (_label, method, at, calls) => {
        const stub = stubPort();
        seeded(stub);
        const down = new Error('mongo down');
        stub.fail[method] = { error: down, at };
        const { service, append } = await serviceOn(stub);

        await expect(
          service.saveTopBrands(BODY, undefined, HQ_ACCESS, ACTOR),
        ).rejects.toBe(down);
        expect(stub.log).toHaveLength(calls);
        expect(append).not.toHaveBeenCalled();
      },
    );

    it('a failing audit append rejects after the write, the flags and every name read', async () => {
      const stub = stubPort();
      seeded(stub);
      const { service, append } = await serviceOn(stub);
      const down = new Error('audit down');
      append.mockRejectedValueOnce(down);

      await expect(
        service.saveTopBrands(BODY, undefined, HQ_ACCESS, ACTOR),
      ).rejects.toBe(down);
      expect(stub.log).toHaveLength(9);
      expect(stub.writes).toHaveLength(1);
    });

    it("the replaced lists come from the write's own answer: the save never reads the config, and an insert (no previous config) names only the saved offers", async () => {
      const stub = stubPort();
      seeded(stub);
      stub.answers.previous = null;
      const { service } = await serviceOn(stub);

      await service.saveTopBrands(BODY, undefined, HQ_ACCESS, ACTOR);

      expect(stub.log.some((line) => line.startsWith('topBrandConfig'))).toBe(
        false,
      );
      expect(stub.log.slice(7)).toEqual([
        `activityOffers ${ids(1, 2, 3)}`,
        `activityBrands ${brandIds(71, 73)}`,
        'audit append',
      ]);
    });

    it('a previous entry that is not a 24-hex id is named nothing and never read, and an upper-case 24-hex id is read as it is', async () => {
      const stub = stubPort();
      seeded(stub);
      stub.answers.previous = {
        _id: hexOf(90),
        brandsDesktop: [
          { offerId: 'legacy-offer', cashback: '' },
          { offerId: hexOf(9).toUpperCase(), cashback: '' },
        ],
        brandsMobile: [],
      };
      const { service } = await serviceOn(stub);

      await service.saveTopBrands(BODY, undefined, HQ_ACCESS, ACTOR);

      expect(stub.log[7]).toBe(
        `activityOffers ${JSON.stringify([hexOf(1), hexOf(2), hexOf(3), hexOf(9).toUpperCase()])}`,
      );
      expect(stub.log[7]).not.toContain('legacy-offer');
    });
  });

  describe('attachCanonicalTopBrandIds (the brand identity a save stores)', () => {
    type Lists = Array<
      ReadonlyArray<{ offerId: string; brandId?: string; cashback: string }>
    >;
    const attach = (service: TopBrandsService, ...lists: Lists) =>
      (
        service as unknown as {
          attachCanonicalTopBrandIds(
            ...lists: Lists
          ): Promise<
            Array<{ offerId: string; brandId?: string; cashback: string }[]>
          >;
        }
      ).attachCanonicalTopBrandIds(...lists);

    it('derives each brand id from the offer the port answers, empties the cashback, and keeps neither a brand id nor a cashback the entry carried, reading each offer once for all the lists', async () => {
      const stub = stubPort();
      stub.answers.links = [
        { _id: hexOf(1), brand_id: brandHex(71) },
        { _id: hexOf(2) },
      ];
      const { service } = await serviceOn(stub);

      const persisted = await attach(
        service,
        [
          { offerId: hexOf(1), brandId: 'attacker', cashback: '99%' },
          { offerId: hexOf(2), cashback: '7%' },
          { offerId: hexOf(3), brandId: 'attacker', cashback: '5%' },
        ],
        [{ offerId: hexOf(1), cashback: '1%' }],
      );

      expect(stub.log).toEqual([`offerBrandLinks ${ids(1, 2, 3)}`]);
      expect(persisted).toEqual([
        [
          { offerId: hexOf(1), brandId: brandHex(71), cashback: '' },
          { offerId: hexOf(2), cashback: '' },
          { offerId: hexOf(3), cashback: '' },
        ],
        [{ offerId: hexOf(1), brandId: brandHex(71), cashback: '' }],
      ]);
    });

    it('reads no offer for no entry, and hands back a copy of each list', async () => {
      const stub = stubPort();
      const { service } = await serviceOn(stub);
      const list = [] as Lists[number];

      const persisted = await attach(service, list, list);

      expect(stub.log).toEqual([]);
      expect(persisted).toEqual([[], []]);
      expect(persisted[0]).not.toBe(list);
    });

    it('a failing read rejects with its own error', async () => {
      const stub = stubPort();
      const down = new Error('mongo down');
      stub.fail.offerBrandLinks = { error: down, at: 1 };
      const { service } = await serviceOn(stub);

      await expect(
        attach(service, [{ offerId: hexOf(1), cashback: '' }]),
      ).rejects.toBe(down);
    });
  });
});
