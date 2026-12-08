import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresQuestOutboxAdapter } from './quest-outbox.postgres.adapter';
import { PostgresQuestReconciliationAdapter } from './quest-reconciliation.postgres.adapter';
import { QuestReconciliationService } from './quest-reconciliation.service';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[quest-outbox recorded pg spec] skipped: ${skipReason}`);
}

const RECORDINGS = `${__dirname}/../test-support/recorded/quest-outbox`;
const OCCURRED_AT = new Date('2026-11-15T05:00:00.000Z');
const EARLY = new Date('2026-11-01T00:00:00.000Z');
const LATER = new Date('2026-11-02T00:00:00.000Z');

const MEMBER_ID = new Types.ObjectId('640300000000000000000001');
const RETRY_OLD_ID = new Types.ObjectId('640300000000000000000011');
const RETRY_NEW_ID = new Types.ObjectId('640300000000000000000012');
const PENDING_ID = new Types.ObjectId('640300000000000000000013');
const TRANSITION_MISSING_ID = new Types.ObjectId('640300000000000000000021');
const TRANSITION_PRESENT_ID = new Types.ObjectId('640300000000000000000022');
const LEGACY_OUTBOX_ID = new Types.ObjectId('640300000000000000000031');
const EXACT_OUTBOX_ID = new Types.ObjectId('640300000000000000000032');
const PRESENT_OUTBOX_ID = new Types.ObjectId('640300000000000000000033');

interface RecordedOutboxEntry {
  op: 'inserted' | 'updated';
  row: Record<string, unknown>;
}

function readRecording(name: string): {
  response: { body: Record<string, unknown> };
  effects: { outbox: RecordedOutboxEntry[] };
} {
  return JSON.parse(readFileSync(join(RECORDINGS, `${name}.json`), 'utf8'));
}

describePostgres(
  'quest outbox, recorded parity on PostgreSQL 19 (#6403 / #6424)',
  () => {
    jest.setTimeout(120_000);

    let server: TestPostgres;
    let schema: string;
    let pool: Pool;
    let outboxAdapter: PostgresQuestOutboxAdapter;
    let reconcileAdapter: PostgresQuestReconciliationAdapter;
    let reconcileService: QuestReconciliationService;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('qorec');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      outboxAdapter = new PostgresQuestOutboxAdapter(pool, schema);
      reconcileAdapter = new PostgresQuestReconciliationAdapter(pool, schema);
      reconcileService = new QuestReconciliationService(
        reconcileAdapter,
        outboxAdapter,
        { ingest: async () => ({ outcome: 'applied' }) } as never,
        { enabled: () => true, assertReady: async () => undefined } as never,
      );
    });

    afterAll(async () => {
      await server?.stop();
    });

    beforeEach(async () => {
      jest.useFakeTimers({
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
      jest.setSystemTime(OCCURRED_AT);
      await pool.query(
        `TRUNCATE "${schema}".quest_outbox, "${schema}".quest_account_transitions RESTART IDENTITY`,
      );
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    async function seedOutbox(
      id: Types.ObjectId,
      sourceEventId: string,
      extras: {
        source_type?: string;
        event_type?: string;
        transition_version?: number;
        aggregate_id?: string;
        payload?: Record<string, unknown>;
        status?: string;
        available_at?: Date;
      } = {},
    ): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".quest_outbox (
         id, source_type, source_event_id, aggregate_id, event_type,
         transition_version, occurred_at, payload, status, attempts,
         available_at, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::jsonb, $9, 0, $10::timestamptz, $11::timestamptz, $11::timestamptz)`,
        [
          id.toHexString(),
          extras.source_type ?? 'partner_action',
          sourceEventId,
          extras.aggregate_id ?? 'recorded-aggregate',
          extras.event_type ?? 'partner_action_recorded',
          extras.transition_version ?? 1,
          EARLY.toISOString(),
          JSON.stringify(extras.payload ?? { user_id: 'recorded' }),
          extras.status ?? 'pending',
          (extras.available_at ?? EARLY).toISOString(),
          OCCURRED_AT.toISOString(),
        ],
      );
    }

    async function readOutboxRows(): Promise<
      Array<{
        _id: { $oid: string };
        source_type: string;
        source_event_id: string;
        aggregate_id: string;
        event_type: string;
        transition_version: number;
        occurred_at: { $date: string };
        payload: unknown;
        status: string;
        attempts: number;
        available_at: { $date: string };
        createdAt: { $date: string };
        updatedAt: { $date: string };
      }>
    > {
      const res = await pool.query<{
        id: string;
        source_type: string;
        source_event_id: string;
        aggregate_id: string;
        event_type: string;
        transition_version: number;
        occurred_at: Date;
        payload: unknown;
        status: string;
        attempts: number;
        available_at: Date;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT id, source_type, source_event_id, aggregate_id, event_type,
              transition_version, occurred_at, payload, status, attempts,
              available_at, created_at, updated_at
       FROM "${schema}".quest_outbox
       ORDER BY source_event_id`,
      );
      return res.rows.map((r) => ({
        _id: { $oid: r.id },
        source_type: r.source_type,
        source_event_id: r.source_event_id,
        aggregate_id: r.aggregate_id,
        event_type: r.event_type,
        transition_version: r.transition_version,
        occurred_at: { $date: r.occurred_at.toISOString() },
        payload: r.payload,
        status: r.status,
        attempts: r.attempts,
        available_at: { $date: r.available_at.toISOString() },
        createdAt: { $date: r.created_at.toISOString() },
        updatedAt: { $date: r.updated_at.toISOString() },
      }));
    }

    it('01..07: createIfAbsent, hasSourceEventOrLegacy, and upsertIfAbsent match partner outbox recordings', async () => {
      const rec01 = readRecording('01-partner-live-accept');
      const row01 = rec01.effects.outbox[0].row as {
        source_type: string;
        source_event_id: string;
        aggregate_id: string;
        event_type: string;
        transition_version: number;
        occurred_at: { $date: string };
        payload: Record<string, unknown>;
        status: 'pending';
        attempts: number;
        available_at: { $date: string };
      };
      const r01 = await outboxAdapter.createIfAbsent({
        source_type: row01.source_type,
        source_event_id: row01.source_event_id,
        aggregate_id: row01.aggregate_id,
        event_type: row01.event_type,
        transition_version: row01.transition_version,
        occurred_at: new Date(row01.occurred_at.$date),
        payload: row01.payload,
        status: row01.status,
        attempts: row01.attempts,
        available_at: new Date(row01.available_at.$date),
      });
      expect(r01).toEqual({ created: true });
      const rowsAfter01 = await readOutboxRows();
      const { _id: _omit01, ...withoutId01 } = rowsAfter01[0];
      expect(withoutId01).toEqual(row01);

      // 02: duplicate source_event_id returns { created: false }
      const r02 = await outboxAdapter.createIfAbsent({
        source_type: row01.source_type,
        source_event_id: row01.source_event_id,
        aggregate_id: row01.aggregate_id,
        event_type: row01.event_type,
        transition_version: row01.transition_version,
        occurred_at: new Date(row01.occurred_at.$date),
        payload: row01.payload,
        status: row01.status,
        attempts: row01.attempts,
        available_at: new Date(row01.available_at.$date),
      });
      expect(r02).toEqual({ created: false });

      // 03 & 04: hasSourceEventOrLegacy detects exact and legacy :vN prefix
      await seedOutbox(EXACT_OUTBOX_ID, 'partner:minipay:evt-exact');
      expect(
        await outboxAdapter.hasSourceEventOrLegacy(
          'partner_action',
          'partner:minipay:evt-exact',
          '^partner:minipay:evt-exact:v[0-9]+$',
        ),
      ).toBe(true);
      await seedOutbox(LEGACY_OUTBOX_ID, 'partner:minipay:evt-legacy:v3');
      expect(
        await outboxAdapter.hasSourceEventOrLegacy(
          'partner_action',
          'partner:minipay:evt-legacy',
          '^partner:minipay:evt-legacy:v[0-9]+$',
        ),
      ).toBe(true);
      expect(
        await outboxAdapter.hasSourceEventOrLegacy(
          'partner_action',
          'partner:minipay:evt-missing',
          '^partner:minipay:evt-missing:v[0-9]+$',
        ),
      ).toBe(false);

      // 06 & 07: upsertIfAbsent creates once and ignores duplicate
      const rec06 = readRecording('06-reattribute-mints-outbox');
      const row06 = rec06.effects.outbox[0].row as typeof row01;
      expect(
        await outboxAdapter.upsertIfAbsent({
          source_type: row06.source_type,
          source_event_id: row06.source_event_id,
          aggregate_id: row06.aggregate_id,
          event_type: row06.event_type,
          transition_version: row06.transition_version,
          occurred_at: new Date(row06.occurred_at.$date),
          payload: row06.payload,
          status: row06.status,
          attempts: row06.attempts,
          available_at: new Date(row06.available_at.$date),
        }),
      ).toEqual({ created: true });
      expect(
        await outboxAdapter.upsertIfAbsent({
          source_type: row06.source_type,
          source_event_id: row06.source_event_id,
          aggregate_id: row06.aggregate_id,
          event_type: row06.event_type,
          transition_version: row06.transition_version,
          occurred_at: new Date(row06.occurred_at.$date),
          payload: row06.payload,
          status: row06.status,
          attempts: row06.attempts,
          available_at: new Date(row06.available_at.$date),
        }),
      ).toEqual({ created: false });
    });

    it('08..10: phone recovery outbox createIfAbsent idempotency matches recordings', async () => {
      const rec08 = readRecording('08-phone-recovery-inserts');
      const row08 = rec08.effects.outbox[0].row as {
        source_type: string;
        source_event_id: string;
        aggregate_id: string;
        event_type: string;
        transition_version: number;
        occurred_at: { $date: string };
        payload: Record<string, unknown>;
        status: 'pending';
        attempts: number;
        available_at: { $date: string };
      };
      const write = {
        source_type: row08.source_type,
        source_event_id: row08.source_event_id,
        aggregate_id: row08.aggregate_id,
        event_type: row08.event_type,
        transition_version: row08.transition_version,
        occurred_at: new Date(row08.occurred_at.$date),
        payload: row08.payload,
        status: row08.status,
        attempts: row08.attempts,
        available_at: new Date(row08.available_at.$date),
      };
      expect(await outboxAdapter.createIfAbsent(write)).toEqual({
        created: true,
      });
      const rows = await readOutboxRows();
      expect(rows).toHaveLength(1);
      const { _id: _omit, ...withoutId } = rows[0];
      expect(withoutId).toEqual(row08);

      // 09: second claim is idempotent
      expect(await outboxAdapter.createIfAbsent(write)).toEqual({
        created: false,
      });
      expect(await readOutboxRows()).toHaveLength(1);
    });

    it('11-reconcile-missing-outbox & 12-reconcile-outbox-present parity', async () => {
      await pool.query(
        `INSERT INTO "${schema}".quest_account_transitions
         (id, transition_id, user_id, version, registration_source, occurred_at, payload_hash)
       VALUES ($1, 'account:recorded-user:created:v1', $2, 1, 'firebase_google', $3::timestamptz, 'recorded-hash')`,
        [
          TRANSITION_MISSING_ID.toHexString(),
          MEMBER_ID.toHexString(),
          EARLY.toISOString(),
        ],
      );
      const repaired11 = await reconcileService.reconcileMissingOutbox(10);
      const rec11 = readRecording('11-reconcile-missing-outbox');
      expect({ repaired: repaired11 }).toEqual(rec11.response.body);
      const rows11 = await readOutboxRows();
      expect(rows11).toHaveLength(1);
      const { _id: _omit11, ...withoutId11 } = rows11[0];
      expect(withoutId11).toEqual(rec11.effects.outbox[0].row);

      // 12: transition already has outbox row
      await pool.query(
        `TRUNCATE "${schema}".quest_outbox, "${schema}".quest_account_transitions RESTART IDENTITY`,
      );
      await pool.query(
        `INSERT INTO "${schema}".quest_account_transitions
         (id, transition_id, user_id, version, registration_source, occurred_at, payload_hash)
       VALUES ($1, 'account:recorded-present:created:v1', $2, 1, 'line', $3::timestamptz, 'recorded-hash-present')`,
        [
          TRANSITION_PRESENT_ID.toHexString(),
          MEMBER_ID.toHexString(),
          EARLY.toISOString(),
        ],
      );
      await seedOutbox(
        PRESENT_OUTBOX_ID,
        'account:recorded-present:created:v1',
        {
          source_type: 'account_registration',
          aggregate_id: MEMBER_ID.toHexString(),
          event_type: 'account_created',
          payload: { user_id: MEMBER_ID.toHexString() },
        },
      );
      const repaired12 = await reconcileService.reconcileMissingOutbox(10);
      const rec12 = readRecording('12-reconcile-outbox-present');
      expect({ repaired: repaired12 }).toEqual(rec12.response.body);
    });

    it('13-requeue-retryable-only & 14-requeue-limit-one parity', async () => {
      await seedOutbox(RETRY_OLD_ID, 'retry-old', {
        source_type: 'account_registration',
        status: 'retryable',
        available_at: EARLY,
      });
      await seedOutbox(PENDING_ID, 'pending-row', {
        source_type: 'account_registration',
        status: 'pending',
        available_at: EARLY,
      });
      const requeued13 = await reconcileService.requeueRetryable(10);
      const rec13 = readRecording('13-requeue-retryable-only');
      expect({ requeued: requeued13 }).toEqual(rec13.response.body);
      const rows13 = await readOutboxRows();
      const updated13 = rows13.find(
        (r) => r._id.$oid === RETRY_OLD_ID.toHexString(),
      );
      expect(updated13).toEqual(rec13.effects.outbox[0].row);

      // 14: limit 1 picks oldest available_at
      await pool.query(`TRUNCATE "${schema}".quest_outbox RESTART IDENTITY`);
      await seedOutbox(RETRY_OLD_ID, 'retry-old', {
        source_type: 'account_registration',
        status: 'retryable',
        available_at: EARLY,
      });
      await seedOutbox(RETRY_NEW_ID, 'retry-new', {
        source_type: 'account_registration',
        status: 'retryable',
        available_at: LATER,
      });
      const requeued14 = await reconcileService.requeueRetryable(1);
      const rec14 = readRecording('14-requeue-limit-one');
      expect({ requeued: requeued14 }).toEqual(rec14.response.body);
      const rows14 = await readOutboxRows();
      const updated14 = rows14.find(
        (r) => r._id.$oid === RETRY_OLD_ID.toHexString(),
      );
      expect(updated14).toEqual(rec14.effects.outbox[0].row);
    });
  },
);
