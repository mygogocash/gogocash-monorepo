import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { CountriesService } from 'src/countries/countries.service';
import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { AppChromePort } from './app-chrome.port';
import { PostgresAppChromeAdapter } from './app-chrome.postgres.adapter';
import {
  prismaOnPool,
  type SpecPrismaClient,
} from 'src/test-support/prisma-on-pool';
import { AppChromeModule } from './app-chrome.module';
import { AppChromeService } from './app-chrome.service';

/** Same stand-in as the MongoDB recorded spec: the launch country rows only. */
jest.mock('@gogocash/contracts', () => {
  const actual = jest.requireActual<typeof import('@gogocash/contracts')>(
    '@gogocash/contracts',
  );
  const launch = new Set(actual.SEEDED_COUNTRY_CODES);
  return {
    ...actual,
    buildIso3166CountrySeed: () =>
      actual.buildIso3166CountrySeed().filter((row) => launch.has(row.iso2)),
  };
});

/**
 * #6589 Part 2: the recorded responses of the app chrome routes, produced
 * with the PostgreSQL adapter in place of the MongoDB one, and compared byte
 * for byte with the SAME files `app-chrome.recorded.mongo.spec.ts` compares
 * with (`src/test-support/recorded/app-chrome/`). There is no second set of
 * recordings and nothing here writes one.
 *
 * Only the chrome's port moves. The countries and the admin audit log stay on
 * the real MongoDB, as in the module today, so this needs both stores: a
 * loopback QA_LOCAL_MONGO_URI (`npm run test:mongo`) and the throwaway
 * PostgreSQL 18 of `local-postgres.ts`. The port's provider is replaced in
 * this test module only; `app-chrome.module.ts` is untouched.
 * The PostgreSQL is the throwaway one, or the server `POSTGRES_TEST_URL`
 * names. The helper prints nothing about that server, and the table lives in a
 * random schema that the helper drops.
 */
// First, before any reason to skip: an empty or unusable POSTGRES_TEST_URL
// fails this file. It must never skip or fall back to the local server.
externalPostgresConfigured();

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const skipReason: string | null = !baseMongoUri
  ? 'no real MongoDB: QA_LOCAL_MONGO_URI is not a loopback URI (use npm run test:mongo)'
  : ((reason) => (reason === null ? null : `no PostgreSQL: ${reason}`))(
      postgresTestSkipReason(),
    );
const describeBoth = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[app-chrome recorded postgres spec] skipped: ${skipReason}`);
}

const patch = (body: Record<string, unknown>): RecordedRequest => ({
  method: 'PATCH',
  path: '/admin/app-chrome',
  body,
});

const STEPS: Array<[string, RecordedRequest]> = [
  ['01-public-no-market', { method: 'GET', path: '/app-chrome' }],
  ['02-public-vn-seeded', { method: 'GET', path: '/app-chrome?market=vn' }],
  [
    '03-public-unknown-market',
    { method: 'GET', path: '/app-chrome?market=THA' },
  ],
  ['04-admin-view-seeded', { method: 'GET', path: '/admin/app-chrome' }],
  ['05-patch-empty', patch({ market: 'TH' })],
  ['06-patch-unknown-tab', patch({ market: 'TH', bottom_nav_4: 'wallet' })],
  ['07-patch-unregistered', patch({ market: 'ZZ', bottom_nav_4: 'favorites' })],
  [
    '08-patch-quest-tab-without-quest',
    patch({ market: 'TH', features: { quest: 'hidden' } }),
  ],
  [
    '09-patch-th',
    patch({
      market: ' th ',
      bottom_nav_4: 'favorites',
      features: { quest: 'hidden', golink: 'coming_soon', spend: 'live' },
      feature_badges: { spend: 'beta', golink: 'beta' },
      mobile_density: 5,
    }),
  ],
  ['10-public-th-patched', { method: 'GET', path: '/app-chrome?market=TH' }],
  ['11-admin-view-patched', { method: 'GET', path: '/admin/app-chrome' }],
];

describeBoth('app chrome, recorded responses on PostgreSQL (#6589)', () => {
  let server: TestPostgres;
  let pool: ReturnType<TestPostgres['newPool']>;
  let prisma: SpecPrismaClient;
  let adapter: PostgresAppChromeAdapter | undefined;
  let schema: string;

  // Runs before the app starts (and before the clock is frozen).
  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('recorded');
    pool = server.newPool(4);
    prisma = await prismaOnPool(pool);
    await applyMigrationFile(pool, '0001_market_app_chrome.sql', schema);
    adapter = new PostgresAppChromeAdapter(prisma, schema);
  }, 60_000);

  // The app is built before `adapter` exists, so the port it gets looks the
  // adapter up at each call.
  const port: AppChromePort = {
    listCells: (options) => adapter!.listCells(options),
    insertCellIfAbsent: (cell) => adapter!.insertCellIfAbsent(cell),
    upsertCell: (cell) => adapter!.upsertCell(cell),
  };

  const { replay, connection } = useRecordedApp('app-chrome', baseMongoUri!, {
    modules: [AppChromeModule],
    newRowsIn: ['admin_activity_events'],
    guards: [AuthAdminGuard, RolesGuard],
    user: RECORDED_HQ_ADMIN,
    // `AppChromePort` is abstract, which the option's `Type` does not take.
    providers: [[AppChromePort as never, port]],
    bootstrapWork: [
      [CountriesService.prototype, 'seedCompiledCountries'],
      [AppChromeService.prototype, 'seedLaunchFavorites'],
    ],
  });

  // After the app's own afterAll has closed the app.
  afterAll(async () => {
    await prisma?.$disconnect().catch(() => undefined);
    await server?.stop();
  });

  it.each(STEPS)('%s', (name, req) => replay(name, req));

  // The byte comparison above would also pass if the service never reached
  // PostgreSQL and answered from somewhere else. This proves the replay wrote
  // its cells to the PostgreSQL table and not to MongoDB. Only the chrome's own
  // collection is counted: the countries and the audit log stay on MongoDB.
  // The replay does write cells: the launch favourites seeded at boot and the
  // TH patch of step 09.
  it('the replay wrote its cells to PostgreSQL and none to MongoDB', async () => {
    const result = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "${schema}".market_app_chrome`,
    );
    expect(Number(result.rows[0].count)).toBeGreaterThanOrEqual(1);
    expect(
      await connection().collection('market_app_chrome').countDocuments({}),
    ).toBe(0);
  });
});
