import { BadRequestException, ForbiddenException } from '@nestjs/common';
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
import {
  SPECIFIC_PAGE_BANNER_TARGETS,
  type SpecificPageBannerTarget,
} from 'src/offer/specific-page-banner.contract';
import { ADMIN_CMS_MARKET_REQUIRED_MESSAGE } from 'src/utils/strict-cms-market';

import { AdminActivityService } from './activity/admin-activity.service';
import { ADMIN_BANNERS_PORT_PROVIDER } from './admin-banners.mongo.adapter';
import type { BannerStore } from './admin-banners.port.contract';
import { AdminService } from './admin.service';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from './scope/admin-geo-scope';
import { FakeBannerStore } from './testing/fake-admin-banner-models';

/**
 * #6860 (Fronk, 21 Nov 2026: "restrict writes after Part 27, reads stay
 * open"): a banner save writes one market's row, and a region admin may save
 * it only when that market is one of the region's. Country teams stay refused
 * before anything is read (`assertCanMutateGlobal`, unchanged), and a region
 * whose ids resolve to no market is refused there too. The banner reads keep
 * no scope check.
 *
 * Every role saves through every banner save route with every kind of
 * `?market=`:
 * - the market a save names: none, empty or blank (each is Thailand), TH in
 *   either case, a registered market in either case, a label that is not a
 *   code (`Thailand`) and a code the registry does not hold (`XX`);
 * - the roles: head office; regions of four, two and one markets, with
 *   Thailand first, second and absent; a region whose ids resolve to no
 *   market; a country team;
 * - the routes: the home banner, each of the three page targets, and the
 *   all-brands page, which takes no market and always saves Thailand's row.
 *
 * The service runs on the real MongoDB adapter over in-memory banner models
 * (`testing/fake-admin-banner-models.ts`). Every store holds a row for every
 * market the cases name, the untagged row first and the Thai row last, stored
 * before each case runs, so a save that should have been refused changes a
 * stored row. A refused save is checked to read no banner, call no image store
 * method, add no audit row and leave every row as stored. Each save carries an
 * upload, so a refusal placed after the image staging would show a call. The
 * recorded suites (`admin-*-banners.recorded.mongo.spec.ts`) pin the same
 * refusals through the routes on a real replica set.
 */

type Row = Record<string, unknown>;
type Role =
  'hq' | 'sea' | 'sg-th' | 'vn' | 'my-sg' | 'empty region' | 'country';
type Named = 'TH' | 'VN' | 'SG' | 'MY';
type Outcome =
  | 'saved'
  | 'outside its markets'
  | 'no markets'
  | 'country team'
  | 'bad market';

const ACCESS: Record<Role, AdminGeoAccess> = {
  hq: { scope: { kind: 'hq' }, countrySet: 'all' },
  // The compiled Southeast Asia region, Thailand first.
  sea: {
    scope: { kind: 'region', regionIds: ['sea'] },
    countrySet: ['TH', 'VN', 'PH', 'LA'],
  },
  // Thailand second, so a check of the first market alone fails.
  'sg-th': {
    scope: { kind: 'region', regionIds: ['sg-th'] },
    countrySet: ['SG', 'TH'],
  },
  vn: { scope: { kind: 'region', regionIds: ['vn'] }, countrySet: ['VN'] },
  'my-sg': {
    scope: { kind: 'region', regionIds: ['my-sg'] },
    countrySet: ['MY', 'SG'],
  },
  'empty region': {
    scope: { kind: 'region', regionIds: ['nowhere'] },
    countrySet: [],
  },
  country: {
    scope: { kind: 'country', countryCodes: ['TH'] },
    countrySet: ['TH'],
  },
};

/**
 * What each role gets for each market a save names; `bad` is a market that
 * is not a code or not registered. Written out, not derived from the roles'
 * markets, so the table is the expectation and not a copy of the check.
 */
const EXPECTED: Record<Role, Record<Named | 'bad', Outcome>> = {
  hq: {
    TH: 'saved',
    VN: 'saved',
    SG: 'saved',
    MY: 'saved',
    bad: 'bad market',
  },
  sea: {
    TH: 'saved',
    VN: 'saved',
    SG: 'outside its markets',
    MY: 'outside its markets',
    bad: 'bad market',
  },
  'sg-th': {
    TH: 'saved',
    VN: 'outside its markets',
    SG: 'saved',
    MY: 'outside its markets',
    bad: 'bad market',
  },
  vn: {
    TH: 'outside its markets',
    VN: 'saved',
    SG: 'outside its markets',
    MY: 'outside its markets',
    bad: 'bad market',
  },
  'my-sg': {
    TH: 'outside its markets',
    VN: 'outside its markets',
    SG: 'saved',
    MY: 'saved',
    bad: 'bad market',
  },
  'empty region': {
    TH: 'no markets',
    VN: 'no markets',
    SG: 'no markets',
    MY: 'no markets',
    bad: 'no markets',
  },
  country: {
    TH: 'country team',
    VN: 'country team',
    SG: 'country team',
    MY: 'country team',
    bad: 'country team',
  },
};

/** Each `?market=` a save may carry, and the market it names. */
const MARKETS: Array<
  [label: string, market: string | undefined, Named | 'bad']
> = [
  ['no market', undefined, 'TH'],
  ['an empty market', '', 'TH'],
  ['a blank market', '  ', 'TH'],
  ['TH', 'TH', 'TH'],
  ['th', 'th', 'TH'],
  ['VN', 'VN', 'VN'],
  ['vn', 'vn', 'VN'],
  ['SG', 'SG', 'SG'],
  ['sg', 'sg', 'SG'],
  ['MY', 'MY', 'MY'],
  ['Thailand, a label that is not a code', 'Thailand', 'bad'],
  ['XX, a code the registry does not hold', 'XX', 'bad'],
];

const ROLES = Object.keys(ACCESS) as Role[];
/** The registry: XX is not in it. */
const REGISTERED = ['TH', 'VN', 'PH', 'LA', 'SG', 'MY'];
const ACTOR = { id: 'synthetic-admin', label: 'ops@example.invalid' };
const NEW_LINK = 'https://shop.example.invalid/saved/6860';
const UPLOAD = {
  fieldname: 'image_1',
  originalname: 'synthetic.png',
  mimetype: 'image/png',
  size: 4,
  buffer: Buffer.from('png!'),
};
const SAVE = { link_1: NEW_LINK, image_1: UPLOAD };

const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
/** The markets each store holds a row of, the untagged row first and Thailand's last. */
const STORED_MARKETS: ReadonlyArray<Named | undefined> = [
  undefined,
  'VN',
  'SG',
  'MY',
  'TH',
];
const homeIdOf = (market: Named) =>
  hexOf('6860a1', STORED_MARKETS.indexOf(market) + 1);
const pageIdOf = (target: SpecificPageBannerTarget, market: Named) =>
  hexOf(
    '6860a2',
    SPECIFIC_PAGE_BANNER_TARGETS.indexOf(target) * 10 +
      STORED_MARKETS.indexOf(market) +
      1,
  );

function stored(id: string, market: Named | undefined, fields: Row = {}): Row {
  return {
    _id: new Types.ObjectId(id),
    ...fields,
    ...(market === undefined ? {} : { market }),
    image_1: `https://media.example.invalid/stored/${id}-1.png`,
    link_1: `https://shop.example.invalid/stored/${id}/1`,
  };
}

function seed(store: FakeBannerStore): void {
  store.insert(
    'home',
    STORED_MARKETS.map((market, i) => stored(hexOf('6860a1', i + 1), market)),
  );
  SPECIFIC_PAGE_BANNER_TARGETS.forEach((target, t) => {
    store.insert(
      'page',
      STORED_MARKETS.map((market, i) =>
        stored(hexOf('6860a2', t * 10 + i + 1), market, { target }),
      ),
    );
  });
  store.insert('legacy', [stored(hexOf('6860a3', 1), undefined)]);
}

const KINDS: readonly BannerStore[] = ['home', 'page', 'legacy'];
/** Every stored row, as JSON shows it: ids as text, dates as ISO text. */
const snapshot = (store: FakeBannerStore): Record<BannerStore, Row[]> =>
  Object.fromEntries(
    KINDS.map((kind) => [
      kind,
      JSON.parse(JSON.stringify(store.rowsOf(kind))) as Row[],
    ]),
  ) as Record<BannerStore, Row[]>;

type Route = {
  label: string;
  save: (
    service: AdminService,
    access: AdminGeoAccess,
    market: string | undefined,
  ) => Promise<unknown>;
  /** The store and the id of the row a save of `market` writes. */
  writes: (market: Named) => [BannerStore, string];
  message: string;
  /** The registry reads of a save that is not refused. */
  registryReads: number;
};

const HOME: Route = {
  label: 'POST /admin/banner-home',
  save: (service, access, market) =>
    service.updateBannerHome(SAVE as never, access, market, ACTOR),
  writes: (market) => ['home', homeIdOf(market)],
  message: 'Update banner home success',
  registryReads: 2,
};

const pageRoute = (target: SpecificPageBannerTarget): Route => ({
  label: `POST /admin/banner-specific-page/${target}`,
  save: (service, access, market) =>
    service.updateSpecificPageBanner(
      target,
      SAVE as never,
      access,
      market,
      ACTOR,
    ),
  writes: (market) => ['page', pageIdOf(target, market)],
  message: `Update ${target} specific page banner success`,
  registryReads: 1,
});

/** The all-brands page takes no market, so it always saves Thailand's row. */
const ALL_BRAND: Route = {
  label: 'POST /admin/banner-all-brand-page',
  save: (service, access) =>
    service.updateAllBrandBanner(SAVE as never, access, ACTOR),
  writes: (market) => ['page', pageIdOf('all-brands', market)],
  message: 'Update all-brands specific page banner success',
  registryReads: 1,
};

/**
 * Runs a save and answers how it ended. A save never throws at the call: it
 * answers a promise, which a refusal rejects.
 */
async function outcomeOf(
  run: () => Promise<unknown>,
): Promise<{ ok: true; value: unknown } | { ok: false; error: unknown }> {
  let answer: Promise<unknown> | undefined;
  expect(() => {
    answer = run();
  }).not.toThrow();
  expect(answer).toBeInstanceOf(Promise);
  try {
    return { ok: true, value: await answer };
  } catch (error) {
    return { ok: false, error };
  }
}

function expectRefusal(error: unknown, outcome: Outcome): void {
  if (outcome === 'bad market') {
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).message).toBe(
      ADMIN_CMS_MARKET_REQUIRED_MESSAGE,
    );
    return;
  }
  expect(error).toBeInstanceOf(ForbiddenException);
  // The plain 403 body: the message alone, with no code of its own.
  expect((error as ForbiddenException).getResponse()).toEqual({
    statusCode: 403,
    error: 'Forbidden',
    message:
      outcome === 'country team'
        ? 'Country teams cannot change worldwide brand settings.'
        : ADMIN_GEO_OUT_OF_SCOPE,
  });
}

describe('AdminService banner saves are bounded by the region (#6860)', () => {
  const store = FakeBannerStore.working();
  const append = jest.fn();
  const listIso2Codes = jest.fn();
  const media = {
    upload: jest.fn(),
    replace: jest.fn(),
    deleteStored: jest.fn(),
  };
  let service: AdminService;

  beforeAll(async () => {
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
        { provide: CountriesService, useValue: { listIso2Codes } },
        { provide: StoredMediaService, useValue: media },
        { provide: AdminActivityService, useValue: { append } },
      ],
    })
      .useMocker(() => ({}))
      .compile();
    service = moduleRef.get(AdminService);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    append.mockResolvedValue(undefined);
    listIso2Codes.mockImplementation(async () => [...REGISTERED]);
    media.upload.mockResolvedValue('https://media.example.invalid/staged.png');
    media.replace.mockResolvedValue('https://media.example.invalid/staged.png');
    media.deleteStored.mockResolvedValue(undefined);
    store.reset();
    seed(store);
  });

  async function expectOutcome(
    route: Route,
    role: Role,
    market: string | undefined,
    named: Named | 'bad',
  ): Promise<void> {
    const outcome = EXPECTED[role][named];
    const before = snapshot(store);

    const result = await outcomeOf(() =>
      route.save(service, ACCESS[role], market),
    );

    if (outcome === 'saved') {
      expect(result).toEqual({ ok: true, value: { message: route.message } });
      const [kind, id] = route.writes(named as Named);
      const after = snapshot(store);
      const changed = KINDS.flatMap((each) => {
        expect(after[each]).toHaveLength(before[each].length);
        return after[each]
          .filter(
            (row, i) => JSON.stringify(row) !== JSON.stringify(before[each][i]),
          )
          .map((row) => `${each}:${String(row._id)}`);
      });
      expect(changed).toEqual([`${kind}:${id}`]);
      expect(after[kind].find((row) => row._id === id)?.link_1).toBe(NEW_LINK);
      expect(append).toHaveBeenCalledTimes(1);
      expect(listIso2Codes).toHaveBeenCalledTimes(route.registryReads);
      return;
    }

    expect(result.ok).toBe(false);
    expectRefusal((result as { error: unknown }).error, outcome);
    // Refused before any banner read, image store call or audit row.
    expect(store.calls).toEqual([]);
    expect(media.upload).not.toHaveBeenCalled();
    expect(media.replace).not.toHaveBeenCalled();
    expect(media.deleteStored).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
    expect(snapshot(store)).toEqual(before);
    // A role that may change no banner is refused before the registry read;
    // a market is checked after it, as it is resolved from the registry.
    expect(listIso2Codes).toHaveBeenCalledTimes(
      outcome === 'no markets' || outcome === 'country team' ? 0 : 1,
    );
  }

  const cases = ROLES.flatMap((role) =>
    MARKETS.map(
      ([label, market, named]) =>
        [
          `${role} with ${label}: ${EXPECTED[role][named]}`,
          role,
          market,
          named,
        ] as const,
    ),
  );

  describe.each([
    HOME,
    ...SPECIFIC_PAGE_BANNER_TARGETS.map((target) => pageRoute(target)),
  ])('$label', (route) => {
    it.each(cases)('%s', async (_name, role, market, named) => {
      await expectOutcome(route, role, market, named);
    });
  });

  describe(ALL_BRAND.label, () => {
    it.each(
      ROLES.map((role) => [`${role}: ${EXPECTED[role].TH}`, role] as const),
    )('%s, as the Thai row is the one it writes', async (_name, role) => {
      await expectOutcome(ALL_BRAND, role, undefined, 'TH');
    });
  });

  describe('which check refuses first', () => {
    it.each([
      ['sea', 'SG'],
      ['vn', undefined],
      ['hq', 'XX'],
    ] as const)(
      'an unknown page target is refused for the target, before the registry and the market (%s, %s)',
      async (role, market) => {
        const result = await outcomeOf(() =>
          service.updateSpecificPageBanner(
            'all-deals',
            SAVE as never,
            ACCESS[role],
            market,
            ACTOR,
          ),
        );

        expect(result.ok).toBe(false);
        const error = (result as { error: unknown }).error;
        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as BadRequestException).message).toBe(
          'Unknown specific page banner target: all-deals',
        );
        expect(listIso2Codes).not.toHaveBeenCalled();
        expect(store.calls).toEqual([]);
      },
    );

    it.each([
      ['country', 'country team'],
      ['empty region', 'no markets'],
    ] as const)(
      'a %s with an unknown page target is refused for its scope first',
      async (role, outcome) => {
        const result = await outcomeOf(() =>
          service.updateSpecificPageBanner(
            'all-deals',
            SAVE as never,
            ACCESS[role],
            'SG',
            ACTOR,
          ),
        );

        expect(result.ok).toBe(false);
        expectRefusal((result as { error: unknown }).error, outcome);
        expect(listIso2Codes).not.toHaveBeenCalled();
      },
    );

    it.each([HOME, pageRoute('all-shops')])(
      '$label: a region scope that carries every market is refused before anything is read, so the market check never reads it as head office',
      async (route) => {
        const before = snapshot(store);
        const result = await outcomeOf(() =>
          route.save(
            service,
            {
              scope: { kind: 'region', regionIds: ['sea'] },
              countrySet: 'all',
            },
            'SG',
          ),
        );

        expect(result.ok).toBe(false);
        expectRefusal((result as { error: unknown }).error, 'no markets');
        expect(listIso2Codes).not.toHaveBeenCalled();
        expect(store.calls).toEqual([]);
        expect(snapshot(store)).toEqual(before);
      },
    );

    it("a registry read that fails reaches a region's save before any banner read", async () => {
      listIso2Codes.mockRejectedValueOnce(new Error('registry down'));

      const result = await outcomeOf(() =>
        HOME.save(service, ACCESS.vn, undefined),
      );

      expect(result).toEqual({ ok: false, error: new Error('registry down') });
      expect(store.calls).toEqual([]);
    });
  });
});
