import { randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { Types } from 'mongoose';

import { cutoverPrecheckCli } from '../../../scripts/cutover-precheck';
import { hmacId } from '../hmac-id';
import type { ReadOnlyCollection, ReadOnlySource } from '../read-only-source';
import {
  CUTOVER_LEASES,
  CUTOVER_OUTBOXES,
  CUTOVER_PRECHECK_ID_CAP,
  CutoverPrecheckError,
  type CutoverPrecheckResult,
  type HoldCanary,
  IN_FLIGHT_WITHDRAWALS,
  SIDE_EFFECT_JOBS_WITHOUT_OUTBOX,
  UNCHECKED_LEASES,
  runCutoverPrecheck,
  summarizeCutoverPrecheck,
} from './precheck';

const KEY = Buffer.alloc(32, 7);
const NOW = new Date('2026-10-04T09:00:00.000Z');
const MINUTE = 60_000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);
const PAUSED = at(-20 * MINUTE);

const SRC = resolve(__dirname, '../..');
const REPO_ROOT = resolve(__dirname, '../../../../..');

type Doc = Record<string, unknown>;
type Fixtures = Record<string, Doc[]>;

/** The report contract: every check, in order. */
const EXPECTED_CHECKS = [
  'store_present',
  'withdrawals_broadcast:chain_record',
  'withdrawals_broadcast:solana',
  'reservations_provider_started',
  'outbox_drained:analytics_outbox',
  'outbox_drained:campaign_outbox',
  'outbox_drained:push_outbox',
  'outbox_drained:quest_outbox',
  'lease_free:admin_invite_states.leaseExpiresAt',
  'lease_free:analytics_outbox.lease_expires_at',
  'lease_free:campaign_outbox.lease_expires_at',
  'lease_free:expo_push_receipts.lease_expires_at',
  'lease_free:involve_tracking_liveness_runs.running',
  'lease_free:notification_campaigns.schedule_lease_expires_at',
  'lease_free:policy_integrity_states.migration_lease_expires_at',
  'lease_free:policy_lifecycle_commands.lease_expires_at',
  'lease_free:policy_media_asset_registry.delete_lease_expires_at',
  'lease_free:policy_media_cleanup.lease_expires_at',
  'lease_free:policy_media_write_commands.lease_expires_at',
  'lease_free:posthog_person_deletions.lease_expires_at',
  'lease_free:push_outbox.lease_expires_at',
  'lease_free:quest_media_cleanup.lease_expires_at',
  'lease_free:quest_media_write_commands.lease_expires_at',
  'lease_free:quest_outbox.lease_expires_at',
  'lease_free:quest_provisional_score_jobs.lease_expires_at',
  'lease_free:quest_provisional_score_leases.expires_at',
  'lease_free:spend_import_jobs.running',
  'lease_free:withdraws.chain_record_lease_until',
  'lease_free:withdraws.solana_lease_until',
  'ssv_issuance_paused',
  'hold_canary',
];
/** The checks that count offending rows: all but the store and the canary. */
const ROW_CHECKS = EXPECTED_CHECKS.filter(
  (check) => check !== 'store_present' && check !== 'hold_canary',
);

// ---------------------------------------------------------------------------
// A small in-memory stand-in for the read-only facade, covering only the
// operators the precheck uses. Anything else throws, so a check cannot quietly
// depend on an operator this fake does not model; the real-Mongo spec covers
// the server.
// ---------------------------------------------------------------------------

function isOid(value: unknown): value is Types.ObjectId {
  return (
    value !== null &&
    typeof value === 'object' &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId'
  );
}

function same(a: unknown, b: unknown): boolean {
  if (isOid(a) || isOid(b)) {
    return isOid(a) && isOid(b) && a.toHexString() === b.toHexString();
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  return a === b;
}

function isOperatorObject(value: unknown): value is Doc {
  return (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Date) &&
    !isOid(value) &&
    !Array.isArray(value)
  );
}

function matchesCondition(actual: unknown, condition: unknown): boolean {
  if (!isOperatorObject(condition)) return same(actual, condition);
  return Object.entries(condition).every(([op, operand]) => {
    switch (op) {
      case '$in':
        return (operand as unknown[]).some((item) => same(actual, item));
      case '$nin':
        return !(operand as unknown[]).some((item) => same(actual, item));
      case '$gt':
      case '$gte': {
        // Mongo compares only within a BSON type; these filters are on dates.
        if (!(actual instanceof Date) || !(operand instanceof Date)) {
          return false;
        }
        return op === '$gt'
          ? actual.getTime() > operand.getTime()
          : actual.getTime() >= operand.getTime();
      }
      default:
        throw new Error(`fake: unsupported operator ${op}`);
    }
  });
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([field, condition]) => {
    if (field.startsWith('$')) {
      throw new Error(`fake: unsupported top-level operator ${field}`);
    }
    return matchesCondition(doc[field], condition);
  });
}

function orderKey(value: unknown): string {
  return isOid(value) ? value.toHexString() : String(value);
}

type Call = {
  collection: string;
  method: 'find' | 'countDocuments' | 'aggregate';
  filter?: Doc;
  options?: Doc;
};

function fakeSource(fixtures: Fixtures) {
  const calls: Call[] = [];
  const source: ReadOnlySource = {
    collection: (name: string): ReadOnlyCollection => {
      const rows = () => fixtures[name] ?? [];
      const find = async (filter: Doc, options: Doc) => {
        calls.push({ collection: name, method: 'find', filter, options });
        if (options.raw) throw new Error('fake: raw reads are not modelled');
        const projection = options.projection as Record<string, 0 | 1>;
        let docs = rows().filter((doc) => matches(doc, filter));
        const sort = options.sort as Record<string, 1 | -1> | undefined;
        if (sort) {
          const [[field, direction]] = Object.entries(sort);
          docs = [...docs].sort(
            (a, b) =>
              orderKey(a[field]).localeCompare(orderKey(b[field])) * direction,
          );
        }
        if (typeof options.limit === 'number') {
          docs = docs.slice(0, options.limit);
        }
        return docs.map((doc) =>
          Object.fromEntries(
            Object.entries(doc).filter(
              ([field]) => field === '_id' || projection[field] === 1,
            ),
          ),
        );
      };
      return {
        find: find as unknown as ReadOnlyCollection['find'],
        countDocuments: async (filter: Doc) => {
          calls.push({ collection: name, method: 'countDocuments', filter });
          return rows().filter((doc) => matches(doc, filter)).length;
        },
        aggregate: async () => {
          calls.push({ collection: name, method: 'aggregate' });
          throw new Error('fake: the precheck does not aggregate');
        },
      };
    },
  };
  return { source, calls };
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const leaseCollection = (key: string) => key.slice(0, key.indexOf('.'));

/** Rows that look close to a violation but must not count. */
function quiet(): Fixtures {
  const fixtures: Fixtures = {
    withdraws: [
      { _id: new Types.ObjectId(), chain_record_state: 'recorded' },
      // Reserved: no submission owner yet, so nothing has been sent.
      { _id: new Types.ObjectId(), chain_record_state: 'reserved' },
      { _id: new Types.ObjectId(), chain_record_state: 'failed' },
      { _id: new Types.ObjectId(), solana_claim_state: 'finalized' },
      {
        _id: new Types.ObjectId(),
        solana_claim_state: 'reserved',
        solana_lease_until: NOW,
      },
      { _id: new Types.ObjectId(), solana_claim_state: 'needs_review' },
      { _id: new Types.ObjectId(), solana_claim_state: 'released' },
      { _id: new Types.ObjectId(), status: 'pending' },
    ],
    // A live mint lease is normal traffic and is deliberately not checked.
    affiliate_mint_reservations: [
      {
        _id: 'reservation-live',
        status: 'reserved',
        lease_expires_at: at(MINUTE),
      },
      {
        _id: 'reservation-done',
        status: 'committed',
        lease_expires_at: at(MINUTE),
      },
      { _id: 'reservation-rejected', status: 'provider_rejected' },
    ],
    rewarded_ad_permits: [
      {
        _id: new Types.ObjectId(),
        status: 'issued',
        createdAt: new Date(PAUSED.getTime() - 1),
      },
    ],
    spend_import_jobs: [
      { _id: new Types.ObjectId(), status: 'queued' },
      { _id: new Types.ObjectId(), status: 'succeeded' },
    ],
    involve_tracking_liveness_runs: [
      { _id: new Types.ObjectId(), status: 'queued' },
      { _id: new Types.ObjectId(), status: 'failed' },
    ],
  };
  for (const outbox of Object.keys(CUTOVER_OUTBOXES)) {
    fixtures[outbox] = [
      { _id: new Types.ObjectId(), status: 'completed' },
      { _id: new Types.ObjectId(), status: 'quarantined' },
    ];
  }
  for (const [key, lease] of Object.entries(CUTOVER_LEASES)) {
    if (lease.held !== 'expiry') continue;
    const rows = (fixtures[leaseCollection(key)] ??= []);
    // Expired, expiring exactly now, and never leased: all free. Settled, so
    // an outbox stays drained.
    rows.push(
      { _id: new Types.ObjectId(), status: 'completed', [lease.field]: at(-1) },
      { _id: new Types.ObjectId(), status: 'completed', [lease.field]: NOW },
      { _id: new Types.ObjectId(), status: 'completed' },
    );
  }
  return fixtures;
}

/** `quiet()` plus one offending row per row check, and its HMAC id. */
function violations(): { fixtures: Fixtures; expected: Map<string, string> } {
  const fixtures = quiet();
  const expected = new Map<string, string>();
  const plant = (check: string, collection: string, doc: Doc) => {
    const id = (doc._id as Types.ObjectId | string) ?? new Types.ObjectId();
    (fixtures[collection] ??= []).push({ ...doc, _id: id });
    expected.set(check, hmacId(KEY, id));
    return id;
  };
  plant('withdrawals_broadcast:chain_record', 'withdraws', {
    chain_record_state: 'broadcast',
  });
  plant('withdrawals_broadcast:solana', 'withdraws', {
    solana_claim_state: 'submitted',
  });
  plant('reservations_provider_started', 'affiliate_mint_reservations', {
    _id: 'reservation-stuck',
    status: 'provider_started',
    lease_expires_at: at(-60 * MINUTE),
  });
  for (const outbox of Object.keys(CUTOVER_OUTBOXES)) {
    // One leased row is both undrained and a held lease.
    const id = plant(`outbox_drained:${outbox}`, outbox, {
      status: 'leased',
      lease_expires_at: at(MINUTE),
    });
    expected.set(`lease_free:${outbox}.lease_expires_at`, hmacId(KEY, id));
  }
  for (const [key, lease] of Object.entries(CUTOVER_LEASES)) {
    if (expected.has(`lease_free:${key}`)) continue;
    plant(
      `lease_free:${key}`,
      leaseCollection(key),
      lease.held === 'running'
        ? { [lease.field]: 'running' }
        : { [lease.field]: at(MINUTE) },
    );
  }
  plant('ssv_issuance_paused', 'rewarded_ad_permits', {
    status: 'issued',
    createdAt: PAUSED,
  });
  return { fixtures, expected };
}

function run(
  fixtures: Fixtures,
  overrides: Partial<Parameters<typeof runCutoverPrecheck>[0]> = {},
) {
  const fake = fakeSource(fixtures);
  return {
    fake,
    results: runCutoverPrecheck({
      source: fake.source,
      hmacKey: KEY,
      now: NOW,
      ssvPausedSince: PAUSED,
      ...overrides,
    }),
  };
}

const byCheck = (results: readonly CutoverPrecheckResult[]) =>
  new Map(results.map((result) => [result.check as string, result]));

// ---------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------

function schemaFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return schemaFiles(path);
    return entry.name.endsWith('.schema.ts') ? [path] : [];
  });
}

/** A field name that reads as a lease (`lease_…`, `…_lease_…`, `leaseX`). */
const LEASE_NAME = /(?:^|_)lease(?:_|[A-Z])/;

/**
 * A field naming who holds a lease (`…lease_id`, `…lease_token`,
 * `…lease_owner`, `leaseOwner`, `owner_token`), whatever its expiry is called.
 */
const LEASE_HOLDER = /(?:lease_?(?:id|token|owner)|^owner_token)$/i;

const fieldOf = (key: string) => key.slice(key.indexOf('#') + 1);
const fileOf = (key: string) => key.slice(0, key.indexOf('#'));

describe('cutover precheck inventory (#3011)', () => {
  it('classifies every side-effect job in the freeze manifest exactly once', () => {
    const manifest = JSON.parse(
      readFileSync(
        join(REPO_ROOT, 'docs/migration/freeze-manifest.json'),
        'utf8',
      ),
    ) as { side_effect_jobs: { key: string }[] };
    const listed = manifest.side_effect_jobs.map((job) => job.key).sort();
    const classified = [
      ...Object.values(CUTOVER_OUTBOXES).flatMap((outbox) => outbox.drainedBy),
      ...Object.keys(SIDE_EFFECT_JOBS_WITHOUT_OUTBOX),
    ];

    expect(listed.length).toBeGreaterThan(0);
    expect(new Set(classified).size).toBe(classified.length);
    expect([...classified].sort()).toEqual(listed);
  });

  it('names each outbox as its schema does and settles only on statuses its schema allows', () => {
    expect(Object.keys(CUTOVER_OUTBOXES).length).toBeGreaterThan(0);
    for (const [name, outbox] of Object.entries(CUTOVER_OUTBOXES)) {
      const text = readFileSync(join(SRC, outbox.schema), 'utf8');
      expect(text).toContain(`collection: '${name}'`);
      for (const status of outbox.settled) {
        expect(text).toContain(`'${status}'`);
      }
      // A row a consumer still picks up is never settled.
      for (const open of ['pending', 'retryable', 'leased']) {
        expect(outbox.settled).not.toContain(open);
      }
    }
  });

  it('checks every lease field a schema declares, or names why it does not', () => {
    const declared = new Set<string>();
    for (const path of schemaFiles(SRC)) {
      const file = relative(SRC, path).split(sep).join('/');
      const text = readFileSync(path, 'utf8');
      for (const [, field] of text.matchAll(
        /^\s*([A-Za-z_]+)\??:\s*Date\b/gm,
      )) {
        if (LEASE_NAME.test(field)) declared.add(`${file}#${field}`);
      }
    }
    const checked = Object.values(CUTOVER_LEASES)
      .filter((lease) => LEASE_NAME.test(lease.field))
      .map((lease) => `${lease.schema}#${lease.field}`);
    const unchecked = Object.keys(UNCHECKED_LEASES).filter((key) =>
      LEASE_NAME.test(fieldOf(key)),
    );

    expect(declared.size).toBeGreaterThan(0);
    expect(new Set([...checked, ...unchecked]).size).toBe(
      checked.length + unchecked.length,
    );
    expect([...checked, ...unchecked].sort()).toEqual([...declared].sort());
  });

  it('classifies every schema with a lease holder or a running claim, whatever its expiry is called', () => {
    const classified = new Set([
      ...Object.values(CUTOVER_LEASES).map(
        (lease) => `${lease.schema}#${lease.field}`,
      ),
      ...Object.keys(UNCHECKED_LEASES),
    ]);
    const classifiedFiles = new Set([...classified].map(fileOf));
    const holders: string[] = [];
    const unclassified: string[] = [];
    for (const path of schemaFiles(SRC)) {
      const file = relative(SRC, path).split(sep).join('/');
      const text = readFileSync(path, 'utf8');
      // A holder field means the schema leases its rows: some lease in it
      // must be checked, or listed with the reason it is not.
      for (const [, field] of text.matchAll(/^\s*([A-Za-z_]+)\??:/gm)) {
        if (!LEASE_HOLDER.test(field)) continue;
        holders.push(`${file}#${field}`);
        if (!classifiedFiles.has(file)) unclassified.push(`${file}#${field}`);
      }
      // A `running` status is a claim held until the run ends.
      if (text.includes(`'running'`) && !classified.has(`${file}#status`)) {
        unclassified.push(`${file}#status`);
      }
    }

    expect(holders).toEqual(
      expect.arrayContaining([
        'customer-billing/schemas/revenuecat-webhook-inbox.schema.ts#processing_lease_id',
        'withdraw/schemas/withdraw.schema.ts#chain_record_lease_owner',
        'admin/schemas/admin-invite-state.schema.ts#leaseOwner',
      ]),
    );
    expect(unclassified).toEqual([]);
  });

  it('lists in UNCHECKED_LEASES only fields their schema declares, each with a reason', () => {
    expect(Object.keys(UNCHECKED_LEASES).length).toBeGreaterThan(0);
    for (const [key, reason] of Object.entries(UNCHECKED_LEASES)) {
      const text = readFileSync(join(SRC, fileOf(key)), 'utf8');
      expect(text).toMatch(new RegExp(`^\\s*${fieldOf(key)}\\??:`, 'm'));
      if (fieldOf(key) === 'status') expect(text).toContain(`'running'`);
      expect(reason.length).toBeGreaterThan(40);
    }
  });

  it('reads each lease from the field and collection its schema declares', () => {
    expect(Object.keys(CUTOVER_LEASES).length).toBeGreaterThan(0);
    for (const [key, lease] of Object.entries(CUTOVER_LEASES)) {
      const text = readFileSync(join(SRC, lease.schema), 'utf8');
      expect(text).toMatch(new RegExp(`^\\s*${lease.field}\\??:`, 'm'));
      if (lease.held === 'running') expect(text).toContain(`'running'`);
      // Withdraw declares no collection name; Mongoose derives `withdraws`
      // from the model, as the post-flip monitors read it.
      if (leaseCollection(key) !== 'withdraws') {
        expect(text).toContain(`'${leaseCollection(key)}'`);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------

describe('runCutoverPrecheck (#3011)', () => {
  it('passes every row check on a quiet store and skips the hold canary until X5 exists', async () => {
    const { results } = run(quiet());
    const report = await results;

    expect(report.map((result) => result.check)).toEqual(EXPECTED_CHECKS);
    for (const result of report.filter((r) => r.check !== 'hold_canary')) {
      expect(result).toEqual({
        check: result.check,
        status: 'PASS',
        count: 0,
        ids: [],
      });
    }
    expect(byCheck(report).get('hold_canary')).toEqual({
      check: 'hold_canary',
      status: 'SKIPPED',
      count: 0,
      ids: [],
      reason: 'HOLD_NOT_BUILT',
    });
    expect(summarizeCutoverPrecheck(report)).toEqual({
      pass: ROW_CHECKS.length + 1,
      fail: 0,
      skipped: 1,
      ok: true,
    });
  });

  it('fails each row check on its own planted row, with the count and its HMAC id', async () => {
    const { fixtures, expected } = violations();
    const report = await run(fixtures).results;

    expect([...expected.keys()].sort()).toEqual([...ROW_CHECKS].sort());
    for (const check of ROW_CHECKS) {
      expect(byCheck(report).get(check)).toEqual({
        check,
        status: 'FAIL',
        count: 1,
        ids: [expected.get(check)],
      });
    }
    expect(byCheck(report).get('store_present')?.status).toBe('PASS');
    expect(summarizeCutoverPrecheck(report)).toEqual({
      pass: 1,
      fail: ROW_CHECKS.length,
      skipped: 1,
      ok: false,
    });
  });

  it('fails store_present on an empty or wrong database, where every row check passes vacuously', async () => {
    const report = await run({}).results;

    expect(report[0]).toEqual({
      check: 'store_present',
      status: 'FAIL',
      count: 0,
      ids: [],
      reason: 'STORE_EMPTY',
    });
    for (const check of ROW_CHECKS) {
      expect(byCheck(report).get(check)?.status).toBe('PASS');
    }
    expect(summarizeCutoverPrecheck(report)).toMatchObject({
      fail: 1,
      ok: false,
    });

    // Any withdrawal row at all is enough: the check reads one _id.
    const present = await run({
      withdraws: [{ _id: new Types.ObjectId(), status: 'completed' }],
    }).results;
    expect(byCheck(present).get('store_present')).toEqual({
      check: 'store_present',
      status: 'PASS',
      count: 0,
      ids: [],
    });
  });

  it('opens, for every check, the collection its name or inventory entry gives', async () => {
    const { fake, results } = run(violations().fixtures);
    await results;
    const counted = new Set(
      fake.calls
        .filter((call) => call.method === 'countDocuments')
        .map(
          (call) =>
            `${call.collection} ${Object.keys(call.filter ?? {}).join(',')}`,
        ),
    );

    for (const [key, lease] of Object.entries(CUTOVER_LEASES)) {
      expect(counted).toContain(`${leaseCollection(key)} ${lease.field}`);
    }
    for (const outbox of Object.keys(CUTOVER_OUTBOXES)) {
      expect(counted).toContain(`${outbox} status`);
    }
    expect(counted).toContain('withdraws chain_record_state');
    expect(counted).toContain('withdraws solana_claim_state');
    expect(counted).toContain('affiliate_mint_reservations status');
    expect(counted).toContain('rewarded_ad_permits createdAt');
    expect(counted.size).toBe(ROW_CHECKS.length);
  });

  it('counts every outbox row that is not settled, including a missing or unknown status', async () => {
    const fixtures = quiet();
    const planted = [
      { status: 'pending' },
      { status: 'retryable', available_at: at(30 * MINUTE) },
      { status: 'leased', lease_expires_at: at(-MINUTE) },
      {},
      { status: 'paused' },
    ].map((doc) => ({ _id: new Types.ObjectId(), ...doc }));
    fixtures.push_outbox.push(...planted);
    const result = byCheck(await run(fixtures).results).get(
      'outbox_drained:push_outbox',
    );

    expect(result).toEqual({
      check: 'outbox_drained:push_outbox',
      status: 'FAIL',
      count: 5,
      ids: planted
        .map((doc) => doc._id)
        .sort((a, b) => a.toHexString().localeCompare(b.toHexString()))
        .map((id) => hmacId(KEY, id)),
    });
  });

  it('holds a lease only while its expiry is ahead of now, and a claim only while it runs', async () => {
    const fixtures = quiet();
    fixtures.withdraws.push(
      { _id: new Types.ObjectId(), chain_record_lease_until: at(1) },
      { _id: new Types.ObjectId(), chain_record_lease_until: '2099-01-01' },
    );
    fixtures.spend_import_jobs.push({
      _id: new Types.ObjectId(),
      status: 'running',
    });
    const report = byCheck(await run(fixtures).results);

    // A string is not a date to Mongo, so it never compares as later.
    expect(
      report.get('lease_free:withdraws.chain_record_lease_until'),
    ).toMatchObject({ status: 'FAIL', count: 1 });
    expect(report.get('lease_free:withdraws.solana_lease_until')).toMatchObject(
      {
        status: 'PASS',
      },
    );
    expect(report.get('lease_free:spend_import_jobs.running')).toMatchObject({
      status: 'FAIL',
      count: 1,
    });
    expect(
      report.get('lease_free:involve_tracking_liveness_runs.running'),
    ).toMatchObject({ status: 'PASS' });
  });

  it('counts both rails of in-flight withdrawals and nothing settled', async () => {
    expect(IN_FLIGHT_WITHDRAWALS).toEqual({
      chain_record: {
        chain_record_state: { $in: ['processing', 'broadcast'] },
      },
      solana: { solana_claim_state: { $in: ['sending', 'submitted'] } },
    });
    const fixtures = quiet();
    fixtures.withdraws.push(
      { _id: new Types.ObjectId(), solana_claim_state: 'sending' },
      { _id: new Types.ObjectId(), solana_claim_state: 'submitted' },
      { _id: new Types.ObjectId(), chain_record_state: 'broadcast' },
    );
    const report = byCheck(await run(fixtures).results);

    expect(report.get('withdrawals_broadcast:solana')).toMatchObject({
      status: 'FAIL',
      count: 2,
    });
    expect(report.get('withdrawals_broadcast:chain_record')).toMatchObject({
      status: 'FAIL',
      count: 1,
    });
  });

  it('counts a chain-record withdrawal in processing whatever its lease, because a stale one is never taken over', async () => {
    const fixtures = quiet();
    const processing = [
      // The process may have died after sending and before marking the row
      // broadcast; the service flags it and never sends a second transaction.
      {
        status: 'pending',
        chain_record_state: 'processing',
        chain_record_lease_until: at(-MINUTE),
        flag_reason: 'chain_record_broadcast_unknown',
      },
      {
        chain_record_state: 'processing',
        chain_record_lease_until: at(MINUTE),
      },
      { chain_record_state: 'processing' },
    ].map((doc) => ({ _id: new Types.ObjectId(), ...doc }));
    fixtures.withdraws.push(...processing);
    const report = byCheck(await run(fixtures).results);

    expect(report.get('withdrawals_broadcast:chain_record')).toEqual({
      check: 'withdrawals_broadcast:chain_record',
      status: 'FAIL',
      count: 3,
      ids: processing.map((doc) => hmacId(KEY, doc._id)),
    });
    // Only the live lease is also a held lease.
    expect(
      report.get('lease_free:withdraws.chain_record_lease_until'),
    ).toMatchObject({ status: 'FAIL', count: 1 });
  });

  it('treats a permit created at the pause instant as issued after it', async () => {
    const fixtures = quiet();
    fixtures.rewarded_ad_permits.push(
      { _id: new Types.ObjectId(), createdAt: PAUSED },
      { _id: new Types.ObjectId(), createdAt: at(-MINUTE) },
    );
    const result = byCheck(await run(fixtures).results).get(
      'ssv_issuance_paused',
    );

    expect(result).toMatchObject({ status: 'FAIL', count: 2 });
  });

  it('lists at most idCap ids, the first by _id, and keeps the full count', async () => {
    const fixtures = quiet();
    const stuck = Array.from({ length: 25 }, (_, n) => ({
      _id: `stuck-${String(n).padStart(2, '0')}`,
      status: 'provider_started',
    }));
    fixtures.affiliate_mint_reservations.push(...[...stuck].reverse());

    const capped = byCheck(await run(fixtures).results).get(
      'reservations_provider_started',
    );
    expect(capped).toEqual({
      check: 'reservations_provider_started',
      status: 'FAIL',
      count: 25,
      ids: stuck
        .slice(0, CUTOVER_PRECHECK_ID_CAP)
        .map((row) => hmacId(KEY, row._id)),
    });

    const three = byCheck(await run(fixtures, { idCap: 3 }).results).get(
      'reservations_provider_started',
    );
    expect(three?.count).toBe(25);
    expect(three?.ids).toEqual(
      stuck.slice(0, 3).map((row) => hmacId(KEY, row._id)),
    );
  });

  it('never reports a count below the ids it lists, when rows arrive between the count and the find', async () => {
    const fixtures = quiet();
    const arrived = ['stuck-a', 'stuck-b', 'stuck-c'];
    const { source } = fakeSource(fixtures);
    // The count saw one row; three were there by the time of the find.
    const racing: ReadOnlySource = {
      collection: (name) => {
        const inner = source.collection(name);
        if (name !== 'affiliate_mint_reservations') return inner;
        return {
          ...inner,
          countDocuments: async (filter) => {
            const count = await inner.countDocuments(filter);
            fixtures.affiliate_mint_reservations.push(
              ...arrived
                .slice(1)
                .map((_id) => ({ _id, status: 'provider_started' })),
            );
            return count;
          },
        };
      },
    };
    fixtures.affiliate_mint_reservations.push({
      _id: arrived[0],
      status: 'provider_started',
    });
    const report = await runCutoverPrecheck({
      source: racing,
      hmacKey: KEY,
      now: NOW,
      ssvPausedSince: PAUSED,
    });

    expect(byCheck(report).get('reservations_provider_started')).toEqual({
      check: 'reservations_provider_started',
      status: 'FAIL',
      count: 3,
      ids: arrived.map((id) => hmacId(KEY, id)),
    });
  });

  it('reads _id only, never aggregates, and reports nothing but names, counts and HMAC ids', async () => {
    const { fixtures } = violations();
    const { fake, results } = run(fixtures);
    const report = await results;

    const [presence, ...finds] = fake.calls.filter(
      (call) => call.method === 'find',
    );
    // store_present reads one _id from withdraws, before any row check.
    expect(presence).toEqual({
      collection: 'withdraws',
      method: 'find',
      filter: {},
      options: { projection: { _id: 1 }, limit: 1 },
    });
    expect(fake.calls[0]).toBe(presence);
    expect(finds.length).toBe(ROW_CHECKS.length);
    for (const call of finds) {
      expect(call.options).toEqual({
        projection: { _id: 1 },
        sort: { _id: 1 },
        limit: CUTOVER_PRECHECK_ID_CAP,
      });
    }
    expect(fake.calls.some((call) => call.method === 'aggregate')).toBe(false);

    const allowed = new Set(['check', 'status', 'count', 'ids', 'reason']);
    for (const result of report) {
      expect(Object.keys(result).every((key) => allowed.has(key))).toBe(true);
      expect(result.ids.every((id) => /^[0-9a-f]{64}$/.test(id))).toBe(true);
    }
    const text = JSON.stringify(report);
    for (const rows of Object.values(fixtures)) {
      for (const row of rows) {
        const raw = isOid(row._id) ? row._id.toHexString() : String(row._id);
        expect(text).not.toContain(raw);
      }
    }
  });

  it('reports the hold canary from the port, and never its error message', async () => {
    const canary = (probe: HoldCanary['probe']): HoldCanary => ({ probe });
    const hold = async (holdCanary: HoldCanary) =>
      byCheck(await run(quiet(), { holdCanary }).results).get('hold_canary');

    expect(await hold(canary(async () => ({ status: 200 })))).toEqual({
      check: 'hold_canary',
      status: 'PASS',
      count: 0,
      ids: [],
    });
    for (const status of [503, 204, 201]) {
      // Any other answer fails, a different 2xx included.
      expect(await hold(canary(async () => ({ status })))).toEqual({
        check: 'hold_canary',
        status: 'FAIL',
        count: 0,
        ids: [],
        reason: 'HOLD_CANARY_NOT_200',
      });
    }
    const failed = await hold(
      canary(async () => {
        throw new Error('https://hold.example/capture?token=hold-secret');
      }),
    );
    expect(failed).toEqual({
      check: 'hold_canary',
      status: 'FAIL',
      count: 0,
      ids: [],
      reason: 'HOLD_CANARY_FAILED',
    });
    expect(JSON.stringify(failed)).not.toContain('hold-secret');
  });

  it.each([
    ['no source', { source: undefined }, 'INVALID_PRECHECK_INPUT'],
    ['a short HMAC key', { hmacKey: Buffer.alloc(8, 1) }, 'HMAC_KEY_TOO_SHORT'],
    ['no HMAC key', { hmacKey: undefined }, 'HMAC_KEY_MISSING'],
    ['an invalid now', { now: new Date(Number.NaN) }, 'INVALID_PRECHECK_INPUT'],
    ['a pause after now', { ssvPausedSince: at(1) }, 'INVALID_PRECHECK_INPUT'],
    ['no pause time', { ssvPausedSince: undefined }, 'INVALID_PRECHECK_INPUT'],
    ['a zero idCap', { idCap: 0 }, 'INVALID_PRECHECK_INPUT'],
    ['a fractional idCap', { idCap: 1.5 }, 'INVALID_PRECHECK_INPUT'],
  ])('refuses %s before any read', async (_label, overrides, code) => {
    const fake = fakeSource(violations().fixtures);
    await expect(
      runCutoverPrecheck({
        source: fake.source,
        hmacKey: KEY,
        now: NOW,
        ssvPausedSince: PAUSED,
        ...(overrides as object),
      }),
    ).rejects.toMatchObject({ code });
    expect(fake.calls).toEqual([]);
  });

  it('names its own input errors with CutoverPrecheckError', async () => {
    await expect(run(quiet(), { idCap: -1 }).results).rejects.toBeInstanceOf(
      CutoverPrecheckError,
    );
  });
});

// ---------------------------------------------------------------------------
// The CLI
// ---------------------------------------------------------------------------

describe('cutover-precheck CLI (#3011)', () => {
  // The path is fixed here but the directory is made in beforeAll: a describe
  // body also runs when every test in it is filtered out, and then no afterAll
  // runs to remove it.
  const dir = join('/tmp', `cutover-precheck-spec-${randomUUID()}`);
  const keyFile = join(dir, 'key');
  const openKeyFile = join(dir, 'key-0644');
  const shortKeyFile = join(dir, 'key-short');
  const linkedKeyFile = join(dir, 'key-link');
  const CLI_KEY_HEX = 'cd'.repeat(32);
  const CLI_KEY = Buffer.from(CLI_KEY_HEX, 'hex');
  const URI = 'mongodb://reader:s3cret-pass@127.0.0.1:1/gogocash';
  const ENV = {
    CUTOVER_PRECHECK_MONGO_URI: URI,
    CUTOVER_PRECHECK_HMAC_KEY_FILE: keyFile,
  };
  const PAUSE = [`--ssv-paused-since=${PAUSED.toISOString()}`];

  beforeAll(() => {
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(keyFile, `${CLI_KEY_HEX}\n`, { mode: 0o600 });
    writeFileSync(openKeyFile, `${CLI_KEY_HEX}\n`, { mode: 0o644 });
    writeFileSync(shortKeyFile, 'cd'.repeat(16), { mode: 0o600 });
    // A link to the valid 0600 key: refused because it is a link.
    symlinkSync(keyFile, linkedKeyFile);
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function cli(
    argv: string[],
    env: NodeJS.ProcessEnv,
    openSource?: Parameters<typeof cutoverPrecheckCli>[0]['openSource'],
  ) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await cutoverPrecheckCli({
      argv,
      env,
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      openSource,
      now: () => NOW,
    });
    return { code, out, err, text: [...out, ...err].join('\n') };
  }

  function fakeOpen(fixtures: Fixtures, source?: ReadOnlySource) {
    const opened = { count: 0, closed: 0, uri: '', maxTimeMS: 0 };
    const open = async (uri: string, maxTimeMS: number) => {
      opened.count += 1;
      opened.uri = uri;
      opened.maxTimeMS = maxTimeMS;
      return {
        source: source ?? fakeSource(fixtures).source,
        close: async () => {
          opened.closed += 1;
        },
      };
    };
    return { open, opened };
  }

  const lines = (out: string[], type: string) =>
    out
      .map((line) => JSON.parse(line) as { type: string } & Doc)
      .filter((line) => line.type === type);

  it('prints usage for --help and exits 0', async () => {
    const { code, out } = await cli(['--help'], {});
    const text = out.join('\n');
    expect(code).toBe(0);
    expect(text).toContain('CUTOVER_PRECHECK_HMAC_KEY_FILE');
    expect(text).toContain('--ssv-paused-since');
    // The api runtime image has no npm: the in-container form runs node.
    expect(text).toContain(
      'cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/cutover-precheck.ts --ssv-paused-since=<instant>',
    );
    expect(text).toContain('converged');
  });

  it.each([
    ['a write-looking flag', [...PAUSE, '--apply'], ENV],
    ['an unknown flag', [...PAUSE, '--everything'], ENV],
    ['no pause time', [], ENV],
    [
      'a pause time without a zone',
      ['--ssv-paused-since=2026-10-04T08:40:00'],
      ENV,
    ],
    ['a pause date only', ['--ssv-paused-since=2026-10-04'], ENV],
    [
      'a pause time that is not a date',
      ['--ssv-paused-since=2026-13-45T99:00:00Z'],
      ENV,
    ],
    [
      'a pause time in the future',
      ['--ssv-paused-since=2026-10-04T09:00:01Z'],
      ENV,
    ],
    ['the pause time twice', [...PAUSE, ...PAUSE], ENV],
    ['a zero id cap', [...PAUSE, '--id-cap=0'], ENV],
    ['an id cap over 1000', [...PAUSE, '--id-cap=1001'], ENV],
    ['a non-numeric time limit', [...PAUSE, '--max-time-ms=soon'], ENV],
    ['no URI', PAUSE, { ...ENV, CUTOVER_PRECHECK_MONGO_URI: undefined }],
    [
      'a URI it cannot describe safely',
      PAUSE,
      {
        ...ENV,
        CUTOVER_PRECHECK_MONGO_URI: 'postgres://reader:s3cret-pass@db/x',
      },
    ],
    [
      'no key file',
      PAUSE,
      { ...ENV, CUTOVER_PRECHECK_HMAC_KEY_FILE: undefined },
    ],
    [
      'a missing key file',
      PAUSE,
      { ...ENV, CUTOVER_PRECHECK_HMAC_KEY_FILE: join(dir, 'absent') },
    ],
    [
      'a key file others can read',
      PAUSE,
      { ...ENV, CUTOVER_PRECHECK_HMAC_KEY_FILE: openKeyFile },
    ],
    [
      'a key that is too short',
      PAUSE,
      { ...ENV, CUTOVER_PRECHECK_HMAC_KEY_FILE: shortKeyFile },
    ],
    [
      'a key file reached through a symlink',
      PAUSE,
      { ...ENV, CUTOVER_PRECHECK_HMAC_KEY_FILE: linkedKeyFile },
    ],
    [
      'a URI with no database path',
      PAUSE,
      {
        ...ENV,
        CUTOVER_PRECHECK_MONGO_URI: 'mongodb://reader:s3cret-pass@127.0.0.1:1',
      },
    ],
    [
      'a URI with options but no database path',
      PAUSE,
      {
        ...ENV,
        CUTOVER_PRECHECK_MONGO_URI:
          'mongodb+srv://reader:s3cret-pass@cluster0.example.net/?retryWrites=true',
      },
    ],
  ])('exits 2 for %s before connecting', async (_label, argv, env) => {
    const { open, opened } = fakeOpen(quiet());
    const { code, out, err, text } = await cli(argv, env, open);

    expect(code).toBe(2);
    expect(out).toEqual([]);
    expect(err.join('\n')).toMatch(/^cutover-precheck: /);
    expect(opened.count).toBe(0);
    expect(text).not.toContain('s3cret-pass');
    expect(text).not.toContain(CLI_KEY_HEX);
    expect(text).not.toContain(dir);
  });

  it('prints one JSON line per check and a summary, and exits 0 when nothing fails', async () => {
    const { open, opened } = fakeOpen(quiet());
    const { code, out, err, text } = await cli(
      [...PAUSE, '--max-time-ms=5000'],
      ENV,
      open,
    );

    expect(code).toBe(0);
    expect(lines(out, 'check').map((line) => line.check)).toEqual(
      EXPECTED_CHECKS,
    );
    expect(lines(out, 'summary')).toEqual([
      {
        type: 'summary',
        checked_at: NOW.toISOString(),
        ssv_paused_since: PAUSED.toISOString(),
        pass: ROW_CHECKS.length + 1,
        fail: 0,
        skipped: 1,
        ok: true,
      },
    ]);
    expect(out.length).toBe(EXPECTED_CHECKS.length + 1);
    expect(err.join('\n')).toContain('127.0.0.1:1/gogocash (read-only)');
    expect(opened).toMatchObject({ count: 1, closed: 1, maxTimeMS: 5000 });
    expect(text).not.toContain('s3cret-pass');
    expect(text).not.toContain(CLI_KEY_HEX);
  });

  it('accepts a pause time with an offset and the default time limit', async () => {
    const { open, opened } = fakeOpen(quiet());
    const { code, out } = await cli(
      ['--ssv-paused-since=2026-10-04T15:40:00+07:00'],
      ENV,
      open,
    );

    expect(code).toBe(0);
    expect(lines(out, 'summary')[0]?.ssv_paused_since).toBe(
      PAUSED.toISOString(),
    );
    expect(opened.maxTimeMS).toBe(60_000);
  });

  it('exits 3 when any check fails, with ids hashed by the key file', async () => {
    const { fixtures } = violations();
    const { open } = fakeOpen(fixtures);
    const { code, out } = await cli([...PAUSE, '--id-cap=1'], ENV, open);

    expect(code).toBe(3);
    const checks = lines(out, 'check');
    expect(checks.filter((line) => line.status === 'FAIL').length).toBe(
      ROW_CHECKS.length,
    );
    expect(
      checks.find((line) => line.check === 'reservations_provider_started'),
    ).toEqual({
      type: 'check',
      check: 'reservations_provider_started',
      status: 'FAIL',
      count: 1,
      ids: [hmacId(CLI_KEY, 'reservation-stuck')],
    });
    expect(lines(out, 'summary')[0]).toMatchObject({
      fail: ROW_CHECKS.length,
      ok: false,
    });
  });

  it('exits 3 on an empty database, so a wrong database name is never a Go', async () => {
    const { open } = fakeOpen({});
    const { code, out } = await cli(PAUSE, ENV, open);

    expect(code).toBe(3);
    expect(lines(out, 'check')[0]).toEqual({
      type: 'check',
      check: 'store_present',
      status: 'FAIL',
      count: 0,
      ids: [],
      reason: 'STORE_EMPTY',
    });
    expect(lines(out, 'summary')[0]).toMatchObject({ fail: 1, ok: false });
  });

  it('exits 1 on a read error, printing a server code or a redacted message, and still closes', async () => {
    const failing = (error: Error): ReadOnlySource => ({
      collection: () => ({
        find: (async () => []) as unknown as ReadOnlyCollection['find'],
        countDocuments: async () => {
          throw error;
        },
        aggregate: async () => [],
      }),
    });
    const server = Object.assign(new Error('value "alice@example.test"'), {
      name: 'MongoServerError',
      codeName: 'MaxTimeMSExpired',
    });
    const network = new Error(`connect ECONNREFUSED ${URI}`);

    for (const [error, expected] of [
      [server, 'cutover-precheck failed: MongoServerError MaxTimeMSExpired'],
      [
        network,
        'cutover-precheck failed: Error: connect ECONNREFUSED <redacted>',
      ],
    ] as const) {
      const { open, opened } = fakeOpen({}, failing(error));
      const { code, out, err, text } = await cli(PAUSE, ENV, open);

      expect(code).toBe(1);
      expect(out).toEqual([]);
      expect(err).toContain(expected);
      expect(text).not.toContain('alice@example.test');
      expect(text).not.toContain('s3cret-pass');
      expect(opened.closed).toBe(1);
    }
  });
});
