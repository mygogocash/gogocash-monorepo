import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Types, type Connection } from 'mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import envConfig from 'src/config/env.config';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { encodeUpdatesCursor } from './campaign-inbox-rules';
import { NotificationCampaignModule } from './notification-campaign.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

/**
 * #6400 Part 9: what a client sees from the member's updates feed
 * (`/notifications/updates`), recorded on the code before the service went
 * behind the data-access layer. The real module on a real MongoDB
 * (`npm run test:mongo`; skipped unless QA_LOCAL_MONGO_URI is a loopback URI),
 * a frozen clock (15 Nov 2026, 12:00 Bangkok) and stubbed guards. The steps
 * run in order: the cursor row is read after every step (an effect), so the
 * read position is pinned going forward, held against an older time, and
 * clamped to now. Rows are seeded by collection name with fixed ids, two of
 * them at one instant, so the page order is pinned. One member has 250 rows
 * whose newest 245 are hidden, so the scan's four rounds and its resume
 * cursor are pinned.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: true,
      load: [envConfig],
    }),
    NotificationCampaignModule,
  ],
})
class CampaignUpdatesRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const MEMBER = new Types.ObjectId('639a00000000000000000001');
const OTHER = new Types.ObjectId('639a00000000000000000002');
const EMPTY = new Types.ObjectId('639a00000000000000000003');
const GHOST = new Types.ObjectId('639a00000000000000000004');
const SCANNER = new Types.ObjectId('639a00000000000000000005');

const at = (iso: string) => new Date(iso);
const oid = (prefix: string, n: number) =>
  new Types.ObjectId(`${prefix}${String(n).padStart(6, '0')}`.padEnd(24, '0'));
const campaignId = (n: number) => oid('65b100', n).toHexString();

const copy = (n: number) => ({
  en: { title: `EN title ${n}`, body: `EN body ${n}` },
  th: { title: `TH title ${n}`, body: `TH body ${n}`, cta_label: 'เปิด' },
});

const campaign = (n: number, overrides: Record<string, unknown> = {}) => ({
  _id: oid('65b100', n),
  status: 'sent',
  channels: ['inbox'],
  category: 'service',
  copy: copy(n),
  path: '/wallet',
  ...overrides,
});

const item = (
  n: number,
  user: Types.ObjectId,
  campaignN: number,
  createdAt: string,
) => ({
  _id: oid('65b200', n),
  user_id: user,
  campaign_id: oid('65b100', campaignN),
  created_at: at(createdAt),
});

// Campaigns: 1 service, 2 promotional (live), 3 retracted, 4 cancelled,
// 5 expired two days ago (shown dimmed), 6 deleted after delivery (no row),
// 7 expired long ago (hidden), 8 English copy only, 9 push only (no inbox),
// 10 service with an off-list path.
const CAMPAIGNS = [
  campaign(1),
  campaign(2, {
    category: 'promotional',
    expires_at: at('2026-12-01T00:00:00Z'),
  }),
  campaign(3, { retracted_at: at('2026-11-10T00:00:00Z') }),
  campaign(4, { status: 'cancelled' }),
  campaign(5, { expires_at: at('2026-11-13T05:00:00Z') }),
  campaign(7, { expires_at: at('2026-10-01T00:00:00Z') }),
  campaign(8, { copy: { en: { title: 'Only EN', body: 'Only EN body' } } }),
  campaign(9, { channels: ['push'] }),
  campaign(10, { path: 'https://elsewhere.example/x' }),
];

// MEMBER rows, newest first by created_at. Rows 5 and 6 share one instant, so
// the _id breaks the tie.
const MEMBER_ITEMS = [
  item(1, MEMBER, 1, '2026-11-01T10:00:00Z'),
  item(2, MEMBER, 2, '2026-11-02T10:00:00Z'),
  item(3, MEMBER, 3, '2026-11-03T10:00:00Z'),
  item(4, MEMBER, 4, '2026-11-04T10:00:00Z'),
  item(5, MEMBER, 5, '2026-11-05T10:00:00Z'),
  item(6, MEMBER, 6, '2026-11-05T10:00:00Z'),
  item(7, MEMBER, 7, '2026-11-06T10:00:00Z'),
  item(8, MEMBER, 8, '2026-11-07T10:00:00Z'),
  item(9, MEMBER, 9, '2026-11-08T10:00:00Z'),
  item(10, MEMBER, 10, '2026-11-09T10:00:00Z'),
];
const OTHER_ITEMS = [item(11, OTHER, 1, '2026-11-12T10:00:00Z')];

// SCANNER: 250 rows, the newest 245 on retracted campaigns.
const SCAN_CAMPAIGNS = Array.from({ length: 245 }, (_, i) =>
  campaign(100 + i, { retracted_at: at('2026-11-01T00:00:00Z') }),
);
const SCAN_VISIBLE = [1, 2, 3, 4, 5].map((n) => campaign(400 + n));
const SCAN_ITEMS = [
  ...Array.from({ length: 245 }, (_, i) => ({
    _id: oid('65b300', i),
    user_id: SCANNER,
    campaign_id: oid('65b100', 100 + i),
    // 245 minutes apart from the newest, so row 0 is the newest.
    created_at: new Date(at('2026-11-14T00:00:00Z').getTime() - i * 60_000),
  })),
  ...SCAN_VISIBLE.map((row, i) => ({
    _id: oid('65b300', 245 + i),
    user_id: SCANNER,
    campaign_id: row._id,
    created_at: new Date(at('2026-11-10T00:00:00Z').getTime() - i * 60_000),
  })),
];
// The scan reads 4 x 60 rows and stops: its resume point is the 240th row.
const SCAN_RESUME = encodeUpdatesCursor(
  SCAN_ITEMS[239].created_at,
  SCAN_ITEMS[239]._id,
);

// Newest first the visible rows are 10, 8, 5, 2 and 1 (9, 7, 6, 4 and 3 are
// hidden). The page cursor after the 2nd visible row (item 8) is for limit 2.
const visibleSecond = MEMBER_ITEMS[7];
const CURSOR_AFTER_TWO = encodeUpdatesCursor(
  visibleSecond.created_at,
  visibleSecond._id,
);

const subject = { sub: MEMBER.toHexString() } as Record<string, unknown>;
const as = (id: Types.ObjectId | string) => {
  subject.sub = String(id);
};

const BASE = '/notifications/updates';
const get = (suffix = ''): RecordedRequest => ({
  method: 'GET',
  path: `${BASE}${suffix}`,
});
const read = (through: unknown): RecordedRequest => ({
  method: 'POST',
  path: `${BASE}/read`,
  body: { through_sent_at: through },
});

describeLocalMongo('campaign updates feed, recorded responses (#6400)', () => {
  let live: () => Connection;
  const { replay, connection } = useRecordedApp(
    'campaign-updates',
    baseMongoUri!,
    {
      modules: [
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        CampaignUpdatesRecordedModule,
      ],
      guards: [
        AuthAdminGuard,
        RolesGuard,
        RateLimitGuard,
        FirebaseAuthGuard,
        TermsAcceptanceGuard,
      ],
      user: subject,
      env: {
        CAMPAIGN_INBOX_ENABLED: '1',
        CRON_ENABLED: undefined,
        NOTIFICATION_CAMPAIGNS_ENABLED: undefined,
      },
      effects: {
        // Every cursor row after the step, in a fixed order, without _id.
        cursors: {
          begin: () => undefined,
          end: async () =>
            (
              await live()
                .collection('campaign_inbox_cursors')
                .find({}, { projection: { _id: 0 }, sort: { user_id: 1 } })
                .toArray()
            ).map((row) => ({ ...row })),
        },
      },
    },
  );
  live = connection;

  beforeAll(async () => {
    await connection()
      .collection('users')
      .insertMany([
        { _id: MEMBER, id_firebase: 'recorded-member', locale: 'th' },
        { _id: OTHER, id_firebase: 'recorded-other', locale: 'en' },
        { _id: EMPTY, id_firebase: 'recorded-empty' },
        { _id: SCANNER, id_firebase: 'recorded-scanner', locale: 'en' },
      ]);
    await connection()
      .collection('notification_campaigns')
      .insertMany([...CAMPAIGNS, ...SCAN_CAMPAIGNS, ...SCAN_VISIBLE]);
    await connection()
      .collection('campaign_inbox_items')
      .insertMany([...MEMBER_ITEMS, ...OTHER_ITEMS, ...SCAN_ITEMS]);
  });

  beforeEach(() => as(MEMBER));

  it('01-list-default-th', () => replay('01-list-default-th', get()));
  it('02-list-limit-2-page-1', () =>
    replay('02-list-limit-2-page-1', get('?limit=2')));
  it('03-list-limit-2-page-2', () =>
    replay(
      '03-list-limit-2-page-2',
      get(`?limit=2&cursor=${CURSOR_AFTER_TWO}`),
    ));
  it('04-list-locale-en', () => replay('04-list-locale-en', get('?locale=en')));
  it('05-list-member-without-user-row', () => {
    as(GHOST);
    return replay('05-list-member-without-user-row', get());
  });
  it('06-list-member-with-no-rows', () => {
    as(EMPTY);
    return replay('06-list-member-with-no-rows', get());
  });
  it('07-list-other-member-sees-only-own-row', () => {
    as(OTHER);
    return replay('07-list-other-member-sees-only-own-row', get());
  });
  it('08-list-subject-not-an-object-id', () => {
    as('not-an-id');
    return replay('08-list-subject-not-an-object-id', get());
  });
  it('09-list-forged-cursor-refused', () =>
    replay('09-list-forged-cursor-refused', get('?cursor=not-a-cursor')));
  it('10-list-limit-zero-refused', () =>
    replay('10-list-limit-zero-refused', get('?limit=0')));
  it('11-list-unknown-query-refused', () =>
    replay('11-list-unknown-query-refused', get('?member=x')));
  it('12-list-scan-stops-after-four-rounds', () => {
    as(SCANNER);
    return replay('12-list-scan-stops-after-four-rounds', get());
  });
  it('13-list-scan-resumed', () => {
    as(SCANNER);
    return replay('13-list-scan-resumed', get(`?cursor=${SCAN_RESUME}`));
  });

  it('14-summary-before-any-read', () =>
    replay('14-summary-before-any-read', get('/summary')));
  it('15-summary-member-with-no-rows', () => {
    as(EMPTY);
    return replay('15-summary-member-with-no-rows', get('/summary'));
  });

  it('16-one-own-update', () =>
    replay('16-one-own-update', get(`/${campaignId(1)}`)));
  it('17-one-expired-update', () =>
    replay('17-one-expired-update', get(`/${campaignId(5)}?locale=en`)));
  it('18-one-update-of-another-member-refused', () => {
    as(EMPTY);
    return replay(
      '18-one-update-of-another-member-refused',
      get(`/${campaignId(1)}`),
    );
  });
  it('19-one-update-deleted-after-delivery-refused', () =>
    replay(
      '19-one-update-deleted-after-delivery-refused',
      get(`/${campaignId(6)}`),
    ));
  it('20-one-retracted-update-refused', () =>
    replay('20-one-retracted-update-refused', get(`/${campaignId(3)}`)));
  it('21-one-malformed-id-refused', () =>
    replay('21-one-malformed-id-refused', get('/not-an-id')));

  it('22-read-first-use-creates-the-cursor', () =>
    replay(
      '22-read-first-use-creates-the-cursor',
      read('2026-11-04T10:00:00.000Z'),
    ));
  it('23-summary-after-read', () =>
    replay('23-summary-after-read', get('/summary')));
  it('24-read-older-time-moves-nothing', () =>
    replay(
      '24-read-older-time-moves-nothing',
      read('2026-11-01T00:00:00.000Z'),
    ));
  it('25-read-forward', () =>
    replay('25-read-forward', read('2026-11-07T10:00:00.000Z')));
  it('26-read-future-time-clamped-to-now', () =>
    replay(
      '26-read-future-time-clamped-to-now',
      read('2030-01-01T00:00:00.000Z'),
    ));
  it('27-summary-everything-read', () =>
    replay('27-summary-everything-read', get('/summary')));
  it('28-read-another-member-first-use', () => {
    as(OTHER);
    return replay(
      '28-read-another-member-first-use',
      read('2026-11-12T10:00:00.000Z'),
    );
  });
  it('29-read-subject-not-an-object-id', () => {
    as('not-an-id');
    return replay(
      '29-read-subject-not-an-object-id',
      read('2026-11-12T10:00:00.000Z'),
    );
  });
  it('30-read-not-a-time-refused', () =>
    replay('30-read-not-a-time-refused', read('yesterday')));
  it('31-read-missing-body-refused', () =>
    replay('31-read-missing-body-refused', {
      method: 'POST',
      path: `${BASE}/read`,
      body: {},
    }));

  it('32-feed-switched-off', async () => {
    delete process.env.CAMPAIGN_INBOX_ENABLED;
    try {
      await replay('32-feed-switched-off', get());
    } finally {
      process.env.CAMPAIGN_INBOX_ENABLED = '1';
    }
  });
});
