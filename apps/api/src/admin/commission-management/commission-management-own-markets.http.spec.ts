import 'reflect-metadata';
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { SEA_ADMIN_REGION } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import { MongoAdminScopeAdapter } from '../scope/admin-scope.mongo.adapter';
import { CommissionManagementController } from './commission-management.controller';
import { MongoCommissionManagementAdapter } from './commission-management.mongo.adapter';
import { CommissionManagementService } from './commission-management.service';

/*
 * #5465: the Commission page's two writes keep to the admin's own markets.
 *
 * Get best rate (POST /admin/commission-management/fetch-best) asks the
 * partner again and saves the fenced refresh on the program; Save link
 * (PATCH /admin/commission-management/deeplink) replaces the program's app
 * link. Both loaded the program by id and never checked the admin's
 * countries, so a Vietnam approver could change a Thai program's link and
 * make the server write partner data on it. Both now take the rule every
 * other program write takes (`assertOfferWritable` on `tokensFromOffer`): a
 * country team or a region lead writes only a program whose countries all sit
 * in its markets, a worldwide program is head office's or a region lead's,
 * and a program with no country is head office's. A refusal is the usual 403
 * "This record is outside your assigned markets.", the partner is never
 * asked, and the stored program does not change. Head office is unchanged.
 *
 * The real route table, the real RolesGuard, the real ValidationPipe and
 * SanitisedExceptionFilter, the real AdminScopeService over a stand-in region
 * list (a region lead's countries come from its region, as in production) and
 * the real CommissionManagementService, over a stand-in program collection
 * that keeps what is written to it. Only the sign-in is a stand-in: it sets
 * the admin the test names, as AuthAdminGuard does from the database.
 */

const OUT_OF_MARKETS = 'This record is outside your assigned markets.';
const NO_PERMISSION =
  "You don't have permission for this action. Ask an administrator if you need access.";

const TH_PROGRAM = '66f1c2a9e4b07d3a1c5e8b01';
const VN_PROGRAM = '66f1c2a9e4b07d3a1c5e8b02';
const WORLDWIDE_PROGRAM = '66f1c2a9e4b07d3a1c5e8b03';
const TH_VN_PROGRAM = '66f1c2a9e4b07d3a1c5e8b04';
const NO_COUNTRY_PROGRAM = '66f1c2a9e4b07d3a1c5e8b05';
// Stored before `countries_iso`: its countries are only the legacy text.
const LEGACY_TH_PROGRAM = '66f1c2a9e4b07d3a1c5e8b06';
const PH_PROGRAM = '66f1c2a9e4b07d3a1c5e8b07';
const NOT_STORED = '66f1c2a9e4b07d3a1c5e8b99';

const NEW_LINK = 'https://app.gogocash.co/shop/new-link?currency=THB';

function program(
  id: string,
  countries: { countries_iso?: string[]; countries?: string },
  name: string,
): Record<string, unknown> {
  return {
    _id: id,
    offer_id: Number.parseInt(id.slice(-4), 16),
    merchant_id: Number.parseInt(id.slice(-4), 16),
    offer_name: `${name} - CPS`,
    offer_name_display: name,
    lookup_value: name.toLowerCase().replace(/\s+/g, '-'),
    source: 'involve',
    currency: 'THB',
    commissions: [{ Commission: '5%' }],
    commission_store: 3.5,
    commission_tracking: 'CPS',
    tracking_link: `https://track.example/old/${id}`,
    app_deeplink: `https://app.gogocash.co/shop/${id}?currency=THB&affNetwork=involve_asia`,
    disabled: false,
    status: 'approved',
    ...countries,
  };
}

/** The programs we hold, as Mongo stores them. */
const PROGRAMS: ReadonlyArray<Record<string, unknown>> = [
  program(TH_PROGRAM, { countries_iso: ['TH'] }, 'Thai Shop'),
  program(VN_PROGRAM, { countries_iso: ['VN'] }, 'Vietnam Shop'),
  program(
    WORLDWIDE_PROGRAM,
    { countries_iso: ['INTERNATIONAL'] },
    'Worldwide Shop',
  ),
  program(TH_VN_PROGRAM, { countries_iso: ['TH', 'VN'] }, 'Mekong Shop'),
  program(NO_COUNTRY_PROGRAM, { countries_iso: [] }, 'Unplaced Shop'),
  program(LEGACY_TH_PROGRAM, { countries: 'Thailand' }, 'Legacy Thai Shop'),
  program(PH_PROGRAM, { countries_iso: ['PH'] }, 'Philippine Shop'),
];

/** Who signs in, by the test's `x-test-admin` header. */
const ADMINS: Record<string, { sub: string; role: string; scope: unknown }> = {
  'hq-approver': {
    sub: '66f000000000000000000b01',
    role: 'approver',
    scope: { kind: 'hq' },
  },
  'th-approver': {
    sub: '66f000000000000000000b02',
    role: 'approver',
    scope: { kind: 'country', countryCodes: ['TH'] },
  },
  'vn-approver': {
    sub: '66f000000000000000000b03',
    role: 'approver',
    scope: { kind: 'country', countryCodes: ['VN'] },
  },
  'th-super-admin': {
    sub: '66f000000000000000000b04',
    role: 'super_admin',
    scope: { kind: 'country', countryCodes: ['TH'] },
  },
  // A region lead: its countries come from the region, not from the token.
  'mekong-lead': {
    sub: '66f000000000000000000b05',
    role: 'admin',
    scope: { kind: 'region', regionIds: ['mekong'] },
  },
  'no-country-approver': {
    sub: '66f000000000000000000b06',
    role: 'approver',
    scope: { kind: 'country', countryCodes: [] },
  },
  'th-support': {
    sub: '66f000000000000000000b07',
    role: 'support',
    scope: { kind: 'country', countryCodes: ['TH'] },
  },
};

const REGIONS = [
  { slug: 'mekong', label: 'Mekong', countryCodes: ['TH', 'VN'] },
  SEA_ADMIN_REGION,
];

/** One condition of a Mongo filter, for the operators the list sends. */
function matches(value: unknown, condition: unknown): boolean {
  if (condition && typeof condition === 'object' && !Array.isArray(condition)) {
    const ops = condition as Record<string, unknown>;
    if ('$ne' in ops) return value !== ops.$ne;
    if ('$in' in ops) {
      const wanted = ops.$in as unknown[];
      return Array.isArray(value)
        ? value.some((entry) => wanted.includes(entry))
        : wanted.includes(value);
    }
  }
  return Array.isArray(value) ? value.includes(condition) : value === condition;
}

function matchesFilter(
  row: Record<string, unknown>,
  filter: Record<string, unknown>,
): boolean {
  return Object.entries(filter).every(([field, condition]) =>
    field === '$or'
      ? (condition as Record<string, unknown>[]).some((branch) =>
          matchesFilter(row, branch),
        )
      : matches(row[field], condition),
  );
}

describe("Commission page writes: the admin's own markets (#5465)", () => {
  let app: INestApplication;
  /** The collection as it stands; reset from PROGRAMS before each test. */
  let stored: Map<string, Record<string, unknown>>;
  const snapshot = () =>
    Object.fromEntries(
      [...stored].map(([id, row]) => [id, structuredClone(row)]),
    );

  const findById = jest.fn((id: unknown) => {
    const run = async () => {
      const row = stored.get(String(id));
      return row ? structuredClone(row) : null;
    };
    const chain = {
      lean: () => chain,
      exec: run,
      then: <R>(
        resolve: (value: Record<string, unknown> | null) => R,
        reject?: (reason: unknown) => R,
      ) => run().then(resolve, reject),
    };
    return chain;
  });
  const updateOne = jest.fn(
    async (
      filter: { _id: unknown },
      update: { $set: Record<string, unknown> },
    ) => {
      const row = stored.get(String(filter._id));
      if (row) Object.assign(row, structuredClone(update.$set));
      return { acknowledged: true, matchedCount: row ? 1 : 0 };
    },
  );
  const find = jest.fn((filter: Record<string, unknown>) => ({
    sort: () => ({
      limit: () => ({
        lean: async () =>
          [...stored.values()]
            .filter((row) => matchesFilter(row, filter))
            .map((row) => structuredClone(row)),
      }),
    }),
  }));
  /** Every other way to reach the collection: none may run. */
  const otherCalls = {
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
    findByIdAndUpdate: jest.fn(),
    updateMany: jest.fn(),
    replaceOne: jest.fn(),
    bulkWrite: jest.fn(),
    insertMany: jest.fn(),
    create: jest.fn(),
    deleteOne: jest.fn(),
    aggregate: jest.fn(),
  };
  // The partner answers 4.2857%, a rate a round would push up.
  const refreshOffer = jest.fn(async (offer: Record<string, unknown>) => ({
    commissions: [{ Commission: '4.2857%' }],
    tracking_link: `https://track.example/fresh/${String(offer._id)}`,
    commission_tracking: 'CPS',
  }));
  const registry = {
    providerFor: jest.fn((source: string) =>
      source === 'involve'
        ? { source: 'involve', isEnabled: () => true, refreshOffer }
        : null,
    ),
  };
  const service = new CommissionManagementService(
    new MongoCommissionManagementAdapter({
      findById,
      updateOne,
      find,
      ...otherCalls,
    } as never),
    registry as never,
  );
  const regionModel = {
    find: () => ({
      sort: () => ({ lean: () => ({ exec: async () => REGIONS }) }),
    }),
    updateOne: () => ({ exec: async () => ({ acknowledged: true }) }),
  };
  const userAdminModel = {
    findById: () => ({ lean: () => ({ exec: async () => null }) }),
  };
  const scope = new AdminScopeService(
    new MongoAdminScopeAdapter(regionModel as never, userAdminModel as never),
  );

  beforeAll(async () => {
    const signedIn = {
      canActivate: (context: ExecutionContext) => {
        const req = context.switchToHttp().getRequest<{
          headers: Record<string, string | undefined>;
          user?: unknown;
        }>();
        const admin = ADMINS[req.headers['x-test-admin'] ?? ''];
        req.user = {
          sub: admin.sub,
          username: `${req.headers['x-test-admin']}@gogocash.co`,
          role: admin.role,
          scope: admin.scope,
        };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [CommissionManagementController],
      providers: [
        Reflector,
        { provide: CommissionManagementService, useValue: service },
        { provide: AdminScopeService, useValue: scope },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(signedIn)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new SanitisedExceptionFilter());
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    stored = new Map(
      PROGRAMS.map((row) => [String(row._id), structuredClone(row)]),
    );
  });

  const getBestRate = (
    admin: string,
    offerId: string,
    affiliateNetworkId = 'involve_asia',
  ) =>
    request(app.getHttpServer())
      .post('/admin/commission-management/fetch-best')
      .set('x-test-admin', admin)
      .send({ offerId, affiliateNetworkId });

  const saveLink = (admin: string, offerId: string, deeplink = NEW_LINK) =>
    request(app.getHttpServer())
      .patch('/admin/commission-management/deeplink')
      .set('x-test-admin', admin)
      .send({ offerId, deeplink });

  const listPrograms = (admin: string) =>
    request(app.getHttpServer())
      .get('/admin/commission-management/brands')
      .set('x-test-admin', admin);

  /** What the client gets for a refusal: the status and the words, no code. */
  const refusal = (message: string, path: string) => ({
    statusCode: 403,
    message,
    timestamp: expect.any(String),
    path,
  });
  const BEST_PATH = '/admin/commission-management/fetch-best';
  const LINK_PATH = '/admin/commission-management/deeplink';

  /** The program ids the partner was asked about, in order. */
  const askedOfPartner = () =>
    refreshOffer.mock.calls.map(([offer]) => String(offer._id));

  /** Nothing but the one program read reached the collection. */
  const expectNoOtherCall = () => {
    for (const [name, call] of Object.entries(otherCalls)) {
      expect([name, call.mock.calls.length]).toEqual([name, 0]);
    }
  };

  /** A refused request read the program once, asked nothing and wrote nothing. */
  const expectRefusedUntouched = (
    before: ReturnType<typeof snapshot>,
    reads: number,
  ) => {
    expect(findById).toHaveBeenCalledTimes(reads);
    expect(refreshOffer).not.toHaveBeenCalled();
    expect(updateOne).not.toHaveBeenCalled();
    expectNoOtherCall();
    expect(snapshot()).toEqual(before);
  };

  describe('head office', () => {
    it("gets the best rate of another market's program: the partner is asked and its refresh is saved", async () => {
      const response = await getBestRate('hq-approver', VN_PROGRAM);

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({
        offerName: 'Vietnam Shop',
        affiliateNetworkId: 'involve_asia',
        partnerRates: ['4.2857%'],
      });
      expect(askedOfPartner()).toEqual([VN_PROGRAM]);
      expect(stored.get(VN_PROGRAM)).toMatchObject({
        commissions: [{ Commission: '4.2857%' }],
        tracking_link: `https://track.example/fresh/${VN_PROGRAM}`,
      });
    });

    it('saves the link of a program in any market, a worldwide program and a program with no country', async () => {
      for (const id of [VN_PROGRAM, WORLDWIDE_PROGRAM, NO_COUNTRY_PROGRAM]) {
        const response = await saveLink('hq-approver', id, `${NEW_LINK}#${id}`);
        expect([id, response.status]).toEqual([id, 200]);
        expect(response.body).toEqual({
          success: true,
          data: { offerId: id, deeplink: `${NEW_LINK}#${id}` },
        });
        expect(stored.get(id)?.app_deeplink).toBe(`${NEW_LINK}#${id}`);
      }
    });
  });

  // #5491: Get best rate answers with the partner rate exactly as the
  // member-rate limit reads it, never cut or rounded. The admin's Auto mode
  // takes the fee off it once and cuts the result, which is then the limit
  // (partner x 70%, cut): 2.99 for 4.2857%. A rounded 4.29 gave 3.00 (#5465).
  it('answers a 4.2857% partner rate as 4.2857, never cut or rounded', async () => {
    const response = await getBestRate('th-approver', TH_PROGRAM);

    expect(response.status).toBe(201);
    expect(response.body.bestRatePercent).toBe(4.2857);
  });

  describe('a country approver in its own market', () => {
    it('gets the best rate and saves the link of a program in its market', async () => {
      const best = await getBestRate('th-approver', TH_PROGRAM);
      const saved = await saveLink('th-approver', TH_PROGRAM);

      expect([best.status, saved.status]).toEqual([201, 200]);
      expect(askedOfPartner()).toEqual([TH_PROGRAM]);
      expect(stored.get(TH_PROGRAM)).toMatchObject({
        commissions: [{ Commission: '4.2857%' }],
        app_deeplink: NEW_LINK,
      });
    });

    it('reads a program stored before `countries_iso` by its countries text', async () => {
      const best = await getBestRate('th-approver', LEGACY_TH_PROGRAM);
      const saved = await saveLink('th-approver', LEGACY_TH_PROGRAM);

      expect([best.status, saved.status]).toEqual([201, 200]);
      expect(stored.get(LEGACY_TH_PROGRAM)?.app_deeplink).toBe(NEW_LINK);
    });
  });

  describe("another market's program", () => {
    it('refuses a Vietnam approver Get best rate on a Thai program: the market words, the partner is never asked and the program is unchanged', async () => {
      const before = snapshot();

      const response = await getBestRate('vn-approver', TH_PROGRAM);

      expect(response.status).toBe(403);
      expect(response.body).toEqual(refusal(OUT_OF_MARKETS, BEST_PATH));
      expectRefusedUntouched(before, 1);
    });

    it('refuses a Vietnam approver Save link on a Thai program: the market words, and the stored link is unchanged', async () => {
      const before = snapshot();

      const response = await saveLink('vn-approver', TH_PROGRAM);

      expect(response.status).toBe(403);
      expect(response.body).toEqual(refusal(OUT_OF_MARKETS, LINK_PATH));
      expectRefusedUntouched(before, 1);
      expect(stored.get(TH_PROGRAM)?.app_deeplink).toBe(
        `https://app.gogocash.co/shop/${TH_PROGRAM}?currency=THB&affNetwork=involve_asia`,
      );
    });

    it('holds a country Super Admin to its own markets too', async () => {
      const before = snapshot();

      const best = await getBestRate('th-super-admin', VN_PROGRAM);
      const saved = await saveLink('th-super-admin', VN_PROGRAM);

      expect([best.status, saved.status]).toEqual([403, 403]);
      expect(best.body).toEqual(refusal(OUT_OF_MARKETS, BEST_PATH));
      expect(saved.body).toEqual(refusal(OUT_OF_MARKETS, LINK_PATH));
      expectRefusedUntouched(before, 2);
    });

    it('refuses an admin whose assignment holds no country, even on a Thai program', async () => {
      const before = snapshot();

      const best = await getBestRate('no-country-approver', TH_PROGRAM);
      const saved = await saveLink('no-country-approver', TH_PROGRAM);

      expect([best.status, saved.status]).toEqual([403, 403]);
      expectRefusedUntouched(before, 2);
    });

    it('gives the market words before the network words: a refusal says nothing about the program', async () => {
      const before = snapshot();

      const response = await getBestRate('vn-approver', TH_PROGRAM, 'optimise');

      expect(response.status).toBe(403);
      expect(response.body).toEqual(refusal(OUT_OF_MARKETS, BEST_PATH));
      expectRefusedUntouched(before, 1);
    });
  });

  describe('a program in several countries, worldwide, or in none', () => {
    it('refuses a country approver a program also sold in another of its countries, a worldwide program and a program with no country', async () => {
      const before = snapshot();

      for (const id of [TH_VN_PROGRAM, WORLDWIDE_PROGRAM, NO_COUNTRY_PROGRAM]) {
        const best = await getBestRate('th-approver', id);
        const saved = await saveLink('th-approver', id);
        expect([id, best.status, saved.status]).toEqual([id, 403, 403]);
        expect(best.body).toEqual(refusal(OUT_OF_MARKETS, BEST_PATH));
        expect(saved.body).toEqual(refusal(OUT_OF_MARKETS, LINK_PATH));
      }

      expectRefusedUntouched(before, 6);
    });

    it('lets a region lead write a program in its countries and a worldwide program', async () => {
      for (const id of [
        TH_PROGRAM,
        VN_PROGRAM,
        TH_VN_PROGRAM,
        WORLDWIDE_PROGRAM,
      ]) {
        const best = await getBestRate('mekong-lead', id);
        const saved = await saveLink('mekong-lead', id, `${NEW_LINK}#${id}`);
        expect([id, best.status, saved.status]).toEqual([id, 201, 200]);
        expect(stored.get(id)?.app_deeplink).toBe(`${NEW_LINK}#${id}`);
      }

      expect(askedOfPartner()).toEqual([
        TH_PROGRAM,
        VN_PROGRAM,
        TH_VN_PROGRAM,
        WORLDWIDE_PROGRAM,
      ]);
    });

    it('refuses a region lead a program outside its region and a program with no country', async () => {
      const before = snapshot();

      for (const id of [PH_PROGRAM, NO_COUNTRY_PROGRAM]) {
        const best = await getBestRate('mekong-lead', id);
        const saved = await saveLink('mekong-lead', id);
        expect([id, best.status, saved.status]).toEqual([id, 403, 403]);
      }

      expectRefusedUntouched(before, 4);
    });
  });

  it('answers a program we do not hold with Not found, for head office and a country approver alike, and writes nothing', async () => {
    for (const admin of ['hq-approver', 'th-approver']) {
      const best = await getBestRate(admin, NOT_STORED);
      const saved = await saveLink(admin, NOT_STORED);
      expect([admin, best.status, saved.status]).toEqual([admin, 404, 404]);
      expect(best.body.message).toBe('Offer not found');
    }

    expect(refreshOffer).not.toHaveBeenCalled();
    expect(updateOne).not.toHaveBeenCalled();
  });

  it('gives a support admin the role refusal on both writes first, and reads no program', async () => {
    const best = await getBestRate('th-support', TH_PROGRAM);
    const saved = await saveLink('th-support', TH_PROGRAM);

    expect([best.status, saved.status]).toEqual([403, 403]);
    expect(best.body).toEqual(refusal(NO_PERMISSION, BEST_PATH));
    expect(saved.body).toEqual(refusal(NO_PERMISSION, LINK_PATH));
    expect(findById).not.toHaveBeenCalled();
    expect(updateOne).not.toHaveBeenCalled();
  });

  // The list is unchanged: it still shows a country team the programs of its
  // markets and the worldwide ones, so a worldwide program is listed for a
  // Thai approver while its writes stay with head office and region leads.
  it("still lists only a country approver's markets and the worldwide programs, and every program for head office", async () => {
    const thai = await listPrograms('th-approver');
    const hq = await listPrograms('hq-approver');

    expect([thai.status, hq.status]).toEqual([200, 200]);
    expect(
      (thai.body.data as { id: string }[]).map((row) => row.id).sort(),
    ).toEqual([TH_PROGRAM, WORLDWIDE_PROGRAM, TH_VN_PROGRAM].sort());
    expect(
      (hq.body.data as { id: string }[]).map((row) => row.id).sort(),
    ).toEqual(PROGRAMS.map((row) => String(row._id)).sort());
  });
});
