import {
  executeLegacyTierBackfill,
  executeLegacyTierBackfillRollback,
  parseLegacyTierBackfillCliArgs,
} from '../../scripts/backfill-legacy-quest-reward-tiers';
import { legacyRewardTargetFingerprint } from '../../scripts/reconcile-legacy-quest-rewards';
import type { LegacyRewardBackfillOperation } from './legacy-reward-reconciliation';
import {
  buildLegacyTierBackfillPlan,
  LEGACY_TIER_BACKFILL_ATTESTATION,
  LegacyRewardTierBackfillStore,
  LegacyTierBackfillQuestSnapshot,
  parseLegacyTierBackfillEvidence,
  runLegacyTierBackfill,
} from './legacy-reward-tier-backfill';

const QUEST_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';

const evidence = () =>
  parseLegacyTierBackfillEvidence(
    JSON.stringify({
      attestation: LEGACY_TIER_BACKFILL_ATTESTATION,
      quests: [
        {
          quest_id: QUEST_A,
          source: 'February 2026 announcement',
          tiers: [{ rank: 1, reward: 5000 }],
        },
      ],
    }),
  );

function closedQuest(): LegacyTierBackfillQuestSnapshot {
  return {
    _id: QUEST_A,
    status: 'close',
    reward_model: 'legacy_v1',
    start_date: new Date('2026-02-01T00:00:00Z'),
    end_date: new Date('2026-02-28T23:59:59Z'),
  };
}

function fakeStore(quests: LegacyTierBackfillQuestSnapshot[]) {
  const rows = new Map<string, Record<string, unknown>>(
    quests.map((quest) => [quest._id, { ...quest }]),
  );
  const casCalls: LegacyRewardBackfillOperation[] = [];
  const store: LegacyRewardTierBackfillStore = {
    readSnapshot: (ids) =>
      Promise.resolve({
        quests: ids
          .map((id) => rows.get(id))
          .filter((row): row is Record<string, unknown> => Boolean(row))
          .map(
            (row) => ({ ...row }) as unknown as LegacyTierBackfillQuestSnapshot,
          ),
      }),
    compareAndSet: (operation) => {
      casCalls.push(operation);
      const row = rows.get(operation.id);
      if (!row) return Promise.resolve(false);
      for (const [field, value] of Object.entries(operation.set)) {
        if (value === undefined) delete row[field];
        else row[field] = value;
      }
      return Promise.resolve(true);
    },
  };
  return { store, rows, casCalls };
}

describe('legacy tier backfill CLI', () => {
  it('defaults to dry-run, and every mode demands its inputs', () => {
    expect(
      parseLegacyTierBackfillCliArgs([
        '--evidence-file=/tmp/evidence.json',
        '--run-id=dry',
      ]),
    ).toMatchObject({ mode: 'dry-run', runId: 'dry' });

    expect(() =>
      parseLegacyTierBackfillCliArgs(['--dry-run', '--apply']),
    ).toThrow(/exactly one mode/);
    expect(() => parseLegacyTierBackfillCliArgs(['--dry-run'])).toThrow(
      /--evidence-file/,
    );
    expect(() =>
      parseLegacyTierBackfillCliArgs([
        '--apply',
        '--evidence-file=/tmp/evidence.json',
      ]),
    ).toThrow(/--confirm-checksum and --confirm-target/);
    expect(() =>
      parseLegacyTierBackfillCliArgs([
        '--rollback',
        '--confirm-checksum=x',
        '--confirm-target=y',
      ]),
    ).toThrow(/--report-file/);
  });

  it('given a stale confirm-checksum > then apply refuses before any write', async () => {
    const { store, casCalls } = fakeStore([closedQuest()]);

    await expect(
      executeLegacyTierBackfill(
        store,
        evidence(),
        {
          mode: 'apply',
          runId: 'apply-1',
          confirmChecksum: 'stale',
          confirmTarget: 'fingerprint',
        },
        'fingerprint',
      ),
    ).rejects.toThrow(/checksum changed .*no writes were attempted/i);
    expect(casCalls).toEqual([]);
  });

  it('given the wrong target fingerprint > then apply refuses before any write', async () => {
    const { store, casCalls } = fakeStore([closedQuest()]);
    const snapshot = await store.readSnapshot([QUEST_A]);
    const plan = buildLegacyTierBackfillPlan(snapshot, evidence());

    await expect(
      executeLegacyTierBackfill(
        store,
        evidence(),
        {
          mode: 'apply',
          runId: 'apply-1',
          confirmChecksum: plan.evidence_checksum,
          confirmTarget: 'the-database-i-thought',
        },
        'the-database-it-actually-is',
      ),
    ).rejects.toThrow(/fingerprint mismatch.*no writes were attempted/i);
    expect(casCalls).toEqual([]);
  });

  it('given both confirmations match > then apply writes against the frozen snapshot', async () => {
    const { store, rows } = fakeStore([closedQuest()]);
    const snapshot = await store.readSnapshot([QUEST_A]);
    const plan = buildLegacyTierBackfillPlan(snapshot, evidence());

    const report = await executeLegacyTierBackfill(
      store,
      evidence(),
      {
        mode: 'apply',
        runId: 'apply-1',
        confirmChecksum: plan.evidence_checksum,
        confirmTarget: 'fp',
      },
      'fp',
    );

    expect(report.applied.updated).toBe(1);
    expect(rows.get(QUEST_A)!.rewards).toEqual([
      { rank: 1, reward: 5000, currency: 'THB' },
    ]);
  });

  it('given rollback confirmations match the artifact > then the write is undone', async () => {
    const { store, rows } = fakeStore([closedQuest()]);
    const applyReport = await runLegacyTierBackfill(store, evidence(), {
      mode: 'apply',
      runId: 'apply-1',
    });
    expect(rows.get(QUEST_A)!.rewards).toBeDefined();

    const report = await executeLegacyTierBackfillRollback(
      store,
      applyReport,
      {
        mode: 'rollback',
        runId: 'rollback-1',
        confirmChecksum: applyReport.rollback_checksum,
        confirmTarget: 'fp',
        reportFile: '/tmp/report.json',
      },
      'fp',
    );

    expect(report.applied.updated).toBe(1);
    expect(rows.get(QUEST_A)!.rewards).toBeUndefined();
  });

  it('given a rollback checksum mismatch > then it refuses', async () => {
    const { store } = fakeStore([closedQuest()]);
    const applyReport = await runLegacyTierBackfill(store, evidence(), {
      mode: 'apply',
      runId: 'apply-1',
    });

    await expect(
      executeLegacyTierBackfillRollback(
        store,
        applyReport,
        {
          mode: 'rollback',
          runId: 'rollback-1',
          confirmChecksum: 'wrong',
          confirmTarget: 'fp',
          reportFile: '/tmp/report.json',
        },
        'fp',
      ),
    ).rejects.toThrow(/checksum mismatch.*no writes were attempted/i);
  });

  it('fingerprints ignore credentials but distinguish databases', () => {
    const a = legacyRewardTargetFingerprint(
      'mongodb://user:secret@localhost:27017/gogocash',
    );
    const b = legacyRewardTargetFingerprint(
      'mongodb://other:word@localhost:27017/gogocash',
    );
    const c = legacyRewardTargetFingerprint(
      'mongodb://user:secret@localhost:27017/another-db',
    );
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});
