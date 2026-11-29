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
import {
  prismaOnPool,
  type SpecPrismaClient,
} from 'src/test-support/prisma-on-pool';

import { PostgresHomeLayoutAdapter } from './home-layout.postgres.adapter';
import { HomeLayoutPort } from './home-layout.port';
import { HomeLayoutModule } from './home-layout.module';

/**
 * #6410 Part 1a: the recorded responses of the home-layout routes, produced
 * with the PostgreSQL adapter in place of the MongoDB one, and compared byte
 * for byte with the SAME files `home-layout.recorded.mongo.spec.ts` compares
 * with (`src/test-support/recorded/home-layout/`). There is no second set of
 * recordings and nothing here writes one.
 *
 * Only the layout's port moves. The countries and the admin audit log stay on
 * the real MongoDB, as in the module today, so this needs both stores: a
 * loopback QA_LOCAL_MONGO_URI (`npm run test:mongo`) and the throwaway
 * PostgreSQL of `local-postgres.ts`. The port's provider is replaced in this
 * test module only; `home-layout.module.ts` is untouched.
 */
externalPostgresConfigured();

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const skipReason: string | null = !baseMongoUri
  ? 'no real MongoDB: QA_LOCAL_MONGO_URI is not a loopback URI (use npm run test:mongo)'
  : ((reason) => (reason === null ? null : `no PostgreSQL: ${reason}`))(
      postgresTestSkipReason(),
    );
const describeBoth = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[home-layout recorded postgres spec] skipped: ${skipReason}`);
}

const LAYOUT = [
  { id: 'quest_promo', state: 'live' },
  { id: 'hero_banners', state: 'live' },
  { id: 'categories', state: 'hidden' },
  { id: 'top_brands', state: 'live' },
  { id: 'landing_rails', state: 'live' },
];

const STEPS: Array<[string, RecordedRequest]> = [
  ['01-public-no-market', { method: 'GET', path: '/home-layout' }],
  ['02-public-th-compiled', { method: 'GET', path: '/home-layout?market=th' }],
  ['03-admin-no-market', { method: 'GET', path: '/admin/home-layout' }],
  [
    '04-replace-incomplete',
    {
      method: 'PUT',
      path: '/admin/home-layout',
      body: { market: 'TH', modules: LAYOUT.slice(1) },
    },
  ],
  [
    '05-replace-repeated-module',
    {
      method: 'PUT',
      path: '/admin/home-layout',
      body: {
        market: 'TH',
        modules: [...LAYOUT.slice(1), { id: 'top_brands', state: 'hidden' }],
      },
    },
  ],
  [
    '06-replace-unregistered',
    {
      method: 'PUT',
      path: '/admin/home-layout',
      body: { market: 'ZZ', modules: LAYOUT },
    },
  ],
  [
    '07-replace-th',
    {
      method: 'PUT',
      path: '/admin/home-layout',
      body: { market: 'TH', modules: LAYOUT },
    },
  ],
  [
    '08-admin-th-recorded',
    { method: 'GET', path: '/admin/home-layout?market=TH' },
  ],
  ['09-public-th-recorded', { method: 'GET', path: '/home-layout?market=TH' }],
  ['10-public-vn-compiled', { method: 'GET', path: '/home-layout?market=VN' }],
];

describeBoth('home layout, recorded responses on PostgreSQL (#6410)', () => {
  let server: TestPostgres;
  let pool: ReturnType<TestPostgres['newPool']>;
  let prisma: SpecPrismaClient;
  let adapter: PostgresHomeLayoutAdapter | undefined;
  let schema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('recorded');
    pool = server.newPool(4);
    prisma = await prismaOnPool(pool);
    await applyMigrationFile(pool, '0008_market_home_layout.sql', schema);
    adapter = new PostgresHomeLayoutAdapter(prisma, schema);
  }, 60_000);

  const port: HomeLayoutPort = {
    findByMarket: (market) => adapter!.findByMarket(market),
    replace: (row) => adapter!.replace(row),
  };

  const { replay, connection } = useRecordedApp('home-layout', baseMongoUri!, {
    modules: [HomeLayoutModule],
    newRowsIn: ['admin_activity_events'],
    guards: [AuthAdminGuard, RolesGuard],
    user: RECORDED_HQ_ADMIN,
    providers: [[HomeLayoutPort as never, port]],
    bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
  });

  afterAll(async () => {
    await prisma?.$disconnect().catch(() => undefined);
    await server?.stop();
  });

  it.each(STEPS)('%s', (name, req) => replay(name, req));

  // The byte comparison above would also pass if the service never reached
  // PostgreSQL and answered from somewhere else. This proves the accepted
  // replace wrote its layout to the PostgreSQL table and not to MongoDB.
  // The countries and the audit log stay on MongoDB.
  it('the replay wrote its layout to PostgreSQL and none to MongoDB', async () => {
    const result = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "${schema}".market_home_layout`,
    );
    expect(Number(result.rows[0].count)).toBeGreaterThanOrEqual(1);
    expect(
      await connection().collection('market_home_layout').countDocuments({}),
    ).toBe(0);
  });
});
