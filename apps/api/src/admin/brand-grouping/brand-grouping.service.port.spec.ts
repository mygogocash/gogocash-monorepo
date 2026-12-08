import {
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { ClientSession } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import {
  BrandGroupingPort,
  type BrandCopy,
  type GroupingRow,
} from './brand-grouping.port';
import { BrandGroupingService } from './brand-grouping.service';

/**
 * #6402 Part 37: `BrandGroupingService` on a stub `BrandGroupingPort`. The
 * service specs that run it over model stand-ins pin what reaches MongoDB;
 * this one pins what crosses the port: ids as text and no BSON value, the
 * token of the run on every call inside the unit and none on a read outside
 * it, `null` in the legacy world, the put-backs newest first with their log
 * words, the answers the port gives and what the service makes of them, and a
 * duplicate key read as `DuplicateKeyError` and never as a store code.
 */
const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const OFFER_A = hexOf('6437a1', 1);
const OFFER_B = hexOf('6437a1', 2);
const OFFER_C = hexOf('6437a1', 3);
const BRAND_NEW = hexOf('6437b2', 1);
const BRAND_OLD = hexOf('6437b2', 2);
const BRAND_FROM = hexOf('6437b2', 3);
const GROUPING = hexOf('6437c3', 1);
const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };
const MEDIA = 'https://media.gogocash.co';
const SESSION = { transaction: { isActive: true } } as unknown as ClientSession;
const COPY: BrandCopy = { kind: 'brand-copy' };
const VN_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};

const PORT_METHODS = [
  'findGroupingByRequest',
  'findGrouping',
  'listGroupings',
  'offersByIds',
  'offersOfBrand',
  'offersOfBrands',
  'brandById',
  'brandsByIds',
  'brandBySlug',
  'routesBetween',
  'offersSplitFromDuplicate',
  'countRoutesToLink',
  'countRoutes',
  'countLinks',
  'countGroupingsMovingOut',
  'involveFieldsOf',
  'copyBrand',
  'duplicateHeldElsewhere',
  'newBrandId',
  'createBrand',
  'setBrandMedia',
  'moveLink',
  'holdDuplicates',
  'touchLiveBrand',
  'createGrouping',
  'revertLink',
  'deleteBrand',
  'reinsertBrand',
  'restoreBrandMedia',
  'markUndone',
  'discardBrand',
  'putBrandMediaBack',
  'putLinkBack',
  'discardGrouping',
  'regroupLink',
  'putBrandBack',
  'reopenGrouping',
] as const satisfies ReadonlyArray<keyof BrandGroupingPort>;
// Every method of the port is stubbed: a method added to the port fails to compile here.
const everyMethodIsStubbed: Exclude<
  keyof BrandGroupingPort,
  (typeof PORT_METHODS)[number]
> extends never
  ? true
  : never = true;
void everyMethodIsStubbed;

type StubPort = { [K in (typeof PORT_METHODS)[number]]: jest.Mock };

const OFFERS = [
  {
    _id: OFFER_A,
    offer_name: 'Shopee TH - CPS',
    offer_name_display: 'Shopee',
    source: 'involve',
    offer_id: 9001,
    countries_iso: ['TH'],
    commission_store: 1.4,
    logo_desktop: `${MEDIA}/offers/shopee-cps.png`,
    banner: `${MEDIA}/banners/shopee-cps.jpg`,
  },
  {
    _id: OFFER_B,
    offer_name: 'Shopee TH (KOL) - CPS',
    source: 'involve',
    offer_id: 9002,
    countries_iso: ['TH'],
    commission_store: 0.42,
  },
];
const DTO = {
  country: 'th',
  offer_ids: [OFFER_A, OFFER_B],
  brand_name: 'Shopee',
  request_id: 'req-12345678',
};

const SNAPSHOT = {
  brand_name: 'Shopee',
  brand_slug: 'shopee',
  logo: `${MEDIA}/offers/shopee-cps.png`,
  logo_asset: null,
  banner: null,
  banner_asset: null,
};
const APPLIED: GroupingRow = {
  _id: GROUPING,
  request_id: DTO.request_id,
  payload_hash: 'a-digest',
  country: 'TH',
  brand_id: BRAND_NEW,
  brand_created: true,
  links: [
    { offer_id: OFFER_A, before_brand_id: null },
    { offer_id: OFFER_B, before_brand_id: null },
  ],
  brand_before: null,
  brand_after: SNAPSHOT,
  status: 'applied',
  applied_by: ACTOR,
  applied_at: new Date('2026-11-10T05:00:00.000Z'),
};
const UNDONE: GroupingRow = { ...APPLIED, status: 'undone' };

/** Every BSON value among a call's arguments (an ObjectId, a decimal, ...), by path. */
function bsonPaths(value: unknown, path = 'arg'): string[] {
  if (value === null || typeof value !== 'object') return [];
  if (value instanceof Date) return [];
  if (typeof (value as { _bsontype?: unknown })._bsontype === 'string') {
    return [path];
  }
  return Object.entries(value).flatMap(([key, inner]) =>
    bsonPaths(inner, `${path}.${key}`),
  );
}

function build() {
  const port = Object.fromEntries(
    PORT_METHODS.map((name) => [name, jest.fn()]),
  ) as StubPort;
  const defaults: Partial<Record<(typeof PORT_METHODS)[number], unknown>> = {
    findGroupingByRequest: null,
    findGrouping: null,
    listGroupings: [],
    offersOfBrand: [],
    offersOfBrands: [],
    brandById: null,
    brandsByIds: [],
    brandBySlug: null,
    routesBetween: [],
    offersSplitFromDuplicate: new Set<string>(),
    countRoutesToLink: 0,
    countRoutes: 0,
    countLinks: 0,
    countGroupingsMovingOut: 0,
    involveFieldsOf: [],
    copyBrand: COPY,
    duplicateHeldElsewhere: null,
    createBrand: undefined,
    setBrandMedia: true,
    moveLink: true,
    holdDuplicates: true,
    touchLiveBrand: true,
    createGrouping: GROUPING,
    revertLink: true,
    deleteBrand: undefined,
    reinsertBrand: undefined,
    restoreBrandMedia: true,
    markUndone: { ...UNDONE, undone_by: ACTOR },
    discardBrand: undefined,
    putBrandMediaBack: true,
    putLinkBack: true,
    discardGrouping: undefined,
    regroupLink: true,
    putBrandBack: undefined,
    reopenGrouping: true,
  };
  for (const [name, value] of Object.entries(defaults)) {
    port[name as keyof StubPort].mockResolvedValue(value);
  }
  port.newBrandId.mockReturnValue(BRAND_NEW);
  port.offersByIds.mockImplementation(async (ids: string[], fields: string) =>
    fields === 'planner'
      ? OFFERS.filter((offer) => ids.includes(offer._id))
      : OFFERS.filter((offer) => ids.includes(offer._id)).map((offer) => ({
          _id: offer._id,
          countries_iso: offer.countries_iso,
        })),
  );

  let token: TransactionToken;
  const categoryIntegrity = {
    withNormalWrite: jest.fn(({ enforced }) => enforced()),
    withIntegrityMutationWithTx: jest.fn(
      (work: (tx: TransactionToken) => Promise<unknown>) => {
        token = mongoTokenFor(SESSION);
        return work(token);
      },
    ),
  };
  const mediaRegistry = {
    touchAttachInSession: jest.fn().mockResolvedValue({ tracked: false }),
  };
  const activity = {
    appendRequiredInTx: jest.fn().mockResolvedValue(undefined),
  };
  const service = new BrandGroupingService(
    port as unknown as BrandGroupingPort,
    categoryIntegrity as never,
    mediaRegistry as never,
    activity as never,
  );
  const legacy = () =>
    categoryIntegrity.withNormalWrite.mockImplementation(({ legacy: run }) =>
      run(),
    );
  return {
    port,
    service,
    categoryIntegrity,
    mediaRegistry,
    activity,
    legacy,
    token: () => token,
  };
}

describe('BrandGroupingService on BrandGroupingPort (#6402 Part 37)', () => {
  let world: ReturnType<typeof build>;
  beforeEach(() => {
    world = build();
  });

  describe('what crosses the port', () => {
    it('gives the port ids as text and no BSON value, on every call of Preview, Apply and Undo', async () => {
      const { port, service } = world;
      await service.preview(DTO, HQ_ACCESS);
      await service.apply(DTO, HQ_ACCESS, ACTOR);
      port.findGrouping.mockResolvedValue(APPLIED);
      await service.undo(GROUPING, HQ_ACCESS, ACTOR);
      await service.undo(GROUPING, VN_ONLY, ACTOR).catch(() => undefined);

      const calls = Object.values(port).flatMap((mock) => mock.mock.calls);
      expect(calls.length).toBeGreaterThan(20);
      expect(bsonPaths(calls)).toEqual([]);
      expect(port.createBrand.mock.calls[0][0]._id).toBe(BRAND_NEW);
      expect(port.createGrouping.mock.calls[0][0]).toMatchObject({
        brand_id: BRAND_NEW,
        links: [
          { offer_id: OFFER_A, before_brand_id: null },
          { offer_id: OFFER_B, before_brand_id: null },
        ],
      });
    });

    it('mints the new brand id once, through the port, and uses it for the brand, the links and the record', async () => {
      const { port, service } = world;
      await service.apply(DTO, HQ_ACCESS, ACTOR);

      expect(port.newBrandId).toHaveBeenCalledTimes(1);
      expect(port.createBrand.mock.calls[0][0]._id).toBe(BRAND_NEW);
      expect(port.moveLink.mock.calls.map((call) => call[2])).toEqual([
        BRAND_NEW,
        BRAND_NEW,
      ]);
      expect(port.createGrouping.mock.calls[0][0].brand_id).toBe(BRAND_NEW);
    });

    it("hands the duplicate checks only each row's id, source and campaign id", async () => {
      const { port, service } = world;
      await service.preview(DTO, HQ_ACCESS);

      expect(port.offersSplitFromDuplicate).toHaveBeenCalledWith(
        [
          { _id: OFFER_A, source: 'involve', offer_id: 9001 },
          { _id: OFFER_B, source: 'involve', offer_id: 9002 },
        ],
        null,
      );
    });
  });

  describe('the transaction token', () => {
    it("is on every call inside Apply's unit, and on no read outside it", async () => {
      const { port, service, activity, mediaRegistry, token } = world;
      await service.apply(DTO, HQ_ACCESS, ACTOR);

      const tx = token();
      expect(tx).toBeDefined();
      const inside: Array<[string, number]> = [
        ['createBrand', 1],
        ['moveLink', 3],
        ['holdDuplicates', 2],
        ['createGrouping', 1],
      ];
      for (const [name, at] of inside) {
        for (const call of port[name as keyof StubPort].mock.calls) {
          expect(call[at]).toBe(tx);
        }
      }
      // The reads that plan the write run before the unit and carry no token.
      expect(port.offersByIds.mock.calls[0]).toHaveLength(2);
      expect(port.findGroupingByRequest.mock.calls[0]).toHaveLength(1);
      expect(activity.appendRequiredInTx).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'brand.grouping.applied' }),
        tx,
      );
      expect(mediaRegistry.touchAttachInSession).toHaveBeenCalledWith(
        `${MEDIA}/offers/shopee-cps.png`,
        SESSION,
      );
    });

    it('is null in the legacy world, where no session reaches the activity row or the registry', async () => {
      const { port, service, activity, mediaRegistry, legacy } = world;
      legacy();
      await service.apply(DTO, HQ_ACCESS, ACTOR);

      expect(port.createBrand.mock.calls[0][1]).toBeNull();
      for (const call of port.moveLink.mock.calls) expect(call[3]).toBeNull();
      expect(port.holdDuplicates.mock.calls[0][2]).toBeNull();
      expect(port.createGrouping.mock.calls[0][1]).toBeNull();
      expect(activity.appendRequiredInTx).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'brand.grouping.applied' }),
        null,
      );
      expect(mediaRegistry.touchAttachInSession).not.toHaveBeenCalled();
    });

    it("is on every call inside Undo's unit, and the same token every time", async () => {
      const { port, service, token } = world;
      port.findGrouping.mockResolvedValue({
        ...APPLIED,
        links: [{ offer_id: OFFER_A, before_brand_id: BRAND_FROM }],
      });
      port.involveFieldsOf.mockResolvedValue([
        { _id: OFFER_A, source: 'involve', offer_id: 9001 },
      ]);
      await service.undo(GROUPING, HQ_ACCESS, ACTOR);

      const tx = token();
      expect(port.revertLink.mock.calls[0][3]).toBe(tx);
      expect(port.touchLiveBrand.mock.calls[0][1]).toBe(tx);
      expect(port.involveFieldsOf.mock.calls[0][1]).toBe(tx);
      expect(port.holdDuplicates.mock.calls[0][2]).toBe(tx);
      expect(port.countLinks.mock.calls[0][1]).toBe(tx);
      expect(port.countRoutes.mock.calls[0][1]).toBe(tx);
      expect(port.countGroupingsMovingOut.mock.calls[0][1]).toBe(tx);
      expect(port.copyBrand.mock.calls[0][1]).toBe(tx);
      expect(port.deleteBrand.mock.calls[0][1]).toBe(tx);
      expect(port.markUndone.mock.calls[0][4]).toBe(tx);
    });
  });

  describe('Apply on the answers of the port', () => {
    it.each([
      [
        'setBrandMedia',
        'was changed while you were grouping',
        async (w: ReturnType<typeof build>) => {
          w.port.brandById.mockResolvedValue({
            _id: BRAND_OLD,
            brand_name: 'Shopee',
            brand_slug: 'shopee',
            default_country: 'TH',
          });
          w.port.setBrandMedia.mockResolvedValue(false);
          return w.service.apply(
            { ...DTO, brand_name: undefined, brand_id: BRAND_OLD },
            HQ_ACCESS,
            ACTOR,
          );
        },
      ],
      [
        'moveLink',
        'Shopee TH - CPS changed while you were grouping. Preview again.',
        async (w: ReturnType<typeof build>) => {
          w.port.moveLink.mockResolvedValue(false);
          return w.service.apply(DTO, HQ_ACCESS, ACTOR);
        },
      ],
      [
        'holdDuplicates',
        'Another row of the same Involve campaign was put in another brand while you were grouping. Preview again.',
        async (w: ReturnType<typeof build>) => {
          w.port.holdDuplicates.mockResolvedValue(false);
          return w.service.apply(DTO, HQ_ACCESS, ACTOR);
        },
      ],
    ])(
      'a false from %s is refused in words, and nothing is recorded',
      async (_name, words, act) => {
        await expect(act(world)).rejects.toMatchObject({
          message: expect.stringContaining(words) as unknown as string,
        });
        expect(world.port.createGrouping).not.toHaveBeenCalled();
        expect(world.activity.appendRequiredInTx).not.toHaveBeenCalled();
      },
    );

    it('refuses a link a brand route now points at, naming its brand', async () => {
      const { port, service } = world;
      port.offersByIds.mockResolvedValue(
        OFFERS.map((offer) => ({ ...offer, brand_id: BRAND_FROM })),
      );
      port.brandsByIds.mockResolvedValue([
        {
          _id: BRAND_FROM,
          brand_name: 'Old Shopee',
          brand_slug: 'old_shopee',
          default_country: 'TH',
        },
      ]);
      port.offersOfBrands.mockResolvedValue(
        OFFERS.map((offer) => ({ ...offer, brand_id: BRAND_FROM })),
      );
      const preview = await service.preview(DTO, HQ_ACCESS);
      port.countRoutesToLink.mockResolvedValue(1);

      await expect(
        service.apply(
          { ...DTO, plan_hash: preview.plan_hash },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow(
        'Shopee TH - CPS is now a brand route of Old Shopee. Preview again.',
      );
      expect(port.countRoutesToLink).toHaveBeenCalledWith(
        BRAND_FROM,
        OFFER_A,
        world.token(),
      );
      expect(port.moveLink).not.toHaveBeenCalled();
    });

    it('replays a record of the same request and payload without opening the unit', async () => {
      const { port, service, categoryIntegrity } = world;
      const first = await service.apply(DTO, HQ_ACCESS, ACTOR);
      const stored = {
        ...APPLIED,
        payload_hash: port.createGrouping.mock.calls[0][0].payload_hash,
      };
      categoryIntegrity.withNormalWrite.mockClear();
      port.findGroupingByRequest.mockResolvedValue(stored);

      const again = await service.apply(DTO, HQ_ACCESS, ACTOR);

      expect(again.replayed).toBe(true);
      expect(again.grouping._id).toBe(first.grouping._id);
      expect(categoryIntegrity.withNormalWrite).not.toHaveBeenCalled();
    });

    it('refuses a request id reused for a different grouping', async () => {
      const { port, service } = world;
      port.findGroupingByRequest.mockResolvedValue(APPLIED);
      await expect(service.apply(DTO, HQ_ACCESS, ACTOR)).rejects.toThrow(
        'This request id was already used for a different grouping.',
      );
    });
  });

  describe('a duplicate key', () => {
    const duplicate = () =>
      new DuplicateKeyError(undefined, {
        cause: Object.assign(new Error('E11000'), { code: 11000 }),
      });

    it.each([
      ['in a transaction', false],
      ['before integrity v2', true],
    ])(
      'on the brand, %s, is a 409 in words when no record of the request exists',
      async (_name, legacyWorld) => {
        const { port, service, legacy } = world;
        if (legacyWorld) legacy();
        port.createBrand.mockRejectedValue(duplicate());

        await expect(service.apply(DTO, HQ_ACCESS, ACTOR)).rejects.toThrow(
          'A brand called "Shopee" was just created. Preview again.',
        );
        // The winner is looked for first, once before the unit and once after it failed.
        expect(port.findGroupingByRequest).toHaveBeenCalledTimes(2);
      },
    );

    it.each([
      ['createBrand', (w: ReturnType<typeof build>) => w.port.createBrand],
      [
        'createGrouping',
        (w: ReturnType<typeof build>) => w.port.createGrouping,
      ],
    ])(
      'on %s, with a record of the request stored by the winner, answers that record',
      async (_name, which) => {
        // The digest Apply stores for this very request, from a world that finished it.
        const probe = build();
        await probe.service.apply(DTO, HQ_ACCESS, ACTOR);
        const digest = probe.port.createGrouping.mock.calls[0][0].payload_hash;

        const { port, service } = world;
        which(world).mockRejectedValue(duplicate());
        // No record before the unit, the winner's after it failed.
        port.findGroupingByRequest
          .mockResolvedValueOnce(null)
          .mockResolvedValue({ ...APPLIED, payload_hash: digest });

        const result = await service.apply(DTO, HQ_ACCESS, ACTOR);

        expect(result.replayed).toBe(true);
        expect(result.grouping._id).toBe(GROUPING);
      },
    );

    it('is never read from a store code: an error that only carries 11000 leaves as it is', async () => {
      const { port, service } = world;
      const raw = Object.assign(new Error('E11000 duplicate key'), {
        code: 11000,
      });
      port.createBrand.mockRejectedValue(raw);

      await expect(service.apply(DTO, HQ_ACCESS, ACTOR)).rejects.toBe(raw);
    });

    it('lets any other failure leave as it is', async () => {
      const { port, service } = world;
      const down = new Error('mongo down');
      port.createGrouping.mockRejectedValue(down);

      await expect(service.apply(DTO, HQ_ACCESS, ACTOR)).rejects.toBe(down);
    });
  });

  describe('the put-backs of the legacy world', () => {
    let warn: jest.SpyInstance;
    beforeEach(() => {
      warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
    });
    afterEach(() => {
      warn.mockRestore();
    });

    it('run newest first, each with the ids it put in, after the failing step', async () => {
      const { port, service, legacy } = world;
      legacy();
      port.moveLink.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

      await expect(service.apply(DTO, HQ_ACCESS, ACTOR)).rejects.toThrow(
        'Shopee TH (KOL) - CPS changed while you were grouping.',
      );

      expect(port.putLinkBack).toHaveBeenCalledWith(OFFER_A, BRAND_NEW, null);
      expect(port.discardBrand).toHaveBeenCalledWith(BRAND_NEW);
      expect(port.putLinkBack.mock.invocationCallOrder[0]).toBeLessThan(
        port.discardBrand.mock.invocationCallOrder[0],
      );
      expect(port.putLinkBack).toHaveBeenCalledTimes(1);
      expect(port.createGrouping).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it('run newest first after the activity row failed: the record, then each link, then the brand', async () => {
      const { port, service, activity, legacy } = world;
      legacy();
      activity.appendRequiredInTx.mockRejectedValue(new Error('audit down'));

      await expect(service.apply(DTO, HQ_ACCESS, ACTOR)).rejects.toThrow(
        'audit down',
      );

      expect(port.discardGrouping).toHaveBeenCalledWith(GROUPING);
      expect(port.putLinkBack.mock.calls.map((call) => call[0])).toEqual([
        OFFER_B,
        OFFER_A,
      ]);
      const order = [
        port.discardGrouping.mock.invocationCallOrder[0],
        ...port.putLinkBack.mock.invocationCallOrder,
        port.discardBrand.mock.invocationCallOrder[0],
      ];
      expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    it("put an existing brand's media back, after the links that followed it, when a later link fails", async () => {
      const { port, service, legacy } = world;
      legacy();
      port.brandById.mockResolvedValue({
        _id: BRAND_OLD,
        brand_name: 'Shopee',
        brand_slug: 'shopee',
        default_country: 'TH',
      });
      port.moveLink.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

      await expect(
        service.apply(
          { ...DTO, brand_name: undefined, brand_id: BRAND_OLD },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow('changed while you were grouping');

      expect(port.putBrandMediaBack).toHaveBeenCalledWith(
        BRAND_OLD,
        expect.arrayContaining(['logo']),
        expect.objectContaining({ brand_name: 'Shopee', logo: null }),
      );
      expect(port.putLinkBack.mock.invocationCallOrder[0]).toBeLessThan(
        port.putBrandMediaBack.mock.invocationCallOrder[0],
      );
    });

    it('put the media Undo restored back to the grouped ones, then the link, when Undo fails after them', async () => {
      const { port, service, legacy } = world;
      legacy();
      const grouped = { ...SNAPSHOT, logo: `${MEDIA}/new.png` };
      const earlier = { ...SNAPSHOT, logo: `${MEDIA}/old.png` };
      port.findGrouping.mockResolvedValue({
        ...APPLIED,
        brand_id: BRAND_OLD,
        brand_created: false,
        links: [{ offer_id: OFFER_A, before_brand_id: null }],
        brand_before: earlier,
        brand_after: grouped,
      });
      port.markUndone.mockResolvedValue(null);

      await expect(
        service.undo(GROUPING, HQ_ACCESS, ACTOR),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(port.restoreBrandMedia).toHaveBeenCalledWith(
        BRAND_OLD,
        ['logo'],
        grouped,
        earlier,
        null,
      );
      expect(port.putBrandMediaBack).toHaveBeenCalledWith(
        BRAND_OLD,
        ['logo'],
        grouped,
      );
      expect(port.putBrandMediaBack.mock.invocationCallOrder[0]).toBeLessThan(
        port.regroupLink.mock.invocationCallOrder[0],
      );
    });

    it('reopen the grouping record first, then put the brand and each link back, when the activity row of Undo fails', async () => {
      const { port, service, activity, legacy } = world;
      legacy();
      port.findGrouping.mockResolvedValue(APPLIED);
      activity.appendRequiredInTx.mockRejectedValue(new Error('audit down'));

      await expect(service.undo(GROUPING, HQ_ACCESS, ACTOR)).rejects.toThrow(
        'audit down',
      );

      expect(port.reopenGrouping).toHaveBeenCalledWith(GROUPING);
      expect(port.putBrandBack).toHaveBeenCalledWith(COPY);
      expect(port.regroupLink.mock.calls.map((call) => call[0])).toEqual([
        OFFER_B,
        OFFER_A,
      ]);
      const order = [
        port.reopenGrouping.mock.invocationCallOrder[0],
        port.putBrandBack.mock.invocationCallOrder[0],
        ...port.regroupLink.mock.invocationCallOrder,
      ];
      expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    it('log a put-back that matched nothing, naming the step and nothing stored', async () => {
      const { port, service, legacy } = world;
      legacy();
      port.moveLink.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      port.putLinkBack.mockResolvedValue(false);

      await expect(service.apply(DTO, HQ_ACCESS, ACTOR)).rejects.toThrow();

      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toBe(
        `A put-back after a failed brand write matched nothing at grouping of link ${OFFER_A} into brand ${BRAND_NEW} (another writer changed it meanwhile); the write it undoes is left in place.`,
      );
    });

    it('log a put-back that failed by its error name only, and still run the rest', async () => {
      const { port, service, legacy } = world;
      legacy();
      port.moveLink.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      port.putLinkBack.mockRejectedValue(
        Object.assign(new Error('secret stored value'), {
          name: 'MongoNetworkError',
        }),
      );

      await expect(service.apply(DTO, HQ_ACCESS, ACTOR)).rejects.toThrow(
        'changed while you were grouping',
      );

      expect(port.discardBrand).toHaveBeenCalledWith(BRAND_NEW);
      expect(warn).toHaveBeenCalledTimes(1);
      const logged = String(warn.mock.calls[0][0]);
      expect(logged).toContain('(MongoNetworkError)');
      expect(logged).not.toContain('secret stored value');
    });

    it('put a removed brand and the grouping record back when Undo fails after them', async () => {
      const { port, service, legacy } = world;
      legacy();
      port.findGrouping.mockResolvedValue(APPLIED);
      port.markUndone.mockResolvedValue(null);

      await expect(
        service.undo(GROUPING, HQ_ACCESS, ACTOR),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(port.putBrandBack).toHaveBeenCalledWith(COPY);
      expect(port.regroupLink).toHaveBeenCalledTimes(2);
      expect(port.reopenGrouping).not.toHaveBeenCalled();
    });
  });

  describe('Undo', () => {
    it('refuses an id that is not an ObjectId before it reads anything', async () => {
      await expect(
        world.service.undo('nope', HQ_ACCESS, ACTOR),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(world.port.findGrouping).not.toHaveBeenCalled();
    });

    it('answers 404 for a grouping that is not there', async () => {
      await expect(
        world.service.undo(GROUPING, HQ_ACCESS, ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('answers a grouping that is already undone without opening the unit', async () => {
      const { port, service, categoryIntegrity } = world;
      port.findGrouping.mockResolvedValue(UNDONE);

      const result = await service.undo(GROUPING, HQ_ACCESS, ACTOR);

      expect(result.grouping.status).toBe('undone');
      expect(categoryIntegrity.withNormalWrite).not.toHaveBeenCalled();
    });

    it('answers the finished record when a racing Undo already marked it, and refuses when it is still applied', async () => {
      const { port, service } = world;
      port.findGrouping
        .mockResolvedValueOnce(APPLIED)
        .mockResolvedValueOnce(UNDONE);
      port.markUndone.mockResolvedValue(null);
      const finished = await service.undo(GROUPING, HQ_ACCESS, ACTOR);
      expect(finished.grouping.status).toBe('undone');

      port.findGrouping.mockReset();
      port.findGrouping.mockResolvedValue(APPLIED);
      await expect(
        service.undo(GROUPING, HQ_ACCESS, ACTOR),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('keeps the brand, and says why, when a link arrived while it was being removed', async () => {
      const { port, service } = world;
      port.findGrouping.mockResolvedValue(APPLIED);
      port.countLinks.mockResolvedValueOnce(0).mockResolvedValueOnce(1);

      await service.undo(GROUPING, HQ_ACCESS, ACTOR);

      expect(port.deleteBrand).toHaveBeenCalledWith(BRAND_NEW, world.token());
      expect(port.reinsertBrand).toHaveBeenCalledWith(COPY, world.token());
      expect(port.markUndone.mock.calls[0][3]).toMatchObject({
        brand_removed: false,
        notes: [
          'A link was added to the brand while it was being undone, so the brand was kept.',
        ],
      });
    });

    it("leaves an existing brand's media as it is, and says why, when it changed after grouping", async () => {
      const { port, service } = world;
      const grouped = { ...SNAPSHOT, logo: `${MEDIA}/new.png` };
      const earlier = { ...SNAPSHOT, logo: `${MEDIA}/old.png` };
      port.findGrouping.mockResolvedValue({
        ...APPLIED,
        brand_id: BRAND_OLD,
        brand_created: false,
        links: [{ offer_id: OFFER_A, before_brand_id: null }],
        brand_before: earlier,
        brand_after: grouped,
      });
      port.restoreBrandMedia.mockResolvedValue(false);

      await service.undo(GROUPING, HQ_ACCESS, ACTOR);

      expect(port.markUndone.mock.calls[0][3]).toMatchObject({
        media_restored: false,
        notes: [
          'The brand logo or cover was changed after grouping, so it was left as it is.',
        ],
      });
    });

    it('keeps the brand, and says why, when it has routes now', async () => {
      const { port, service } = world;
      port.findGrouping.mockResolvedValue(APPLIED);
      port.countRoutes.mockResolvedValue(1);

      await service.undo(GROUPING, HQ_ACCESS, ACTOR);

      expect(port.copyBrand).not.toHaveBeenCalled();
      expect(port.deleteBrand).not.toHaveBeenCalled();
      expect(port.markUndone.mock.calls[0][3]).toMatchObject({
        brand_removed: false,
        notes: ['The brand has routes now, so it was kept.'],
      });
    });

    it('refuses to split an Involve campaign, naming ids only and the way out', async () => {
      const { port, service } = world;
      port.findGrouping.mockResolvedValue({
        ...APPLIED,
        links: [{ offer_id: OFFER_A, before_brand_id: BRAND_FROM }],
      });
      port.involveFieldsOf.mockResolvedValue([
        { _id: OFFER_A, source: 'involve', offer_id: 9001 },
      ]);
      port.holdDuplicates.mockResolvedValue(false);
      port.duplicateHeldElsewhere.mockResolvedValue({
        row: OFFER_A,
        duplicate: OFFER_C,
        brand: BRAND_OLD,
      });

      const refused = await service
        .undo(GROUPING, HQ_ACCESS, ACTOR)
        .catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(ConflictException);
      expect((refused as ConflictException).getResponse()).toEqual({
        code: 'GROUPING_UNDO_SPLITS_CAMPAIGN',
        message:
          `Undoing this grouping would put link ${OFFER_A} back into brand ${BRAND_FROM}, while link ${OFFER_C} of the same Involve campaign is in brand ${BRAND_OLD}. ` +
          `Undo the later grouping that moved that link, or group both links into brand ${BRAND_FROM} together.`,
      });
      expect(port.markUndone).not.toHaveBeenCalled();
    });

    it("holds each source brand's own rows for that brand, and no other brand's", async () => {
      const { port, service } = world;
      port.findGrouping.mockResolvedValue({
        ...APPLIED,
        links: [
          { offer_id: OFFER_A, before_brand_id: BRAND_FROM },
          { offer_id: OFFER_B, before_brand_id: BRAND_OLD },
        ],
      });
      const rowA = { _id: OFFER_A, source: 'involve', offer_id: 9001 };
      const rowB = { _id: OFFER_B, source: 'involve', offer_id: 9002 };
      port.involveFieldsOf.mockResolvedValue([rowA, rowB]);

      await service.undo(GROUPING, HQ_ACCESS, ACTOR);

      // One hold per source brand, each with the rows going back into it alone.
      expect(
        port.holdDuplicates.mock.calls.map(([rows, brand, tx]) => [
          rows,
          brand,
          tx,
        ]),
      ).toEqual([
        [[rowA], BRAND_FROM, world.token()],
        [[rowB], BRAND_OLD, world.token()],
      ]);
    });
  });

  describe('a country that is not an ISO-2 code', () => {
    it.each([['zz9'], ['Global']])(
      'is refused in words by Preview, Apply and List (%s), before anything is read',
      async (country) => {
        const { port, service } = world;
        const refusal = new BadRequestException('Pick a country, e.g. TH.');

        await expect(
          service.preview({ ...DTO, country }, HQ_ACCESS),
        ).rejects.toThrow(refusal);
        await expect(
          service.apply({ ...DTO, country }, HQ_ACCESS, ACTOR),
        ).rejects.toThrow(refusal);
        await expect(service.list({ country }, HQ_ACCESS)).rejects.toThrow(
          refusal,
        );
        for (const mock of Object.values(port)) {
          expect(mock).not.toHaveBeenCalled();
        }
      },
    );
  });

  describe('Preview', () => {
    it.each([
      [
        'an offer id',
        { ...DTO, request_id: undefined, offer_ids: [OFFER_A, 'nope'] },
      ],
      [
        'the brand id',
        {
          country: 'th',
          offer_ids: [OFFER_A],
          brand_id: 'nope',
        },
      ],
    ])(
      'refuses %s that is not an ObjectId, in words, before it reads anything',
      async (_name, dto) => {
        await expect(
          world.service.preview(dto as never, HQ_ACCESS),
        ).rejects.toThrow(new BadRequestException('Invalid id: nope'));
        expect(world.port.offersByIds).not.toHaveBeenCalled();
        expect(world.port.brandById).not.toHaveBeenCalled();
      },
    );
  });

  describe('List', () => {
    it.each([
      [
        'a head-office admin with no country',
        HQ_ACCESS,
        {},
        { by: 'every-market' },
      ],
      [
        'a country given',
        HQ_ACCESS,
        { country: 'th' },
        { by: 'market', market: 'TH' },
      ],
      [
        'a country admin with no country',
        VN_ONLY,
        {},
        { by: 'markets', markets: ['VN'] },
      ],
    ])(
      'for %s asks for the right scope, 20 by default',
      async (_n, access, query, scope) => {
        await world.service.list(query, access);
        expect(world.port.listGroupings).toHaveBeenCalledWith(scope, 20);
      },
    );

    it('passes the limit it is given, and answers each record as its view', async () => {
      world.port.listGroupings.mockResolvedValue([APPLIED]);

      const result = await world.service.list({ limit: 3 }, HQ_ACCESS);

      expect(world.port.listGroupings).toHaveBeenCalledWith(
        { by: 'every-market' },
        3,
      );
      expect(result.data).toEqual([
        expect.objectContaining({
          _id: GROUPING,
          brand_id: BRAND_NEW,
          brand_name: 'Shopee',
          applied_at: '2026-11-10T05:00:00.000Z',
          undone_at: null,
        }),
      ]);
    });
  });
});
