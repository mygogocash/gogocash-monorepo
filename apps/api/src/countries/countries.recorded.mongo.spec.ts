import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { CountriesModule } from './countries.module';
import { CountriesService } from './countries.service';

/**
 * The boot seed is every ISO-3166 code, and all but the launch rows take
 * their name from the host's ICU data, which differs between Node builds.
 * The recorded seed is the launch rows only (authored names); the seed's own
 * code, its bulk upsert, runs unchanged.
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
 * #6395 Part 2: what clients see from the country registry routes, recorded
 * on the code before its move behind the data-access layer (Part 3). The real
 * module on a real MongoDB (`npm run test:mongo`; skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI), a frozen clock, stubbed admin
 * guards. The steps run in order on one database: the seeded lists, refused
 * creates, an accepted create (added to the Southeast Asia region), then the
 * lists again.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const BRUNEI = {
  iso2: 'bn',
  name: ' Brunei ',
  timezone: 'Asia/Brunei',
  locale_ids: ['en'],
  payout_rails: ['crypto'],
  fee_lane: 'USD',
};

const STEPS: Array<[string, RecordedRequest]> = [
  ['01-public-list-seeded', { method: 'GET', path: '/countries' }],
  ['02-admin-list-seeded', { method: 'GET', path: '/admin/countries' }],
  [
    '03-with-regions-seeded',
    { method: 'GET', path: '/admin/countries-with-regions' },
  ],
  [
    '04-create-invalid-timezone',
    {
      method: 'POST',
      path: '/admin/countries',
      body: { ...BRUNEI, timezone: 'Brunei' },
    },
  ],
  [
    '05-create-existing',
    {
      method: 'POST',
      path: '/admin/countries',
      body: { ...BRUNEI, iso2: 'TH', name: 'Thailand again' },
    },
  ],
  [
    '06-create-brunei',
    { method: 'POST', path: '/admin/countries', body: BRUNEI },
  ],
  [
    '07-create-brunei-again',
    { method: 'POST', path: '/admin/countries', body: BRUNEI },
  ],
  ['08-public-list-created', { method: 'GET', path: '/countries' }],
  ['09-admin-list-created', { method: 'GET', path: '/admin/countries' }],
  [
    '10-with-regions-created',
    { method: 'GET', path: '/admin/countries-with-regions' },
  ],
];

describeLocalMongo('countries, recorded responses (#6395)', () => {
  const { replay } = useRecordedApp('countries', baseMongoUri!, {
    module: CountriesModule,
    guards: [AuthAdminGuard, RolesGuard],
    user: RECORDED_HQ_ADMIN,
    bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
  });

  it.each(STEPS)('%s', (name, req) => replay(name, req));
});
