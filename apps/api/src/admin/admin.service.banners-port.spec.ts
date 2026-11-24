import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { CountriesService } from 'src/countries/countries.service';
import { StoredMediaService } from 'src/media/stored-media.service';
import {
  ALL_BRAND_BANNER_MODEL,
  Banner,
} from 'src/offer/schemas/banner.schema';
import { SPECIFIC_PAGE_BANNER_MODEL } from 'src/offer/schemas/specific-page-banner.schema';

import { AdminActivityService } from './activity/admin-activity.service';
import { ADMIN_BANNERS_PORT_PROVIDER } from './admin-banners.mongo.adapter';
import { AdminService } from './admin.service';
import { FakeBannerStore } from './testing/fake-admin-banner-models';
import type { AdminGeoAccess } from './scope/admin-geo-scope';

/**
 * #6402 Part 27: the banner routes of `AdminService` on `AdminBannersPort`,
 * in CI. The service runs on the real MongoDB adapter over in-memory banner
 * models, and each case pins the calls main sent, in main's order, with
 * their filters as text: the Thai ladder of a save (the Thai row, then the
 * first untagged row, each then read and written by its id; with neither,
 * an untagged insert), a save to a market, the all-brands fallback to the
 * legacy row (read after the page reads, and only for `all-brands`), the
 * reads' ladders, and a refused write that deletes its staged upload. The
 * recorded suites (`admin-*-banners.recorded.mongo.spec.ts`) pin the same
 * routes on a real replica set, byte for byte, but skip in CI.
 */
const HQ: AdminGeoAccess = { scope: { kind: 'hq' }, countrySet: 'all' };
const ACTOR = { id: 'synthetic-admin', label: 'ops@example.invalid' };
const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const homeId = (n: number) => hexOf('6427c1', n);
const pageId = (n: number) => hexOf('6427c2', n);
const legacyId = (n: number) => hexOf('6427c3', n);
const LINK = { link_1: 'https://shop.example.invalid/saved/1' };

type Row = Record<string, unknown>;
const row = (id: string, fields: Row = {}): Row => ({
  _id: new Types.ObjectId(id),
  link_1: `https://shop.example.invalid/${id}/1`,
  ...fields,
});

async function serviceOn(store: FakeBannerStore) {
  const append = jest.fn().mockResolvedValue(undefined);
  const media = {
    upload: jest
      .fn()
      .mockResolvedValue('https://media.example.invalid/staged.png'),
    replace: jest.fn(),
    deleteStored: jest.fn().mockResolvedValue(undefined),
  };
  const moduleRef = await Test.createTestingModule({
    providers: [
      AdminService,
      ADMIN_BANNERS_PORT_PROVIDER,
      { provide: getModelToken(Banner.name), useValue: store.homeModel },
      {
        provide: getModelToken(SPECIFIC_PAGE_BANNER_MODEL),
        useValue: store.pageModel,
      },
      {
        provide: getModelToken(ALL_BRAND_BANNER_MODEL),
        useValue: store.legacyModel,
      },
      {
        provide: CountriesService,
        useValue: { listIso2Codes: async () => ['TH', 'VN', 'SG', 'MY'] },
      },
      { provide: StoredMediaService, useValue: media },
      { provide: AdminActivityService, useValue: { append } },
    ],
  })
    .useMocker(() => ({}))
    .compile();
  return { service: moduleRef.get(AdminService), append, media };
}

/** The calls the models took, each as its model, method and filter (or no argument). */
const sent = (store: FakeBannerStore) =>
  JSON.stringify(
    store.calls.map(({ model, method, args }) => [
      model,
      method,
      ...args.slice(0, 1),
    ]),
  );
const expected = (...calls: unknown[][]) => JSON.stringify(calls);

describe('AdminService banners on AdminBannersPort (#6402 Part 27)', () => {
  let store: FakeBannerStore;

  beforeEach(() => {
    store = FakeBannerStore.working();
  });

  describe('POST banner-home with no market: the Thai ladder', () => {
    it('with a Thai row, reads it, then reads and writes that row by its id', async () => {
      store.insert('home', [row(homeId(1)), row(homeId(2), { market: 'TH' })]);
      const { service } = await serviceOn(store);

      await service.updateBannerHome(LINK as never, HQ);

      expect(sent(store)).toBe(
        expected(
          ['Banner', 'findOne', { market: 'TH' }],
          ['Banner', 'findOne', { _id: homeId(2) }],
          ['Banner', 'findOneAndUpdate', { _id: homeId(2) }],
        ),
      );
      expect(store.rowsOf('home')[1].link_1).toBe(LINK.link_1);
      expect(store.rowsOf('home')[0].link_1).not.toBe(LINK.link_1);
    });

    it('with no Thai row, takes the first stored untagged row by its id', async () => {
      store.insert('home', [
        row(homeId(1), { market: 'VN' }),
        row(homeId(5)),
        row(homeId(3)),
      ]);
      const { service } = await serviceOn(store);

      await service.updateBannerHome(LINK as never, HQ);

      expect(sent(store)).toBe(
        expected(
          ['Banner', 'findOne', { market: 'TH' }],
          ['Banner', 'findOne', { market: { $exists: false } }],
          ['Banner', 'findOne', { _id: homeId(5) }],
          ['Banner', 'findOneAndUpdate', { _id: homeId(5) }],
        ),
      );
      expect(store.rowsOf('home').map((each) => each.link_1)).toEqual([
        `https://shop.example.invalid/${homeId(1)}/1`,
        LINK.link_1,
        `https://shop.example.invalid/${homeId(3)}/1`,
      ]);
    });

    it('with neither, inserts an untagged row and leaves a stored null market', async () => {
      store.insert('home', [
        row(homeId(1), { market: 'VN' }),
        row(homeId(2), { market: null }),
      ]);
      const { service } = await serviceOn(store);

      await service.updateBannerHome(LINK as never, HQ);

      expect(sent(store)).toBe(
        expected(
          ['Banner', 'findOne', { market: 'TH' }],
          ['Banner', 'findOne', { market: { $exists: false } }],
          ['Banner', 'findOne', { market: { $exists: false } }],
          ['Banner', 'findOneAndUpdate', { market: { $exists: false } }],
        ),
      );
      const rows = store.rowsOf('home');
      expect(rows).toHaveLength(3);
      expect(rows[2]).not.toHaveProperty('market');
      expect(rows[2].link_1).toBe(LINK.link_1);
    });
  });

  it('POST banner-home?market=VN reads and writes Vietnam only, and its fields hold the market, so the audit row records it as new', async () => {
    store.insert('home', [row(homeId(1), { market: 'TH' })]);
    const { service, append } = await serviceOn(store);

    await service.updateBannerHome(LINK as never, HQ, 'VN', ACTOR as never);

    expect(sent(store)).toBe(
      expected(
        ['Banner', 'findOne', { market: 'VN' }],
        ['Banner', 'findOneAndUpdate', { market: 'VN' }],
      ),
    );
    expect(store.rowsOf('home')[1]).toMatchObject({ market: 'VN', ...LINK });
    const [entry] = append.mock.calls[0] as [{ metadata: { changes: Row[] } }];
    expect(entry.metadata.changes).toContainEqual({
      field: 'market',
      from: null,
      to: 'VN',
    });
  });

  describe('POST banner-specific-page/all-shops with no market: the Thai ladder', () => {
    it('with a Thai row of the target, reads it, then reads and writes that row by its id', async () => {
      store.insert('page', [
        row(pageId(1), { target: 'all-shops' }),
        row(pageId(2), { target: 'all-shops', market: 'TH' }),
      ]);
      const { service } = await serviceOn(store);

      await service.updateSpecificPageBanner('all-shops', LINK as never, HQ);

      expect(sent(store)).toBe(
        expected(
          [
            'SpecificPageBanner',
            'findOne',
            { target: 'all-shops', market: 'TH' },
          ],
          ['SpecificPageBanner', 'findOne', { _id: pageId(2) }],
          ['SpecificPageBanner', 'findOneAndUpdate', { _id: pageId(2) }],
        ),
      );
      expect(store.rowsOf('page').map((each) => each.link_1)).toEqual([
        `https://shop.example.invalid/${pageId(1)}/1`,
        LINK.link_1,
      ]);
    });

    it("with no Thai row, takes the target's untagged row by its id", async () => {
      store.insert('page', [
        row(pageId(3), { target: 'all-shops', market: 'VN' }),
        row(pageId(4), { target: 'all-shops' }),
      ]);
      const { service } = await serviceOn(store);

      await service.updateSpecificPageBanner('all-shops', LINK as never, HQ);

      expect(sent(store)).toBe(
        expected(
          [
            'SpecificPageBanner',
            'findOne',
            { target: 'all-shops', market: 'TH' },
          ],
          [
            'SpecificPageBanner',
            'findOne',
            { target: 'all-shops', market: { $exists: false } },
          ],
          ['SpecificPageBanner', 'findOne', { _id: pageId(4) }],
          ['SpecificPageBanner', 'findOneAndUpdate', { _id: pageId(4) }],
        ),
      );
      expect(store.rowsOf('page').map((each) => each.link_1)).toEqual([
        `https://shop.example.invalid/${pageId(3)}/1`,
        LINK.link_1,
      ]);
    });
  });

  it('an all-brands save with a page row still reads the legacy row, so a page image the legacy row shares is not deleted when it is replaced', async () => {
    const shared = 'https://media.example.invalid/shared-1.png';
    store.insert('legacy', [row(legacyId(1), { image_1: shared })]);
    store.insert('page', [
      row(pageId(5), { target: 'all-brands', image_1: shared }),
    ]);
    const { service, media } = await serviceOn(store);
    const upload = {
      fieldname: 'image_1',
      originalname: 'synthetic.png',
      mimetype: 'image/png',
      size: 4,
      buffer: Buffer.from('png!'),
    };

    await service.updateSpecificPageBanner(
      'all-brands',
      { image_1: upload } as never,
      HQ,
    );

    expect(store.calls.map((call) => call.model)).toContain('AllBrandBanner');
    expect(store.rowsOf('page')[0].image_1).toBe(
      'https://media.example.invalid/staged.png',
    );
    expect(media.deleteStored).not.toHaveBeenCalledWith(shared);
  });

  it('POST banner-specific-page/all-brands with no page row reads the legacy row after both page reads, and the insert keeps its visible images', async () => {
    store.insert('legacy', [
      row(legacyId(1), {
        image_1: 'https://media.example.invalid/legacy-1.png',
        image_4: 'https://media.example.invalid/legacy-4.png',
      }),
    ]);
    const { service } = await serviceOn(store);

    await service.updateSpecificPageBanner('all-brands', LINK as never, HQ);

    const untagged = { target: 'all-brands', market: { $exists: false } };
    expect(sent(store)).toBe(
      expected(
        [
          'SpecificPageBanner',
          'findOne',
          { target: 'all-brands', market: 'TH' },
        ],
        ['SpecificPageBanner', 'findOne', untagged],
        ['SpecificPageBanner', 'findOne', untagged],
        ['AllBrandBanner', 'findOne'],
        ['SpecificPageBanner', 'findOneAndUpdate', untagged],
      ),
    );
    const inserted = store.rowsOf('page')[0];
    expect(inserted).toMatchObject({
      target: 'all-brands',
      image_1: 'https://media.example.invalid/legacy-1.png',
      ...LINK,
    });
    expect(inserted).not.toHaveProperty('image_4');
    expect(store.rowsOf('legacy')).toHaveLength(1);
  });

  it('POST banner-specific-page for another target reads no legacy row', async () => {
    store.insert('legacy', [row(legacyId(1))]);
    const { service } = await serviceOn(store);

    await service.updateSpecificPageBanner(
      'product-discovery',
      LINK as never,
      HQ,
    );

    expect(store.calls.map((call) => call.model)).not.toContain(
      'AllBrandBanner',
    );
  });

  it('a legacy row that stores a target stands in without it, so the change list records the target as new, as its document read none', async () => {
    store.insert('legacy', [row(legacyId(1), { target: 'all-brands' })]);
    const { service, append } = await serviceOn(store);

    await service.updateSpecificPageBanner(
      'all-brands',
      LINK as never,
      HQ,
      undefined,
      ACTOR as never,
    );

    expect(append).toHaveBeenCalledTimes(1);
    const [entry] = append.mock.calls[0] as [{ metadata: { changes: Row[] } }];
    expect(entry.metadata.changes).toContainEqual({
      field: 'target',
      from: null,
      to: 'all-brands',
    });
  });

  it('a page save the store refuses deletes its staged upload, and the error reaches the caller', async () => {
    store.insert('page', [
      row(pageId(1), { target: 'all-shops', market: null }),
    ]);
    const { service, media } = await serviceOn(store);
    const upload = {
      fieldname: 'image_1',
      originalname: 'synthetic.png',
      mimetype: 'image/png',
      size: 4,
      buffer: Buffer.from('png!'),
    };

    await expect(
      service.updateSpecificPageBanner(
        'all-shops',
        { image_1: upload } as never,
        HQ,
      ),
    ).rejects.toMatchObject({ code: 11000 });

    expect(media.upload).toHaveBeenCalledTimes(1);
    expect(media.deleteStored).toHaveBeenCalledWith(
      'https://media.example.invalid/staged.png',
    );
    expect(store.rowsOf('page')).toHaveLength(1);
  });

  describe('the reads', () => {
    it('GET banner-home?market=VN reads Vietnam alone; with no market and a Thai row, the Thai row alone, past an untagged row stored first', async () => {
      store.insert('home', [
        row(homeId(1)),
        row(homeId(3), { market: 'TH' }),
        row(homeId(2), { market: 'VN' }),
      ]);
      const { service } = await serviceOn(store);

      await expect(service.getBannerHome('VN')).resolves.toMatchObject({
        _id: homeId(2),
      });
      await expect(service.getBannerHome()).resolves.toMatchObject({
        _id: homeId(3),
      });

      expect(sent(store)).toBe(
        expected(
          ['Banner', 'findOne', { market: 'VN' }],
          ['Banner', 'findOne', { market: 'TH' }],
        ),
      );
    });

    it('GET banner-home with no market and no Thai row answers the first stored untagged row, after the Thai read', async () => {
      store.insert('home', [
        row(homeId(2), { market: 'VN' }),
        row(homeId(5)),
        row(homeId(1)),
      ]);
      const { service } = await serviceOn(store);

      await expect(service.getBannerHome()).resolves.toMatchObject({
        _id: homeId(5),
      });

      expect(sent(store)).toBe(
        expected(
          ['Banner', 'findOne', { market: 'TH' }],
          ['Banner', 'findOne', { market: { $exists: false } }],
        ),
      );
    });

    it('GET banner-all-brand-page falls back to the legacy row only after both page reads miss', async () => {
      store.insert('legacy', [row(legacyId(1))]);
      const { service } = await serviceOn(store);

      await expect(service.getAllBrandBanner()).resolves.toMatchObject({
        _id: legacyId(1),
      });

      expect(sent(store)).toBe(
        expected(
          [
            'SpecificPageBanner',
            'findOne',
            { target: 'all-brands', market: 'TH' },
          ],
          [
            'SpecificPageBanner',
            'findOne',
            { target: 'all-brands', market: { $exists: false } },
          ],
          ['AllBrandBanner', 'findOne'],
        ),
      );
    });

    it('GET banner-specific-page for another target answers null with no legacy read', async () => {
      store.insert('legacy', [row(legacyId(1))]);
      const { service } = await serviceOn(store);

      await expect(
        service.getSpecificPageBanner('all-shops'),
      ).resolves.toBeNull();

      expect(store.calls.map((call) => call.model)).toEqual([
        'SpecificPageBanner',
        'SpecificPageBanner',
      ]);
    });
  });
});
