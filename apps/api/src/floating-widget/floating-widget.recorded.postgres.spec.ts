import path from 'node:path';

import type { INestApplication } from '@nestjs/common';
import type { Pool } from 'pg';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import {
  assertReplayedAll,
  bootPgTestServer,
  createPgHttpApp,
  describeWhenPg,
  RECORDED_NOW,
  replayPgHttpRecording,
  saveEnv,
} from 'src/affiliate/testing/networks-recorded.postgres';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { CountriesService } from 'src/countries/countries.service';
import {
  RECORDED_HQ_ADMIN,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { FloatingWidgetModule } from './floating-widget.module';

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

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/floating-widget',
);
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

describeWhenPg(
  'floating widget, recorded responses on PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(120_000);
    let stopServer: (() => Promise<void>) | null = null;
    let closeApp: (() => Promise<void>) | null = null;
    let restoreEnv: (() => void) | null = null;
    let pool: Pool;
    let app: INestApplication;
    const replayed = new Set<string>();

    beforeAll(async () => {
      restoreEnv = saveEnv([
        'DATA_STORE',
        'POSTGRES_URL',
        'FLOATING_WIDGET_ENABLED',
        'R2_PUBLIC_BASE_URL',
        'GCS_MEDIA_PREFIX_FLOATING_WIDGET',
      ]);
      jest.useFakeTimers({
        now: RECORDED_NOW,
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
      const pg = await bootPgTestServer();
      pool = pg.pool;
      stopServer = pg.stop;

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgres://testuser:testpass@127.0.0.1:5432/test?sslmode=require';
      process.env.FLOATING_WIDGET_ENABLED = '1';
      delete process.env.R2_PUBLIC_BASE_URL;
      delete process.env.GCS_MEDIA_PREFIX_FLOATING_WIDGET;

      const built = await createPgHttpApp({
        pool,
        modules: [AdminGuardAccountsModule, FloatingWidgetModule],
        guards: [AuthAdminGuard, RolesGuard, RateLimitGuard],
        user: RECORDED_HQ_ADMIN as unknown as Record<string, unknown>,
        bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
      });
      app = built.app;
      closeApp = built.close;
    });

    afterAll(async () => {
      jest.useRealTimers();
      if (closeApp) await closeApp();
      if (stopServer) await stopServer();
      if (restoreEnv) restoreEnv();
      assertReplayedAll(RECORDINGS_DIR, replayed);
    });

    it.each(STEPS)('%s', (name, req) =>
      replayPgHttpRecording({
        app,
        dir: RECORDINGS_DIR,
        name,
        req,
        replayed,
      }),
    );
  },
);
