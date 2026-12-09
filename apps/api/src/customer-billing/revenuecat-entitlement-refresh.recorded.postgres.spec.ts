import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { QuestTaskEngineModule } from 'src/quest-task-engine/quest-task-engine.module';
import type { TestPostgres } from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';

import { CustomerBillingModule } from './customer-billing.module';
import {
  CUSTOMER_BILLING_OPTIONS,
  CUSTOMER_BILLING_PROVIDER,
} from './customer-billing.types';
import { RevenueCatEntitlementRefreshService } from './revenuecat-entitlement-refresh.service';
import {
  REVENUECAT_ENTITLEMENT_PROVIDER,
  REVENUECAT_OPTIONS,
  type RevenueCatOptions,
} from './revenuecat.types';
import {
  idOf,
  questTransactionsStandIn,
  settle,
  standInLog,
  type Row,
} from './testing/recording-kit';
import {
  active,
  appId,
  at,
  digest,
  HOUR,
  memberId,
  MINUTE,
  NOW,
  PRODUCT,
  TIER,
} from './testing/revenuecat-recording-kit';
import {
  bootPgSchema,
  describePgRecorded,
  FakeConnectionModule,
  insertPgMembership,
  insertPgPermit,
  insertPgTier,
  insertPgUser,
  loadRecordedJson,
  truncateBillingTables,
  withBrokenPgTable,
} from './testing/postgres-recording-kit';

const RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/revenuecat-entitlement-refresh',
);

function membershipRow(n: number, fields: Row = {}): Row {
  return {
    _id: idOf(20, n),
    user_id: memberId(n),
    tier_id: TIER,
    status: 'active',
    start_date: at(-24 * HOUR),
    end_date: at(24 * HOUR),
    source: 'revenuecat',
    provider_app_user_id: appId(n),
    provider_entitlement_id: 'gogopass',
    provider_environment: 'production',
    provider_product_id: PRODUCT,
    last_verified_at: at(-7 * HOUR),
    ...fields,
  };
}

function permitRow(n: number, fields: Row = {}): Row {
  return {
    _id: idOf(21, n),
    slot: n,
    app_user_id: appId(n),
    user_id: memberId(n),
    status: 'purchase_started',
    purchase_started_at: at(-24 * HOUR),
    reserved_until: at(HOUR),
    last_provider_inactive_at: at(-HOUR),
    provider_inactive_observations: 1,
    ...fields,
  };
}

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

type RefreshRecording = {
  output: { returned?: unknown; threw?: { message: string } };
  effects: {
    revenuecat: Array<{ appUserId: string }>;
  };
};

describePgRecorded(
  'RevenueCat entitlement refresh PG19 recorded parity (#6424)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let server: TestPostgres;
    let pool: Pool;
    let moduleRef: TestingModule;
    let refresh: RevenueCatEntitlementRefreshService;

    const providerLog = standInLog();
    const questLog = standInLog();
    const fetchEntitlement = jest.fn(async (id: string) => active(id));
    const options: RevenueCatOptions = {
      acceptedEnvironment: 'production',
      apiBaseUrl: 'https://revenuecat.invalid',
      apiKey: '',
      enabled: true,
      entitlementId: 'gogopass',
      pilotUserIds: [],
      productIds: [PRODUCT],
      purchaseOpensAt: null,
      restoreBehavior: 'keep_original',
      tierId: TIER.toHexString(),
      webhookAuthorization: digest('synthetic recording authorization'),
      webhookHmacSecret: digest('synthetic recording signing material'),
    };

    const prevStore = process.env.DATA_STORE;
    const prevSchema = process.env.POSTGRES_SCHEMA;
    const prevUrl = process.env.POSTGRES_URL;
    const prevCron = process.env.CRON_ENABLED;
    const prevLock = process.env.SCHEDULER_LOCK_ENABLED;
    const replayed = new Set<string>();

    beforeAll(async () => {
      let postgresUrl: string;
      ({ server, pool, postgresUrl } = await bootPgSchema(schema));
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_SCHEMA = schema;
      process.env.POSTGRES_URL = postgresUrl;

      const builder = Test.createTestingModule({
        imports: [FakeConnectionModule, CustomerBillingModule],
      });
      builder.overrideModule(QuestTaskEngineModule).useModule(
        questTransactionsStandIn(questLog, {
          enabled: false,
          journal: 'not-required',
        }),
      );
      builder.overrideProvider(POSTGRES_POOL).useValue(pool);
      builder.overrideProvider(CUSTOMER_BILLING_OPTIONS).useValue({
        enabled: false,
        stripeSecretKey: '',
        stripeWebhookSecret: '',
        appBaseUrl: 'https://app.invalid',
      });
      builder.overrideProvider(CUSTOMER_BILLING_PROVIDER).useValue({});
      builder.overrideProvider(REVENUECAT_OPTIONS).useValue(options);
      builder.overrideProvider(REVENUECAT_ENTITLEMENT_PROVIDER).useValue({
        getEntitlement: (appUserId: string) => {
          providerLog.record({ appUserId });
          return fetchEntitlement(appUserId);
        },
      });
      builder
        .overrideGuard(FirebaseAuthGuard)
        .useValue({ canActivate: () => true });
      builder
        .overrideGuard(TermsAcceptanceGuard)
        .useValue({ canActivate: () => true });
      builder
        .overrideGuard(RateLimitGuard)
        .useValue({ canActivate: () => true });

      moduleRef = await builder.compile();
      refresh = moduleRef.get(RevenueCatEntitlementRefreshService);
    }, 60_000);

    beforeEach(async () => {
      jest.useFakeTimers({
        now: NOW,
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
      options.enabled = true;
      fetchEntitlement.mockReset();
      fetchEntitlement.mockImplementation(async (id: string) => active(id));
      providerLog.source.begin();
      questLog.source.begin();
      await truncateBillingTables(pool, schema);
      await insertPgTier(pool, schema, {
        _id: TIER,
        code: 'gogopass',
        name: 'GoGoPass',
        is_active: true,
      });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    afterAll(async () => {
      try {
        await moduleRef?.close();
        await server?.stop();
        if (prevStore === undefined) delete process.env.DATA_STORE;
        else process.env.DATA_STORE = prevStore;
        if (prevSchema === undefined) delete process.env.POSTGRES_SCHEMA;
        else process.env.POSTGRES_SCHEMA = prevSchema;
        if (prevUrl === undefined) delete process.env.POSTGRES_URL;
        else process.env.POSTGRES_URL = prevUrl;
        if (prevCron === undefined) delete process.env.CRON_ENABLED;
        else process.env.CRON_ENABLED = prevCron;
        if (prevLock === undefined) delete process.env.SCHEDULER_LOCK_ENABLED;
        else process.env.SCHEDULER_LOCK_ENABLED = prevLock;
      } finally {
        const orphans = existsSync(RECORDINGS)
          ? readdirSync(RECORDINGS)
              .filter((file) => file.endsWith('.json') && !replayed.has(file))
              .sort()
          : [];
        checkEveryStepReplayed(orphans, RECORDINGS, jestRunFilter());
      }
    });

    async function assertMatchesRecording(
      name: string,
      scheduled = false,
      setupEnv?: () => void,
    ) {
      replayed.add(`${name}.json`);
      setupEnv?.();
      const recorded = loadRecordedJson<RefreshRecording>(RECORDINGS, name);
      providerLog.source.begin();
      const actual = await settle(() =>
        scheduled ? refresh.refreshOnSchedule() : refresh.runRefresh(NOW),
      );
      const calls = (
        providerLog.source.end() as Array<{ appUserId: string }>
      ).sort((a, b) => a.appUserId.localeCompare(b.appUserId, 'en'));

      if (recorded.output.threw) {
        expect(actual).toHaveProperty('threw');
      } else {
        expect(actual).toEqual(recorded.output);
      }
      expect(calls).toEqual(recorded.effects.revenuecat);
    }

    it('r01-disabled-refresh-skips-store', async () => {
      options.enabled = false;
      await assertMatchesRecording('r01-disabled-refresh-skips-store');
    });

    it('r02-empty-refresh', async () => {
      await assertMatchesRecording('r02-empty-refresh');
    });

    it('r03-membership-filter-decoys-and-six-hour-boundary', async () => {
      await insertPgMembership(
        pool,
        schema,
        membershipRow(1, { last_verified_at: at(-6 * HOUR - 1) }),
      );
      await insertPgMembership(
        pool,
        schema,
        membershipRow(2, { last_verified_at: undefined }),
      );
      await insertPgMembership(
        pool,
        schema,
        membershipRow(3, { last_verified_at: null }),
      );
      await insertPgMembership(
        pool,
        schema,
        membershipRow(4, { last_verified_at: at(-6 * HOUR) }),
      );
      await insertPgMembership(
        pool,
        schema,
        membershipRow(5, { last_verified_at: at(-6 * HOUR + 1) }),
      );
      await insertPgMembership(
        pool,
        schema,
        membershipRow(6, { source: 'manual' }),
      );
      await insertPgMembership(
        pool,
        schema,
        membershipRow(7, { provider_product_id: 'other-product' }),
      );
      await insertPgMembership(
        pool,
        schema,
        membershipRow(8, { provider_entitlement_id: 'other-entitlement' }),
      );
      await insertPgMembership(
        pool,
        schema,
        membershipRow(9, { provider_environment: 'sandbox' }),
      );
      await insertPgMembership(
        pool,
        schema,
        membershipRow(10, { tier_id: new Types.ObjectId() }),
      );
      await insertPgMembership(
        pool,
        schema,
        membershipRow(11, { provider_app_user_id: '' }),
      );
      await insertPgMembership(
        pool,
        schema,
        membershipRow(12, { provider_app_user_id: null }),
      );
      await insertPgMembership(
        pool,
        schema,
        membershipRow(13, { provider_app_user_id: '  ' }),
      );

      for (const n of [1, 2, 3]) {
        await insertPgUser(pool, schema, {
          _id: memberId(n),
          revenuecat_app_user_id: appId(n),
        });
        await insertPgPermit(
          pool,
          schema,
          permitRow(n, { status: 'activated' }),
        );
      }
      await assertMatchesRecording(
        'r03-membership-filter-decoys-and-six-hour-boundary',
      );
    });

    it('r04-refresh-merges-pending-and-membership-ids-once', async () => {
      for (const n of [1, 2, 3]) {
        await insertPgUser(pool, schema, {
          _id: memberId(n),
          revenuecat_app_user_id: appId(n),
        });
      }
      await insertPgMembership(
        pool,
        schema,
        membershipRow(1, { provider_app_user_id: `  ${appId(1)}  ` }),
      );
      await insertPgMembership(
        pool,
        schema,
        membershipRow(2, { provider_app_user_id: `  ${appId(3)}  ` }),
      );
      await insertPgMembership(pool, schema, membershipRow(3));

      await insertPgPermit(pool, schema, permitRow(3, { status: 'activated' }));
      await insertPgPermit(pool, schema, permitRow(4, { app_user_id: '' }));
      await insertPgPermit(pool, schema, permitRow(5, { app_user_id: null }));
      await insertPgPermit(pool, schema, permitRow(6, { app_user_id: '    ' }));
      await insertPgPermit(
        pool,
        schema,
        permitRow(7, {
          app_user_id: ` ${appId(1)} `,
          purchase_started_at: at(-25 * HOUR),
        }),
      );
      await insertPgPermit(pool, schema, permitRow(1));
      await insertPgPermit(pool, schema, permitRow(2));

      await assertMatchesRecording(
        'r04-refresh-merges-pending-and-membership-ids-once',
      );
    });

    it('r05-active-purchase-with-unlinked-member-activates-permit-only', async () => {
      await insertPgUser(pool, schema, {
        _id: memberId(1),
        revenuecat_app_user_id: appId(9),
      });
      await insertPgPermit(pool, schema, permitRow(1));
      await assertMatchesRecording(
        'r05-active-purchase-with-unlinked-member-activates-permit-only',
      );

      const { rows } = await pool.query<{ status: string }>(
        `SELECT status FROM "${schema}".gogopass_enrollment_permits WHERE app_user_id = $1`,
        [appId(1)],
      );
      expect(rows).toEqual([{ status: 'activated' }]);
    });

    it.each([
      ['r06-activation-keeps-reassigned-app-user', 'app_user_id', appId(9)],
      ['r07-activation-keeps-terminal-permit', 'status', 'activated'],
      [
        'r08-activation-keeps-reassigned-member',
        'user_id',
        memberId(9).toHexString(),
      ],
    ] as const)('%s', async (name, col, val) => {
      await insertPgPermit(pool, schema, permitRow(1));
      fetchEntitlement.mockImplementationOnce(async (id) => {
        await pool.query(
          `UPDATE "${schema}".gogopass_enrollment_permits SET ${col} = $1 WHERE app_user_id = $2`,
          [val, appId(1)],
        );
        return active(id);
      });
      await assertMatchesRecording(name);
    });

    it('r09-inactive-purchase-and-provider-failure-counted-separately', async () => {
      await insertPgPermit(pool, schema, permitRow(1));
      await insertPgPermit(pool, schema, permitRow(2));
      fetchEntitlement.mockImplementation(async (id) => {
        if (id === appId(1)) {
          return {
            isActive: false,
            status: 'none',
            originalAppUserId: id,
            providerObservedAt: at(-MINUTE),
          };
        }
        throw new Error('synthetic provider unavailable');
      });
      await assertMatchesRecording(
        'r09-inactive-purchase-and-provider-failure-counted-separately',
      );
    });

    it('r10-raw-membership-read-failure', async () => {
      await insertPgMembership(pool, schema, membershipRow(1));
      await withBrokenPgTable(pool, schema, 'memberships', () =>
        assertMatchesRecording('r10-raw-membership-read-failure'),
      );
    });

    it('r11-after-failed-read-running-flag-is-cleared', async () => {
      await insertPgMembership(pool, schema, membershipRow(1));
      await withBrokenPgTable(pool, schema, 'memberships', async () => {
        await expect(refresh.runRefresh(NOW)).rejects.toThrow();
      });
      await assertMatchesRecording(
        'r11-after-failed-read-running-flag-is-cleared',
      );
    });

    it('r12-raw-permit-read-failure', async () => {
      await insertPgPermit(pool, schema, permitRow(1));
      await withBrokenPgTable(pool, schema, 'gogopass_enrollment_permits', () =>
        assertMatchesRecording('r12-raw-permit-read-failure'),
      );
    });

    it('r13-second-refresh-skips-while-first-is-running', async () => {
      await insertPgPermit(pool, schema, permitRow(1));
      const entered = signal();
      const release = signal();
      fetchEntitlement.mockImplementationOnce(async (id) => {
        entered.resolve();
        await release.promise;
        return active(id);
      });
      const first = refresh.runRefresh(NOW);
      try {
        await Promise.race([
          entered.promise,
          first.then(() => {
            throw new Error('First refresh ended before reaching RevenueCat');
          }),
        ]);
        await assertMatchesRecording(
          'r13-second-refresh-skips-while-first-is-running',
        );
      } finally {
        release.resolve();
        expect(await first).toEqual({ failed: 0, scanned: 1, succeeded: 1 });
      }
    });

    it('r14-membership-limit-is-before-deduplication-with-id-tie-break', async () => {
      await insertPgUser(pool, schema, {
        _id: memberId(1),
        revenuecat_app_user_id: appId(1),
      });
      await insertPgUser(pool, schema, {
        _id: memberId(101),
        revenuecat_app_user_id: appId(101),
      });
      await insertPgPermit(pool, schema, permitRow(1, { status: 'activated' }));
      await insertPgPermit(
        pool,
        schema,
        permitRow(101, { status: 'activated' }),
      );
      await insertPgMembership(pool, schema, membershipRow(101));
      for (let i = 0; i < 100; i += 1) {
        await insertPgMembership(
          pool,
          schema,
          membershipRow(i + 1, { provider_app_user_id: appId(1) }),
        );
      }
      await assertMatchesRecording(
        'r14-membership-limit-is-before-deduplication-with-id-tie-break',
      );
    });

    it('r15-permit-limit-and-purchase-priority-fill-task-budget', async () => {
      await insertPgUser(pool, schema, {
        _id: memberId(101),
        revenuecat_app_user_id: appId(101),
      });
      await insertPgMembership(pool, schema, membershipRow(101));
      await insertPgPermit(pool, schema, permitRow(101));
      for (let i = 0; i < 100; i += 1) {
        await insertPgPermit(pool, schema, permitRow(i + 1, { user_id: null }));
      }
      await assertMatchesRecording(
        'r15-permit-limit-and-purchase-priority-fill-task-budget',
      );
    });

    it('r16-scheduler-disabled-does-not-read', async () => {
      await assertMatchesRecording(
        'r16-scheduler-disabled-does-not-read',
        true,
        () => {
          process.env.CRON_ENABLED = 'false';
        },
      );
    });

    it('r17-scheduled-store-failure-logs-and-returns-undefined', async () => {
      await insertPgPermit(pool, schema, permitRow(1));
      await withBrokenPgTable(pool, schema, 'gogopass_enrollment_permits', () =>
        assertMatchesRecording(
          'r17-scheduled-store-failure-logs-and-returns-undefined',
          true,
          () => {
            process.env.CRON_ENABLED = 'true';
            process.env.SCHEDULER_LOCK_ENABLED = '0';
          },
        ),
      );
    });
  },
);
