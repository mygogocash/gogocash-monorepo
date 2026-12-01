import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { CountriesService } from 'src/countries/countries.service';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { FloatingWidgetModule } from './floating-widget.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';

/** A widget saved without a widgetId gets `fw-<randomUUID>`: fixed ids, in order. */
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
 * #6395 Part 2: what clients see from the floating widget routes, recorded on
 * the code before its move behind the data-access layer (Part 4; the replace
 * runs in a transaction). The real module on a real MongoDB (`npm run
 * test:mongo`; skipped unless QA_LOCAL_MONGO_URI is a loopback URI), a frozen
 * clock (12:00 on 15/11/2026 in Bangkok), stubbed admin and rate-limit guards,
 * the feature on and the default media host. The steps run in order on one
 * database: the empty sets, refused and accepted replaces, then the sets and
 * the public widget by country.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const MEDIA = 'https://media.gogocash.co';

const QUEST = {
  widgetId: 'fw-quest',
  enabled: true,
  priority: 10,
  label: 'Daily quest',
  imageStaticUrl: `${MEDIA}/floating-widget/quest.webp`,
  imageAnimatedUrl: `${MEDIA}/floating-widget-animated/quest.gif`,
  motion: 'bob',
  link: { kind: 'app', destination: 'quest' },
  startsAt: '2026-11-15T00:00:00+07:00',
  endsAt: '2026-11-16T00:00:00+07:00',
};
const LATER = {
  enabled: true,
  priority: 90,
  label: 'Next week',
  imageStaticUrl: `${MEDIA}/floating-widget/later.png`,
  imageAnimatedUrl: '',
  motion: 'pulse',
  link: { kind: 'external', url: 'https://gogocash.co/promo' },
  startsAt: '2026-11-22T00:00:00Z',
  endsAt: '2026-11-29T00:00:00Z',
};
const OFF = {
  widgetId: 'fw-off',
  enabled: false,
  priority: 99,
  label: 'Switched off',
  imageStaticUrl: `${MEDIA}/floating-widget/off.webp`,
  imageAnimatedUrl: null,
  motion: 'none',
  link: { kind: 'app', destination: 'quest' },
  startsAt: '2026-11-01T00:00:00Z',
  endsAt: '2026-12-01T00:00:00Z',
};

const set = (market: string): RecordedRequest => ({
  method: 'GET',
  path: `/admin/floating-widget/${market}`,
});
const replace = (market: string, widgets: unknown[]): RecordedRequest => ({
  method: 'PUT',
  path: `/admin/floating-widget/${market}`,
  body: { widgets },
});
const widget = (query: string): RecordedRequest => ({
  method: 'GET',
  path: `/floating-widget${query}`,
});

const STEPS: Array<[string, RecordedRequest]> = [
  ['01-public-th-empty', widget('?country=TH')],
  ['02-admin-th-empty', set('TH')],
  ['03-admin-unregistered', set('ZZ')],
  ['04-replace-four', replace('TH', [QUEST, LATER, OFF, OFF])],
  [
    '05-replace-foreign-image',
    replace('TH', [
      {
        ...QUEST,
        imageStaticUrl: 'https://example.com/floating-widget/a.webp',
      },
    ]),
  ],
  ['06-replace-duplicate-ids', replace('TH', [QUEST, QUEST])],
  ['07-replace-th', replace('th', [LATER, QUEST, OFF])],
  ['08-admin-th', set('TH')],
  ['09-public-th', widget('?country=TH')],
  ['10-public-default', widget('')],
  [
    '11-replace-vn',
    replace('VN', [{ ...OFF, enabled: true, widgetId: 'fw-vn' }]),
  ],
  ['12-public-vn', widget('?country=vn')],
  ['13-public-sg-no-set', widget('?country=SG')],
  ['14-public-unregistered', widget('?country=ZZ')],
  ['15-replace-th-clear', replace('TH', [])],
  ['16-public-th-cleared', widget('?country=TH')],
];

describeLocalMongo('floating widget, recorded responses (#6395)', () => {
  const { replay } = useRecordedApp('floating-widget', baseMongoUri!, {
    modules: [AdminGuardAccountsModule, FloatingWidgetModule],
    newRowsIn: ['admin_activity_events'],
    guards: [AuthAdminGuard, RolesGuard, RateLimitGuard],
    user: RECORDED_HQ_ADMIN,
    bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
    env: {
      FLOATING_WIDGET_ENABLED: '1',
      R2_PUBLIC_BASE_URL: undefined,
      GCS_MEDIA_PREFIX_FLOATING_WIDGET: undefined,
    },
  });

  it.each(STEPS)('%s', (name, req) => replay(name, req));
});
