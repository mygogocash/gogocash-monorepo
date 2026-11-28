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

import { AppOpenPopupModule } from './app-open-popup.module';
import { PostgresAppOpenPopupAdapter } from './app-open-popup.postgres.adapter';
import { AppOpenPopupPort } from './app-open-popup.port';

/** A popup saved without an id gets `pop-<randomUUID>`: fixed ids, in order. */
jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  let issued = 0;
  return {
    ...actual,
    randomUUID: () => {
      issued += 1;
      return `00000000-0000-4000-8000-${String(issued).padStart(12, '0')}`;
    },
  };
});

/**
 * #6410 Part 2a: the recorded responses of the app-open popup routes, produced
 * with the PostgreSQL adapter in place of the MongoDB one, and compared byte
 * for byte with the SAME files `app-open-popup.recorded.mongo.spec.ts`
 * compares with (`src/test-support/recorded/app-open-popup/`). There is no
 * second set of recordings and nothing here writes one.
 *
 * Only the popup set's port moves. The countries and the admin audit log stay
 * on the real MongoDB, as in the module today, so this needs both stores: a
 * loopback QA_LOCAL_MONGO_URI (`npm run test:mongo`) and the throwaway
 * PostgreSQL of `local-postgres.ts`. The port's provider is replaced in this
 * test module only; `app-open-popup.module.ts` is untouched.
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
  console.warn(
    `[app-open-popup recorded postgres spec] skipped: ${skipReason}`,
  );
}

const IOS_APP = 'GoGoCash/50 CFNetwork/1568 Darwin/25.0.0';
const ANDROID_APP = 'GoGoCash/1.0.12';
const ART = 'https://cdn.gogocash.co/app-open-popups';

const LIVE = {
  id: 'pop-songkran',
  imageDesktop: `${ART}/live-desktop.webp`,
  imageMobile: `${ART}/live-mobile.webp`,
  link: 'https://app.gogocash.co/quest',
  duration: '5',
  startDate: '2026-11-01',
  endForever: true,
  endDate: '2026-11-02',
  enabled: true,
  platforms: ['web', 'ios', 'android'],
};
const ENDED = {
  id: 'pop-ended',
  imageDesktop: `${ART}/ended-desktop.webp`,
  imageMobile: `${ART}/ended-mobile.webp`,
  link: '',
  duration: 'until_close',
  startDate: '2026-11-01',
  endForever: false,
  endDate: '2026-11-14',
  enabled: true,
  platforms: ['web'],
};
const NO_ID_DISABLED = {
  imageDesktop: '',
  imageMobile: '',
  link: '',
  duration: '3',
  startDate: '',
  endForever: true,
  endDate: '',
  enabled: false,
  platforms: ['android'],
};
const IOS_ONLY = {
  id: 'pop-vn-ios',
  imageDesktop: `${ART}/vn-desktop.webp`,
  imageMobile: `${ART}/vn-mobile.webp`,
  link: 'https://app.gogocash.co/shop',
  duration: '3',
  startDate: '2026-11-15',
  endForever: false,
  endDate: '2026-11-15',
  enabled: true,
  platforms: ['ios'],
};

const admin = (query = ''): RecordedRequest => ({
  method: 'GET',
  path: `/admin/app-open-popups${query}`,
});
const replace = (query: string, popups: unknown[]): RecordedRequest => ({
  method: 'PUT',
  path: `/admin/app-open-popups${query}`,
  body: { popups },
});
const feed = (query: string, userAgent = 'curl/8.7.1'): RecordedRequest => ({
  method: 'GET',
  path: `/app-open-popups${query}`,
  headers: { 'user-agent': userAgent },
});

const STEPS: Array<[string, RecordedRequest]> = [
  ['01-admin-th-empty', admin()],
  ['02-admin-vn-empty', admin('?market=vn')],
  ['03-admin-unregistered', admin('?market=ZZ')],
  ['04-replace-th-duplicate-ids', replace('', [LIVE, LIVE])],
  ['05-replace-unregistered', replace('?market=ZZ', [LIVE])],
  ['06-replace-th', replace('', [ENDED, LIVE, NO_ID_DISABLED])],
  ['07-replace-vn', replace('?market=VN', [IOS_ONLY])],
  ['08-admin-th', admin('?market=TH')],
  ['09-admin-vn', admin('?market=VN')],
  ['10-feed-default', feed('')],
  ['11-feed-th-android-app', feed('?country=TH', ANDROID_APP)],
  ['12-feed-vn-ios-app', feed('?country=vn', IOS_APP)],
  ['13-feed-vn-android-query', feed('?country=VN&platform=android', IOS_APP)],
  ['14-feed-sg-no-set', feed('?country=SG')],
  ['15-feed-unregistered', feed('?country=ZZ')],
  ['16-feed-bad-platform', feed('?platform=desktop')],
  ['17-replace-vn-clear', replace('?market=VN', [])],
  ['18-feed-vn-cleared', feed('?country=VN', IOS_APP)],
];

describeBoth(
  'app-open popups, recorded responses on PostgreSQL (#6410)',
  () => {
    let server: TestPostgres;
    let pool: ReturnType<TestPostgres['newPool']>;
    let prisma: SpecPrismaClient;
    let adapter: PostgresAppOpenPopupAdapter | undefined;
    let schema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('recorded');
      pool = server.newPool(4);
      prisma = await prismaOnPool(pool);
      await applyMigrationFile(pool, '0009_app_open_popup_sets.sql', schema);
      adapter = new PostgresAppOpenPopupAdapter(prisma, schema);
    }, 60_000);

    const port: AppOpenPopupPort = {
      findMarketSet: (market) => adapter!.findMarketSet(market),
      findThSet: () => adapter!.findThSet(),
      replaceMarketSet: (market, popups) =>
        adapter!.replaceMarketSet(market, popups),
      replaceThSet: (popups) => adapter!.replaceThSet(popups),
    };

    const { replay, connection } = useRecordedApp(
      'app-open-popup',
      baseMongoUri!,
      {
        modules: [AppOpenPopupModule],
        newRowsIn: ['admin_activity_events'],
        guards: [AuthAdminGuard, RolesGuard],
        user: RECORDED_HQ_ADMIN,
        providers: [[AppOpenPopupPort as never, port]],
        bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
      },
    );

    afterAll(async () => {
      await prisma?.$disconnect().catch(() => undefined);
      await server?.stop();
    });

    it.each(STEPS)('%s', (name, req) => replay(name, req));

    // The byte comparison above would also pass if the service never reached
    // PostgreSQL and answered from somewhere else. This proves the accepted
    // replaces wrote their sets to the PostgreSQL table and not to MongoDB.
    // The countries and the audit log stay on MongoDB.
    it('the replay wrote its sets to PostgreSQL and none to MongoDB', async () => {
      const result = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "${schema}".app_open_popup_sets`,
      );
      expect(Number(result.rows[0].count)).toBeGreaterThanOrEqual(1);
      expect(
        await connection().collection('app_open_popup_sets').countDocuments({}),
      ).toBe(0);
    });
  },
);
