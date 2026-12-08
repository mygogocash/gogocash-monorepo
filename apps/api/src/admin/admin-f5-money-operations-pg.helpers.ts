import { Types } from 'mongoose';
import type { Pool } from 'pg';
import {
  DirectPgTransactionAdapter,
  pgDirectExecutorOf,
  pgSql,
  pgTable,
  toPgExecutor,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';
import type { OutsideScript } from './money-operations/testing/outside-services';
import type {
  RereadScript,
  StoreWrite,
} from './money-operations/testing/partner-reread-stand-in';

import {
  insertPgMoneyConversionRow,
  seedPgMoneyConversions,
  seedPgMoneyOffers,
  seedPgMoneyWithdraws,
} from './admin-f5-money-pg.helpers';

type Row = Record<string, unknown>;

function hexOf(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  return String(value).toLowerCase();
}

function isoOrNull(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return null;
}

async function seedPgMoneyOpsUsers(
  pool: Pool,
  schema: string,
  rows: readonly Row[],
): Promise<void> {
  await pool.query(`TRUNCATE "${schema}".users CASCADE`);
  for (const row of rows) {
    const id = hexOf(row._id);
    await pool.query(
      `INSERT INTO "${schema}".users (
         id, id_firebase, email, username, mobile, verified_phone_e164,
         market, disabled, deletion_requested_at, anonymized_at,
         created_at, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9::timestamptz, $10::timestamptz,
         $11::timestamptz, $12::timestamptz
       )`,
      [
        id,
        typeof row.id_firebase === 'string'
          ? row.id_firebase
          : `synthetic-firebase-${id}`,
        row.email ?? null,
        row.username ?? null,
        row.mobile ?? null,
        row.verified_phone_e164 ?? null,
        'market' in row ? (row.market ?? null) : null,
        typeof row.disabled === 'boolean' ? row.disabled : false,
        isoOrNull(row.deletion_requested_at),
        isoOrNull(row.anonymized_at),
        isoOrNull(row.createdAt),
        isoOrNull(row.updatedAt),
      ],
    );
  }
}

async function seedPgMoneyOpsDeeplinks(
  pool: Pool,
  schema: string,
  rows: readonly Row[],
): Promise<void> {
  await pool.query(`TRUNCATE "${schema}".deeplinks CASCADE`);
  for (const row of rows) {
    const userId = row.user_id;
    const userHex = userId != null ? hexOf(userId) : null;
    const userKind =
      userId === undefined
        ? null
        : userId === null
          ? 'null'
          : userId instanceof Types.ObjectId ||
              /^[0-9a-f]{24}$/i.test(String(userId))
            ? 'objectid'
            : 'string';
    const offerIdVal = typeof row.offer_id === 'number' ? row.offer_id : null;
    const offerIdText = typeof row.offer_id === 'string' ? row.offer_id : null;
    const offerIdKind =
      row.offer_id === undefined
        ? null
        : row.offer_id === null
          ? 'null'
          : typeof row.offer_id === 'number'
            ? 'number'
            : 'string';
    const sourceStr = typeof row.source === 'string' ? row.source : null;
    const sourceKind =
      row.source === undefined
        ? null
        : row.source === null
          ? 'null'
          : typeof row.source === 'string'
            ? 'string'
            : 'number';
    const clickArr = Array.isArray(row.click_date)
      ? (row.click_date as unknown[]).map((d) =>
          d instanceof Date ? d.toISOString() : String(d),
        )
      : null;
    const clickKind =
      row.click_date === undefined
        ? null
        : row.click_date === null
          ? 'null'
          : Array.isArray(row.click_date)
            ? 'array'
            : 'text';

    await pool.query(
      `INSERT INTO "${schema}".deeplinks (
         id,
         offer_id, offer_id_text, offer_id_kind,
         user_id, user_id_kind,
         source, source_kind,
         click_date, click_date_kind,
         extra,
         created_at, updated_at
       ) VALUES (
         $1,
         $2, $3, $4,
         $5, $6,
         $7, $8,
         $9::timestamptz[], $10,
         $11::jsonb,
         $12::timestamptz, $13::timestamptz
       )`,
      [
        hexOf(row._id),
        offerIdVal,
        offerIdText,
        offerIdKind,
        userHex,
        userKind,
        sourceStr,
        sourceKind,
        clickArr,
        clickKind,
        row.owner_id !== undefined
          ? JSON.stringify({ owner_id: hexOf(row.owner_id) })
          : null,
        isoOrNull(row.createdAt),
        isoOrNull(row.updatedAt),
      ],
    );
  }
}

async function seedPgMoneyOpsClaims(
  pool: Pool,
  schema: string,
  rows: readonly Row[],
): Promise<void> {
  await pool.query(`TRUNCATE "${schema}".missingorders CASCADE`);
  for (const row of rows) {
    const absentKeys: string[] = [];
    for (const key of ['order_id', 'status', 'remarks', 'createdAt']) {
      if (!(key in row) || row[key] === undefined) {
        absentKeys.push(key);
      }
    }
    const userHex =
      row.user_id instanceof Types.ObjectId
        ? row.user_id.toHexString().toLowerCase()
        : typeof row.user_id === 'string'
          ? row.user_id
          : null;
    const extra: Row = {};
    if (row.orderId !== undefined) extra.orderId = row.orderId;
    if (row.offer_snapshot !== undefined) {
      extra.offer_snapshot = row.offer_snapshot;
    }
    await pool.query(
      `INSERT INTO "${schema}".missingorders (
         id, user_id, user_id_kind, order_id, status, remarks, created_at,
         extra, stored_absent_keys
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::jsonb, $9::text[])`,
      [
        hexOf(row._id),
        userHex,
        row.user_id instanceof Types.ObjectId ? 'objectid' : null,
        row.order_id ?? null,
        row.status ?? null,
        row.remarks ?? null,
        isoOrNull(row.createdAt),
        Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
        absentKeys.length > 0 ? absentKeys : null,
      ],
    );
  }
}

async function seedPgMoneyOpsAccounts(
  pool: Pool,
  schema: string,
  rows: readonly Row[],
): Promise<void> {
  await pool.query(
    `TRUNCATE "${schema}".user_mycashbacks, "${schema}".user_mycashback_balances, "${schema}".user_mycashback_links CASCADE`,
  );
  for (const row of rows) {
    const id = hexOf(row._id);
    const hasBalance =
      Array.isArray(row.balance) || Array.isArray(row.balances);
    await pool.query(
      `INSERT INTO "${schema}".user_mycashbacks (
         id, buyer_id, phone_number, email, balance_stored, banned_stored,
         created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz)`,
      [
        id,
        row.buyerId ?? row.buyer_id ?? null,
        row.phoneNumber ?? row.phone_number ?? null,
        row.email ?? null,
        hasBalance,
        typeof row.banned === 'boolean' ? row.banned : false,
        isoOrNull(row.createdAt),
        isoOrNull(row.updatedAt),
      ],
    );
    const balArr = Array.isArray(row.balance)
      ? (row.balance as unknown[])
      : Array.isArray(row.balances)
        ? (row.balances as unknown[])
        : [];
    for (let idx = 0; idx < balArr.length; idx += 1) {
      const rawEntry = balArr[idx];
      const entry =
        rawEntry !== null && typeof rawEntry === 'object'
          ? (rawEntry as Row)
          : null;
      await pool.query(
        `INSERT INTO "${schema}".user_mycashback_balances (
           user_mycashback_id, balance_stored, array_index, currency, amount
         ) VALUES ($1, $2, $3, $4, $5::numeric)`,
        [
          id,
          true,
          idx,
          entry && typeof entry.currency === 'string' ? entry.currency : null,
          entry &&
          typeof entry.amount === 'number' &&
          Number.isFinite(entry.amount)
            ? String(entry.amount)
            : null,
        ],
      );
    }
    if (row.user_id != null) {
      await pool.query(
        `INSERT INTO "${schema}".user_mycashback_links (
           user_id, mycashback_id, array_index
         ) VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [hexOf(row.user_id), id, 0],
      );
    }
  }
}

export async function seedPgMoneyOpsRuns(
  pool: Pool,
  schema: string,
  rows: readonly Row[],
): Promise<void> {
  await pool.query(`TRUNCATE "${schema}".admin_money_operations CASCADE`);
  for (const row of rows) {
    await pool.query(
      `INSERT INTO "${schema}".admin_money_operations (
         id, idempotency_key, operation, lock_key, status,
         actor_id, actor_label, reason, params_key, preview_token,
         before, after, result, progress, error, late_outcome,
         started_at, finished_at
       ) VALUES (
         $1, $2, $3, $4, $5,
         $6, $7, $8, $9, $10,
         $11::jsonb, $12::jsonb, $13::jsonb, $14::jsonb, $15, $16::jsonb,
         $17::timestamptz, $18::timestamptz
       )`,
      [
        hexOf(row._id ?? row.id ?? new Types.ObjectId()),
        row.idempotency_key,
        row.operation,
        row.lock_key,
        row.status,
        row.actor_id,
        row.actor_label,
        row.reason,
        row.params_key,
        row.preview_token ?? null,
        row.before !== undefined ? JSON.stringify(row.before) : null,
        row.after !== undefined ? JSON.stringify(row.after) : null,
        row.result !== undefined ? JSON.stringify(row.result) : null,
        row.progress !== undefined ? JSON.stringify(row.progress) : null,
        row.error ?? null,
        row.late_outcome !== undefined
          ? JSON.stringify(row.late_outcome)
          : null,
        isoOrNull(row.started_at) ?? new Date().toISOString(),
        isoOrNull(row.finished_at),
      ],
    );
  }
}

export async function seedPgMoneyOpsWorld(
  pool: Pool,
  schema: string,
  world: {
    users: Row[];
    offers: Row[];
    links: Row[];
    conversions: Row[];
    claims: Row[];
    accounts: Row[];
    withdrawals: Row[];
    runs: Row[];
  },
): Promise<void> {
  await pool.query(
    `TRUNCATE "${schema}".admin_money_operation_previews, "${schema}".admin_activity_events CASCADE`,
  );
  await seedPgMoneyOpsUsers(pool, schema, world.users);
  await seedPgMoneyOffers(pool, schema, world.offers);
  await seedPgMoneyOpsDeeplinks(pool, schema, world.links);
  await seedPgMoneyConversions(pool, schema, world.conversions);
  await seedPgMoneyOpsClaims(pool, schema, world.claims);
  await seedPgMoneyOpsAccounts(pool, schema, world.accounts);
  for (const user of world.users) {
    if (!Array.isArray(user.mycashback_linked_ids)) continue;
    const uid = hexOf(user._id);
    for (let idx = 0; idx < user.mycashback_linked_ids.length; idx += 1) {
      const mcbId = hexOf(user.mycashback_linked_ids[idx]);
      await pool.query(
        `INSERT INTO "${schema}".user_mycashback_links (
           user_id, mycashback_id, array_index
         ) VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [uid, mcbId, idx],
      );
    }
  }
  await seedPgMoneyWithdraws(pool, schema, world.withdrawals);
  await seedPgMoneyOpsRuns(pool, schema, world.runs);
}

export function pgOutsideServices(pool: Pool, schema: string) {
  const adminServiceCalls: Array<{ method: string; args: unknown[] }> = [];
  const ingestCalls: Array<{ method: string; args: unknown[] }> = [];
  let script: OutsideScript = {};

  const recordCall = (
    list: Array<{ method: string; args: unknown[] }>,
    method: string,
    ...args: unknown[]
  ) => {
    list.push({ method, args });
  };

  const unscripted = (call: string): never => {
    throw new Error(`The step has no script for ${call}.`);
  };

  const sessionMark = (session?: unknown): string => {
    if (!session) return 'no session';
    return 'a session in a transaction';
  };

  const mark = async (
    call: string,
    conversionId: string,
    session?: unknown,
  ) => {
    const exec = session
      ? pgDirectExecutorOf(session as TransactionToken)
      : toPgExecutor(pool);
    await exec.execute(pgSql`
      INSERT INTO ${pgTable('recorded_stand_in_writes', schema)} (call, conversion_id)
      VALUES (${call}, ${conversionId})
    `);
  };

  const mints = (
    memberId: string,
    offerId: number,
    source: string,
    merchantId: number,
  ) => script.mints?.[`${memberId}|${offerId}|${source}|${merchantId}`];

  return {
    calls: {
      adminService: () => adminServiceCalls.splice(0, adminServiceCalls.length),
      ingest: () => ingestCalls.splice(0, ingestCalls.length),
    },
    reset(next: OutsideScript = {}) {
      script = next;
    },
    adminService: {
      releaseQuarantinedConversion: async (...args: unknown[]) => {
        recordCall(adminServiceCalls, 'releaseQuarantinedConversion', ...args);
        await script.duringRelease?.();
        return (script.release ?? (() => unscripted('the release')))();
      },
    },
    ingest: {
      issuedMintIds: async (
        memberId: string,
        offerId: number,
        source: string,
        merchantId: number,
      ) => {
        recordCall(
          ingestCalls,
          'issuedMintIds',
          memberId,
          offerId,
          source,
          merchantId,
        );
        const answer = mints(memberId, offerId, source, merchantId);
        if (answer === 'fails') throw new Error('mongo down');
        return answer?.ids ?? [];
      },
      earliestIssuedMintAt: async (
        memberId: string,
        offerId: number,
        source: string,
        merchantId: number,
      ) => {
        recordCall(
          ingestCalls,
          'earliestIssuedMintAt',
          memberId,
          offerId,
          source,
          merchantId,
        );
        const answer = mints(memberId, offerId, source, merchantId);
        if (answer === 'fails') throw new Error('mongo down');
        return answer?.firstAt ?? null;
      },
      recordQuarantineKeep: async (
        conversionId: string,
        keep: Row,
        session?: unknown,
      ) => {
        recordCall(
          ingestCalls,
          'recordQuarantineKeep',
          conversionId,
          keep,
          sessionMark(session),
        );
        if (script.keep === 'fails') throw new Error('mongo down');
        await script.duringKeep?.();
        if (script.keep === false) return false;
        await mark('recordQuarantineKeep', conversionId, session);
        return true;
      },
      recordQuarantineKeepNote: async (
        conversionId: string,
        change: Row,
        session?: unknown,
      ) => {
        recordCall(
          ingestCalls,
          'recordQuarantineKeepNote',
          conversionId,
          change,
          sessionMark(session),
        );
        if (script.keepNote === 'fails') throw new Error('mongo down');
        await script.duringKeep?.();
        if (script.keepNote === false) return false;
        await mark('recordQuarantineKeepNote', conversionId, session);
        return true;
      },
      previewClaimAttach: async (conversionId: string, userId: string) => {
        recordCall(ingestCalls, 'previewClaimAttach', conversionId, userId);
        return script.attachPreview ?? unscripted('the claim-attach preview');
      },
      attachClaimMemberToUnattributedConversion: async (
        conversionId: string,
        input: {
          verifyStateHash: (stateHash: string) => boolean;
          audit: (change: unknown, session: unknown) => Promise<void>;
        } & Row,
      ) => {
        const { verifyStateHash, audit, ...plain } = input;
        recordCall(
          ingestCalls,
          'attachClaimMemberToUnattributedConversion',
          conversionId,
          plain,
        );
        const attach = script.attach ?? unscripted('the claim attach');
        if (!verifyStateHash(attach.stateHash)) {
          return { attached: false, reason: 'preview_stale' };
        }
        if (attach.refusal) return { attached: false, ...attach.refusal };
        if (attach.alreadyApplied) {
          return {
            attached: true,
            replayed: true,
            conversion_id: conversionId,
            user_id: plain.userId,
            restored_status: attach.restoredStatus ?? 'approved',
          };
        }
        const txAdapter = new DirectPgTransactionAdapter(pool);
        await txAdapter.run(async (tx) => {
          await mark(
            'attachClaimMemberToUnattributedConversion',
            conversionId,
            tx,
          );
          await audit(attach.change, tx);
        });
        return {
          attached: true,
          replayed: false,
          conversion_id: conversionId,
          user_id: plain.userId,
          restored_status: attach.restoredStatus ?? 'approved',
        };
      },
    },
  };
}

export function pgPartnerRereadStandIn(pool: Pool, schema: string) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  let script: RereadScript = {};

  const recordCall = (method: string, ...args: unknown[]) => {
    calls.push({ method, args });
  };

  const unscripted = (call: string): never => {
    throw new Error(`The step has no script for ${call}.`);
  };

  const apply = async (writes: readonly StoreWrite[] = []) => {
    for (const write of writes) {
      if ('insert' in write) {
        await insertPgMoneyConversionRow(pool, schema, write.insert);
      } else {
        const clauses: string[] = [];
        const params: unknown[] = [];
        for (const [k, v] of Object.entries(write.set)) {
          if (k === 'conversion_status' || k === 'partner_status') {
            params.push(v);
            clauses.push(`${k} = $${params.length}`);
          } else if (k === 'updatedAt') {
            params.push(isoOrNull(v));
            clauses.push(`updated_at = $${params.length}::timestamptz`);
          } else if (k === 'payout' && typeof v === 'number') {
            params.push(String(v));
            clauses.push(`payout = $${params.length}::numeric`);
          }
        }
        if (clauses.length > 0) {
          params.push(hexOf(write.update));
          await pool.query(
            `UPDATE "${schema}".conversions SET ${clauses.join(', ')} WHERE id = $${params.length}`,
            params,
          );
        }
      }
    }
  };

  return {
    calls: () => calls.splice(0, calls.length),
    reset(next: RereadScript = {}) {
      script = next;
    },
    standIn: {
      previewInvolveCohortReRead: async (cohort: string, options: Row) => {
        recordCall('previewInvolveCohortReRead', cohort, options);
        if (script.cohortPreview === 'fails') {
          throw new Error('partner read failed');
        }
        return script.cohortPreview ?? unscripted('the month preview');
      },
      reconcileInvolveHistoricalCohorts: async (options: Row) => {
        recordCall('reconcileInvolveHistoricalCohorts', options);
        const run = script.reconcile ?? unscripted('the month re-read');
        if (run === 'fails') throw new Error('partner read failed');
        if (run === 'fails-with-text') throw 'partner answered with no body';
        await apply(run.writes);
        await script.during?.();
        return run.answer;
      },
      syncConversionByConversionId: async (conversionId: string) => {
        recordCall('syncConversionByConversionId', conversionId);
        const read = script.sync?.[conversionId] ?? {};
        if (read.throws === 'cardinality') {
          throw new Error('INVOLVE_CONVERSION_SYNC_CARDINALITY_MISMATCH');
        }
        if (read.throws === 'other') throw new Error('partner read failed');
        if (read.throws === 'text') throw 'partner answered with no body';
        await apply(read.writes);
      },
      syncOptimiseConversions: async (start: string, end: string) => {
        recordCall('syncOptimiseConversions', start, end);
        const pull = script.network ?? unscripted('the Optimise pull');
        if (pull === 'fails') throw new Error('partner read failed');
        await apply(pull.writes);
        await script.during?.();
      },
      syncAccesstradeConversions: async (start: string, end: string) => {
        recordCall('syncAccesstradeConversions', start, end);
        const pull = script.network ?? unscripted('the Accesstrade pull');
        if (pull === 'fails') throw new Error('partner read failed');
        await apply(pull.writes);
        await script.during?.();
      },
    },
  };
}
