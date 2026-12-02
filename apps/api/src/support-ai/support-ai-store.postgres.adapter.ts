import { raw, sqltag as sql } from '@prisma/client/runtime/client';

import {
  isPostgresUniqueViolation,
  type PostgresTransactionClient,
} from 'src/data-access/postgres/transaction.postgres.adapter';

import {
  SupportAiStorePort,
  type NewSupportAiDraft,
  type StoredSupportAiDraft,
} from './support-ai-store.port';

/** A schema name is validated against this before it is written into a statement. */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

/** The Prisma client members the adapter uses. */
export type SupportAiStorePrisma = Pick<
  PostgresTransactionClient,
  '$queryRaw' | '$executeRaw'
>;

interface DraftRow {
  thread_id: string;
  message_id: string;
  kind: string;
  decision: string | null;
  bubbles: unknown;
  sticker: boolean;
  handoff_reason: string | null;
  handoff_priority: string | null;
  summary_for_staff: string | null;
  recheck: unknown;
  confidence: string | null;
  lookups_used: unknown;
  cost_micros: bigint | number | string;
  created_at: Date;
  expire_at: Date;
}

/**
 * `SupportAiStorePort` on PostgreSQL through Prisma's raw client, from
 * `data-access/postgres/migrations/0043_support_ai.sql`. It does what
 * `MongoSupportAiStoreAdapter` does. Today only tests build it: no module
 * provides it.
 *
 * Instants are bound as ISO text and cast `::timestamptz` (`@prisma/adapter-pg`
 * sends a bound `Date` as wall time with no offset). Arrays are bound as JSON
 * text and cast `::jsonb`. `cost_micros` is bigint and comes back as a
 * bigint or text, read as a JavaScript number (a month's spend is far below
 * 2^53 micro-dollars).
 */
export class PostgresSupportAiStoreAdapter extends SupportAiStorePort {
  private readonly drafts: ReturnType<typeof raw>;
  private readonly spend: ReturnType<typeof raw>;

  constructor(
    private readonly prisma: SupportAiStorePrisma,
    schema?: string,
  ) {
    super();
    if (schema !== undefined && !SCHEMA_NAME.test(schema)) {
      throw new Error('a schema name is lowercase letters, digits and _');
    }
    const q = (table: string) => raw(schema ? `"${schema}".${table}` : table);
    this.drafts = q('support_ai_drafts');
    this.spend = q('support_ai_spend');
  }

  async recordDraft(d: NewSupportAiDraft): Promise<'stored' | 'duplicate'> {
    try {
      await this.prisma.$executeRaw(
        sql`INSERT INTO ${this.drafts}
              (thread_id, message_id, kind, decision, bubbles, sticker,
               handoff_reason, handoff_priority, summary_for_staff, recheck,
               confidence, lookups_used, cost_micros, created_at, expire_at)
            VALUES (
              ${d.thread_id}, ${d.message_id}, ${d.kind}, ${d.decision},
              ${JSON.stringify(d.bubbles)}::jsonb, ${d.sticker},
              ${d.handoff_reason}, ${d.handoff_priority},
              ${d.summary_for_staff}, ${JSON.stringify(d.recheck)}::jsonb,
              ${d.confidence}, ${JSON.stringify(d.lookups_used)}::jsonb,
              ${d.cost_micros}, ${d.created_at.toISOString()}::timestamptz,
              ${d.expire_at.toISOString()}::timestamptz
            )`,
      );
      return 'stored';
    } catch (error) {
      if (isPostgresUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  async latestDraft(
    threadId: string,
    now: Date,
  ): Promise<StoredSupportAiDraft | null> {
    const rows = await this.prisma.$queryRaw<DraftRow[]>(
      sql`SELECT thread_id, message_id, kind, decision, bubbles, sticker,
                 handoff_reason, handoff_priority, summary_for_staff, recheck,
                 confidence, lookups_used, cost_micros, created_at, expire_at
          FROM ${this.drafts}
          WHERE thread_id = ${threadId}
            AND expire_at > ${now.toISOString()}::timestamptz
          ORDER BY created_at DESC, id DESC
          LIMIT 1`,
    );
    return rows[0] ? toDraft(rows[0]) : null;
  }

  async deleteExpiredDrafts(now: Date): Promise<number> {
    return await this.prisma.$executeRaw(
      sql`DELETE FROM ${this.drafts}
          WHERE expire_at <= ${now.toISOString()}::timestamptz`,
    );
  }

  async monthSpendMicros(month: string): Promise<number> {
    const rows = await this.prisma.$queryRaw<
      Array<{ cost_micros: bigint | number | string }>
    >(sql`SELECT cost_micros FROM ${this.spend} WHERE month = ${month}`);
    return rows[0] ? Number(rows[0].cost_micros) : 0;
  }

  async addSpendMicros(month: string, micros: number): Promise<void> {
    await this.prisma.$executeRaw(
      sql`INSERT INTO ${this.spend} (month, cost_micros)
          VALUES (${month}, ${micros})
          ON CONFLICT (month) DO UPDATE SET
            cost_micros = ${this.spend}.cost_micros + EXCLUDED.cost_micros`,
    );
  }
}

function jsonArray(value: unknown): string[] {
  const v = typeof value === 'string' ? JSON.parse(value) : value;
  return Array.isArray(v) ? (v as string[]) : [];
}

function toDraft(r: DraftRow): StoredSupportAiDraft {
  return {
    thread_id: r.thread_id,
    message_id: r.message_id,
    kind: r.kind as StoredSupportAiDraft['kind'],
    decision: r.decision as StoredSupportAiDraft['decision'],
    bubbles: jsonArray(r.bubbles),
    sticker: r.sticker,
    handoff_reason: r.handoff_reason,
    handoff_priority:
      r.handoff_priority as StoredSupportAiDraft['handoff_priority'],
    summary_for_staff: r.summary_for_staff,
    recheck: jsonArray(r.recheck),
    confidence: r.confidence as StoredSupportAiDraft['confidence'],
    lookups_used: jsonArray(r.lookups_used),
    cost_micros: Number(r.cost_micros),
    created_at: new Date(r.created_at),
    expire_at: new Date(r.expire_at),
  };
}
