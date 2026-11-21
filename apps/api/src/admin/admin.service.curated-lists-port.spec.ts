import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { AdminActivityService } from './activity/admin-activity.service';
import {
  AdminCuratedListsPort,
  type CuratableOfferRow,
  type LandingRailRow,
  type RailOfferRow,
  type RailScope,
  type RailWriteResult,
} from './admin-curated-lists.port';
import { AdminService } from './admin.service';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from './scope/admin-geo-scope';

/**
 * #6402 Part 27b: the landing rail routes of `AdminService`, and the
 * curated-list offer check the rail and Top brands saves share, on
 * `AdminCuratedListsPort`, in CI. The service runs on a stub port that logs
 * every call, in order, beside the audit append, so each case pins main's
 * sequence: which scope a caller's market means, that the offer read comes
 * after the rails read and only when a rail names an offer, the check before
 * the delete and the delete before the writes, the port's `'duplicate'`
 * turned into main's 400, and every failure on its own stopping what came
 * after it. The recorded suites (`admin-landing-rails.recorded.mongo.spec.ts`,
 * `admin-top-brands.recorded.mongo.spec.ts`) pin the same routes on a real
 * replica set, byte for byte, but skip in CI.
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
const DUPLICATE = 'A landing rail with this id already exists in this market.';

const hexOf = (n: number) => `6427fb${String(n).padStart(18, '0')}`;
const entry = (n: number) => ({ offerId: hexOf(n), cashback: '' });

type Stub = {
  port: AdminCuratedListsPort;
  log: string[];
  answers: {
    rails: LandingRailRow[];
    offers: RailOfferRow[];
    curatable: CuratableOfferRow[];
    writes: Array<RailWriteResult | Error>;
  };
  fail: Partial<Record<string, Error>>;
};

const scopeText = (scope: RailScope) =>
  scope.by === 'market' ? `market ${scope.market}` : 'every market';

function stubPort(): Stub {
  const log: string[] = [];
  const answers: Stub['answers'] = {
    rails: [],
    offers: [],
    curatable: [],
    writes: [],
  };
  const fail: Stub['fail'] = {};
  const run = async <T>(method: string, line: string, answer: () => T) => {
    log.push(line);
    const failure = fail[method];
    if (failure) throw failure;
    return answer();
  };
  const port: AdminCuratedListsPort = {
    landingRails: (scope) =>
      run('landingRails', `landingRails ${scopeText(scope)}`, () => [
        ...answers.rails,
      ]),
    removeLandingRailsExcept: (scope, keep) =>
      run(
        'removeLandingRailsExcept',
        `remove ${scopeText(scope)} except ${JSON.stringify(keep)}`,
        () => undefined,
      ),
    writeLandingRail: (scope, rail) =>
      run(
        'writeLandingRail',
        `write ${scopeText(scope)} ${JSON.stringify(rail)}`,
        () => {
          const next = answers.writes.shift() ?? 'written';
          if (next instanceof Error) throw next;
          return next;
        },
      ),
    railOffers: (ids) =>
      run('railOffers', `railOffers ${JSON.stringify(ids)}`, () => [
        ...answers.offers,
      ]),
    curatableOffers: (ids) =>
      run('curatableOffers', `curatableOffers ${JSON.stringify(ids)}`, () => [
        ...answers.curatable,
      ]),
  };
  return { port, log, answers, fail };
}

async function serviceOn(stub: Stub) {
  const append = jest.fn(async () => {
    stub.log.push('audit append');
  });
  const moduleRef = await Test.createTestingModule({
    providers: [
      AdminService,
      { provide: AdminCuratedListsPort, useValue: stub.port },
      { provide: AdminActivityService, useValue: { append } },
    ],
  })
    .useMocker(() => ({}))
    .compile();
  return { service: moduleRef.get(AdminService), append };
}

/** What a save sends: two rails, the first sorted last. */
const BODY = {
  rails: [
    {
      railId: 'Trending',
      title: 'Trending',
      position: 1,
      brandsDesktop: [entry(1)],
      brandsMobile: [entry(2)],
    },
    { railId: 'travel', title: 'Travel', position: 0, brands: [entry(3)] },
  ],
};

/** The rails `BODY` saves, as the service normalises and sorts them. */
const TRAVEL = {
  railId: 'travel',
  title: 'Travel',
  emoji: '',
  link: '',
  cardVariant: 'brandLogoBadge',
  position: 0,
  enabled: true,
  brands: [entry(3)],
  brandsDesktop: [entry(3)],
  brandsMobile: [entry(3)],
};
const TRENDING = {
  railId: 'trending',
  title: 'Trending',
  emoji: '',
  link: '',
  cardVariant: 'brandLogoBadge',
  position: 1,
  enabled: true,
  brands: [entry(1)],
  brandsDesktop: [entry(1)],
  brandsMobile: [entry(2)],
};

const eligible = (...ns: number[]): CuratableOfferRow[] =>
  ns.map((n) => ({ _id: hexOf(n), status: 'approved', countries_iso: ['TH'] }));

describe('AdminService on AdminCuratedListsPort: the landing rails and the curated-list check (#6402 Part 27b)', () => {
  describe('getLandingRails', () => {
    it('head office with no market reads every market, then the offers its rails name, in first-named order', async () => {
      const stub = stubPort();
      stub.answers.rails = [
        {
          _id: hexOf(90),
          railId: 'b-rail',
          position: 1,
          brandsDesktop: [entry(2), entry(1)],
          brandsMobile: [entry(3)],
        },
        {
          _id: hexOf(91),
          railId: 'a-rail',
          position: 0,
          brands: [entry(4), entry(2)],
        },
      ];
      stub.answers.offers = [
        { _id: hexOf(2), commission_store: 5 },
        { _id: hexOf(4), commission_store: 0 },
      ];
      const { service } = await serviceOn(stub);

      const read = await service.getLandingRails(undefined, HQ_ACCESS);

      expect(stub.log).toEqual([
        'landingRails every market',
        `railOffers ${JSON.stringify([hexOf(4), hexOf(2), hexOf(1), hexOf(3)])}`,
      ]);
      expect(read.rails.map((rail) => rail.railId)).toEqual([
        'a-rail',
        'b-rail',
      ]);
      expect(read.rails[0].brandsDesktop).toEqual([
        { offerId: hexOf(4), cashback: '' },
        { offerId: hexOf(2), cashback: '5%' },
      ]);
      expect(read.items).toEqual([
        { _id: hexOf(4), commission_store: 0 },
        { _id: hexOf(2), commission_store: 5 },
      ]);
    });

    it.each([
      ['head office naming a market', 'VN', HQ_ACCESS, 'market VN'],
      ['a country team with no market', undefined, THAILAND, 'market TH'],
    ])('%s reads that market only', async (_label, market, access, scope) => {
      const stub = stubPort();
      const { service } = await serviceOn(stub);

      await service.getLandingRails(market, access);

      expect(stub.log).toEqual([`landingRails ${scope}`]);
    });

    it('reads no offer when no rail names one', async () => {
      const stub = stubPort();
      stub.answers.rails = [{ _id: hexOf(90), railId: 'empty', brands: [] }];
      const { service } = await serviceOn(stub);

      const read = await service.getLandingRails(undefined, HQ_ACCESS);

      expect(stub.log).toEqual(['landingRails every market']);
      expect(read.items).toEqual([]);
    });

    it('a caller with no market of its own reads nothing', async () => {
      const stub = stubPort();
      const { service } = await serviceOn(stub);

      await expect(
        service.getLandingRails(undefined, NOWHERE),
      ).resolves.toEqual({ rails: [], items: [], maxRails: 12, maxBrands: 30 });
      expect(stub.log).toEqual([]);
    });

    it.each(['landingRails', 'railOffers'])(
      'a failing %s rejects with its own error',
      async (method) => {
        const stub = stubPort();
        stub.answers.rails = [
          { _id: hexOf(90), railId: 'one', brands: [entry(1)] },
        ];
        const down = new Error('mongo down');
        stub.fail[method] = down;
        const { service } = await serviceOn(stub);

        await expect(
          service.getLandingRails(undefined, HQ_ACCESS),
        ).rejects.toBe(down);
      },
    );
  });

  describe('saveLandingRails', () => {
    it('head office with no market: the check, then the delete and each write in every market, then the audit', async () => {
      const stub = stubPort();
      stub.answers.curatable = eligible(1, 2, 3);
      const { service, append } = await serviceOn(stub);

      await expect(
        service.saveLandingRails(BODY, undefined, HQ_ACCESS, ACTOR),
      ).resolves.toEqual({ success: true, rails: [TRAVEL, TRENDING] });

      expect(stub.log).toEqual([
        `curatableOffers ${JSON.stringify([hexOf(3), hexOf(1), hexOf(2)])}`,
        'remove every market except ["travel","trending"]',
        `write every market ${JSON.stringify(TRAVEL)}`,
        `write every market ${JSON.stringify(TRENDING)}`,
        'audit append',
      ]);
      expect(append).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['head office naming a market', 'VN', HQ_ACCESS, 'market VN'],
      ['a country team with no market', undefined, THAILAND, 'market TH'],
    ])(
      '%s deletes and writes that market only',
      async (_label, market, access, scope) => {
        const stub = stubPort();
        stub.answers.curatable = eligible(1, 2, 3);
        const { service } = await serviceOn(stub);

        await service.saveLandingRails(BODY, market, access, ACTOR);

        expect(stub.log.slice(1, 4)).toEqual([
          `remove ${scope} except ["travel","trending"]`,
          `write ${scope} ${JSON.stringify(TRAVEL)}`,
          `write ${scope} ${JSON.stringify(TRENDING)}`,
        ]);
      },
    );

    it("a 'duplicate' answer is main's 400, after the rails written before it and before any other write or the audit", async () => {
      const stub = stubPort();
      stub.answers.curatable = eligible(1, 2, 3);
      stub.answers.writes = ['written', 'duplicate'];
      const { service, append } = await serviceOn(stub);

      const caught: unknown = await service
        .saveLandingRails(
          {
            rails: [...BODY.rails, { railId: 'zeta', position: 9, brands: [] }],
          },
          'TH',
          HQ_ACCESS,
          ACTOR,
        )
        .catch((error: unknown) => error);

      expect(caught).toBeInstanceOf(BadRequestException);
      expect((caught as BadRequestException).getStatus()).toBe(400);
      expect((caught as BadRequestException).message).toBe(DUPLICATE);
      expect(stub.log.filter((line) => line.startsWith('write'))).toHaveLength(
        2,
      );
      expect(append).not.toHaveBeenCalled();
    });

    it("a 'duplicate' answer to the first write stops the save there", async () => {
      const stub = stubPort();
      stub.answers.curatable = eligible(1, 2, 3);
      stub.answers.writes = ['duplicate'];
      const { service, append } = await serviceOn(stub);

      await expect(
        service.saveLandingRails(BODY, undefined, HQ_ACCESS, ACTOR),
      ).rejects.toThrow(new BadRequestException(DUPLICATE));
      expect(stub.log.filter((line) => line.startsWith('write'))).toHaveLength(
        1,
      );
      expect(append).not.toHaveBeenCalled();
    });

    it.each([
      ['the check', 'curatableOffers', 1],
      ['the delete', 'removeLandingRailsExcept', 2],
    ])(
      'a failing %s rejects with its own error and nothing after it runs',
      async (_label, method, calls) => {
        const stub = stubPort();
        stub.answers.curatable = eligible(1, 2, 3);
        const down = new Error('mongo down');
        stub.fail[method] = down;
        const { service, append } = await serviceOn(stub);

        await expect(
          service.saveLandingRails(BODY, undefined, HQ_ACCESS, ACTOR),
        ).rejects.toBe(down);
        expect(stub.log).toHaveLength(calls);
        expect(append).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['the first write', 0],
      ['the second write', 1],
    ])(
      'a failing %s rejects with its own error, never as a 400, and nothing after it runs',
      async (_label, index) => {
        const stub = stubPort();
        stub.answers.curatable = eligible(1, 2, 3);
        const down = Object.assign(new Error('E11001 (synthetic)'), {
          code: 11001,
        });
        stub.answers.writes = index === 0 ? [down] : ['written', down];
        const { service, append } = await serviceOn(stub);

        await expect(
          service.saveLandingRails(BODY, undefined, HQ_ACCESS, ACTOR),
        ).rejects.toBe(down);
        expect(
          stub.log.filter((line) => line.startsWith('write')),
        ).toHaveLength(index + 1);
        expect(append).not.toHaveBeenCalled();
      },
    );

    it('a failing audit append rejects after every write', async () => {
      const stub = stubPort();
      stub.answers.curatable = eligible(1, 2, 3);
      const { service, append } = await serviceOn(stub);
      const down = new Error('audit down');
      append.mockRejectedValueOnce(down);

      await expect(
        service.saveLandingRails(BODY, undefined, HQ_ACCESS, ACTOR),
      ).rejects.toBe(down);
      expect(stub.log.filter((line) => line.startsWith('write'))).toHaveLength(
        2,
      );
    });

    it('a caller outside the market it names is refused before any call', async () => {
      const stub = stubPort();
      const { service } = await serviceOn(stub);

      await expect(
        service.saveLandingRails(BODY, 'VN', THAILAND, ACTOR),
      ).rejects.toThrow(new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE));
      expect(stub.log).toEqual([]);
    });
  });

  describe('the curated-list check (the rail and Top brands saves share it)', () => {
    const check = (service: AdminService, ids: string[], access = HQ_ACCESS) =>
      (
        service as unknown as {
          assertTopBrandOffersEligible(
            ids: readonly string[],
            access: AdminGeoAccess,
          ): Promise<void>;
        }
      ).assertTopBrandOffersEligible(ids, access);

    it('asks the port for each trimmed id once, and for none when no id is left', async () => {
      const stub = stubPort();
      stub.answers.curatable = eligible(1, 2);
      const { service } = await serviceOn(stub);

      await check(service, [` ${hexOf(2)} `, hexOf(1), '', hexOf(2)]);
      await check(service, ['', '  ']);

      expect(stub.log).toEqual([
        `curatableOffers ${JSON.stringify([hexOf(2), hexOf(1)])}`,
      ]);
    });

    it('reads each answered row by its id text: an id it did not answer is missing, and only a boolean true is disabled', async () => {
      const stub = stubPort();
      stub.answers.curatable = [
        { _id: hexOf(1), disabled: 'true' as never, status: 'approved' },
        { _id: hexOf(2), disabled: true },
        { _id: hexOf(9), status: 'approved' },
      ];
      const { service } = await serviceOn(stub);

      await expect(check(service, [hexOf(1)])).resolves.toBeUndefined();
      await expect(
        check(service, [hexOf(1), hexOf(2), hexOf(3)]),
      ).rejects.toThrow(
        new BadRequestException(
          `Disabled or missing offers cannot be top brands: ${hexOf(2)}, ${hexOf(3)}`,
        ),
      );
    });

    it('refuses an offer pending review or rejected, whatever its case and padding', async () => {
      const stub = stubPort();
      stub.answers.curatable = [
        { _id: hexOf(1), status: ' Pending_Review ' },
        { _id: hexOf(2), status: 'REJECTED' },
        { _id: hexOf(3), status: 'approved' },
      ];
      const { service } = await serviceOn(stub);

      await expect(
        check(service, [hexOf(1), hexOf(2), hexOf(3)]),
      ).rejects.toThrow(
        new BadRequestException(
          `Disabled or missing offers cannot be top brands: ${hexOf(1)}, ${hexOf(2)}`,
        ),
      );
    });

    it("refuses a country team an offer of another market, read from the row's markets", async () => {
      const stub = stubPort();
      stub.answers.curatable = [
        { _id: hexOf(1), countries_iso: ['TH'] },
        { _id: hexOf(2), countries_iso: [], countries: 'Vietnam' },
      ];
      const { service } = await serviceOn(stub);

      await expect(
        check(service, [hexOf(1)], THAILAND),
      ).resolves.toBeUndefined();
      await expect(check(service, [hexOf(2)], THAILAND)).rejects.toThrow(
        new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE),
      );
    });

    it('a failing read rejects with its own error', async () => {
      const stub = stubPort();
      const down = new Error('mongo down');
      stub.fail.curatableOffers = down;
      const { service } = await serviceOn(stub);

      await expect(check(service, [hexOf(1)])).rejects.toBe(down);
    });
  });
});
