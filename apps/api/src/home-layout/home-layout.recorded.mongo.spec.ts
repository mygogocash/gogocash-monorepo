import { CountriesService } from 'src/countries/countries.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { HomeLayoutModule } from './home-layout.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';

/**
 * #6395 Part 2: what clients see from the home layout routes, recorded on the
 * code before its move behind the data-access layer (Part 3). The real module
 * on a real MongoDB (`npm run test:mongo`; skipped unless QA_LOCAL_MONGO_URI
 * is a loopback URI), a frozen clock, stubbed admin guards. The steps run in
 * order on one database: the compiled layout, refused reads and replaces, an
 * accepted replace, then the recorded layout.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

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

describeLocalMongo('home layout, recorded responses (#6395)', () => {
  const { replay } = useRecordedApp('home-layout', baseMongoUri!, {
    modules: [AdminGuardAccountsModule, HomeLayoutModule],
    newRowsIn: ['admin_activity_events'],
    guards: [AuthAdminGuard, RolesGuard],
    user: RECORDED_HQ_ADMIN,
    bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
  });

  it.each(STEPS)('%s', (name, req) => replay(name, req));
});
