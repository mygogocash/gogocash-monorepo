import path from 'node:path';
import type { TestingModule } from '@nestjs/testing';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';
import { RevenueCatEntitlementRefreshService } from './revenuecat-entitlement-refresh.service';
import {
  idOf,
  settle,
  withFailingReads,
  type Row,
} from './testing/recording-kit';
import {
  active,
  appId,
  at,
  HOUR,
  MEMBERSHIPS,
  memberId,
  MINUTE,
  NOW,
  PERMITS,
  PRODUCT,
  revenueCatRecording,
  TIER,
} from './testing/revenuecat-recording-kit';

const baseUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseUri ? describe : describe.skip;
const RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/revenuecat-entitlement-refresh',
);

function membership(n: number, fields: Row = {}) {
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

function permit(n: number, fields: Row = {}) {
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

/** Part 5 baseline from the real Nest service with two real MongoDB reads. */
describeLocalMongo(
  'RevenueCat entitlement refresh recordings (#6404 Part 5)',
  () => {
    const fixture = revenueCatRecording('recorded_rc_refresh_6404', true);
    const replay = recordedServiceCalls(RECORDINGS, {
      effects: fixture.effects,
    });
    const permits = () => fixture.rows().collection(PERMITS);
    const memberships = () => fixture.rows().collection(MEMBERSHIPS);
    const provider = fixture.fetchEntitlement;
    let moduleRef: TestingModule;
    let refresh: RevenueCatEntitlementRefreshService;

    beforeAll(async () => {
      moduleRef = await fixture.boot(baseUri!);
      await fixture.seedTier();
      refresh = moduleRef.get(RevenueCatEntitlementRefreshService);
    }, 60_000);

    beforeEach(() => fixture.reset());

    afterAll(async () => {
      try {
        await fixture.close();
        await moduleRef?.close();
      } finally {
        checkEveryStepReplayed(
          replay.unreplayed(),
          RECORDINGS,
          jestRunFilter(),
        );
      }
    });

    function run(name: string, scheduled = false) {
      return replay(
        name,
        {
          service: 'RevenueCatEntitlementRefreshService',
          method: scheduled ? 'refreshOnSchedule' : 'runRefresh',
          now: NOW,
        },
        () =>
          settle(() =>
            scheduled ? refresh.refreshOnSchedule() : refresh.runRefresh(NOW),
          ),
      );
    }

    it('r01-disabled-refresh-skips-store', async () => {
      fixture.options.enabled = false;
      await run('r01-disabled-refresh-skips-store');
    });

    it('r02-empty-refresh', async () => {
      await run('r02-empty-refresh');
    });

    it('r03-membership-filter-decoys-and-six-hour-boundary', async () => {
      const missingVerified = membership(2);
      delete (missingVerified as Partial<typeof missingVerified>)
        .last_verified_at;
      await memberships().insertMany([
        membership(1, { last_verified_at: at(-6 * HOUR - 1) }),
        missingVerified,
        membership(3, { last_verified_at: null }),
        membership(4, { last_verified_at: at(-6 * HOUR) }),
        membership(5, { last_verified_at: at(-6 * HOUR + 1) }),
        membership(6, { source: 'manual' }),
        membership(7, { provider_product_id: 'other-product' }),
        membership(8, { provider_entitlement_id: 'other-entitlement' }),
        membership(9, { provider_environment: 'sandbox' }),
        membership(10, { tier_id: idOf(17, 2) }),
        membership(11, { provider_app_user_id: '' }),
        membership(12, { provider_app_user_id: 12 }),
        membership(13, { provider_app_user_id: '  ' }),
      ]);
      // These three are eligible. Every other row fails one independent gate.
      for (const n of [1, 2, 3]) {
        await fixture.member(n);
        await permits().insertOne(permit(n, { status: 'activated' }));
      }
      await run('r03-membership-filter-decoys-and-six-hour-boundary');
    });

    it('r04-refresh-merges-pending-and-membership-ids-once', async () => {
      await fixture.member(1);
      await fixture.member(2);
      await fixture.member(3);
      await memberships().insertMany([
        membership(1, { provider_app_user_id: `  ${appId(1)}  ` }),
        membership(2, { provider_app_user_id: `  ${appId(3)}  ` }),
        membership(3),
      ]);
      await permits().insertMany([
        permit(3, { status: 'activated' }),
        permit(4, { app_user_id: '' }),
        permit(5, { app_user_id: 5 }),
        permit(6, { app_user_id: '    ' }),
        permit(7, {
          app_user_id: ` ${appId(1)} `,
          purchase_started_at: at(-25 * HOUR),
        }),
        permit(1),
        permit(2),
      ]);
      await run('r04-refresh-merges-pending-and-membership-ids-once');
    });

    it('r05-active-purchase-with-unlinked-member-activates-permit-only', async () => {
      await fixture.member(1, { revenuecat_app_user_id: appId(9) });
      await permits().insertOne(permit(1));
      await run(
        'r05-active-purchase-with-unlinked-member-activates-permit-only',
      );
    });

    it.each([
      ['r06-activation-keeps-reassigned-app-user', { app_user_id: appId(9) }],
      ['r07-activation-keeps-terminal-permit', { status: 'activated' }],
      ['r08-activation-keeps-reassigned-member', { user_id: memberId(9) }],
    ] as const)('%s', async (name, change) => {
      await permits().insertOne(permit(1));
      provider.mockImplementationOnce(async (id) => {
        // The read already chose this permit. A rival changes exactly one of
        // the three identity clauses before the activation write.
        await permits().updateOne({ _id: idOf(21, 1) }, { $set: change });
        return active(id);
      });
      await run(name);
    });

    it('r09-inactive-purchase-and-provider-failure-counted-separately', async () => {
      await permits().insertMany([permit(1), permit(2)]);
      provider.mockImplementation(async (id) => {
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
      await run(
        'r09-inactive-purchase-and-provider-failure-counted-separately',
      );
    });

    it('r10-raw-membership-read-failure', async () => {
      await memberships().insertOne(membership(1));
      await withFailingReads(fixture.rows(), MEMBERSHIPS, () =>
        run('r10-raw-membership-read-failure'),
      );
    });

    it('r11-after-failed-read-running-flag-is-cleared', async () => {
      await memberships().insertOne(membership(1));
      await withFailingReads(fixture.rows(), MEMBERSHIPS, async () => {
        await expect(refresh.runRefresh(NOW)).rejects.toThrow('divide by zero');
      });
      await run('r11-after-failed-read-running-flag-is-cleared');
    });

    it('r12-raw-permit-read-failure', async () => {
      await permits().insertOne(permit(1));
      await withFailingReads(fixture.rows(), PERMITS, () =>
        run('r12-raw-permit-read-failure'),
      );
    });

    it('r13-second-refresh-skips-while-first-is-running', async () => {
      await permits().insertOne(permit(1));
      const entered = signal();
      const release = signal();
      provider.mockImplementationOnce(async (id) => {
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
        await run('r13-second-refresh-skips-while-first-is-running');
      } finally {
        release.resolve();
        expect(await first).toEqual({ failed: 0, scanned: 1, succeeded: 1 });
      }
    });

    it('r14-membership-limit-is-before-deduplication-with-id-tie-break', async () => {
      await fixture.member(1);
      await fixture.member(101);
      await permits().insertMany([
        permit(1, { status: 'activated' }),
        permit(101, { status: 'activated' }),
      ]);
      await memberships().insertMany([
        membership(101),
        ...Array.from({ length: 100 }, (_, i) =>
          membership(i + 1, { provider_app_user_id: appId(1) }),
        ),
      ]);
      await run(
        'r14-membership-limit-is-before-deduplication-with-id-tie-break',
      );
    });

    it('r15-permit-limit-and-purchase-priority-fill-task-budget', async () => {
      await fixture.member(101);
      await memberships().insertOne(membership(101));
      await permits().insertMany([
        permit(101),
        ...Array.from({ length: 100 }, (_, i) =>
          permit(i + 1, { user_id: null }),
        ),
      ]);
      await run('r15-permit-limit-and-purchase-priority-fill-task-budget');
    });

    it('r16-scheduler-disabled-does-not-read', async () => {
      await replay(
        'r16-scheduler-disabled-does-not-read',
        { method: 'refreshOnSchedule', cronEnabled: false, now: NOW },
        () => settle(() => refresh.refreshOnSchedule()),
        async () => {
          process.env.CRON_ENABLED = 'false';
        },
      );
    });

    it('r17-scheduled-store-failure-logs-and-returns-undefined', async () => {
      await permits().insertOne(permit(1));
      await withFailingReads(fixture.rows(), PERMITS, () =>
        replay(
          'r17-scheduled-store-failure-logs-and-returns-undefined',
          { method: 'refreshOnSchedule', cronEnabled: true, now: NOW },
          () => settle(() => refresh.refreshOnSchedule()),
          async () => {
            process.env.CRON_ENABLED = 'true';
            process.env.SCHEDULER_LOCK_ENABLED = '0';
          },
        ),
      );
    });
  },
);
