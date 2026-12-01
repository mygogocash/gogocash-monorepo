import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { CountriesService } from 'src/countries/countries.service';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { AppOpenPopupModule } from './app-open-popup.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';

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
 * #6395 Part 2: what clients see from the app-open popup routes, recorded on
 * the code before its move behind the data-access layer (Part 4). The real
 * module on a real MongoDB (`npm run test:mongo`; skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI), a frozen clock (12:00 on 15/11/2026
 * in Bangkok), stubbed admin guards. The steps run in order on one database:
 * the empty sets, refused and accepted replaces for Thailand and Vietnam,
 * then the public feed by country, platform and User-Agent.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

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

describeLocalMongo('app-open popups, recorded responses (#6395)', () => {
  const { replay } = useRecordedApp('app-open-popup', baseMongoUri!, {
    modules: [AdminGuardAccountsModule, AppOpenPopupModule],
    newRowsIn: ['admin_activity_events'],
    guards: [AuthAdminGuard, RolesGuard],
    user: RECORDED_HQ_ADMIN,
    bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
  });

  it.each(STEPS)('%s', (name, req) => replay(name, req));
});
