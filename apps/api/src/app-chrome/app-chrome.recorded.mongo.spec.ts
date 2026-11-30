import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { CountriesService } from 'src/countries/countries.service';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { AppChromeModule } from './app-chrome.module';
import { AppChromeService } from './app-chrome.service';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';

/**
 * The admin view resolves the chrome of every registered country, and the
 * boot seed registers every ISO-3166 code, all but the launch rows named by
 * the host's ICU data. The recorded country seed is the launch rows only; the
 * seed's own code runs unchanged.
 */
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
 * #6395 Part 2: what clients see from the app chrome routes, recorded on the
 * code before its move behind the data-access layer (Part 3). The real module
 * on a real MongoDB (`npm run test:mongo`; skipped unless QA_LOCAL_MONGO_URI
 * is a loopback URI), a frozen clock, stubbed admin guards. The steps run in
 * order on one database: the chrome after the launch seed (VN and PH lead
 * with Favorites), refused edits, an accepted edit, then the chrome again.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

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

describeLocalMongo('app chrome, recorded responses (#6395)', () => {
  const { replay } = useRecordedApp('app-chrome', baseMongoUri!, {
    modules: [AdminGuardAccountsModule, AppChromeModule],
    newRowsIn: ['admin_activity_events'],
    guards: [AuthAdminGuard, RolesGuard],
    user: RECORDED_HQ_ADMIN,
    bootstrapWork: [
      [CountriesService.prototype, 'seedCompiledCountries'],
      [AppChromeService.prototype, 'seedLaunchFavorites'],
    ],
  });

  it.each(STEPS)('%s', (name, req) => replay(name, req));
});
