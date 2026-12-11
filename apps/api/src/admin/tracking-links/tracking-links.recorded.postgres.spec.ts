import path from 'node:path';

import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  checkEveryStepReplayed,
  hexOf,
  installAdminF7AppGlobals,
  replayAdminF7Http,
  startAdminF7Pg,
  type AdminF7PgContext,
} from 'src/admin/admin-f7-pg.kit';
import { insertAdminF7OfferRow } from 'src/admin/admin-f7-offers.kit';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminRoleService } from 'src/admin/roles/admin-role.service';
import { AdminRolesPort } from 'src/admin/roles/admin-roles.port';
import { PostgresAdminRolesAdapter } from 'src/admin/roles/admin-roles.postgres.adapter';
import { AdminScopePort } from 'src/admin/scope/admin-scope.port';
import { PostgresAdminScopeAdapter } from 'src/admin/scope/admin-scope.postgres.adapter';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { AdminAccountsPort } from 'src/admin/user-admin/admin-accounts.port';
import { PostgresAdminAccountsAdapter } from 'src/admin/user-admin/admin-accounts.postgres.adapter';
import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { CountriesPort } from 'src/countries/countries.port';
import { PostgresCountriesAdapter } from 'src/countries/countries.postgres.adapter';
import { CountriesService } from 'src/countries/countries.service';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import {
  RECORDED_HQ_ADMIN,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { UserReadPort } from 'src/user/user-read.port';
import { PostgresUserReadAdapter } from 'src/user/user-read.postgres.adapter';

import { TrackingLinksController } from './tracking-links.controller';
import { TrackingLinksPort } from './tracking-links.port';
import { PostgresTrackingLinksAdapter } from './tracking-links.postgres.adapter';
import { TrackingLinksService } from './tracking-links.service';

const skipReason = postgresTestSkipReason();
const describePg = skipReason ? describe.skip : describe;

const ROUTE = '/admin/tracking-links';
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');

/** A fixed ObjectId: `kind` 1 members, 2 links. */
const idOf = (kind: number, n: number) =>
  new Types.ObjectId(`66a2${kind}000000000000${String(n).padStart(7, '0')}`);
const member = (n: number) => idOf(1, n);
const link = (n: number) => idOf(2, n);

const caller: Record<string, unknown> = structuredClone(RECORDED_HQ_ADMIN);
const resetCaller = () => {
  for (const key of Object.keys(caller)) delete caller[key];
  Object.assign(caller, structuredClone(RECORDED_HQ_ADMIN));
};

const get = (path: string): RecordedRequest => ({ method: 'GET', path });

describePg('admin tracking links, recorded responses (postgres, #6424)', () => {
  jest.setTimeout(120_000);
  let ctx: AdminF7PgContext;
  let app: INestApplication;
  let adapter: PostgresTrackingLinksAdapter;
  let activityAdapter: PostgresAdminActivityAdapter;
  const replayed = new Set<string>();
  const dir = path.join(
    __dirname,
    '../../test-support/recorded/admin-tracking-links',
  );
  const replay = (name: string, req: RecordedRequest) =>
    replayAdminF7Http(app, dir, name, req, replayed, {
      ignoreEtag: true,
      ignoreVersionKey: true,
    });

  let clockStep = 0;

  beforeAll(async () => {
    jest.useFakeTimers({
      now: RECORDED_AT,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    ctx = await startAdminF7Pg('admin_tracking_links');
    adapter = new PostgresTrackingLinksAdapter(ctx.pool, ctx.schema);
    activityAdapter = new PostgresAdminActivityAdapter(ctx.pool, ctx.schema);

    const moduleRef = await Test.createTestingModule({
      controllers: [TrackingLinksController],
      providers: [
        TrackingLinksService,
        { provide: TrackingLinksPort, useValue: adapter },
        {
          provide: UserReadPort,
          useValue: new PostgresUserReadAdapter(ctx.pool, ctx.schema),
        },
        AdminActivityService,
        { provide: AdminActivityPort, useValue: activityAdapter },
        AdminScopeService,
        {
          provide: AdminScopePort,
          useValue: new PostgresAdminScopeAdapter(ctx.pool, ctx.schema),
        },
        AdminRoleService,
        {
          provide: AdminRolesPort,
          useValue: new PostgresAdminRolesAdapter(ctx.pool, ctx.schema),
        },
        CountriesService,
        {
          provide: CountriesPort,
          useValue: new PostgresCountriesAdapter(ctx.pool, ctx.schema),
        },
        {
          provide: AdminAccountsPort,
          useValue: new PostgresAdminAccountsAdapter(ctx.pool, ctx.schema),
        },
        RolesGuard,
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue({
        canActivate: (context: {
          switchToHttp: () => {
            getRequest: () => { user?: unknown };
          };
        }) => {
          context.switchToHttp().getRequest().user = caller;
          return true;
        },
      })
      .overrideGuard(AdminForwarderGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RateLimitGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(WebMcpBudgetGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    installAdminF7AppGlobals(app);
    await app.init();

    const at = (iso: string) => new Date(iso);
    const createdAt = at('2026-11-01T00:00:00.000Z');
    const seeded = (n: number, extra: Record<string, unknown>) => ({
      _id: member(n),
      id_firebase: `synthetic-firebase-${n}`,
      email: `synthetic-${n}@example.invalid`,
      ...extra,
    });
    const usersTbl = pgTable('users', ctx.schema);
    for (const u of [
      seeded(1, { username: 'synthetic-user-1', market: 'TH' }),
      seeded(2, { market: 'TH' }),
      seeded(3, { market: 'VN' }),
      seeded(4, {}),
    ]) {
      await ctx.db.execute(
        pgSql`INSERT INTO ${usersTbl} (
            id, id_firebase, email, username, market, created_at, updated_at
          ) VALUES (
            ${hexOf(u._id as Types.ObjectId)},
            ${String(u.id_firebase)},
            ${String(u.email)},
            ${((u as Record<string, unknown>).username as string | undefined) ?? null},
            ${((u as Record<string, unknown>).market as string | undefined) ?? null},
            ${createdAt},
            ${createdAt}
          )`,
      );
    }

    const offerRows = [
      {
        _id: idOf(3, 1),
        offer_id: 5001,
        offer_name: 'Synthetic Offer 5001',
        source: 'involve',
      },
      { _id: idOf(3, 2), offer_id: 5002, source: 'involve' },
      {
        _id: idOf(3, 3),
        offer_id: 5003,
        offer_name: 'Synthetic Offer 5003',
        source: 'involve',
      },
    ];
    let seq = 0;
    for (const o of offerRows) {
      seq += 1;
      await insertAdminF7OfferRow(ctx, o, seq);
    }

    const dlTbl = pgTable('deeplinks', ctx.schema);
    const deeplinks: Array<Record<string, unknown>> = [
      {
        _id: link(1),
        user_id: member(1),
        offer_id: 5001,
        merchant_id: 1,
        deeplink: 'https://example.invalid/t/1',
        source: 'involve',
        click_date: [
          at('2026-11-12T02:00:00.000Z'),
          at('2026-11-10T01:00:00.000Z'),
        ],
        createdAt,
        updatedAt: at('2026-11-12T02:00:00.000Z'),
      },
      {
        _id: link(2),
        user_id: member(1),
        offer_id: 5002,
        merchant_id: 1,
        deeplink: 'https://example.invalid/t/2',
        source: 'optimise',
        createdAt,
        updatedAt: at('2026-11-14T00:00:00.000Z'),
      },
      {
        _id: link(3),
        user_id: member(2),
        offer_id: 5001,
        merchant_id: 1,
        deeplink: 'https://example.invalid/t/3',
        click_date: [],
        createdAt,
        updatedAt: at('2026-11-08T00:00:00.000Z'),
      },
      {
        _id: link(4),
        user_id: member(2),
        offer_id: 5099,
        merchant_id: 2,
        deeplink: 'https://example.invalid/t/4',
        source: 'involve',
        createdAt,
        updatedAt: at('2026-11-13T00:00:00.000Z'),
      },
      {
        _id: link(5),
        user_id: member(3),
        offer_id: 5001,
        merchant_id: 3,
        deeplink: 'https://example.invalid/t/5',
        source: 'accesstrade',
        createdAt,
        updatedAt: at('2026-11-09T00:00:00.000Z'),
      },
      {
        _id: link(6),
        user_id: member(4),
        merchant_id: 4,
        deeplink: 'https://example.invalid/t/6',
        source: 'involve',
        createdAt,
        updatedAt: at('2026-11-11T00:00:00.000Z'),
      },
      {
        _id: link(7),
        user_id: member(9),
        offer_id: 5002,
        merchant_id: 5,
        deeplink: 'https://example.invalid/t/7',
        source: 'involve',
        createdAt,
        updatedAt: at('2026-11-07T00:00:00.000Z'),
      },
      {
        _id: link(8),
        user_id: member(1),
        offer_id: 5001,
        merchant_id: 6,
        deeplink: 'https://example.invalid/t/8',
        source: 'involve_xtra_click',
        click_date: [at('2026-11-10T03:00:00.000Z')],
        createdAt,
        updatedAt: at('2026-11-10T00:00:00.000Z'),
      },
      {
        _id: link(9),
        user_id: member(2),
        offer_id: 5002,
        merchant_id: 7,
        source: 'involve',
      },
    ];
    for (const d of deeplinks) {
      const hasClick = Array.isArray(d.click_date);
      await ctx.db.execute(
        pgSql`INSERT INTO ${dlTbl} (
            id, user_id, user_id_kind, offer_id, offer_id_kind, merchant_id,
            deeplink, source, source_kind, click_date, click_date_kind,
            created_at, updated_at
          ) VALUES (
            ${hexOf(d._id as Types.ObjectId)},
            ${hexOf(d.user_id as Types.ObjectId)},
            'objectid',
            ${typeof d.offer_id === 'number' ? d.offer_id : null},
            ${typeof d.offer_id === 'number' ? 'number' : null},
            ${typeof d.merchant_id === 'number' ? d.merchant_id : null},
            ${(d.deeplink as string | undefined) ?? null},
            ${(d.source as string | undefined) ?? null},
            ${typeof d.source === 'string' ? 'string' : null},
            ${hasClick ? (d.click_date as Date[]) : null}::timestamptz[],
            ${hasClick ? 'array' : null},
            ${(d.createdAt as Date | undefined) ?? null},
            ${(d.updatedAt as Date | undefined) ?? null}
          )`,
      );
    }
  });

  afterAll(async () => {
    jest.useRealTimers();
    try {
      checkEveryStepReplayed(replayed, dir);
    } finally {
      await app?.close();
      await ctx?.close();
    }
  });

  beforeEach(() => {
    clockStep += 1;
    jest.setSystemTime(new Date(RECORDED_AT.getTime() + clockStep * 60_000));
    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };
    objectId.PROCESS_UNIQUE = new Uint8Array([6, 4, 0, 2, 9]);
    objectId.index = 0;
  });

  afterEach(() => {
    resetCaller();
  });

  const asHeadOffice = (name: string, path: string) =>
    it(name, () => replay(name, get(path)));

  const asCountries = (name: string, countryCodes: string[], path: string) =>
    it(name, async () => {
      caller.scope = { kind: 'country', countryCodes };
      await replay(name, get(path));
    });

  asHeadOffice('01-list-default-page-newest-first', ROUTE);
  asHeadOffice('02-list-second-page-of-three', `${ROUTE}?page=2&limit=3`);
  asHeadOffice('03-list-negative-page-reads-as-one', `${ROUTE}?page=-3`);
  asHeadOffice('04-list-limit-zero-reads-as-twenty', `${ROUTE}?limit=0`);
  asHeadOffice('05-list-limit-over-max-reads-as-100', `${ROUTE}?limit=101`);
  asHeadOffice('06-list-negative-limit-reads-as-one', `${ROUTE}?limit=-5`);
  asHeadOffice('07-list-page-text-is-refused', `${ROUTE}?page=abc`);
  asHeadOffice('08-list-limit-text-is-refused', `${ROUTE}?limit=abc`);
  asHeadOffice(
    '09-search-by-source-name-any-case',
    `${ROUTE}?search=%20Optimise%20`,
  );
  asHeadOffice(
    '10-search-by-member-id',
    `${ROUTE}?search=${member(1).toHexString()}`,
  );
  asHeadOffice('11-search-by-part-of-an-email', `${ROUTE}?search=SYNTHETIC-3`);
  asHeadOffice(
    '12-search-that-matches-nothing',
    `${ROUTE}?search=no-such-text`,
  );
  asHeadOffice(
    '13-user-id-filter',
    `${ROUTE}?userId=${member(1).toHexString()}`,
  );
  asHeadOffice('14-user-id-malformed-is-refused', `${ROUTE}?userId=not-an-id`);
  asHeadOffice(
    '15-user-id-and-search-together',
    `${ROUTE}?userId=${member(1).toHexString()}&search=optimise`,
  );
  asCountries('16-thai-admin-thai-and-unmarked-members', ['TH'], ROUTE);
  asCountries('17-vietnamese-admin-vietnamese-members', ['VN'], ROUTE);
  asCountries('18-admin-with-no-countries-reads-nothing', [], ROUTE);
  asCountries(
    '19-thai-admin-email-part-in-scope',
    ['TH'],
    `${ROUTE}?search=synthetic-`,
  );
  asCountries(
    '20-thai-admin-asks-for-a-vietnamese-one',
    ['TH'],
    `${ROUTE}?userId=${member(3).toHexString()}`,
  );
  asCountries(
    '21-thai-admin-second-page-of-two',
    ['TH'],
    `${ROUTE}?page=2&limit=2`,
  );

  it('22-no-identity-reads-then-refused', async () => {
    delete caller.sub;
    await replay('22-no-identity-reads-then-refused', get(ROUTE));
  });

  it('23-access-log-refused-fails-the-read', async () => {
    const spy = jest
      .spyOn(activityAdapter, 'insertRead')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay('23-access-log-refused-fails-the-read', get(ROUTE));
    } finally {
      spy.mockRestore();
    }
  });

  it('24-link-read-fails', async () => {
    const spy = jest
      .spyOn(adapter, 'listLinks')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay('24-link-read-fails', get(ROUTE));
    } finally {
      spy.mockRestore();
    }
  });

  it('25-link-count-fails', async () => {
    const spy = jest
      .spyOn(adapter, 'countLinks')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay('25-link-count-fails', get(ROUTE));
    } finally {
      spy.mockRestore();
    }
  });

  it('26-offer-read-fails', async () => {
    const spy = jest
      .spyOn(adapter, 'offerNames')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay('26-offer-read-fails', get(ROUTE));
    } finally {
      spy.mockRestore();
    }
  });

  const failUserQuery = async (nth: number, run: () => Promise<void>) => {
    const poolObj = ctx.pool as unknown as {
      query: (...args: unknown[]) => Promise<unknown>;
    };
    const orig = poolObj.query.bind(ctx.pool);
    let hits = 0;
    const spy = jest.spyOn(poolObj, 'query').mockImplementation((...args) => {
      const sqlText =
        typeof args[0] === 'string'
          ? args[0]
          : ((args[0] as { text?: string })?.text ?? '');
      if (sqlText.includes('"users"')) {
        hits += 1;
        if (hits === nth) return Promise.reject(new Error('mongo down'));
      }
      return orig(...args);
    });
    try {
      await run();
    } finally {
      spy.mockRestore();
    }
  };

  it('27-email-search-read-fails', async () => {
    await failUserQuery(1, () =>
      replay('27-email-search-read-fails', get(`${ROUTE}?search=synthetic-3`)),
    );
  });

  it('28-market-member-read-fails', async () => {
    caller.scope = { kind: 'country', countryCodes: ['TH'] };
    await failUserQuery(1, () =>
      replay('28-market-member-read-fails', get(ROUTE)),
    );
  });

  it('29-market-read-fails-after-email-read', async () => {
    caller.scope = { kind: 'country', countryCodes: ['TH'] };
    await failUserQuery(2, () =>
      replay(
        '29-market-read-fails-after-email-read',
        get(`${ROUTE}?search=synthetic-1`),
      ),
    );
  });
});
