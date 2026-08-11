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

  constructor(private readonly rows: Row[]) {}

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

  async toArray() {
    return this.rows.slice(0, this.max);
  }
}

class FakeCollection {
  readonly updateCalls: Array<{ filter: Row; update: Row; options?: Row }> = [];
  readonly insertCalls: Array<{ row: Row; options?: Row }> = [];
  failInsert = false;

  constructor(
    readonly rows: Row[],
    private readonly indexRows: Row[] = [],
  ) {}

  async indexes() {
    return this.indexRows;
  }

  find(filter: Row) {
    return new FakeCursor(this.rows.filter((row) => matches(row, filter)));
  }

  async findOne(filter: Row) {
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
) {
  return {
    _id: helper.SENTINEL_ID,
    environment,
    purpose: helper.SENTINEL_PURPOSE,
    write_enabled: true,
    approved_audit_run_id: auditRunId,
    approved_evidence_plan_hash: evidencePlanHash,
  };
}

function makeDb({
  reservations = [],
  deeplinks = [],
  activities = [],
  sentinels = [],
  destinationIndexes = [destinationIndex()],
}: {
  reservations?: Row[];
  deeplinks?: Row[];
  activities?: Row[];
  sentinels?: Row[];
  destinationIndexes?: Row[];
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
      collection: (name: keyof typeof collections) => collections[name],
    },
  };
}

function transactionalRunner(
  collections: ReturnType<typeof makeDb>['collections'],
) {
  return async (work: (session: Row) => Promise<void>) => {
    const snapshots = Object.values(collections).map((collection) =>
      collection.rows.map((row) => ({ ...row })),
    );
    try {
      await work({ transaction: 'test-session' });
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
        confirmation: helper.expectedConfirmation('production'),
        auditRunId: undefined,
      },
      'APPROVED_AUDIT_REQUIRED',
    ],
    [
      'approved evidence plan',
      {
        authorization: helper.REPAIR_AUTHORIZATION,
        confirmation: helper.expectedConfirmation('production'),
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
      confirmation: helper.expectedConfirmation('production'),
      auditRunId,
      approvedEvidencePlanHash: audit.evidencePlanHash,
      runInTransaction: transactionalRunner(setup.collections),
      now,
    });

    expect(report.counts.changed).toBe(1);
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
        },
      }),
      options: { session: { transaction: 'test-session' } },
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
        confirmation: helper.expectedConfirmation('production'),
        auditRunId,
        approvedEvidencePlanHash: audit.evidencePlanHash,
        runInTransaction: transactionalRunner(setup.collections),
        now,
      }),
    ).rejects.toMatchObject({ code: 'APPROVED_EVIDENCE_PLAN_REQUIRED' });
    expect(
      setup.collections.affiliate_mint_reservations.updateCalls,
    ).toHaveLength(0);
  });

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
        confirmation: helper.expectedConfirmation('production'),
        auditRunId,
        approvedEvidencePlanHash: audit.evidencePlanHash,
        runInTransaction: transactionalRunner(setup.collections),
        now,
      }),
    ).rejects.toThrow('audit insert failed');

    expect(poisoned.tracked_deeplink).toBeUndefined();
    expect(poisoned.provider_succeeded_at).toBeUndefined();
  });
});
