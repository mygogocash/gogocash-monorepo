import {
  buildLegacyTierBackfillPlan,
  LEGACY_TIER_BACKFILL_ATTESTATION,
  LegacyRewardTierBackfillStore,
  LegacyTierBackfillQuestSnapshot,
  parseLegacyTierBackfillEvidence,
  runLegacyTierBackfill,
  runLegacyTierBackfillRollback,
} from './legacy-reward-tier-backfill';
import type { LegacyRewardBackfillOperation } from './legacy-reward-reconciliation';

/*
 * Step 0 of the legacy payout pipeline (#1494): closed quests carry no reward
 * tiers, the admin's reward editor is frozen once a window closes (by design),
 * and the reconciliation quarantines a tier-less quest rather than trusting
 * the mutable RewardList. This module is the sanctioned, audited way to write
 * the historical tiers — evidence-gated, all-or-nothing, CAS'd against the
 * exact state the dry-run observed, reversible from the apply report.
 */

const QUEST_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const QUEST_B = 'bbbbbbbbbbbbbbbbbbbbbbbb';

function evidenceJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    attestation: LEGACY_TIER_BACKFILL_ATTESTATION,
    quests: [
      {
        quest_id: QUEST_A,
        source: 'February 2026 quest announcement, prize table screenshot',
        tiers: [
          { rank: 1, reward: 5000 },
          { rank: 2, reward: 3000 },
          { rank: 3, reward: 1000, currency: 'THB' },
        ],
      },
    ],
    ...overrides,
  });
}

function closedQuest(
  id: string,
  overrides: Partial<LegacyTierBackfillQuestSnapshot> = {},
): LegacyTierBackfillQuestSnapshot {
  return {
    _id: id,
    status: 'close',
    reward_model: 'legacy_v1',
    start_date: new Date('2026-02-01T00:00:00Z'),
    end_date: new Date('2026-02-28T23:59:59Z'),
    ...overrides,
  };
}

/** In-memory store with the same absent/unset semantics as the Mongo store. */
function memoryStore(quests: LegacyTierBackfillQuestSnapshot[]) {
  const rows = new Map<string, Record<string, unknown>>(
    quests.map((quest) => [quest._id, { ...quest }]),
  );
  const casCalls: LegacyRewardBackfillOperation[] = [];
  const store: LegacyRewardTierBackfillStore = {
    readSnapshot: (questIds) =>
      Promise.resolve({
        quests: questIds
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
      for (const [field, expected] of Object.entries(operation.expected)) {
        const actual = row[field];
        if (expected === undefined) {
          if (field in row && actual !== undefined)
            return Promise.resolve(false);
          continue;
        }
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          return Promise.resolve(false);
        }
      }
      for (const [field, value] of Object.entries(operation.set)) {
        if (value === undefined) delete row[field];
        else row[field] = value;
      }
      return Promise.resolve(true);
    },
  };
  return { store, rows, casCalls };
}

describe('parseLegacyTierBackfillEvidence', () => {
  it('given the exact attestation and clean tiers > then parses', () => {
    const evidence = parseLegacyTierBackfillEvidence(evidenceJson());

    expect(evidence.quests).toHaveLength(1);
    expect(evidence.quests[0].tiers[0]).toEqual({ rank: 1, reward: 5000 });
  });

  it('given a missing or reworded attestation > then refuses', () => {
    expect(() =>
      parseLegacyTierBackfillEvidence(
        evidenceJson({ attestation: 'I checked, trust me' }),
      ),
    ).toThrow(/attestation/i);
  });

  it('given duplicate quest ids > then refuses', () => {
    const entry = JSON.parse(evidenceJson()).quests[0];
    expect(() =>
      parseLegacyTierBackfillEvidence(
        evidenceJson({ quests: [entry, { ...entry }] }),
      ),
    ).toThrow(/duplicate/i);
  });

  it('given an empty quest list > then refuses', () => {
    expect(() =>
      parseLegacyTierBackfillEvidence(evidenceJson({ quests: [] })),
    ).toThrow(/at least one quest/i);
  });

  it('given a malformed quest id > then refuses', () => {
    const entry = JSON.parse(evidenceJson()).quests[0];
    expect(() =>
      parseLegacyTierBackfillEvidence(
        evidenceJson({ quests: [{ ...entry, quest_id: 'not-hex' }] }),
      ),
    ).toThrow(/quest_id/);
  });

  it('given an empty source > then refuses', () => {
    const entry = JSON.parse(evidenceJson()).quests[0];
    expect(() =>
      parseLegacyTierBackfillEvidence(
        evidenceJson({ quests: [{ ...entry, source: '  ' }] }),
      ),
    ).toThrow(/source/);
  });

  it.each([
    ['empty tiers', []],
    [
      'duplicate ranks',
      [
        { rank: 1, reward: 10 },
        { rank: 1, reward: 20 },
      ],
    ],
    [
      'gap in ranks',
      [
        { rank: 1, reward: 10 },
        { rank: 3, reward: 5 },
      ],
    ],
    ['not starting at rank 1', [{ rank: 2, reward: 10 }]],
    ['zero reward', [{ rank: 1, reward: 0 }]],
    ['negative reward', [{ rank: 1, reward: -5 }]],
    ['non-finite reward', [{ rank: 1, reward: Number.NaN }]],
    ['fractional rank', [{ rank: 1.5, reward: 10 }]],
    ['lowercase currency', [{ rank: 1, reward: 10, currency: 'thb' }]],
  ])('given %s > then refuses', (_label, tiers) => {
    const entry = JSON.parse(evidenceJson()).quests[0];
    expect(() =>
      parseLegacyTierBackfillEvidence(
        evidenceJson({ quests: [{ ...entry, tiers }] }),
      ),
    ).toThrow(/tier|rank|reward|currency/i);
  });
});

describe('buildLegacyTierBackfillPlan', () => {
  const evidence = () => parseLegacyTierBackfillEvidence(evidenceJson());

  it('given a closed legacy quest with no rewards field > then plans one guarded write', () => {
    const plan = buildLegacyTierBackfillPlan(
      { quests: [closedQuest(QUEST_A)] },
      evidence(),
      new Date('2026-08-15T00:00:00Z'),
    );

    expect(plan.blockers).toEqual([]);
    expect(plan.operations).toHaveLength(1);
    const operation = plan.operations[0];
    expect(operation.collection).toBe('quests');
    expect(operation.id).toBe(QUEST_A);
    // The CAS must demand the exact absence the snapshot observed.
    expect(operation.expected).toMatchObject({
      rewards: undefined,
      legacy_payout_reconciliation_status: undefined,
      legacy_reward_tier_backfill_run_id: undefined,
    });
    // Currency is written explicitly — the reconciliation compares
    // `String(reward.currency || 'THB')`, and money defaults stay visible.
    expect(operation.set.rewards).toEqual([
      { rank: 1, reward: 5000, currency: 'THB' },
      { rank: 2, reward: 3000, currency: 'THB' },
      { rank: 3, reward: 1000, currency: 'THB' },
    ]);
    expect(operation.set.legacy_reward_tier_backfill_source).toContain(
      'February 2026',
    );
  });

  it('given the quest holds rewards: [] > then the CAS expects that exact empty array', () => {
    const plan = buildLegacyTierBackfillPlan(
      { quests: [closedQuest(QUEST_A, { rewards: [] })] },
      evidence(),
    );

    expect(plan.blockers).toEqual([]);
    expect(plan.operations[0].expected.rewards).toEqual([]);
  });

  it.each([
    ['unknown_quest', [] as LegacyTierBackfillQuestSnapshot[]],
    ['not_closed', [closedQuest(QUEST_A, { status: 'open' })]],
    ['not_legacy_model', [closedQuest(QUEST_A, { reward_model: 'task_v2' })]],
    [
      'rewards_already_present',
      [closedQuest(QUEST_A, { rewards: [{ rank: 1, reward: 99 }] })],
    ],
    [
      'reconciliation_already_started',
      [
        closedQuest(QUEST_A, {
          legacy_payout_reconciliation_status: 'quarantined',
        }),
      ],
    ],
    [
      'tier_backfill_already_recorded',
      [
        closedQuest(QUEST_A, {
          legacy_reward_tier_backfill_run_id: 'earlier-run',
        }),
      ],
    ],
  ])('given %s > then it blocks and plans nothing', (reason, quests) => {
    const plan = buildLegacyTierBackfillPlan({ quests }, evidence());

    expect(plan.blockers.map((blocker) => blocker.reason)).toEqual([reason]);
    expect(plan.operations).toEqual([]);
  });

  it('given one bad quest among good ones > then the whole batch blocks (all-or-nothing)', () => {
    const twoQuestEvidence = parseLegacyTierBackfillEvidence(
      evidenceJson({
        quests: [
          {
            quest_id: QUEST_A,
            source: 'February announcement',
            tiers: [{ rank: 1, reward: 5000 }],
          },
          {
            quest_id: QUEST_B,
            source: 'March announcement',
            tiers: [{ rank: 1, reward: 5000 }],
          },
        ],
      }),
    );
    const plan = buildLegacyTierBackfillPlan(
      {
        quests: [
          closedQuest(QUEST_A),
          closedQuest(QUEST_B, { status: 'open' }),
        ],
      },
      twoQuestEvidence,
    );

    expect(plan.blockers).toHaveLength(1);
    expect(plan.operations).toEqual([]);
  });

  it('given the same snapshot and evidence > then the checksum is stable, and tier edits change it', () => {
    const snapshot = { quests: [closedQuest(QUEST_A)] };
    const first = buildLegacyTierBackfillPlan(snapshot, evidence());
    const second = buildLegacyTierBackfillPlan(snapshot, evidence());
    expect(first.evidence_checksum).toBe(second.evidence_checksum);

    const changed = parseLegacyTierBackfillEvidence(
      evidenceJson({
        quests: [
          {
            quest_id: QUEST_A,
            source: 'February 2026 quest announcement, prize table screenshot',
            tiers: [{ rank: 1, reward: 9999 }],
          },
        ],
      }),
    );
    expect(
      buildLegacyTierBackfillPlan(snapshot, changed).evidence_checksum,
    ).not.toBe(first.evidence_checksum);
  });
});

describe('runLegacyTierBackfill', () => {
  const evidence = () => parseLegacyTierBackfillEvidence(evidenceJson());

  it('given dry-run > then it writes nothing', async () => {
    const { store, rows, casCalls } = memoryStore([closedQuest(QUEST_A)]);

    const report = await runLegacyTierBackfill(store, evidence(), {
      mode: 'dry-run',
      runId: 'test-dry',
    });

    expect(report.mode).toBe('dry-run');
    expect(report.operations).toHaveLength(1);
    expect(casCalls).toEqual([]);
    expect(rows.get(QUEST_A)!.rewards).toBeUndefined();
  });

  it('given apply on a clean quest > then the tiers land with provenance and the report counts it', async () => {
    const { store, rows } = memoryStore([closedQuest(QUEST_A)]);

    const report = await runLegacyTierBackfill(store, evidence(), {
      mode: 'apply',
      runId: 'test-apply',
      now: new Date('2026-08-15T00:00:00Z'),
    });

    expect(report.applied).toEqual({ updated: 1, cas_conflicts: 0 });
    const row = rows.get(QUEST_A)!;
    expect(row.rewards).toHaveLength(3);
    expect(row.legacy_reward_tier_backfill_run_id).toBe('test-apply');
    expect(row.legacy_reward_tier_backfill_evidence_checksum).toBe(
      report.evidence_checksum,
    );
  });

  it('given apply with any blocker > then it throws before any write', async () => {
    const { store, casCalls } = memoryStore([
      closedQuest(QUEST_A, { status: 'open' }),
    ]);

    await expect(
      runLegacyTierBackfill(store, evidence(), {
        mode: 'apply',
        runId: 'test-blocked',
      }),
    ).rejects.toThrow(/no writes were attempted/i);
    expect(casCalls).toEqual([]);
  });

  it('given the row moved between snapshot and CAS > then the conflict is reported, not hidden', async () => {
    const { store, rows } = memoryStore([closedQuest(QUEST_A)]);
    // Simulate a concurrent writer: rewards appear after the snapshot read.
    const originalRead = store.readSnapshot.bind(store);
    store.readSnapshot = async (ids) => {
      const snapshot = await originalRead(ids);
      rows.get(QUEST_A)!.rewards = [{ rank: 1, reward: 1 }];
      return snapshot;
    };

    const report = await runLegacyTierBackfill(store, evidence(), {
      mode: 'apply',
      runId: 'test-conflict',
    });

    expect(report.applied).toEqual({ updated: 0, cas_conflicts: 1 });
  });
});

describe('runLegacyTierBackfillRollback', () => {
  const evidence = () => parseLegacyTierBackfillEvidence(evidenceJson());

  it('given the confirmed apply report > then the quest returns to its pre-apply absence', async () => {
    const { store, rows } = memoryStore([closedQuest(QUEST_A)]);
    const applyReport = await runLegacyTierBackfill(store, evidence(), {
      mode: 'apply',
      runId: 'test-apply',
    });
    expect(rows.get(QUEST_A)!.rewards).toHaveLength(3);

    const rollbackReport = await runLegacyTierBackfillRollback(
      store,
      applyReport,
      { runId: 'test-rollback' },
    );

    expect(rollbackReport.applied.updated).toBe(1);
    const row = rows.get(QUEST_A)!;
    expect(row.rewards).toBeUndefined();
    expect(row.legacy_reward_tier_backfill_run_id).toBeUndefined();
  });

  it('given a tampered artifact > then it refuses without writing', async () => {
    const { store, rows, casCalls } = memoryStore([closedQuest(QUEST_A)]);
    const applyReport = await runLegacyTierBackfill(store, evidence(), {
      mode: 'apply',
      runId: 'test-apply',
    });
    const writesBefore = casCalls.length;
    const tampered = {
      ...applyReport,
      rollback: applyReport.rollback.map((operation) => ({
        ...operation,
        set: { ...operation.set, rewards: [{ rank: 1, reward: 777 }] },
      })),
    };

    await expect(
      runLegacyTierBackfillRollback(store, tampered, {
        runId: 'test-tampered',
      }),
    ).rejects.toThrow(/checksum/i);
    expect(casCalls).toHaveLength(writesBefore);
    expect(rows.get(QUEST_A)!.rewards).toHaveLength(3);
  });
});
