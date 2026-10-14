import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { describeSchedulerOwnership } from '../common/scheduler-ownership';
import { isSolanaWithdrawEnabled } from '../withdraw/solana/solana-rail-config';
import {
  buildFreezeSourceSections,
  DEFAULT_FREEZE_CURATION,
  sweepFreezeManifest,
  type FreezeCuration,
  type FreezeManifest,
  type FreezeSource,
  type LifecycleClass,
} from './freeze-manifest';

/**
 * Source half of the freeze manifest sweep (#3011, plan §9.3). Walks
 * apps/api/src without booting the app; the GET-writer half is pinned in
 * api-route-inventory.spec.ts, which already boots it once.
 *
 * Regenerate with `npm run audit:freeze-manifest -w gogocash-api`.
 */
const SRC = resolve(__dirname, '..');
const MANIFEST_PATH = resolve(
  __dirname,
  '../../../../docs/migration/freeze-manifest.json',
);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

const sources: FreezeSource[] = walk(SRC)
  .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
  .map((file) => ({
    rel: relative(SRC, file).replaceAll('\\', '/'),
    src: readFileSync(file, 'utf8'),
  }));

function readCommitted(): FreezeManifest {
  return JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as FreezeManifest;
}

function sourceSections(manifest: FreezeManifest) {
  const { get_writers: _routeHalf, ...rest } = manifest;
  return rest;
}

describe('freeze manifest sweep (#3011)', () => {
  it('the committed manifest exists and matches a fresh build of the source-derived sections', () => {
    const committed = readCommitted();
    expect(sourceSections(committed)).toEqual(
      buildFreezeSourceSections(sources),
    );
    expect(sweepFreezeManifest(sources, null, committed)).toEqual([]);
  });

  it('lists at least every scheduler site and timer known today (sanity floors)', () => {
    const fresh = buildFreezeSourceSections(sources);
    expect(fresh.scheduler_sites.length).toBeGreaterThanOrEqual(46);
    expect(fresh.timers.length).toBeGreaterThanOrEqual(3);
    expect(fresh.legacy_gate_calls.length).toBeGreaterThanOrEqual(6);
    expect(fresh.lifecycle_hooks.length).toBeGreaterThanOrEqual(24);
    expect(fresh.telegram_poller).not.toBeNull();
  });

  it('keeps every curated classification attached to a row that still exists', () => {
    const fresh = buildFreezeSourceSections(sources);
    const keys = new Set(
      [...fresh.scheduler_sites, ...fresh.timers, ...fresh.lifecycle_hooks].map(
        (row) => row.key,
      ),
    );
    const orphans = [
      ...Object.keys(DEFAULT_FREEZE_CURATION.sideEffects),
      ...Object.keys(DEFAULT_FREEZE_CURATION.lifecycleClasses),
      ...DEFAULT_FREEZE_CURATION.perReplicaCacheSites,
    ].filter((key) => !keys.has(key));
    expect(orphans).toEqual([]);
  });

  it('classifies the plan §9.3 R2-deleting jobs as r2_delete', () => {
    const jobs = buildFreezeSourceSections(sources).r2_delete_jobs;
    for (const file of [
      'point/quest-media-cleanup.service.ts#',
      'policy/policy-media-cleanup.service.ts#',
      'pdpa/pdpa-export-retention.cron.ts#',
    ]) {
      expect(jobs.some((key) => key.startsWith(file))).toBe(true);
    }
  });

  describe('T-0 settings', () => {
    const ALL_OFF = [
      'legacy_crons',
      'quest_v2',
      'quest_provisional',
      'quest_provisional_consumer',
      'telegram',
      'withdrawals',
      'withdrawal_requests',
      'withdrawal_settlements',
      'person_profile_sync',
      'revenuecat_refresh',
      'tracking_liveness_probes',
      'referral_reconcile',
      'purchase_payout_repair',
      'solana_sender',
      'watchdog',
    ];

    /** Every switch the boot line reads, set to a spelling that turns it on. */
    const EVERYTHING_ON: NodeJS.ProcessEnv = {
      CRON_ENABLED: 'true',
      QUEST_TASK_V2_ENABLED: 'true',
      QUEST_PROVISIONAL_SCORE_MODE: 'live',
      QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED: 'true',
      TELEGRAM_BOT_TOKEN: 'test-only-not-a-token',
      TELEGRAM_POLLER_ENABLED: 'true',
      WITHDRAWALS_ENABLED: 'true',
      WITHDRAWAL_REQUESTS_ENABLED: 'true',
      WITHDRAWAL_SETTLEMENTS_ENABLED: 'true',
      PERSON_PROFILE_SYNC_ENABLED: 'true',
      REVENUECAT_ENTITLEMENTS_ENABLED: 'true',
      TRACKING_LIVENESS_PROBES_ENABLED: 'true',
      REFERRAL_VIEW_TRACKING_ENABLED: 'true',
      REFERRAL_RECONCILE_APPLY: 'true',
      PURCHASE_PAYOUT_REPAIR: 'apply',
      SOLANA_WITHDRAW_ENABLED: 'true',
      SCHEDULER_WATCHDOG_ENABLED: 'true',
    };

    function bootLine(env: NodeJS.ProcessEnv): Map<string, string> {
      return new Map(
        describeSchedulerOwnership(env)
          .split(' ')
          .slice(1)
          .map((part) => part.split('=') as [string, string]),
      );
    }

    function onKeys(env: NodeJS.ProcessEnv): string[] {
      const fields = bootLine(env);
      return ALL_OFF.filter((key) => fields.get(key) !== 'off');
    }

    /**
     * Rows the T-0 settings leave running on purpose, each with the reviewed
     * reason it writes nothing the freeze must stop.
     */
    const RUNNING_AT_T0: Readonly<Record<string, string>> = {
      'involve/involve-token-prewarm.cron.ts#InvolveTokenPrewarmCron.run':
        "refreshes this replica's in-memory Involve token (a partner read) and writes no database row",
    };

    /** The runtime gate behind each `env:<SWITCH>` owner in the manifest. */
    const ENV_OWNER_GATES: Readonly<
      Record<string, (env: NodeJS.ProcessEnv) => boolean>
    > = {
      SOLANA_WITHDRAW_ENABLED: isSolanaWithdrawEnabled,
    };

    /**
     * Every scheduler site and timer still running under `env`, as
     * `key owner=state`. A boot-line owner runs unless its key reads `off`;
     * an `env:` owner runs when its runtime gate says so; any other owner
     * (`every_replica`, `none`) has no switch, so it runs.
     */
    function runningRows(env: NodeJS.ProcessEnv): string[] {
      const { scheduler_sites, timers } = readCommitted();
      const fields = bootLine(env);
      return [...scheduler_sites, ...timers]
        .filter((row) => !(row.key in RUNNING_AT_T0))
        .flatMap((row) => {
          if (row.owner.startsWith('env:')) {
            const gate = ENV_OWNER_GATES[row.owner.slice('env:'.length)];
            if (gate === undefined) return [`${row.key} ${row.owner}=unmapped`];
            return gate(env) ? [`${row.key} ${row.owner}=on`] : [];
          }
          const state = fields.get(row.owner) ?? 'unswitched';
          return state === 'off' ? [] : [`${row.key} ${row.owner}=${state}`];
        });
    }

    it('names the boot-line all-off set and the money switches outside it', () => {
      const { t0_settings } = readCommitted();
      expect(t0_settings.boot_line_all_off).toEqual(ALL_OFF);
      expect(t0_settings.money_switches_outside_all_off).toEqual([
        'referral_bonus',
        'referral_view_tracking',
      ]);
      expect(t0_settings.services).toEqual([
        { service: 'gogocash-api', apply_env: true, stopped: false },
        { service: 'gogocash-worker', apply_env: true, stopped: true },
      ]);
    });

    it('carries the plan §9.3 list and the Telegram poller switch', () => {
      expect(readCommitted().t0_settings.env).toEqual(
        expect.objectContaining({
          CRON_ENABLED: 'false',
          QUEST_TASK_V2_ENABLED: 'false',
          QUEST_PROVISIONAL_SCORE_MODE: 'off',
          SCHEDULER_WATCHDOG_ENABLED: 'false',
          WITHDRAWALS_ENABLED: 'false',
          TELEGRAM_POLLER_ENABLED: 'false',
        }),
      );
    });

    it('turns every all-off key off from an empty env', () => {
      expect(onKeys({ ...readCommitted().t0_settings.env })).toEqual([]);
    });

    it('turns every all-off key off whatever production holds today', () => {
      expect(
        onKeys({ ...EVERYTHING_ON, ...readCommitted().t0_settings.env }),
      ).toEqual([]);
    });

    it('stops every scheduler site and timer from an empty env, bar the reviewed exemptions', () => {
      expect(runningRows({ ...readCommitted().t0_settings.env })).toEqual([]);
    });

    it('stops every scheduler site and timer whatever production holds today, bar the reviewed exemptions', () => {
      expect(
        runningRows({ ...EVERYTHING_ON, ...readCommitted().t0_settings.env }),
      ).toEqual([]);
    });

    it('exempts only per-replica cache rows that still exist', () => {
      const { scheduler_sites, timers } = readCommitted();
      const gates = new Map(
        [...scheduler_sites, ...timers].map((row) => [row.key, row.gate]),
      );
      for (const key of Object.keys(RUNNING_AT_T0)) {
        expect({ key, gate: gates.get(key) }).toEqual({
          key,
          gate: 'per_replica_cache',
        });
      }
    });
  });

  describe('fixtures', () => {
    const APP_MODULE: FreezeSource = {
      rel: 'app.module.ts',
      src: [
        "import { isTelegramPollerEnabled } from './common/telegram-poller-gate';",
        '@Module({',
        '  imports: [...(isTelegramPollerEnabled() ? [TelegramBotModule] : [])],',
        '})',
        'export class AppModule {}',
      ].join('\n'),
    };
    const GATED_CRON: FreezeSource = {
      rel: 'jobs/nightly.cron.ts',
      src: [
        "import { isLegacyCronEnabled } from '../common/legacy-cron-gate';",
        '@Injectable()',
        'export class NightlyCron {',
        "  @Cron('0 0 3 * * *', { timeZone: 'Asia/Bangkok' })",
        '  async run(): Promise<void> {',
        '    if (!isLegacyCronEnabled()) return;',
        '    await this.work();',
        '  }',
        '}',
      ].join('\n'),
    };
    const curation: FreezeCuration = {
      perReplicaCacheSites: new Set(),
      sideEffects: { 'jobs/nightly.cron.ts#NightlyCron.run': ['none'] },
      lifecycleClasses: {},
      r2ReferenceReviews: {},
    };
    const BASE = [APP_MODULE, GATED_CRON];
    const NONE = ['none'] as const;

    function manifestOf(
      files: readonly FreezeSource[],
      with_: FreezeCuration = curation,
    ): FreezeManifest {
      return {
        ...buildFreezeSourceSections(files, with_),
        get_writers: [],
      };
    }

    function sweep(
      files: readonly FreezeSource[],
      committed: FreezeManifest,
    ): string[] {
      return sweepFreezeManifest(files, null, committed, curation);
    }

    function file(rel: string, lines: string[]): FreezeSource {
      return { rel, src: lines.join('\n') };
    }

    it('given the per-job gate (migration P1 step 4) > then the site is a legacy row like the bare gate', () => {
      const perJob = file('jobs/nightly.cron.ts', [
        "import { isLegacyCronJobEnabled } from '../common/legacy-cron-gate';",
        '@Injectable()',
        'export class NightlyCron {',
        "  @Cron('0 0 3 * * *', { timeZone: 'Asia/Bangkok' })",
        '  async run(): Promise<void> {',
        "    if (!isLegacyCronJobEnabled('nightly_job')) return;",
        '    await this.work();',
        '  }',
        '}',
      ]);
      const committed = manifestOf([APP_MODULE, perJob]);
      expect(committed.scheduler_sites).toEqual(
        manifestOf(BASE).scheduler_sites,
      );
      expect(committed.legacy_gate_calls).toEqual([]);
    });

    it('given the base fixture > then the sweep is clean', () => {
      const committed = manifestOf(BASE);
      expect(committed.scheduler_sites).toEqual([
        {
          key: 'jobs/nightly.cron.ts#NightlyCron.run',
          kind: 'cron',
          schedule: "'0 0 3 * * *', { timeZone: 'Asia/Bangkok' }",
          gate: 'legacy',
          owner: 'legacy_crons',
          side_effects: ['none'],
        },
      ]);
      expect(committed.legacy_gate_calls).toEqual([]);
      expect(sweep(BASE, committed)).toEqual([]);
    });

    it.each([
      ['@Cron', "  @Cron('*/5 * * * * *')"],
      ['@Interval', "  @Interval('extra', 5_000)"],
      ['@Timeout', '  @Timeout(1_000)'],
    ])('given an unlisted %s site > then flags it', (_label, decorator) => {
      const added = file('jobs/extra.service.ts', [
        'export class ExtraService {',
        decorator,
        '  async tick() {',
        '    if (!isLegacyCronEnabled()) return;',
        '  }',
        '}',
      ]);
      expect(sweep([...BASE, added], manifestOf(BASE))).toEqual([
        'UNLISTED_SCHEDULER_SITE jobs/extra.service.ts#ExtraService.tick',
      ]);
    });

    it('given an unlisted setInterval > then flags the timer', () => {
      const added = file('jobs/poller.service.ts', [
        'export class PollerService {',
        '  start(): void {',
        '    this.timer = setInterval(() => void this.poll(), 1_000);',
        '  }',
        '}',
      ]);
      expect(sweep([...BASE, added], manifestOf(BASE))).toEqual([
        'UNLISTED_TIMER jobs/poller.service.ts#PollerService.start@setInterval',
      ]);
    });

    it('given an unclassified onModuleInit file > then flags it, listed or not', () => {
      const added = file('jobs/seed.service.ts', [
        'export class SeedService {',
        '  async onModuleInit(): Promise<void> {',
        '    await this.model.updateOne({}, { $set: { seeded: true } });',
        '  }',
        '}',
      ]);
      const files = [...BASE, added];
      expect(sweep(files, manifestOf(BASE))).toEqual([
        'UNLISTED_LIFECYCLE_HOOK jobs/seed.service.ts#SeedService.onModuleInit',
      ]);
      // Regenerated without a curated entry, the row is listed but unclassified.
      expect(sweep(files, manifestOf(files))).toEqual([
        'UNCLASSIFIED_LIFECYCLE_HOOK jobs/seed.service.ts#SeedService.onModuleInit',
        'UNCLASSIFIED_SIDE_EFFECTS jobs/seed.service.ts#SeedService.onModuleInit',
      ]);
    });

    it('given an R2-deleting scheduler classified none > then flags its file', () => {
      const cleanup = file('media/cleanup.service.ts', [
        'export class CleanupService {',
        '  constructor(private readonly media: StoredMediaService) {}',
        "  @Cron('30 */10 * * * *')",
        '  async retryPending() {',
        '    if (!isLegacyCronEnabled()) return;',
        '    await this.media.deleteCommandOwnedStrict(this.next());',
        '  }',
        '}',
      ]);
      const files = [...BASE, cleanup];
      const key = 'media/cleanup.service.ts#CleanupService.retryPending';
      const none = {
        ...curation,
        sideEffects: { ...curation.sideEffects, [key]: ['none'] as const },
      };
      expect(sweep(files, manifestOf(files, none))).toEqual([
        'R2_DELETE_UNCLASSIFIED media/cleanup.service.ts',
      ]);
      const deleting = {
        ...curation,
        sideEffects: { ...curation.sideEffects, [key]: ['r2_delete'] as const },
      };
      expect(sweep(files, manifestOf(files, deleting))).toEqual([]);
      // A recorded review clears the file, and goes stale once the reference does.
      const reviewed = {
        ...none,
        r2ReferenceReviews: { 'media/cleanup.service.ts': 'route-driven' },
      };
      expect(sweep(files, manifestOf(files, reviewed))).toEqual([]);
      expect(sweep(BASE, manifestOf(BASE, reviewed))).toEqual([
        'STALE_R2_REVIEW media/cleanup.service.ts',
      ]);
    });

    it('given a boot hook that writes but is classified below data-write > then flags it', () => {
      const reporter = file('jobs/market-index.reporter.ts', [
        'export class MarketIndexReporter {',
        '  onApplicationBootstrap(): void {',
        '    void this.ensureIndex();',
        '  }',
        '  async ensureIndex(): Promise<void> {',
        '    const collection = this.model.collection;',
        "    await collection.updateMany({ market: null }, { $set: { market: 'TH' } });",
        '    await collection.createIndex({ railId: 1, market: 1 });',
        '  }',
        '}',
      ]);
      const indexOnly = file('jobs/index-only.reporter.ts', [
        'export class IndexOnlyReporter {',
        '  async onModuleInit(): Promise<void> {',
        "    await this.model.collection.dropIndex('legacy_1');",
        '    await this.model.collection.createIndex({ key: 1 });',
        '  }',
        '}',
      ]);
      const files = [...BASE, reporter, indexOnly];
      const writer =
        'jobs/market-index.reporter.ts#MarketIndexReporter.onApplicationBootstrap';
      const ddl = 'jobs/index-only.reporter.ts#IndexOnlyReporter.onModuleInit';
      const classified = (classification: LifecycleClass): FreezeCuration => ({
        ...curation,
        sideEffects: { ...curation.sideEffects, [writer]: NONE, [ddl]: NONE },
        lifecycleClasses: { [writer]: classification, [ddl]: 'index-ddl' },
      });
      for (const under of ['index-ddl', 'cache-only', 'none'] as const) {
        expect(sweep(files, manifestOf(files, classified(under)))).toEqual([
          `LIFECYCLE_WRITE_UNDERCLASSIFIED ${writer}`,
        ]);
      }
      expect(sweep(files, manifestOf(files, classified('data-write')))).toEqual(
        [],
      );
    });

    it('given commented-out decorators and timers > then ignores them', () => {
      const commented = file('jobs/legacy.service.ts', [
        'export class LegacyService {',
        "  // @Cron('45 * * * * *')",
        '  // @Cron(CronExpression.EVERY_MINUTE)',
        '  /*',
        "  @Interval('old', 1_000)",
        '  */',
        '  /** Was `@Cron(CronExpression.EVERY_HOUR)` until the split. */',
        '  async handle() {',
        '    // setInterval(() => this.handle(), 1_000);',
        "    const note = '@Cron(\\'0 0 * * *\\') setInterval(';",
        '    return note;',
        '  }',
        '}',
      ]);
      expect(sweep([...BASE, commented], manifestOf(BASE))).toEqual([]);
    });

    it('given a multi-line decorator and stacked decorators > then still resolves the site and its gate', () => {
      const multi = file('jobs/multi.service.ts', [
        'export class MultiService {',
        '  @Interval(',
        "    'multi-reconciliation',",
        '    RECONCILIATION_TICK_MS,',
        '  )',
        '  // Comment between decorators.',
        "  @Span({ name: 'multi' })",
        '  async reconcile(',
        '    context: JobContext,',
        '  ): Promise<{ handled: number }> {',
        '    if (!isLegacyCronEnabled()) return;',
        '    const pattern = /[{(]/g;',
        '    const label = `tick ${context.id} {`;',
        '    return { handled: 0 };',
        '  }',
        '}',
      ]);
      const sites = manifestOf([...BASE, multi]).scheduler_sites;
      expect(sites.find((site) => site.key.startsWith('jobs/multi'))).toEqual(
        expect.objectContaining({
          key: 'jobs/multi.service.ts#MultiService.reconcile',
          kind: 'interval',
          schedule: "'multi-reconciliation', RECONCILIATION_TICK_MS",
          gate: 'legacy',
        }),
      );
    });

    it.each([
      [
        'watchdog',
        "    if (process.env.SCHEDULER_WATCHDOG_ENABLED === 'false') return;",
        'watchdog',
      ],
      [
        'provisional',
        "    if (provisionalScoreMode() === 'off') return;",
        'provisional',
      ],
      [
        'an opening env switch',
        "    if (process.env.FEATURE_SWEEP_ENABLED !== 'true') return;",
        'other:FEATURE_SWEEP_ENABLED',
      ],
      ['no gate at all', '    await this.work();', 'ungated'],
    ])('given %s > then derives the gate from code', (_label, line, gate) => {
      const site = file('jobs/gated.service.ts', [
        'export class GatedService {',
        "  @Cron('0 0 * * * *')",
        '  async run() {',
        line,
        '    await this.work();',
        '  }',
        '}',
      ]);
      expect(manifestOf([site]).scheduler_sites.map((row) => row.gate)).toEqual(
        [gate],
      );
    });

    it('given a gate reached through a same-class call > then derives it', () => {
      const site = file('jobs/indirect.service.ts', [
        'export class IndirectService {',
        "  @Interval('indirect', 60_000)",
        '  async scheduled(): Promise<void> {',
        '    await this.reconcileOnce();',
        '  }',
        '  async reconcileOnce(): Promise<number> {',
        '    if (!(await this.eligible())) return 0;',
        '    return 1;',
        '  }',
        '  private async eligible(): Promise<boolean> {',
        "    return provisionalScoreMode() !== 'off';",
        '  }',
        '}',
      ]);
      expect(manifestOf([site]).scheduler_sites[0].gate).toBe('provisional');
    });

    it('given an ungated site > then flags it even when listed', () => {
      const site = file('jobs/open.service.ts', [
        'export class OpenService {',
        "  @Cron('0 0 * * * *')",
        '  async run() {',
        '    await this.work();',
        '  }',
        '}',
      ]);
      const files = [...BASE, site];
      expect(sweep(files, manifestOf(files))).toEqual([
        'UNCLASSIFIED_SIDE_EFFECTS jobs/open.service.ts#OpenService.run',
        'UNGATED_SCHEDULER_SITE jobs/open.service.ts#OpenService.run',
      ]);
    });

    it('given a row whose site is gone > then flags the stale row', () => {
      expect(sweep([APP_MODULE], manifestOf(BASE))).toEqual([
        'STALE_SCHEDULER_SITE jobs/nightly.cron.ts#NightlyCron.run',
      ]);
    });

    it('given a gate that drifts from the code > then flags the row', () => {
      const committed = manifestOf(BASE);
      const drifted: FreezeManifest = {
        ...committed,
        scheduler_sites: committed.scheduler_sites.map((row) => ({
          ...row,
          gate: 'watchdog' as const,
        })),
      };
      expect(sweep(BASE, drifted)).toEqual([
        'GATE_DRIFT jobs/nightly.cron.ts#NightlyCron.run',
      ]);
      const rescheduled = file('jobs/nightly.cron.ts', [
        GATED_CRON.src.replace("'0 0 3 * * *'", "'0 0 4 * * *'"),
      ]);
      expect(sweep([APP_MODULE, rescheduled], committed)).toEqual([
        'SCHEDULE_DRIFT jobs/nightly.cron.ts#NightlyCron.run',
      ]);
    });

    it('given a legacy gate call that is not an opening gate > then lists it once', () => {
      const helper = file('jobs/helper.ts', [
        "import { isLegacyCronEnabled } from '../common/legacy-cron-gate';",
        'export function repairMode(env: Env) {',
        '  return { cronEnabled: isLegacyCronEnabled(env.CRON_ENABLED) };',
        '}',
      ]);
      const files = [...BASE, helper];
      expect(sweep(files, manifestOf(BASE))).toEqual([
        'UNLISTED_GATE_CALL jobs/helper.ts#repairMode',
      ]);
      expect(manifestOf(files).legacy_gate_calls).toEqual([
        { key: 'jobs/helper.ts#repairMode' },
      ]);
      expect(sweep(BASE, manifestOf(files))).toEqual([
        'STALE_GATE_CALL jobs/helper.ts#repairMode',
      ]);
    });

    it('given comparisons and type literals around a gate call > then keys it by its function', () => {
      const helper = file('jobs/window.ts', [
        'const LIMIT = 3;',
        'if (LIMIT < 5) {',
        '  noop();',
        '}',
        'export function windowOpen(now: number): { open: boolean } {',
        '  if (now < LIMIT) {',
        '    return { open: isLegacyCronEnabled() };',
        '  }',
        '  return { open: false };',
        '}',
      ]);
      expect(manifestOf([helper]).legacy_gate_calls).toEqual([
        { key: 'jobs/window.ts#windowOpen' },
      ]);
    });

    it('given a schedule decorator with no method to hold it > then fails loudly', () => {
      const dangling = file('jobs/dangling.service.ts', [
        'export class DanglingService {',
        "  @Cron('0 0 * * * *')",
        "  private readonly label = 'x';",
        '}',
      ]);
      expect(sweep([...BASE, dangling], manifestOf(BASE))).toEqual([
        'UNGATED_SCHEDULER_SITE jobs/dangling.service.ts#<unresolved>',
        'UNLISTED_SCHEDULER_SITE jobs/dangling.service.ts#<unresolved>',
      ]);
    });

    it('given the Telegram poller gate removed from app.module > then flags it', () => {
      const ungated = file('app.module.ts', [
        '@Module({ imports: [TelegramBotModule] })',
        'export class AppModule {}',
      ]);
      expect(sweep([ungated, GATED_CRON], manifestOf(BASE))).toEqual([
        'TELEGRAM_POLLER_GATE_MISSING app.module.ts',
      ]);
    });
  });
});
