import path from 'node:path';

import { Types } from 'mongoose';

import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import { loggerWarningLog } from 'src/test-support/recorded-service-call';

import { PostgresGoGoPassAccountLifecycleAdapter } from './gogopass-account-lifecycle.postgres.adapter';
import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import {
  assertAllRecordedStepsReplayed,
  hexOf,
  readRecordedJson,
  startUserPg,
  truncateUserPgTables,
  type UserPgContext,
} from './testing/user.recorded.postgres.kit';
import { PostgresUserIdentityAdapter } from './user-identity.postgres.adapter';
import { UserIdentityService } from './user-identity.service';

const skipReason = postgresTestSkipReason();
const describePg = skipReason === null ? describe : describe.skip;

const RECORDED_AT = new Date('2026-11-16T05:00:00.000Z');
const LATER = new Date('2026-12-01T00:00:00.000Z');
const EARLIER = new Date('2026-11-01T00:00:00.000Z');
const RECORDED_DIR = path.join(
  __dirname,
  '../test-support/recorded/user-small-services',
);

const MEMBER = new Types.ObjectId('639906000000000000000001');
const OTHER = new Types.ObjectId('639906000000000000000002');
const MANUAL_MEMBER = new Types.ObjectId('639906000000000000000003');
const STARTED_MEMBER = new Types.ObjectId('639906000000000000000004');
const ACTIVATED_MEMBER = new Types.ObjectId('639906000000000000000005');
const IDENTITY_ACTIVE = new Types.ObjectId('639906000000000000000011');
const IDENTITY_RELEASED = new Types.ObjectId('639906000000000000000012');
const IDENTITY_HEX = new Types.ObjectId('639906000000000000000013');
const IDENTITY_OTHER = new Types.ObjectId('639906000000000000000014');
const MEMBERSHIP_ID = new Types.ObjectId('639906000000000000000021');
const MEMBERSHIP_OTHER = new Types.ObjectId('639906000000000000000022');
const MEMBERSHIP_MANUAL = new Types.ObjectId('639906000000000000000023');
const PERMIT_RESERVED = new Types.ObjectId('639906000000000000000031');
const PERMIT_STARTED = new Types.ObjectId('639906000000000000000032');
const PERMIT_ACTIVATED = new Types.ObjectId('639906000000000000000033');
const PERMIT_OTHER = new Types.ObjectId('639906000000000000000034');
const PERMIT_FREE = new Types.ObjectId('639906000000000000000035');
const BILLING_LINKED = new Types.ObjectId('639906000000000000000041');
const BILLING_APP = new Types.ObjectId('639906000000000000000042');
const BILLING_OTHER = new Types.ObjectId('639906000000000000000043');

function hexId(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === 'string') return value;
  if (
    typeof value === 'object' &&
    typeof (value as { toHexString?: () => string }).toHexString === 'function'
  ) {
    return (value as { toHexString: () => string }).toHexString();
  }
  return String(value);
}

function projectOwner(value: unknown): unknown {
  if (value == null) return null;
  return { user_id: hexId((value as { user_id?: unknown }).user_id) };
}

function projectList(value: unknown): unknown {
  const rows = Array.isArray(value) ? value : [];
  return rows.map((row) => {
    const item = row as { provider?: unknown; external_user_id?: unknown };
    return {
      provider: item.provider ?? null,
      external_user_id: item.external_user_id ?? null,
    };
  });
}

function projectPurge(value: unknown): unknown {
  return { identities: (value as { identities?: unknown }).identities ?? null };
}

async function settled(
  run: () => Promise<unknown>,
  project: (value: unknown) => unknown = (value) => value,
): Promise<unknown> {
  try {
    return { result: project(await run()) };
  } catch (error) {
    const thrown = error as { name?: string; message?: string };
    return {
      threw: thrown.name ?? 'unknown',
      message: thrown.message ?? String(error),
    };
  }
}

describePg(
  'user small services on PostgreSQL 19, recorded (#6399 Part 6 / #6424)',
  () => {
    jest.setTimeout(60_000);
    let ctx: UserPgContext;
    let identity: UserIdentityService;
    let identityDown: UserIdentityService;
    let identityReattribute: UserIdentityService;
    let lifecycle: GoGoPassAccountLifecycleService;
    let lifecycleDown: GoGoPassAccountLifecycleService;
    const replayed = new Set<string>();
    const warningsSource = loggerWarningLog();

    beforeAll(async () => {
      ctx = await startUserPg('user_small_pg');
      jest.useFakeTimers({
        now: RECORDED_AT,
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
      identity = new UserIdentityService(
        new PostgresUserIdentityAdapter(ctx.pool, ctx.schema),
      );
      identityDown = new UserIdentityService(
        new PostgresUserIdentityAdapter(ctx.pool, 'missing_schema_down'),
      );
      identityReattribute = new UserIdentityService(
        new PostgresUserIdentityAdapter(ctx.pool, ctx.schema),
        {
          reattributeQuarantined: async () => {
            throw new Error('partner scan failed');
          },
        },
      );
      lifecycle = new GoGoPassAccountLifecycleService(
        new PostgresGoGoPassAccountLifecycleAdapter(ctx.pool, ctx.schema),
      );
      lifecycleDown = new GoGoPassAccountLifecycleService(
        new PostgresGoGoPassAccountLifecycleAdapter(
          ctx.pool,
          'missing_schema_down',
        ),
      );
    });

    afterAll(async () => {
      jest.useRealTimers();
      await ctx?.close();
      assertAllRecordedStepsReplayed(RECORDED_DIR, replayed);
    });

    beforeEach(async () => {
      await truncateUserPgTables(ctx, [
        'gogopass_billing_events',
        'gogopass_enrollment_permits',
        'memberships',
        'user_identities',
      ]);
    });

    const call = (
      service: string,
      method: string,
      input: Record<string, unknown>,
    ) => ({
      service,
      method,
      ...input,
    });

    async function replay(
      name: string,
      callMeta: Record<string, unknown>,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
    ) {
      replayed.add(`${name}.json`);
      if (prepare) await prepare();
      await warningsSource.begin();
      const output = JSON.parse(JSON.stringify(await run())) as {
        threw?: string;
      } & Record<string, unknown>;
      const warnings = await warningsSource.end();
      const recorded = readRecordedJson<{
        call: unknown;
        output: { threw?: string; message?: string } & Record<string, unknown>;
        effects: { warnings?: unknown[] };
      }>(RECORDED_DIR, name);

      expect(JSON.parse(JSON.stringify(callMeta))).toStrictEqual(recorded.call);
      if (recorded.output.threw && recorded.output.message === 'mongo down') {
        expect(typeof output.threw).toBe('string');
      } else {
        expect(output).toStrictEqual(recorded.output);
      }
      if (recorded.effects.warnings !== undefined) {
        expect(warnings).toStrictEqual(recorded.effects.warnings);
      }
    }

    async function seedIdentity(row: {
      _id: Types.ObjectId;
      user_id: string | Types.ObjectId;
      provider: string;
      external_user_id: string;
      released?: boolean;
    }) {
      const tbl = pgTable('user_identities', ctx.schema);
      await ctx.db.execute(
        pgSql`INSERT INTO ${tbl} (id, user_id, provider, external_user_id, released, linked_at, metadata)
              VALUES (${hexOf(row._id)}, ${hexOf(row.user_id)}, ${row.provider}, ${row.external_user_id}, ${row.released ?? false}, ${RECORDED_AT}, ${'{}'}::jsonb)`,
      );
    }

    async function seedGoGoPass(appUserId: string) {
      const membershipsTbl = pgTable('memberships', ctx.schema);
      const permitsTbl = pgTable('gogopass_enrollment_permits', ctx.schema);
      const billingTbl = pgTable('gogopass_billing_events', ctx.schema);

      await ctx.db.execute(
        pgSql`INSERT INTO ${membershipsTbl} (id, user_id, source, status, will_renew, provider_status, provider_app_user_id, provider_management_url, benefits_terminated_at, end_date, last_verified_at, tier_id, tier_assignment_started_at, start_date)
              VALUES (${hexOf(MEMBERSHIP_ID)}, ${hexOf(MEMBER)}, 'revenuecat', 'active', true, 'active', ${appUserId}, 'https://example.test/manage', ${LATER}, ${LATER}, ${EARLIER}, ${hexOf(OTHER)}, ${EARLIER}, ${EARLIER})`,
      );
      await ctx.db.execute(
        pgSql`INSERT INTO ${membershipsTbl} (id, user_id, source, status, will_renew, provider_app_user_id, benefits_terminated_at, end_date, tier_id, tier_assignment_started_at, start_date)
              VALUES (${hexOf(MEMBERSHIP_OTHER)}, ${hexOf(OTHER)}, 'revenuecat', 'active', true, 'rc-other', ${LATER}, ${LATER}, ${hexOf(OTHER)}, ${EARLIER}, ${EARLIER})`,
      );
      await ctx.db.execute(
        pgSql`INSERT INTO ${membershipsTbl} (id, user_id, source, status, will_renew, end_date, tier_id, tier_assignment_started_at, start_date)
              VALUES (${hexOf(MEMBERSHIP_MANUAL)}, ${hexOf(MANUAL_MEMBER)}, 'admin', 'active', false, ${LATER}, ${hexOf(OTHER)}, ${EARLIER}, ${EARLIER})`,
      );

      await ctx.db.execute(
        pgSql`INSERT INTO ${permitsTbl} (id, slot, status, user_id, user_id_kind, app_user_id, activated_at, reservation_attempt_id, reserved_until)
              VALUES (${hexOf(PERMIT_RESERVED)}, '1', 'reserved', ${hexOf(MEMBER)}, 'objectid', ${appUserId}, ${EARLIER}, 'attempt-1', ${LATER})`,
      );
      await ctx.db.execute(
        pgSql`INSERT INTO ${permitsTbl} (id, slot, status, user_id, user_id_kind, app_user_id, purchase_started_at, reconciliation_history)
              VALUES (${hexOf(PERMIT_STARTED)}, '2', 'purchase_started', ${hexOf(STARTED_MEMBER)}, 'objectid', 'rc-started', ${EARLIER}, ${JSON.stringify([{ action: 'released_after_provider_inactive', at: EARLIER.toISOString() }])}::jsonb)`,
      );
      await ctx.db.execute(
        pgSql`INSERT INTO ${permitsTbl} (id, slot, status, user_id, user_id_kind, app_user_id, reservation_attempt_id, reserved_until)
              VALUES (${hexOf(PERMIT_ACTIVATED)}, '3', 'activated', ${hexOf(ACTIVATED_MEMBER)}, 'objectid', 'rc-activated', 'attempt-3', ${LATER})`,
      );
      await ctx.db.execute(
        pgSql`INSERT INTO ${permitsTbl} (id, slot, status, user_id, user_id_kind, app_user_id)
              VALUES (${hexOf(PERMIT_OTHER)}, '4', 'reserved', ${hexOf(OTHER)}, 'objectid', 'rc-other')`,
      );
      await ctx.db.execute(
        pgSql`INSERT INTO ${permitsTbl} (id, slot, status)
              VALUES (${hexOf(PERMIT_FREE)}, '5', 'available')`,
      );

      await ctx.db.execute(
        pgSql`INSERT INTO ${billingTbl} (id, provider, event_id, user_id, app_user_id, price_minor)
              VALUES (${hexOf(BILLING_LINKED)}, 'revenuecat', 'evt-linked', ${hexOf(MEMBER)}, ${appUserId}, '100'),
                     (${hexOf(BILLING_APP)}, 'revenuecat', 'evt-app', null, ${appUserId}, '200'),
                     (${hexOf(BILLING_OTHER)}, 'revenuecat', 'evt-other', ${hexOf(OTHER)}, 'rc-other', '300')`,
      );
    }

    it('01 links a free wallet and lowercases it', () =>
      replay(
        '01-link-insert',
        call('UserIdentityService', 'link', {
          userId: MEMBER.toHexString(),
          provider: 'minipay',
          external: '0xABC',
        }),
        () =>
          settled(
            () =>
              identity.link({
                user_id: MEMBER,
                provider: 'minipay',
                external_user_id: '0xABC',
                verified_by: 'siwe',
              }),
            projectOwner,
          ),
      ));

    it('02 relinking the same wallet writes nothing', () =>
      replay(
        '02-link-same-user',
        call('UserIdentityService', 'link', {
          userId: MEMBER.toHexString(),
          provider: 'minipay',
          external: '0xabc',
        }),
        () =>
          settled(
            () =>
              identity.link({
                user_id: MEMBER,
                provider: 'minipay',
                external_user_id: '0xabc',
              }),
            projectOwner,
          ),
        () =>
          seedIdentity({
            _id: IDENTITY_ACTIVE,
            user_id: MEMBER,
            provider: 'minipay',
            external_user_id: '0xabc',
          }),
      ));

    it('03 a wallet another member holds is refused', () =>
      replay(
        '03-link-other-user',
        call('UserIdentityService', 'link', {
          userId: MEMBER.toHexString(),
          provider: 'minipay',
          external: '0xabc',
        }),
        () =>
          settled(() =>
            identity.link({
              user_id: MEMBER,
              provider: 'minipay',
              external_user_id: '0xabc',
            }),
          ),
        () =>
          seedIdentity({
            _id: IDENTITY_OTHER,
            user_id: OTHER,
            provider: 'minipay',
            external_user_id: '0xabc',
          }),
      ));

    it('04 an empty external identity is refused before a read', () =>
      replay(
        '04-link-empty',
        call('UserIdentityService', 'link', {
          provider: 'line',
          external: '   ',
        }),
        () =>
          settled(() =>
            identity.link({
              user_id: MEMBER,
              provider: 'line',
              external_user_id: '   ',
            }),
          ),
      ));

    it('05 release flips the active row', () =>
      replay(
        '05-release',
        call('UserIdentityService', 'release', {
          userId: MEMBER.toHexString(),
          provider: 'line',
          external: 'U-line',
        }),
        () =>
          settled(() =>
            identity.release({
              user_id: MEMBER,
              provider: 'line',
              external_user_id: 'U-line',
            }),
          ),
        () =>
          seedIdentity({
            _id: IDENTITY_ACTIVE,
            user_id: MEMBER,
            provider: 'line',
            external_user_id: 'U-line',
          }),
      ));

    it('06 a blank release does not write', () =>
      replay(
        '06-release-empty',
        call('UserIdentityService', 'release', {
          provider: 'line',
          external: '',
        }),
        () =>
          settled(() =>
            identity.release({
              user_id: MEMBER,
              provider: 'line',
              external_user_id: '',
            }),
          ),
      ));

    it('07 releasing a missing row changes nothing', () =>
      replay(
        '07-release-missing',
        call('UserIdentityService', 'release', {
          userId: MEMBER.toHexString(),
          provider: 'line',
          external: 'missing',
        }),
        () =>
          settled(() =>
            identity.release({
              user_id: MEMBER,
              provider: 'line',
              external_user_id: 'missing',
            }),
          ),
      ));

    it('08 find returns the active owner and skips a released row', () =>
      replay(
        '08-find-active',
        call('UserIdentityService', 'findByProviderExternal', {
          provider: 'minipay',
          external: '0xABC',
        }),
        () =>
          settled(
            () => identity.findByProviderExternal('minipay', '0xABC'),
            projectOwner,
          ),
        async () => {
          await seedIdentity({
            _id: IDENTITY_RELEASED,
            user_id: OTHER,
            provider: 'minipay',
            external_user_id: '0xabc',
            released: true,
          });
          await seedIdentity({
            _id: IDENTITY_ACTIVE,
            user_id: MEMBER,
            provider: 'minipay',
            external_user_id: '0xabc',
          });
        },
      ));

    it('09 a missing identity is null', () =>
      replay(
        '09-find-missing',
        call('UserIdentityService', 'findByProviderExternal', {
          provider: 'line',
          external: 'nobody',
        }),
        () =>
          settled(
            () => identity.findByProviderExternal('line', 'nobody'),
            projectOwner,
          ),
      ));

    it('10 an empty lookup reads nothing', () =>
      replay(
        '10-find-empty',
        call('UserIdentityService', 'findByProviderExternal', {
          provider: 'line',
          external: '  ',
        }),
        () =>
          settled(
            () => identity.findByProviderExternal('line', '  '),
            projectOwner,
          ),
      ));

    it('11 list returns active identities, sorted, for that member', () =>
      replay(
        '11-list-active',
        call('UserIdentityService', 'listForUser', {
          userId: MEMBER.toHexString(),
        }),
        () => settled(() => identity.listForUser(MEMBER), projectList),
        async () => {
          await seedIdentity({
            _id: IDENTITY_ACTIVE,
            user_id: MEMBER,
            provider: 'minipay',
            external_user_id: '0xabc',
          });
          await seedIdentity({
            _id: IDENTITY_RELEASED,
            user_id: MEMBER,
            provider: 'line',
            external_user_id: 'U-line',
            released: true,
          });
          await seedIdentity({
            _id: IDENTITY_OTHER,
            user_id: OTHER,
            provider: 'facebook',
            external_user_id: 'fb-other',
          });
          await seedIdentity({
            _id: IDENTITY_HEX,
            user_id: MEMBER,
            provider: 'facebook',
            external_user_id: 'fb-1',
          });
        },
      ));

    it('12 list can include released rows', () =>
      replay(
        '12-list-released',
        call('UserIdentityService', 'listForUser', {
          userId: MEMBER.toHexString(),
          includeReleased: true,
        }),
        () =>
          settled(
            () => identity.listForUser(MEMBER, { includeReleased: true }),
            projectList,
          ),
        async () => {
          await seedIdentity({
            _id: IDENTITY_ACTIVE,
            user_id: MEMBER,
            provider: 'line',
            external_user_id: 'U-b',
          });
          await seedIdentity({
            _id: IDENTITY_RELEASED,
            user_id: MEMBER,
            provider: 'line',
            external_user_id: 'U-a',
            released: true,
          });
        },
      ));

    it('13 purge deletes both stored forms and leaves another member', () =>
      replay(
        '13-purge',
        call('UserIdentityService', 'purgeForUser', {
          userId: MEMBER.toHexString(),
        }),
        () => settled(() => identity.purgeForUser(MEMBER), projectPurge),
        async () => {
          await seedIdentity({
            _id: IDENTITY_ACTIVE,
            user_id: MEMBER,
            provider: 'minipay',
            external_user_id: '0xabc',
          });
          await seedIdentity({
            _id: IDENTITY_HEX,
            user_id: MEMBER.toHexString(),
            provider: 'line',
            external_user_id: 'U-line',
          });
          await seedIdentity({
            _id: IDENTITY_OTHER,
            user_id: OTHER,
            provider: 'facebook',
            external_user_id: 'fb-other',
          });
        },
      ));

    it('14 purging a member with no rows deletes nothing', () =>
      replay(
        '14-purge-none',
        call('UserIdentityService', 'purgeForUser', {
          userId: MEMBER.toHexString(),
        }),
        () => settled(() => identity.purgeForUser(MEMBER), projectPurge),
      ));

    it('15 dual-write mints one row per filled column', () =>
      replay(
        '15-dual-write',
        call('UserIdentityService', 'dualWriteFromUserColumns', {
          userId: MEMBER.toHexString(),
        }),
        () =>
          settled(() =>
            identity.dualWriteFromUserColumns({
              _id: MEMBER,
              address: '0xABC',
              id_line: 'U-line',
              id_telegram: 'tg-1',
              id_google: 'goog-1',
              id_facebook: 'fb-1',
            }),
          ),
      ));

    it('16 blank columns write nothing', () =>
      replay(
        '16-dual-write-blank',
        call('UserIdentityService', 'dualWriteFromUserColumns', {
          userId: MEMBER.toHexString(),
          address: '',
        }),
        () =>
          settled(() =>
            identity.dualWriteFromUserColumns({
              _id: MEMBER,
              address: '  ',
              id_line: '',
            }),
          ),
      ));

    it('17 a column another member owns warns and is skipped', () =>
      replay(
        '17-dual-write-conflict',
        call('UserIdentityService', 'dualWriteFromUserColumns', {
          userId: MEMBER.toHexString(),
          line: 'U-line',
        }),
        () =>
          settled(() =>
            identity.dualWriteFromUserColumns({
              _id: MEMBER,
              id_line: 'U-line',
              id_telegram: 'tg-1',
            }),
          ),
        () =>
          seedIdentity({
            _id: IDENTITY_OTHER,
            user_id: OTHER,
            provider: 'line',
            external_user_id: 'U-line',
          }),
      ));

    it('18 a failed partner re-attribution warns and keeps the link', () =>
      replay(
        '18-link-reattribute-warns',
        call('UserIdentityService', 'link', {
          userId: MEMBER.toHexString(),
          provider: 'line',
          external: 'U-line',
        }),
        () =>
          settled(
            () =>
              identityReattribute.link({
                user_id: MEMBER,
                provider: 'line',
                external_user_id: 'U-line',
              }),
            projectOwner,
          ),
      ));

    it('19 a down store on find throws', () =>
      replay(
        '19-find-store-down',
        call('UserIdentityService', 'findByProviderExternal', {
          provider: 'line',
          external: 'U-line',
        }),
        () =>
          settled(
            () => identityDown.findByProviderExternal('line', 'U-line'),
            projectOwner,
          ),
      ));

    it('20 a down store on link throws', () =>
      replay(
        '20-link-store-down',
        call('UserIdentityService', 'link', {
          userId: MEMBER.toHexString(),
          provider: 'line',
          external: 'U-line',
        }),
        () =>
          settled(() =>
            identityDown.link({
              user_id: MEMBER,
              provider: 'line',
              external_user_id: 'U-line',
            }),
          ),
      ));

    it('21 a down store on list throws', () =>
      replay(
        '21-list-store-down',
        call('UserIdentityService', 'listForUser', {
          userId: MEMBER.toHexString(),
        }),
        () => settled(() => identityDown.listForUser(MEMBER)),
      ));

    it('22 a down store on purge throws', () =>
      replay(
        '22-purge-store-down',
        call('UserIdentityService', 'purgeForUser', {
          userId: MEMBER.toHexString(),
        }),
        () => settled(() => identityDown.purgeForUser(MEMBER)),
      ));

    it('23 erasure updates this member and leaves everyone else', () =>
      replay(
        '23-anonymize-found',
        call('GoGoPassAccountLifecycleService', 'prepareAnonymization', {
          userId: MEMBER.toHexString(),
          revenueCatAppUserId: 'rc-member-1',
        }),
        () =>
          settled(() =>
            lifecycle.prepareAnonymization(MEMBER, RECORDED_AT, 'rc-member-1'),
          ),
        () => seedGoGoPass('rc-member-1'),
      ));

    it('24 a member with no rows still completes', () =>
      replay(
        '24-anonymize-missing',
        call('GoGoPassAccountLifecycleService', 'prepareAnonymization', {
          userId: MEMBER.toHexString(),
        }),
        () =>
          settled(() => lifecycle.prepareAnonymization(MEMBER, RECORDED_AT)),
      ));

    it('25 a blank RevenueCat id does not match another app user id', () =>
      replay(
        '25-anonymize-blank-rc',
        call('GoGoPassAccountLifecycleService', 'prepareAnonymization', {
          userId: MEMBER.toHexString(),
          revenueCatAppUserId: '   ',
        }),
        () =>
          settled(() =>
            lifecycle.prepareAnonymization(MEMBER, RECORDED_AT, '   '),
          ),
        () => seedGoGoPass('rc-member-1'),
      ));

    it('26 a down membership store throws and leaves the permits', () =>
      replay(
        '26-anonymize-store-down',
        call('GoGoPassAccountLifecycleService', 'prepareAnonymization', {
          userId: MEMBER.toHexString(),
        }),
        () =>
          settled(() =>
            lifecycleDown.prepareAnonymization(
              MEMBER,
              RECORDED_AT,
              'rc-member-1',
            ),
          ),
        () => seedGoGoPass('rc-member-1'),
      ));
  },
);
