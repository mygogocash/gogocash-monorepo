import path from 'node:path';

import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Types } from 'mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import envConfig from 'src/config/env.config';
import { CountriesService } from 'src/countries/countries.service';
import { EmailService } from 'src/email/email.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import {
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';

import { exactCommandLog } from '../offer/testing/exact-command-log';

import { campaignApprovalHash } from './campaign-inbox-rules';
import { NotificationCampaignModule } from './notification-campaign.module';
import { NotificationCampaignService } from './notification-campaign.service';

/**
 * #6400 Part 24c, PR A: the five member reads `NotificationCampaignService`
 * still sends on the `User` model, recorded on the code before they move
 * behind the data-access layer.
 *
 *  - `previewAudience`: the audience count (`countDocuments`), the reachable
 *    counts (one aggregation: push, email and, for a promotional campaign, the
 *    in-app consent facet) and the deliverable email page (one aggregation),
 *    through `POST /admin/notification-campaigns/preview`;
 *  - `send`: the count that must still equal the confirmed count, through
 *    `POST /admin/notification-campaigns/:id/send`;
 *  - `processOneDueSchedule`: the count that must still equal the approved
 *    count, through `processDueSchedules` (no route; the `calls/` folder).
 *
 * Each step records the answer and every driver command sent to `users`
 * twice: summarised (`commands`) and whole, in the order the keys were sent
 * (`exact`). `countDocuments` is an `aggregate` on the wire. The audience
 * audit a send captures still reads `users` through its raw handle; it is out
 * of this Part and is recorded as it is, so the move must leave it alone. The
 * scheduler steps also record the campaign's state after the run, so the count
 * each one compared is pinned by what it decided. The real module on a real
 * MongoDB (`npm run test:mongo`; skipped unless QA_LOCAL_MONGO_URI is a
 * loopback URI), a frozen clock (15 Nov 2026, 12:00 Bangkok) and stubbed
 * guards. Preview and send members sit in TH (and two in VN); the scheduler's
 * members sit in MY. All values are synthetic.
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
class CampaignAudienceCountsRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const WATCHED = ['users'];
const PAST = new Date('2026-11-15T04:00:00.000Z');

const oid = (prefix: string, n: number) =>
  new Types.ObjectId(`${prefix}${String(n).padStart(18, '0')}`);
const thMember = (n: number) => oid('64c301', n);
const pagedMember = (n: number) => oid('64c302', n);
const sendMember = (n: number) => oid('64c303', n);
const scheduleMember = (n: number) => oid('64c304', n);
const campaignOid = (n: number) => oid('64c305', n);
const deviceOid = (n: number) => oid('64c306', n);

/** A member in the audience who can receive email: verified, a string address. */
const member = (
  id: Types.ObjectId,
  market: string,
  extra: Record<string, unknown> = {},
) =>
  Object.fromEntries(
    Object.entries({
      _id: id,
      id_firebase: `recorded-${id.toHexString()}`,
      email: `member-${id.toHexString()}@example.com`,
      email_verified: true,
      market,
      anonymized_at: null,
      ...extra,
    }).filter(([, value]) => value !== undefined),
  );

const preference = (
  userId: Types.ObjectId,
  flags: {
    push?: boolean;
    email?: boolean;
    marketing?: boolean;
  },
) => ({
  user_id: userId,
  push_enabled: flags.push ?? false,
  email_enabled: flags.email ?? false,
  ...(flags.marketing === undefined
    ? {}
    : { marketing_in_app_enabled: flags.marketing }),
});

// Market TH: the preview's audience. Each row names what it tests.
const TH_MEMBERS = [
  // Push on with a device, email on, in-app marketing yes.
  member(thMember(1), 'TH', { country: 'TH', membership_tier: 'gogopass' }),
  // Push on with no device, email on, in-app marketing no.
  member(thMember(2), 'TH', { country: 'TH', membership_tier: 'standard' }),
  // Unverified email, push on with a device.
  member(thMember(3), 'TH', {
    country: 'LA',
    membership_tier: 'gogopass',
    email_verified: false,
  }),
  // No preference row at all.
  member(thMember(4), 'TH', { country: 'TH' }),
  // Push and email off, a device.
  member(thMember(5), 'TH', { country: 'TH', membership_tier: 'gogopass' }),
  // Outside the audience: disabled, erased.
  member(thMember(6), 'TH', { country: 'TH', disabled: true }),
  member(thMember(7), 'TH', { country: 'TH', anonymized_at: PAST }),
  // An empty address, an address that is not a string, no address.
  member(thMember(8), 'TH', { country: 'TH', email: '' }),
  member(thMember(9), 'TH', { country: 'TH', email: 12345 }),
  member(thMember(10), 'TH', { country: 'TH', email: undefined }),
  // Two devices: counted once.
  member(thMember(11), 'TH', { country: 'TH', membership_tier: 'gogopass' }),
  // Disabled false is still in the audience.
  member(thMember(12), 'TH', { country: 'TH', disabled: false }),
  // No country and no tier: only in an audience with neither.
  member(thMember(13), 'TH'),
  // Another market.
  member(thMember(14), 'VN', { country: 'VN', membership_tier: 'gogopass' }),
  member(thMember(15), 'VN', { country: 'VN' }),
];

const TH_PREFERENCES = [
  preference(thMember(1), { push: true, email: true, marketing: true }),
  preference(thMember(2), { push: true, email: true, marketing: false }),
  preference(thMember(3), { push: true, email: true }),
  preference(thMember(5), { push: false, email: false, marketing: false }),
  preference(thMember(6), { push: true, email: true, marketing: true }),
  preference(thMember(7), { push: true, email: true, marketing: true }),
  preference(thMember(8), { push: true, email: true }),
  preference(thMember(9), { email: true }),
  preference(thMember(10), { email: true }),
  preference(thMember(11), { push: true, email: true, marketing: true }),
  preference(thMember(12), { email: true, marketing: true }),
  preference(thMember(13), { push: true, email: true }),
  preference(thMember(14), { push: true, email: true, marketing: true }),
  preference(thMember(15), { email: true }),
];

const device = (n: number, userId: Types.ObjectId) => ({
  _id: deviceOid(n),
  user_id: userId,
  token: `ExponentPushToken[recorded-${n}]`,
  platform: 'ios',
});

const DEVICES = [
  device(1, thMember(1)),
  device(2, thMember(3)),
  device(3, thMember(5)),
  device(4, thMember(6)),
  device(5, thMember(11)),
  device(6, thMember(11)),
  device(7, thMember(13)),
  device(8, thMember(14)),
];

// Market TH, country KH: 53 deliverable opted-in members, so the email page
// (50) has a next page, plus two that are not listed.
const PAGED_MEMBERS = [
  ...Array.from({ length: 53 }, (_, i) =>
    member(pagedMember(i + 1), 'TH', {
      country: 'KH',
      ...(i % 3 === 0 ? { membership_tier: 'gogopass' } : {}),
    }),
  ),
  member(pagedMember(54), 'TH', { country: 'KH', email_verified: false }),
  member(pagedMember(55), 'TH', { country: 'KH' }),
];

const PAGED_PREFERENCES = [
  ...Array.from({ length: 54 }, (_, i) =>
    preference(pagedMember(i + 1), { email: true }),
  ),
  preference(pagedMember(55), { email: false }),
];

// Market TH, country SG: the send's audience (three members) and one outside.
const SEND_MEMBERS = [
  member(sendMember(1), 'TH', { country: 'SG' }),
  member(sendMember(2), 'TH', { country: 'SG', membership_tier: 'gogopass' }),
  member(sendMember(3), 'TH', { country: 'SG', email_verified: false }),
  member(sendMember(4), 'TH', { country: 'SG', disabled: true }),
];

// Market MY: the scheduler's audience. Three in MY (two gogopass), one in SG.
const SCHEDULE_MEMBERS = [
  member(scheduleMember(1), 'MY', {
    country: 'MY',
    membership_tier: 'gogopass',
  }),
  member(scheduleMember(2), 'MY', {
    country: 'MY',
    membership_tier: 'gogopass',
  }),
  member(scheduleMember(3), 'MY', { country: 'MY' }),
  member(scheduleMember(4), 'MY', { country: 'SG' }),
  member(scheduleMember(5), 'MY', { country: 'MY', anonymized_at: PAST }),
];

const COPY = {
  en: { title: 'Recorded EN title', body: 'Recorded EN body' },
  th: { title: 'Recorded TH title', body: 'Recorded TH body' },
};

/** An approved campaign: approver, author and editor differ; hash current. */
const approvedCampaign = (
  n: number,
  market: string,
  audience: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) => {
  const content = {
    market,
    copy: COPY,
    channels: ['push'],
    path: '/wallet',
    audience,
  };
  return {
    _id: campaignOid(n),
    name: `Recorded campaign ${n}`,
    status: 'draft',
    ...content,
    created_by: 'recorded-author',
    updated_by: 'recorded-author',
    approved_by: 'recorded-approver',
    approved_at: PAST,
    approved_content_hash: campaignApprovalHash(content),
    createdAt: PAST,
    updatedAt: PAST,
    ...extra,
  };
};

const SEND_CAMPAIGNS = [
  approvedCampaign(1, 'TH', { markets: ['TH'], countries: ['SG'] }),
  approvedCampaign(2, 'TH', { markets: ['TH'], countries: ['SG'] }),
  approvedCampaign(3, 'TH', { markets: ['TH'], countries: ['BN'] }),
];

const scheduledCampaign = (
  n: number,
  audience: Record<string, unknown>,
  approvedCount: number,
) =>
  approvedCampaign(n, 'MY', audience, {
    status: 'scheduled',
    scheduled_at: PAST,
    scheduled_recipient_count: approvedCount,
    schedule_attempts: 0,
  });

const caller: Record<string, unknown> = { ...RECORDED_HQ_ADMIN };
function as(identity: Record<string, unknown>): void {
  for (const key of Object.keys(caller)) delete caller[key];
  Object.assign(caller, identity);
}
const asAdmin = (
  scope: Record<string, unknown> = { kind: 'hq' },
  role = 'superadmin',
) => as({ ...RECORDED_HQ_ADMIN, role, scope });

const post = (pathAndQuery: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path: pathAndQuery,
  body,
});
const preview = (body: unknown, query = ''): RecordedRequest =>
  post(`/admin/notification-campaigns/preview${query}`, body);

describeLocalMongo(
  'campaign audience counts, recorded (#6400 Part 24c)',
  () => {
    jest.setTimeout(60_000);
    const emailStandIn = {
      sendEmail: async () => ({ id: 'recorded-email' }),
    };

    const connRef = () => connection();
    const { replay, connection, nestApp } = useRecordedApp(
      'campaign-audience-counts',
      baseMongoUri!,
      {
        modules: [
          AdminGuardAccountsModule,
          MemberGuardAccountsModule,
          CampaignAudienceCountsRecordedModule,
        ],
        guards: [
          AuthAdminGuard,
          RolesGuard,
          RateLimitGuard,
          FirebaseAuthGuard,
          TermsAcceptanceGuard,
        ],
        user: caller,
        env: {
          CAMPAIGN_INBOX_ENABLED: '1',
          CRON_ENABLED: undefined,
          SCHEDULER_LOCK_ENABLED: undefined,
          NOTIFICATION_CAMPAIGNS_ENABLED: '1',
          PROMO_UPDATES_ENABLED: undefined,
          PROMO_UPDATES_CONSENT_MODE: undefined,
        },
        mongo: { monitorCommands: true },
        bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
        providers: [[EmailService, emailStandIn]],
        effects: {
          commands: mongoCommandLog(connRef, WATCHED),
          exact: exactCommandLog(connRef, WATCHED),
        },
      },
    );

    // The scheduler step's campaign after the run: what the count decided.
    let stepCampaign: Types.ObjectId | undefined;
    const campaignAfter: EffectSource = {
      begin: () => undefined,
      end: async () => {
        const row = await connection()
          .collection('notification_campaigns')
          .findOne(
            { _id: stepCampaign },
            {
              projection: {
                _id: 0,
                status: 1,
                recipient_count: 1,
                schedule_actual_recipient_count: 1,
                schedule_review_reason: 1,
                schedule_attempts: 1,
                sent_at: 1,
                send_started_at: 1,
                audience_audit: 1,
              },
            },
          );
        const batches = await connection()
          .collection('campaign_outbox')
          .countDocuments({ campaign_id: stepCampaign });
        return { row, batches };
      },
    };

    const callRecordings = path.join(
      __dirname,
      '../test-support/recorded/campaign-audience-counts/calls',
    );
    const replayCall = recordedServiceCalls(callRecordings, {
      effects: {
        commands: mongoCommandLog(connRef, WATCHED),
        exact: exactCommandLog(connRef, WATCHED),
        campaign: campaignAfter,
      },
    });

    let campaignService: NotificationCampaignService;

    beforeAll(async () => {
      campaignService = nestApp().get(NotificationCampaignService);
      await connection()
        .collection('users')
        .insertMany([
          ...TH_MEMBERS,
          ...PAGED_MEMBERS,
          ...SEND_MEMBERS,
          ...SCHEDULE_MEMBERS,
        ]);
      await connection()
        .collection('notificationpreferences')
        .insertMany([...TH_PREFERENCES, ...PAGED_PREFERENCES]);
      await connection().collection('pushdevices').insertMany(DEVICES);
      await connection()
        .collection('notification_campaigns')
        .insertMany(SEND_CAMPAIGNS);
    });

    afterAll(() => {
      expect(replayCall.unreplayed()).toEqual([]);
    });

    describe('preview', () => {
      beforeEach(() => asAdmin());

      it('01-preview-hq-default-th-whole-market', () =>
        replay(
          '01-preview-hq-default-th-whole-market',
          preview({ audience: {} }),
        ));

      it('02-preview-countries-and-tiers', () =>
        replay(
          '02-preview-countries-and-tiers',
          preview({
            audience: {
              countries: ['th', 'LA'],
              membership_tiers: ['gogopass'],
            },
            category: 'service',
          }),
        ));

      it('03-preview-promotional-opt-in', () =>
        replay(
          '03-preview-promotional-opt-in',
          preview({ audience: { countries: ['TH'] }, category: 'promotional' }),
        ));

      it('04-preview-promotional-opt-out', async () => {
        process.env.PROMO_UPDATES_CONSENT_MODE = 'opt_out';
        try {
          await replay(
            '04-preview-promotional-opt-out',
            preview({
              audience: { countries: ['TH'] },
              category: 'promotional',
            }),
          );
        } finally {
          delete process.env.PROMO_UPDATES_CONSENT_MODE;
        }
      });

      it('05-preview-empty-audience-skips-the-reach', () =>
        replay(
          '05-preview-empty-audience-skips-the-reach',
          preview({ audience: { countries: ['BN'] } }),
        ));

      it('06-preview-market-vn', () =>
        replay(
          '06-preview-market-vn',
          preview({ audience: {} }, '?market=VN'),
        ));

      it('07-preview-emails-first-page', () =>
        replay(
          '07-preview-emails-first-page',
          preview({ audience: { countries: ['KH'] }, list_emails: true }),
        ));

      it('08-preview-emails-after-the-cursor', () =>
        replay(
          '08-preview-emails-after-the-cursor',
          preview({
            audience: { countries: ['KH'] },
            list_emails: true,
            emails_cursor: pagedMember(50).toHexString(),
          }),
        ));

      it('09-preview-emails-cursor-not-an-object-id', () =>
        replay(
          '09-preview-emails-cursor-not-an-object-id',
          preview({
            audience: { countries: ['TH'] },
            list_emails: true,
            emails_cursor: 'not-an-object-id',
          }),
        ));

      it('10-preview-emails-not-read-for-an-admin-below-super', () => {
        asAdmin({ kind: 'hq' }, 'admin');
        return replay(
          '10-preview-emails-not-read-for-an-admin-below-super',
          preview({ audience: { countries: ['TH'] }, list_emails: true }),
        );
      });

      it('11-preview-country-admin-out-of-scope-refused', () => {
        asAdmin({ kind: 'country', countryCodes: ['TH'] });
        return replay(
          '11-preview-country-admin-out-of-scope-refused',
          preview({ audience: {} }, '?market=VN'),
        );
      });

      it('12-preview-unregistered-country-refused', () =>
        replay(
          '12-preview-unregistered-country-refused',
          preview({ audience: { countries: ['ZZ'] } }),
        ));

      it('13-preview-foreign-market-in-audience-refused', () =>
        replay(
          '13-preview-foreign-market-in-audience-refused',
          preview({ audience: { markets: ['VN'] } }),
        ));
    });

    describe('send', () => {
      beforeEach(() => asAdmin());

      const send = (n: number, expected: number): RecordedRequest =>
        post(
          `/admin/notification-campaigns/${campaignOid(n).toHexString()}/send`,
          {
            expected_recipient_count: expected,
          },
        );

      it('14-send-count-matches-starts-the-send', () =>
        replay('14-send-count-matches-starts-the-send', send(1, 3)));

      it('15-send-count-drifted-refused', () =>
        replay('15-send-count-drifted-refused', send(2, 5)));

      it('16-send-empty-audience-sends-at-once', () =>
        replay('16-send-empty-audience-sends-at-once', send(3, 0)));
    });

    describe('scheduler', () => {
      const tick = (
        name: string,
        campaign: ReturnType<typeof scheduledCampaign>,
      ): Promise<void> =>
        replayCall(
          name,
          {
            method: 'processDueSchedules',
            campaign: campaign._id.toHexString(),
          },
          () => campaignService.processDueSchedules(new Date()),
          async () => {
            stepCampaign = campaign._id;
            await connection()
              .collection('notification_campaigns')
              .insertOne(campaign);
          },
        );

      it('s01-schedule-count-matches-starts-the-send', () =>
        tick(
          's01-schedule-count-matches-starts-the-send',
          scheduledCampaign(
            11,
            {
              markets: ['MY'],
              countries: ['MY'],
              membership_tiers: ['gogopass'],
            },
            2,
          ),
        ));

      it('s02-schedule-audience-drift-parks-for-review', () =>
        tick(
          's02-schedule-audience-drift-parks-for-review',
          scheduledCampaign(12, { markets: ['MY'], countries: ['MY'] }, 7),
        ));

      it('s03-schedule-empty-audience-sends-at-once', () =>
        tick(
          's03-schedule-empty-audience-sends-at-once',
          scheduledCampaign(13, { markets: ['MY'], countries: ['BN'] }, 0),
        ));
    });
  },
);
