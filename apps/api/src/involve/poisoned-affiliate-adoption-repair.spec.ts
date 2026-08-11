import { Types } from 'mongoose';
import { resolve } from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const helper = require(
  resolve(
    __dirname,
    '../../../../scripts/repair-poisoned-affiliate-adoptions.cjs',
  ),
);
// eslint-disable-next-line @typescript-eslint/no-require-imports
const reconciliation = require(
  resolve(
    __dirname,
    '../../../../scripts/reconcile-affiliate-mint-reservations.cjs',
  ),
);

type Row = Record<string, any>;
const TARGET_FINGERPRINT =
  'gogocash-mongo-target/v1:sha256:a95c1bf5713a2b2a25043b75fa0e20a47f503e4096f3b6cc8dd7df4d26d0d41e';

function sameValue(left: unknown, right: unknown): boolean {
  if (left instanceof Types.ObjectId || right instanceof Types.ObjectId) {
    return String(left) === String(right);
  }
  return left === right;
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, expected]) => {
    if (
      expected &&
      typeof expected === 'object' &&
      !(expected instanceof Date)
    ) {
      if ('$exists' in expected) {
        return (
          Object.prototype.hasOwnProperty.call(row, key) === expected.$exists
        );
      }
      if ('$in' in expected) {
        return expected.$in.some((value: unknown) =>
          sameValue(row[key], value),
        );
      }
    }
    return sameValue(row[key], expected);
  });
}

class FakeCursor {
  private max = Number.POSITIVE_INFINITY;

  constructor(
    private readonly rows: Row[],
    private readonly recordHint?: (hint: string) => void,
  ) {}

  sort() {
    this.rows.sort((left, right) =>
      String(left._id).localeCompare(String(right._id)),
    );
    return this;
  }

  limit(value: number) {
    this.max = value;
    return this;
  }

  hint(value: string) {
    this.recordHint?.(value);
    return this;
  }

  async toArray() {
    return this.rows.slice(0, this.max);
  }
}

class FakeCollection {
  readonly updateCalls: Array<{ filter: Row; update: Row; options?: Row }> = [];
  readonly insertCalls: Array<{ row: Row; options?: Row }> = [];
  readonly indexCalls: Row[] = [];
  readonly findCalls: Array<{ filter: Row; options?: Row; hint?: string }> = [];
  readonly findOneCalls: Array<{ filter: Row; options?: Row }> = [];
  failInsert = false;

  constructor(
    readonly rows: Row[],
    readonly indexRows: Row[] = [],
  ) {}

  async indexes(options: Row = {}) {
    this.indexCalls.push(options);
    return this.indexRows;
  }

  find(filter: Row, options?: Row) {
    const call: { filter: Row; options?: Row; hint?: string } = {
      filter,
      options,
    };
    this.findCalls.push(call);
    return new FakeCursor(
      this.rows.filter((row) => matches(row, filter)),
      (hint) => {
        call.hint = hint;
        if (!this.indexRows.some((index) => index.name === hint)) {
          throw new Error('hinted index unavailable');
        }
      },
    );
  }

  async findOne(filter: Row, options?: Row) {
    this.findOneCalls.push({ filter, options });
    return this.rows.find((row) => matches(row, filter)) ?? null;
  }

  async updateOne(filter: Row, update: Row, options?: Row) {
    this.updateCalls.push({ filter, update, options });
    const row = this.rows.find((candidate) => matches(candidate, filter));
    if (!row) return { matchedCount: 0, modifiedCount: 0 };
    Object.assign(row, update.$set ?? {});
    return { matchedCount: 1, modifiedCount: 1 };
  }

  async insertOne(row: Row, options?: Row) {
    this.insertCalls.push({ row, options });
    if (this.failInsert) throw new Error('audit insert failed');
    this.rows.push(row);
    return { insertedId: row._id ?? 'inserted' };
  }
}

function destinationIndex() {
  return {
    name: reconciliation.DESTINATION_IDENTITY_INDEX,
    unique: true,
    key: {
      source: 1,
      user_id: 1,
      offer_id: 1,
      merchant_id: 1,
      destination_hash: 1,
    },
    partialFilterExpression: {
      source: { $type: 'string' },
      destination_hash: { $type: 'string' },
    },
  };
}

function reservationFixture(overrides: Row = {}) {
  const row: Row = {
    source: 'involve',
    user_id: new Types.ObjectId('507f1f77bcf86cd799439011'),
    offer_id: 5031,
    merchant_id: 103877,
    destination_url: 'https://merchant.example/deal',
    status: 'provider_succeeded',
    ...overrides,
  };
  row.destination_hash =
    overrides.destination_hash ??
    reconciliation.destinationIdentityHash(row.destination_url);
  row._id = overrides._id ?? reconciliation.reservationIdentityId(row);
  return row;
}

function cacheFixture(row: Row, overrides: Row = {}) {
  return {
    _id: new Types.ObjectId(),
    source: row.source,
    user_id: row.user_id,
    offer_id: row.offer_id,
    merchant_id: row.merchant_id,
    destination_hash: row.destination_hash,
    destination_url: row.destination_url,
    deeplink: 'https://invol.co/recovered',
    ...overrides,
  };
}

function activityFixture(row: Row) {
  return {
    _id: new Types.ObjectId(),
    action: helper.AUTO_ADOPT_ACTION,
    entity_type: 'affiliate_mint_reservation',
    entity_id: String(row._id),
  };
}

function sentinel(
  environment: string,
  auditRunId: string,
  evidencePlanHash: string,
  targetFingerprint = TARGET_FINGERPRINT,
) {
  return {
    _id: helper.SENTINEL_ID,
    environment,
    purpose: helper.SENTINEL_PURPOSE,
    write_enabled: true,
    approved_audit_run_id: auditRunId,
    approved_evidence_plan_hash: evidencePlanHash,
    target_fingerprint: targetFingerprint,
  };
}

function makeDb({
  reservations = [],
  deeplinks = [],
  activities = [],
  sentinels = [],
  destinationIndexes = [destinationIndex()],
  databaseName = 'gogocash-production',
  hello = {
    setName: 'rs0',
    hosts: ['mongo-a.example:27017', 'mongo-b.example:27017'],
  },
}: {
  reservations?: Row[];
  deeplinks?: Row[];
  activities?: Row[];
  sentinels?: Row[];
  destinationIndexes?: Row[];
  databaseName?: string;
  hello?: Row;
} = {}) {
  const collections = {
    affiliate_mint_reservations: new FakeCollection(reservations),
    deeplinks: new FakeCollection(deeplinks, destinationIndexes),
    admin_activity_events: new FakeCollection(activities),
    environment_sentinels: new FakeCollection(sentinels),
  };
  return {
    collections,
    db: {
      databaseName,
      admin: () => ({
        command: async () => hello,
      }),
      collection: (name: keyof typeof collections) => collections[name],
    },
  };
}

function transactionalRunner(
  collections: ReturnType<typeof makeDb>['collections'],
  beforeWork?: (collections: ReturnType<typeof makeDb>['collections']) => void,
) {
  return async (work: (session: Row) => Promise<unknown>) => {
    beforeWork?.(collections);
    const snapshots = Object.values(collections).map((collection) =>
      collection.rows.map((row) => ({ ...row })),
    );
    try {
      return await work({ transaction: 'test-session' });
    } catch (error) {
      Object.values(collections).forEach((collection, index) => {
        collection.rows.splice(snapshots[index].length);
        snapshots[index].forEach((snapshot, rowIndex) => {
          const row = collection.rows[rowIndex];
          for (const key of Object.keys(row)) delete row[key];
          Object.assign(row, snapshot);
        });
      });
      throw error;
    }
  };
}

describe('poisoned repair Mongo target attestation', () => {
  it('hashes the live replica-set topology and database without exposing them', async () => {
    const first = makeDb().db;
    const reordered = makeDb({
      hello: {
        setName: 'rs0',
        hosts: ['mongo-b.example:27017'],
        passives: ['mongo-a.example:27017', 'mongo-a.example:27017'],
      },
    }).db;

    const firstFingerprint = await helper.mongoTargetFingerprint(first);
    const reorderedFingerprint = await helper.mongoTargetFingerprint(reordered);

    expect(firstFingerprint).toBe(TARGET_FINGERPRINT);
    expect(reorderedFingerprint).toBe(TARGET_FINGERPRINT);
    expect(firstFingerprint).toMatch(
      /^gogocash-mongo-target\/v1:sha256:[a-f0-9]{64}$/,
    );
    expect(firstFingerprint).not.toContain('mongo-a.example');
    expect(firstFingerprint).not.toContain('gogocash-production');
  });

  it.each([
    ['database name', { databaseName: '' }],
    ['replica-set name', { hello: { hosts: ['mongo.example:27017'] } }],
    ['replica-set hosts', { hello: { setName: 'rs0', hosts: [] } }],
  ])('fails closed without a verified %s', async (_label, options) => {
    await expect(
      helper.mongoTargetFingerprint(makeDb(options).db),
    ).rejects.toMatchObject({ code: 'TARGET_REQUIRED' });
  });
});

describe('poisoned affiliate adoption audit and repair', () => {
  const now = new Date('2026-08-11T00:00:00.000Z');

  it('runs a redacted zero-write production audit for poisoned auto-adoptions', async () => {
    const poisoned = reservationFixture();
    const unrelated = reservationFixture({
      offer_id: 5032,
      destination_url: 'https://merchant.example/unrelated',
    });
    const { db, collections } = makeDb({
      reservations: [poisoned, unrelated],
      deeplinks: [cacheFixture(poisoned), cacheFixture(unrelated)],
      activities: [activityFixture(poisoned)],
    });

    const report = await helper.auditPoisonedAffiliateAdoptions({
      db,
      environment: 'production',
      now,
    });

    expect(report).toMatchObject({
      environment: 'production',
      targetFingerprint: TARGET_FINGERPRINT,
      mode: 'audit',
      counts: {
        providerSucceededMissingTrackedDeeplink: 2,
        autoAdoptedMissingTrackedDeeplink: 1,
        repairCandidates: 1,
        notAutoAdopted: 1,
        changed: 0,
      },
    });
    expect(collections.affiliate_mint_reservations.updateCalls).toHaveLength(0);
    expect(collections.admin_activity_events.insertCalls).toHaveLength(0);
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(String(poisoned.user_id));
    expect(serialized).not.toContain(poisoned.destination_url);
    expect(serialized).not.toContain(cacheFixture(poisoned).deeplink);
    expect(serialized).not.toContain(poisoned._id);
    expect(report.opaqueIds.repairCandidates[0]).toMatch(/^[a-f0-9]{16}$/);
  });

  it('queries auto-adoption evidence for the exact poison batch instead of a global activity limit', async () => {
    const poisoned = reservationFixture();
    const unrelatedActivities = Array.from({ length: 150 }, (_, index) => ({
      _id: `activity-${String(index).padStart(3, '0')}`,
      action: helper.AUTO_ADOPT_ACTION,
      entity_type: 'affiliate_mint_reservation',
      entity_id: `unrelated-${index}`,
    }));
    const { db } = makeDb({
      reservations: [poisoned],
      deeplinks: [cacheFixture(poisoned)],
      activities: [...unrelatedActivities, activityFixture(poisoned)],
    });

    const report = await helper.auditPoisonedAffiliateAdoptions({
      db,
      environment: 'production',
      batchSize: 1,
      now,
    });

    expect(report.counts.autoAdoptedAuditRowsScanned).toBe(1);
    expect(report.counts.repairCandidates).toBe(1);
    expect(report.activityTruncated).toBe(false);
  });

  it('refuses ambiguous duplicate auto-adoption evidence', async () => {
    const poisoned = reservationFixture();
    const { db } = makeDb({
      reservations: [poisoned],
      deeplinks: [cacheFixture(poisoned)],
      activities: [activityFixture(poisoned), activityFixture(poisoned)],
    });

    const report = await helper.auditPoisonedAffiliateAdoptions({
      db,
      environment: 'production',
      now,
    });

    expect(report.counts).toMatchObject({
      repairCandidates: 0,
      unrepairable: 1,
    });
  });

  it.each([
    ['ambiguous cache', (row: Row) => [cacheFixture(row), cacheFixture(row)]],
    [
      'malformed link',
      (row: Row) => [cacheFixture(row, { deeplink: 'javascript:bad' })],
    ],
    [
      'untrusted link',
      (row: Row) => [cacheFixture(row, { deeplink: 'https://evil.example/x' })],
    ],
    [
      'full destination mismatch',
      (row: Row) => [
        cacheFixture(row, {
          destination_url: 'https://merchant.example/other',
        }),
      ],
    ],
  ])('classifies %s as unrepairable', async (_label, caches) => {
    const poisoned = reservationFixture();
    const { db } = makeDb({
      reservations: [poisoned],
      deeplinks: caches(poisoned),
      activities: [activityFixture(poisoned)],
    });

    const report = await helper.auditPoisonedAffiliateAdoptions({
      db,
      environment: 'production',
      now,
    });

    expect(report.counts.repairCandidates).toBe(0);
    expect(report.counts.unrepairable).toBe(1);
  });

  it.each([
    ['authorization', { authorization: undefined }, 'AUTHORIZATION_REQUIRED'],
    [
      'confirmation',
      { authorization: helper.REPAIR_AUTHORIZATION, confirmation: undefined },
      'CONFIRMATION_REQUIRED',
    ],
    [
      'approved dry run',
      {
        authorization: helper.REPAIR_AUTHORIZATION,
        confirmation: helper.expectedConfirmation(
          'production',
          TARGET_FINGERPRINT,
        ),
        auditRunId: undefined,
      },
      'APPROVED_AUDIT_REQUIRED',
    ],
    [
      'approved evidence plan',
      {
        authorization: helper.REPAIR_AUTHORIZATION,
        confirmation: helper.expectedConfirmation(
          'production',
          TARGET_FINGERPRINT,
        ),
        approvedEvidencePlanHash: 'different',
      },
      'APPROVED_EVIDENCE_PLAN_REQUIRED',
    ],
  ])('refuses production repair without %s', async (_label, change, code) => {
    const poisoned = reservationFixture();
    const { db, collections } = makeDb({
      reservations: [poisoned],
      deeplinks: [cacheFixture(poisoned)],
      activities: [activityFixture(poisoned)],
    });

    await expect(
      helper.auditPoisonedAffiliateAdoptions({
        db,
        environment: 'production',
        mode: 'repair',
        auditRunId: 'audit-run',
        now,
        ...change,
      }),
    ).rejects.toMatchObject({ code });
    expect(collections.affiliate_mint_reservations.updateCalls).toHaveLength(0);
  });

  it('cannot use target A approval and sentinel to repair target B', async () => {
    const auditRunId = 'reviewed-audit-run';
    const reviewedRow = reservationFixture();
    const reviewedActivity = activityFixture(reviewedRow);
    const targetA = makeDb({
      reservations: [reviewedRow],
      deeplinks: [cacheFixture(reviewedRow)],
      activities: [reviewedActivity],
    });
    const audit = await helper.auditPoisonedAffiliateAdoptions({
      db: targetA.db,
      environment: 'production',
      now,
    });

    const targetBRow = reservationFixture();
    const targetB = makeDb({
      databaseName: 'different-production-database',
      reservations: [targetBRow],
      deeplinks: [cacheFixture(targetBRow)],
      activities: [{ ...reviewedActivity }],
      sentinels: [
        sentinel(
          'production',
          auditRunId,
          audit.evidencePlanHash,
          audit.targetFingerprint,
        ),
      ],
    });
    const targetBFingerprint = await helper.mongoTargetFingerprint(targetB.db);
    expect(targetBFingerprint).not.toBe(audit.targetFingerprint);

    await expect(
      helper.auditPoisonedAffiliateAdoptions({
        db: targetB.db,
        environment: 'production',
        mode: 'repair',
        authorization: helper.REPAIR_AUTHORIZATION,
        confirmation: helper.expectedConfirmation(
          'production',
          audit.targetFingerprint,
        ),
        auditRunId,
        approvedEvidencePlanHash: audit.evidencePlanHash,
        approvedTargetFingerprint: audit.targetFingerprint,
        runInTransaction: transactionalRunner(targetB.collections),
        now,
      }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_REQUIRED' });
    expect(
      targetB.collections.affiliate_mint_reservations.updateCalls,
    ).toHaveLength(0);
    expect(targetBRow.tracked_deeplink).toBeUndefined();
  });

  it('transactionally repairs one approved exact row and appends a repair audit', async () => {
    const auditRunId = 'reviewed-audit-run';
    const poisoned = reservationFixture();
    const setup = makeDb({
      reservations: [poisoned],
      deeplinks: [cacheFixture(poisoned)],
      activities: [activityFixture(poisoned)],
    });
    const audit = await helper.auditPoisonedAffiliateAdoptions({
      db: setup.db,
      environment: 'production',
      now,
    });
    setup.collections.environment_sentinels.rows.push(
      sentinel('production', auditRunId, audit.evidencePlanHash),
    );

    const report = await helper.auditPoisonedAffiliateAdoptions({
      db: setup.db,
      environment: 'production',
      mode: 'repair',
      authorization: helper.REPAIR_AUTHORIZATION,
      confirmation: helper.expectedConfirmation(
        'production',
        TARGET_FINGERPRINT,
      ),
      auditRunId,
      approvedEvidencePlanHash: audit.evidencePlanHash,
      approvedTargetFingerprint: TARGET_FINGERPRINT,
      runInTransaction: transactionalRunner(setup.collections),
      now,
    });

    expect(report.counts.changed).toBe(1);
    expect(report.postCommitReceipts).toEqual([
      {
        opaqueId: reconciliation.opaqueId(poisoned._id),
        outcome: 'changed',
      },
    ]);
    expect(poisoned).toMatchObject({
      status: 'provider_succeeded',
      tracked_deeplink: 'https://invol.co/recovered',
      provider_succeeded_at: now,
      updated_at: now,
    });
    expect(
      setup.collections.admin_activity_events.insertCalls[0],
    ).toMatchObject({
      row: expect.objectContaining({
        action: helper.REPAIR_ACTION,
        metadata: {
          audit_run_id: auditRunId,
          evidence_plan_hash: audit.evidencePlanHash,
          target_fingerprint: TARGET_FINGERPRINT,
        },
      }),
      options: { session: { transaction: 'test-session' } },
    });
    expect(
      setup.collections.environment_sentinels.findOneCalls[
        setup.collections.environment_sentinels.findOneCalls.length - 1
      ]?.options,
    ).toEqual({ session: { transaction: 'test-session' } });
    expect(
      setup.collections.deeplinks.indexCalls[
        setup.collections.deeplinks.indexCalls.length - 1
      ],
    ).toEqual({});
    expect(setup.collections.deeplinks.indexCalls).toHaveLength(3);
    expect(
      setup.collections.deeplinks.indexCalls.every(
        (options) => !Object.prototype.hasOwnProperty.call(options, 'session'),
      ),
    ).toBe(true);
    expect(
      setup.collections.admin_activity_events.findCalls[
        setup.collections.admin_activity_events.findCalls.length - 1
      ]?.options,
    ).toEqual({ session: { transaction: 'test-session' } });
    expect(
      setup.collections.deeplinks.findCalls[
        setup.collections.deeplinks.findCalls.length - 1
      ],
    ).toMatchObject({
      options: { session: { transaction: 'test-session' } },
      hint: reconciliation.DESTINATION_IDENTITY_INDEX,
    });
  });

  it('refuses when exact evidence changes after the reviewed plan hash was produced', async () => {
    const auditRunId = 'reviewed-audit-run';
    const poisoned = reservationFixture();
    const cache = cacheFixture(poisoned);
    const setup = makeDb({
      reservations: [poisoned],
      deeplinks: [cache],
      activities: [activityFixture(poisoned)],
    });
    const audit = await helper.auditPoisonedAffiliateAdoptions({
      db: setup.db,
      environment: 'production',
      now,
    });
    setup.collections.environment_sentinels.rows.push(
      sentinel('production', auditRunId, audit.evidencePlanHash),
    );
    cache.deeplink = 'https://invol.co/changed-after-review';

    await expect(
      helper.auditPoisonedAffiliateAdoptions({
        db: setup.db,
        environment: 'production',
        mode: 'repair',
        authorization: helper.REPAIR_AUTHORIZATION,
        confirmation: helper.expectedConfirmation(
          'production',
          TARGET_FINGERPRINT,
        ),
        auditRunId,
        approvedEvidencePlanHash: audit.evidencePlanHash,
        approvedTargetFingerprint: TARGET_FINGERPRINT,
        runInTransaction: transactionalRunner(setup.collections),
        now,
      }),
    ).rejects.toMatchObject({ code: 'APPROVED_EVIDENCE_PLAN_REQUIRED' });
    expect(
      setup.collections.affiliate_mint_reservations.updateCalls,
    ).toHaveLength(0);
  });

  it('refuses a trusted-link substitution after authorization but before the transaction', async () => {
    const auditRunId = 'reviewed-audit-run';
    const poisoned = reservationFixture();
    const cache = cacheFixture(poisoned);
    const setup = makeDb({
      reservations: [poisoned],
      deeplinks: [cache],
      activities: [activityFixture(poisoned)],
    });
    const audit = await helper.auditPoisonedAffiliateAdoptions({
      db: setup.db,
      environment: 'production',
      now,
    });
    setup.collections.environment_sentinels.rows.push(
      sentinel('production', auditRunId, audit.evidencePlanHash),
    );

    await expect(
      helper.auditPoisonedAffiliateAdoptions({
        db: setup.db,
        environment: 'production',
        mode: 'repair',
        authorization: helper.REPAIR_AUTHORIZATION,
        confirmation: helper.expectedConfirmation(
          'production',
          TARGET_FINGERPRINT,
        ),
        auditRunId,
        approvedEvidencePlanHash: audit.evidencePlanHash,
        approvedTargetFingerprint: TARGET_FINGERPRINT,
        runInTransaction: transactionalRunner(setup.collections, () => {
          cache.deeplink = 'https://invol.co/substituted-after-approval';
        }),
        now,
      }),
    ).rejects.toMatchObject({ code: 'REPAIR_EVIDENCE_CHANGED' });
    expect(poisoned.tracked_deeplink).toBeUndefined();
  });

  it.each([
    [
      'sentinel',
      (collections: ReturnType<typeof makeDb>['collections']) => {
        collections.environment_sentinels.rows.splice(0);
      },
      'SENTINEL_REQUIRED',
    ],
    [
      'unique index',
      (collections: ReturnType<typeof makeDb>['collections']) => {
        collections.deeplinks.indexRows.splice(0);
      },
      'REPAIR_TRANSACTION_FAILED',
    ],
    [
      'single auto-adoption event',
      (collections: ReturnType<typeof makeDb>['collections']) => {
        const existing = collections.admin_activity_events.rows[0];
        collections.admin_activity_events.rows.push({
          ...existing,
          _id: new Types.ObjectId(),
        });
      },
      'REPAIR_EVIDENCE_CHANGED',
    ],
  ])(
    'refuses when the approved %s changes at the transaction boundary',
    async (_label, mutate, expectedCode) => {
      const auditRunId = 'reviewed-audit-run';
      const poisoned = reservationFixture();
      const setup = makeDb({
        reservations: [poisoned],
        deeplinks: [cacheFixture(poisoned)],
        activities: [activityFixture(poisoned)],
      });
      const audit = await helper.auditPoisonedAffiliateAdoptions({
        db: setup.db,
        environment: 'production',
        now,
      });
      setup.collections.environment_sentinels.rows.push(
        sentinel('production', auditRunId, audit.evidencePlanHash),
      );

      await expect(
        helper.auditPoisonedAffiliateAdoptions({
          db: setup.db,
          environment: 'production',
          mode: 'repair',
          authorization: helper.REPAIR_AUTHORIZATION,
          confirmation: helper.expectedConfirmation(
            'production',
            TARGET_FINGERPRINT,
          ),
          auditRunId,
          approvedEvidencePlanHash: audit.evidencePlanHash,
          approvedTargetFingerprint: TARGET_FINGERPRINT,
          runInTransaction: transactionalRunner(setup.collections, mutate),
          now,
        }),
      ).rejects.toMatchObject({ code: expectedCode });
      expect(poisoned.tracked_deeplink).toBeUndefined();
    },
  );

  it('rolls the repair write back when the repair audit insert fails', async () => {
    const auditRunId = 'reviewed-audit-run';
    const poisoned = reservationFixture();
    const setup = makeDb({
      reservations: [poisoned],
      deeplinks: [cacheFixture(poisoned)],
      activities: [activityFixture(poisoned)],
    });
    const audit = await helper.auditPoisonedAffiliateAdoptions({
      db: setup.db,
      environment: 'production',
      now,
    });
    setup.collections.environment_sentinels.rows.push(
      sentinel('production', auditRunId, audit.evidencePlanHash),
    );
    setup.collections.admin_activity_events.failInsert = true;

    await expect(
      helper.auditPoisonedAffiliateAdoptions({
        db: setup.db,
        environment: 'production',
        mode: 'repair',
        authorization: helper.REPAIR_AUTHORIZATION,
        confirmation: helper.expectedConfirmation(
          'production',
          TARGET_FINGERPRINT,
        ),
        auditRunId,
        approvedEvidencePlanHash: audit.evidencePlanHash,
        approvedTargetFingerprint: TARGET_FINGERPRINT,
        runInTransaction: transactionalRunner(setup.collections),
        now,
      }),
    ).rejects.toMatchObject({ code: 'REPAIR_TRANSACTION_FAILED' });

    expect(poisoned.tracked_deeplink).toBeUndefined();
    expect(poisoned.provider_succeeded_at).toBeUndefined();
  });

  it('records counters and receipts once after a retried transaction callback commits', async () => {
    const auditRunId = 'reviewed-audit-run';
    const poisoned = reservationFixture();
    const setup = makeDb({
      reservations: [poisoned],
      deeplinks: [cacheFixture(poisoned)],
      activities: [activityFixture(poisoned)],
    });
    const audit = await helper.auditPoisonedAffiliateAdoptions({
      db: setup.db,
      environment: 'production',
      now,
    });
    setup.collections.environment_sentinels.rows.push(
      sentinel('production', auditRunId, audit.evidencePlanHash),
    );
    const retryingRunner = async (work: (session: Row) => Promise<unknown>) => {
      const snapshots = Object.values(setup.collections).map((collection) =>
        collection.rows.map((row) => ({ ...row })),
      );
      await work({ transaction: 'aborted-attempt' });
      Object.values(setup.collections).forEach((collection, index) => {
        collection.rows.splice(snapshots[index].length);
        snapshots[index].forEach((snapshot, rowIndex) => {
          const row = collection.rows[rowIndex];
          for (const key of Object.keys(row)) delete row[key];
          Object.assign(row, snapshot);
        });
      });
      return work({ transaction: 'committed-attempt' });
    };

    const report = await helper.auditPoisonedAffiliateAdoptions({
      db: setup.db,
      environment: 'production',
      mode: 'repair',
      authorization: helper.REPAIR_AUTHORIZATION,
      confirmation: helper.expectedConfirmation(
        'production',
        TARGET_FINGERPRINT,
      ),
      auditRunId,
      approvedEvidencePlanHash: audit.evidencePlanHash,
      approvedTargetFingerprint: TARGET_FINGERPRINT,
      runInTransaction: retryingRunner,
      now,
    });

    expect(report.counts.changed).toBe(1);
    expect(report.counts.racedOrAlreadyRepaired).toBe(0);
    expect(report.postCommitReceipts).toEqual([
      {
        opaqueId: reconciliation.opaqueId(poisoned._id),
        outcome: 'changed',
      },
    ]);
  });

  it('stops before row two when the unique index disappears after row one commits', async () => {
    const auditRunId = 'reviewed-audit-run';
    const first = reservationFixture({
      offer_id: 5031,
      destination_url: 'https://merchant.example/first',
    });
    const second = reservationFixture({
      offer_id: 5032,
      destination_url: 'https://merchant.example/second',
    });
    const setup = makeDb({
      reservations: [first, second],
      deeplinks: [cacheFixture(first), cacheFixture(second)],
      activities: [activityFixture(first), activityFixture(second)],
    });
    const audit = await helper.auditPoisonedAffiliateAdoptions({
      db: setup.db,
      environment: 'production',
      now,
    });
    setup.collections.environment_sentinels.rows.push(
      sentinel('production', auditRunId, audit.evidencePlanHash),
    );
    const baseRunner = transactionalRunner(setup.collections);
    let transactionCount = 0;
    const dropIndexAfterFirstCommit = async (
      work: (session: Row) => Promise<unknown>,
    ) => {
      transactionCount += 1;
      const outcome = await baseRunner(work);
      if (transactionCount === 1) {
        setup.collections.deeplinks.indexRows.splice(0);
      }
      return outcome;
    };

    const failure = await helper
      .auditPoisonedAffiliateAdoptions({
        db: setup.db,
        environment: 'production',
        mode: 'repair',
        authorization: helper.REPAIR_AUTHORIZATION,
        confirmation: helper.expectedConfirmation(
          'production',
          TARGET_FINGERPRINT,
        ),
        auditRunId,
        approvedEvidencePlanHash: audit.evidencePlanHash,
        approvedTargetFingerprint: TARGET_FINGERPRINT,
        runInTransaction: dropIndexAfterFirstCommit,
        now,
      })
      .then(
        () => null,
        (error: Row) => error,
      );

    expect(failure).toMatchObject({
      code: 'DESTINATION_INDEX_REQUIRED',
      report: {
        counts: { changed: 1 },
        postCommitReceipts: [expect.objectContaining({ outcome: 'changed' })],
        continuationReceipt: {
          remainingOpaqueIds: [expect.stringMatching(/^[a-f0-9]{16}$/)],
        },
      },
    });
    expect(transactionCount).toBe(1);
    expect(setup.collections.deeplinks.indexCalls).toHaveLength(4);
    expect(
      setup.collections.deeplinks.indexCalls.every(
        (options) => !Object.prototype.hasOwnProperty.call(options, 'session'),
      ),
    ).toBe(true);
    expect([first, second].filter((row) => row.tracked_deeplink).length).toBe(
      1,
    );
  });

  it('returns a redacted continuation receipt after row two fails post-commit', async () => {
    const auditRunId = 'reviewed-audit-run';
    const first = reservationFixture({
      offer_id: 5031,
      destination_url: 'https://merchant.example/first',
    });
    const second = reservationFixture({
      offer_id: 5032,
      destination_url: 'https://merchant.example/second',
    });
    const setup = makeDb({
      reservations: [first, second],
      deeplinks: [cacheFixture(first), cacheFixture(second)],
      activities: [activityFixture(first), activityFixture(second)],
    });
    const audit = await helper.auditPoisonedAffiliateAdoptions({
      db: setup.db,
      environment: 'production',
      now,
    });
    setup.collections.environment_sentinels.rows.push(
      sentinel('production', auditRunId, audit.evidencePlanHash),
    );
    let transactionNumber = 0;
    const baseRunner = transactionalRunner(setup.collections);
    const failSecondRunner = async (
      work: (session: Row) => Promise<unknown>,
    ) => {
      transactionNumber += 1;
      if (transactionNumber === 2) throw new Error('row two unavailable');
      return baseRunner(work);
    };

    const failure = await helper
      .auditPoisonedAffiliateAdoptions({
        db: setup.db,
        environment: 'production',
        mode: 'repair',
        authorization: helper.REPAIR_AUTHORIZATION,
        confirmation: helper.expectedConfirmation(
          'production',
          TARGET_FINGERPRINT,
        ),
        auditRunId,
        approvedEvidencePlanHash: audit.evidencePlanHash,
        approvedTargetFingerprint: TARGET_FINGERPRINT,
        runInTransaction: failSecondRunner,
        now,
      })
      .then(
        () => null,
        (error: Row) => error,
      );

    expect(failure).toMatchObject({
      code: 'REPAIR_PARTIAL',
      report: {
        counts: { changed: 1 },
        postCommitReceipts: [expect.objectContaining({ outcome: 'changed' })],
        continuationReceipt: {
          status: 'partial',
          committed: 1,
          remainingOpaqueIds: [expect.stringMatching(/^[a-f0-9]{16}$/)],
          instruction: 'run_fresh_audit_before_continuing',
        },
      },
    });
    const serialized = JSON.stringify(failure.report);
    for (const row of [first, second]) {
      expect(serialized).not.toContain(String(row.user_id));
      expect(serialized).not.toContain(row.destination_url);
      expect(serialized).not.toContain(String(row._id));
    }
    expect(serialized).not.toContain('https://invol.co/recovered');
  });
});
