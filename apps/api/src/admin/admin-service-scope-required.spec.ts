import { ForbiddenException } from '@nestjs/common';

import { CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG } from 'src/quest-task-engine/merchant-order-claim';

import type { AdminActor } from './activity/admin-activity.actor';
import { AdminService } from './admin.service';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from './scope/admin-geo-scope';

/*
 * #5291 (the "both services" half of the #4794 review's LOW-3): every
 * AdminService method that takes the admin's geo scope requires it. A call
 * that arrives without one is refused with the out-of-scope 403 before any
 * model, service or connection is touched, and is never read as head office.
 * Head-office callers pass `HQ_ACCESS` themselves.
 *
 * Every constructor dependency is a trap: reading any property of it is
 * recorded, and calling what it returns throws `DependencyReached`. So "no
 * scope" must leave the record empty, and `HQ_ACCESS` must get past the
 * scope check (to a dependency, or to an input or switch refusal that is not
 * the scope's).
 */

class DependencyReached extends Error {}

function trappedService() {
  const touched: string[] = [];
  const trap = (label: string): unknown =>
    new Proxy(function trapped() {}, {
      get(_target, prop) {
        touched.push(`${label}.${String(prop)}`);
        return () => {
          throw new DependencyReached(`${label}.${String(prop)}`);
        };
      },
      apply() {
        touched.push(`${label}()`);
        throw new DependencyReached(label);
      },
    });
  const deps = Array.from({ length: 48 }, (_, i) => trap(`dep${i}`));
  const Ctor = AdminService as unknown as new (
    ...args: unknown[]
  ) => AdminService;
  const service = new Ctor(...deps);
  touched.length = 0;
  return { service, touched };
}

const OID = '507f1f77bcf86cd799439011';
const OID2 = '507f1f77bcf86cd799439012';
const ACTOR: AdminActor = {
  id: OID2,
  label: 'ops@example.co',
  role: 'superadmin',
};

type Row = readonly [
  name: string,
  call: (service: AdminService, access: AdminGeoAccess) => unknown,
];

/** One row per method; `access` sits where each signature takes it. */
const ROWS: readonly Row[] = [
  ['findAll', (s, a) => s.findAll(1, 10, undefined, a)],
  ['update', (s, a) => s.update(OID, { role: 'viewer' } as never, ACTOR, a)],
  [
    'updateRequestWithdraw',
    (s, a) =>
      s.updateRequestWithdraw(
        {
          id: OID,
          status: 'rejected',
          rejection_reason: 'Wrong account',
        } as never,
        undefined,
        ACTOR,
        a,
      ),
  ],
  ['remove', (s, a) => s.remove(OID, ACTOR, a)],
  [
    'getWithdrawAll',
    (s, a) =>
      s.getWithdrawAll(
        1,
        10,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        a,
      ),
  ],
  ['getWithdrawSummary', (s, a) => s.getWithdrawSummary(undefined, a)],
  [
    'getConversionAll',
    (s, a) =>
      s.getConversionAll(1, 10, undefined, undefined, undefined, undefined, a),
  ],
  ['getConversionInWithdraw', (s, a) => s.getConversionInWithdraw([1], a)],
  [
    'updateFeeRate',
    (s, a) => s.updateFeeRate({ system: 10 } as never, OID, a, ACTOR),
  ],
  ['updateOffer', (s, a) => s.updateOffer(OID, {} as never, a)],
  [
    'assertTopBrandOffersEligible',
    (s, a) => s['assertTopBrandOffersEligible']([OID], a),
  ],
  ['createCategory', (s, a) => s.createCategory('Food', ACTOR, a)],
  ['updateCategory', (s, a) => s.updateCategory(OID, {} as never, a)],
  ['updateUser', (s, a) => s.updateUser(OID, '0812345678', a)],
  ['getMyCashBackUser', (s, a) => s.getMyCashBackUser(OID, a)],
  ['listMyCashbackUsers', (s, a) => s.listMyCashbackUsers({}, a)],
  ['myCashbackUsersSummary', (s, a) => s.myCashbackUsersSummary({}, a)],
  ['updateBannerHome', (s, a) => s.updateBannerHome({} as never, a)],
  ['updateAllBrandBanner', (s, a) => s.updateAllBrandBanner({} as never, a)],
  [
    'updateSpecificPageBanner',
    (s, a) => s.updateSpecificPageBanner('all-brands', {} as never, a),
  ],
  ['getDeepLinkList', (s, a) => s.getDeepLinkList(a)],
  ['getCreatedConversions', (s, a) => s.getCreatedConversions(10, 1, a)],
  ['getTopBrands', (s, a) => s.getTopBrands(undefined, a)],
  ['saveTopBrands', (s, a) => s.saveTopBrands({ brands: [] }, undefined, a)],
  ['getLandingRails', (s, a) => s.getLandingRails(undefined, a)],
  [
    'saveLandingRails',
    (s, a) => s.saveLandingRails({ rails: [] } as never, undefined, a),
  ],
  [
    'patchOfferCountryMembership',
    (s, a) =>
      s.patchOfferCountryMembership(
        OID,
        { market: 'TH', enabled: true } as never,
        a,
      ),
  ],
  ['approveOffer', (s, a) => s.approveOffer(OID, OID2, a)],
  ['getOfferMemberRateCheck', (s, a) => s.getOfferMemberRateCheck(OID, a)],
  ['getOfferTermsHistory', (s, a) => s.getOfferTermsHistory(OID, a)],
  ['rejectOffer', (s, a) => s.rejectOffer(OID, OID2, 'Wrong rate', a)],
  [
    'releaseQuarantinedConversion',
    (s, a) =>
      s.releaseQuarantinedConversion(
        { conversion_id: 'c-1', note: 'checked' } as never,
        ACTOR,
        a,
      ),
  ],
  [
    'addManualConversion',
    (s, a) =>
      s.addManualConversion(
        {
          offer_id: 1001,
          user: OID,
          sale_amount: 500,
          payout: 25,
          currency: 'thb',
          order_id: 'order-9',
          remark: 'support ticket 412',
        } as never,
        ACTOR,
        a,
      ),
  ],
];

/*
 * L2 of the #5291 review: these four already required the scope but did not
 * check it at run time, so a missing scope failed as a TypeError (500) or,
 * for the export, read before failing. They are guarded like the 33.
 */
const GUARDED_ROWS: readonly Row[] = [
  ['conversionListSummary', (s, a) => s.conversionListSummary({}, a)],
  ['exportConversionList', (s, a) => s.exportConversionList({}, a)],
  [
    'myCashbackUsersMatchedIds',
    (s, a) => s.myCashbackUsersMatchedIds({ search: 'ann' }, a),
  ],
  [
    'updateConversionDataByConversionId',
    (s, a) => s.updateConversionDataByConversionId('c-1', a),
  ],
];

const ALL_ROWS: readonly Row[] = [...ROWS, ...GUARDED_ROWS];

/** Runs a call, sync or async, and returns what it threw (or `undefined`). */
async function outcomeOf(run: () => unknown): Promise<unknown> {
  try {
    await run();
    return undefined;
  } catch (error) {
    return error;
  }
}

function isScopeRefusal(error: unknown): boolean {
  return (
    error instanceof ForbiddenException &&
    error.message === ADMIN_GEO_OUT_OF_SCOPE
  );
}

describe('AdminService: the admin scope is required (#5291)', () => {
  const priorClaimsReady =
    process.env[CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG];

  beforeAll(() => {
    // So addManualConversion reaches its scope check on the head-office row.
    process.env[CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG] = 'true';
  });

  afterAll(() => {
    if (priorClaimsReady === undefined) {
      delete process.env[CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG];
    } else {
      process.env[CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG] =
        priorClaimsReady;
    }
  });

  it('covers the 33 methods that defaulted the scope and the 4 that did not check it', () => {
    expect(ROWS).toHaveLength(33);
    expect(GUARDED_ROWS).toHaveLength(4);
    expect(new Set(ALL_ROWS.map(([name]) => name)).size).toBe(37);
  });

  describe.each([
    ['no scope', undefined],
    ['null', null],
    // L1 of the #5291 review: the helpers read `countrySet` alone, so this
    // would otherwise be read as head office.
    [
      'a country scope that reads every country',
      { scope: { kind: 'country', countryCodes: ['TH'] }, countrySet: 'all' },
    ],
  ])('called with %s', (_label, missing) => {
    it.each(ALL_ROWS)(
      '%s refuses with the out-of-scope 403 and touches nothing',
      async (_name, call) => {
        const { service, touched } = trappedService();
        const error = await outcomeOf(() =>
          call(service, missing as unknown as AdminGeoAccess),
        );
        expect(isScopeRefusal(error)).toBe(true);
        expect(touched).toEqual([]);
      },
    );
  });

  it.each(ALL_ROWS)(
    '%s still runs for head office when HQ_ACCESS is passed',
    async (_name, call) => {
      const { service, touched } = trappedService();
      const error = await outcomeOf(() => call(service, HQ_ACCESS));
      expect(isScopeRefusal(error)).toBe(false);
      expect(touched.length).toBeGreaterThan(0);
    },
  );

  it('updateAllBrandBanner hands its own caller scope to the banner write', async () => {
    // It delegates to updateSpecificPageBanner: a country admin's scope must
    // reach that shared write, which refuses it before anything is read.
    const { service, touched } = trappedService();
    const error = await outcomeOf(() =>
      service.updateAllBrandBanner({} as never, {
        scope: { kind: 'country', countryCodes: ['TH'] },
        countrySet: ['TH'],
      }),
    );
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).message).toBe(
      'Country teams cannot change worldwide brand settings.',
    );
    expect(touched).toEqual([]);
  });

  it('requires the scope on all 33 (type-level)', () => {
    // The directives are the assertion: `tsc --noEmit` covers spec files and
    // fails with TS2578 on an unused '@ts-expect-error' the day any of these
    // takes a default again. Keep every other argument valid, so the missing
    // scope is the only error on its line. Never called.
    function omitTheScope(s: AdminService) {
      return [
        // @ts-expect-error the scope is required
        s.findAll(1, 10, undefined),
        // @ts-expect-error the scope is required
        s.update(OID, {} as never, ACTOR),
        // @ts-expect-error the scope is required
        s.updateRequestWithdraw({} as never, undefined, ACTOR),
        // @ts-expect-error the scope is required
        s.remove(OID, ACTOR),
        // @ts-expect-error the scope is required
        s.getWithdrawAll(
          1,
          10,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
        ),
        // @ts-expect-error the scope is required
        s.getWithdrawSummary(undefined),
        // @ts-expect-error the scope is required
        s.getConversionAll(1, 10, undefined, undefined, undefined, undefined),
        // @ts-expect-error the scope is required
        s.getConversionInWithdraw([1]),
        // @ts-expect-error the scope is required
        s.updateFeeRate({} as never, OID),
        // @ts-expect-error the scope is required
        s.updateOffer(OID, {} as never),
        // @ts-expect-error the scope is required
        s['assertTopBrandOffersEligible']([OID]),
        // @ts-expect-error the scope is required
        s.createCategory('Food', ACTOR),
        // @ts-expect-error the scope is required
        s.updateCategory(OID, {} as never),
        // @ts-expect-error the scope is required
        s.updateUser(OID, '0812345678'),
        // @ts-expect-error the scope is required
        s.getMyCashBackUser(OID),
        // @ts-expect-error the scope is required
        s.listMyCashbackUsers({}),
        // @ts-expect-error the scope is required
        s.myCashbackUsersSummary({}),
        // @ts-expect-error the scope is required
        s.updateBannerHome({} as never),
        // @ts-expect-error the scope is required
        s.updateAllBrandBanner({} as never),
        // @ts-expect-error the scope is required
        s.updateSpecificPageBanner('all-brands', {} as never),
        // @ts-expect-error the scope is required
        s.getDeepLinkList(),
        // @ts-expect-error the scope is required
        s.getCreatedConversions(10, 1),
        // @ts-expect-error the scope is required
        s.getTopBrands(undefined),
        // @ts-expect-error the scope is required
        s.saveTopBrands({ brands: [] }, undefined),
        // @ts-expect-error the scope is required
        s.getLandingRails(undefined),
        // @ts-expect-error the scope is required
        s.saveLandingRails({} as never, undefined),
        // @ts-expect-error the scope is required
        s.patchOfferCountryMembership(OID, {} as never),
        // @ts-expect-error the scope is required
        s.approveOffer(OID, OID2),
        // @ts-expect-error the scope is required
        s.getOfferMemberRateCheck(OID),
        // @ts-expect-error the scope is required
        s.getOfferTermsHistory(OID),
        // @ts-expect-error the scope is required
        s.rejectOffer(OID, OID2, 'Wrong rate'),
        // @ts-expect-error the scope is required
        s.releaseQuarantinedConversion({} as never, ACTOR),
        // @ts-expect-error the scope is required
        s.addManualConversion({} as never, ACTOR),
      ];
    }
    expect(omitTheScope).toEqual(expect.any(Function));
  });
});
