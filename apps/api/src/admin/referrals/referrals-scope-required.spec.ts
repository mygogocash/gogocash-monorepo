import { ForbiddenException } from '@nestjs/common';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { ReferralsController } from './referrals.controller';
import { ReferralsService } from './referrals.service';

/*
 * #5291 (the "both services" half of the #4794 review's LOW-3): every
 * ReferralsService method that takes the admin's geo scope requires it. A
 * call that arrives without one is refused with the out-of-scope 403 before
 * any model or service is touched, and is never read as head office. The
 * controller hands each of them the scope it resolved from the request, and
 * without the scope service it refuses instead of reading as head office.
 *
 * Every constructor dependency of the service is a trap: reading any
 * property of it is recorded, and calling what it returns throws
 * `DependencyReached`.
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
  const deps = Array.from({ length: 16 }, (_, i) => trap(`dep${i}`));
  const Ctor = ReferralsService as unknown as new (
    ...args: unknown[]
  ) => ReferralsService;
  const service = new Ctor(...deps);
  touched.length = 0;
  return { service, touched };
}

const OID = '507f1f77bcf86cd799439011';
const OID2 = '507f1f77bcf86cd799439012';

type Row = readonly [
  name: string,
  call: (service: ReferralsService, access: AdminGeoAccess) => unknown,
];

/** One row per method; `access` sits where each signature takes it. */
const ROWS: readonly Row[] = [
  ['listUnpaid', (s, a) => s.listUnpaid({}, a)],
  ['getFunnel', (s, a) => s.getFunnel({}, a)],
  ['findAll', (s, a) => s.findAll({} as never, a)],
  ['getReceipt', (s, a) => s.getReceipt(OID, a)],
  ['listReferralClaims', (s, a) => s.listReferralClaims({} as never, a)],
  [
    'decideReferralClaim',
    (s, a) =>
      s.decideReferralClaim(
        OID,
        { adminId: OID2, approve: false, friendId: null, reason: 'No proof' },
        a,
      ),
  ],
  ['getFriendJourney', (s, a) => s.getFriendJourney(OID, a)],
  [
    'getInviteCodeJourneys',
    (s, a) => s.getInviteCodeJourneys({ code: 'ABC123' } as never, a),
  ],
  ['getUserSummary', (s, a) => s.getUserSummary(OID, {} as never, a)],
  ['getInsights', (s, a) => s.getInsights({}, a)],
  ['listPayouts', (s, a) => s.listPayouts({} as never, a)],
  ['referralPayoutsSummary', (s, a) => s.referralPayoutsSummary({}, a)],
];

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

describe('ReferralsService: the admin scope is required (#5291)', () => {
  it('covers all 12 methods that take the scope', () => {
    expect(ROWS).toHaveLength(12);
    expect(new Set(ROWS.map(([name]) => name)).size).toBe(12);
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
    it.each(ROWS)(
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

  it.each(ROWS)(
    '%s still runs for head office when HQ_ACCESS is passed',
    async (_name, call) => {
      const { service, touched } = trappedService();
      const error = await outcomeOf(() => call(service, HQ_ACCESS));
      expect(isScopeRefusal(error)).toBe(false);
      expect(touched.length).toBeGreaterThan(0);
    },
  );

  it('requires the scope on all 12 (type-level)', () => {
    // The directives are the assertion: `tsc --noEmit` covers spec files and
    // fails with TS2578 on an unused '@ts-expect-error' the day any of these
    // takes a default again. Keep every other argument valid, so the missing
    // scope is the only error on its line. Never called.
    function omitTheScope(s: ReferralsService) {
      return [
        // @ts-expect-error the scope is required
        s.listUnpaid({}),
        // @ts-expect-error the scope is required
        s.getFunnel({}),
        // @ts-expect-error the scope is required
        s.findAll({} as never),
        // @ts-expect-error the scope is required
        s.getReceipt(OID),
        // @ts-expect-error the scope is required
        s.listReferralClaims({} as never),
        // @ts-expect-error the scope is required
        s.decideReferralClaim(OID, {} as never),
        // @ts-expect-error the scope is required
        s.getFriendJourney(OID),
        // @ts-expect-error the scope is required
        s.getInviteCodeJourneys({} as never),
        // @ts-expect-error the scope is required
        s.getUserSummary(OID, {} as never),
        // @ts-expect-error the scope is required
        s.getInsights({}),
        // @ts-expect-error the scope is required
        s.listPayouts({} as never),
        // @ts-expect-error the scope is required
        s.referralPayoutsSummary({}),
      ];
    }
    expect(omitTheScope).toEqual(expect.any(Function));
  });
});

describe('ReferralsController: each read gets the request scope (#5291)', () => {
  const REQ = { user: { sub: OID2, role: 'approver' } };
  const COUNTRY: AdminGeoAccess = {
    scope: { kind: 'country', countryCodes: ['TH'] },
    countrySet: ['TH'],
  };

  type Handler = readonly [
    route: string,
    method: keyof ReferralsService,
    run: (controller: ReferralsController) => Promise<unknown>,
  ];

  /** Every handler here that reads the admin's scope. */
  const HANDLERS: readonly Handler[] = [
    ['GET referrals', 'findAll', (c) => c.findAll({} as never, REQ as never)],
    [
      'GET referral-payouts',
      'listPayouts',
      (c) => c.listPayouts({} as never, REQ as never),
    ],
    [
      'GET referral-payouts/summary',
      'referralPayoutsSummary',
      (c) => c.listPayoutsSummary({} as never, REQ as never),
    ],
    [
      'GET referral-unpaid',
      'listUnpaid',
      (c) => c.listUnpaid({} as never, REQ as never),
    ],
    [
      'GET referral-insights',
      'getInsights',
      (c) => c.getInsights({} as never, REQ as never),
    ],
    [
      'GET referral-funnel',
      'getFunnel',
      (c) => c.getFunnel({} as never, REQ as never),
    ],
    [
      'GET referral-funnel/journeys',
      'getInviteCodeJourneys',
      (c) => c.getInviteCodeJourneys({ code: 'ABC123' } as never, REQ as never),
    ],
    [
      'GET referrals/user/:userId',
      'getUserSummary',
      (c) => c.getUserSummary(OID, {} as never, REQ as never),
    ],
    [
      'GET referral-claims',
      'listReferralClaims',
      (c) => c.listReferralClaims({} as never, REQ as never),
    ],
    [
      'POST referral-claims/:claimId/decide',
      'decideReferralClaim',
      (c) =>
        c.decideReferralClaim(OID, { approve: false } as never, REQ as never),
    ],
    [
      'GET referrals/:friendId/journey',
      'getFriendJourney',
      (c) => c.getFriendJourney(OID, REQ as never),
    ],
    [
      'GET referrals/:friendId/receipt',
      'getReceipt',
      (c) => c.getReceipt(OID, REQ as never),
    ],
  ];

  function serviceFake() {
    const answer = {
      data: [],
      meta: { page: 1, limit: 20, total: 0 },
      items: [],
      total: 0,
    };
    const fns = Object.fromEntries(
      HANDLERS.map(([, method]) => [method, jest.fn(async () => answer)]),
    ) as Record<string, jest.Mock>;
    fns.getInviteCodeJourneys = jest.fn(async () => ({
      answer: { journeys: [], total: 0 },
      inviterId: null,
    }));
    return fns;
  }

  it('covers all 12 handlers that read the scope', () => {
    expect(HANDLERS).toHaveLength(12);
    expect(new Set(HANDLERS.map(([, method]) => method)).size).toBe(12);
  });

  it.each(HANDLERS)(
    '%s, without the scope service, refuses with 403 and reads nothing',
    async (_route, _method, run) => {
      const service = serviceFake();
      const controller = new ReferralsController(
        service as never,
        { appendRead: jest.fn(async () => undefined) } as never,
      );
      const error = await outcomeOf(() => run(controller));
      expect(error).toBeInstanceOf(ForbiddenException);
      for (const fn of Object.values(service)) {
        expect(fn).not.toHaveBeenCalled();
      }
    },
  );

  it.each(HANDLERS)(
    '%s hands the service the scope resolved from that request',
    async (_route, method, run) => {
      const service = serviceFake();
      const resolveFromRequest = jest.fn(async () => COUNTRY);
      const controller = new ReferralsController(
        service as never,
        { appendRead: jest.fn(async () => undefined) } as never,
        { resolveFromRequest } as never,
      );
      await run(controller);
      expect(resolveFromRequest).toHaveBeenCalledWith(REQ);
      const calls = service[method].mock.calls;
      expect(calls).toHaveLength(1);
      expect(calls[0].at(-1)).toBe(COUNTRY);
    },
  );
});
