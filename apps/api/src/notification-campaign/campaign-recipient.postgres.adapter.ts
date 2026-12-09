import { Types } from 'mongoose';

import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';

import {
  CampaignRecipientPort,
  type CampaignRecipientClaim,
  type CampaignRecipientDispatch,
  type CampaignRecipientWrite,
} from './campaign-recipient.port';

const TABLE = 'campaign_recipients';
const INDEX_UNIQ = 'uniq_campaign_recipient';
const UNIQUE_VIOLATION = '23505';
const RELATION_OR_UNIQUE_RACE = new Set(['42P07', '23505']);

function isValidObjectId(value: unknown): value is Types.ObjectId | string {
  if (value instanceof Types.ObjectId) return true;
  return typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value);
}

function toHex(value: Types.ObjectId | string): string {
  return value instanceof Types.ObjectId
    ? value.toHexString()
    : new Types.ObjectId(value).toHexString();
}

/**
 * `CampaignRecipientPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * against `0047_notification_and_campaign_tables.sql`. Uses plain `INSERT`
 * (catching only `23505` unique violation as `'held'`) so the unique
 * `(campaign_id, user_id)` index built by `ensureIndexes` remains the guard.
 */
export class PostgresCampaignRecipientAdapter extends CampaignRecipientPort {
  private readonly db: PgQueryExecutor;
  private readonly table: ReturnType<typeof pgTable>;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable(TABLE, schema);
  }

  async ensureIndexes(): Promise<void> {
    await this.db.query(pgSql`SELECT id FROM ${this.table} LIMIT 1`);
    try {
      await this.db.execute(pgSql`
        CREATE UNIQUE INDEX IF NOT EXISTS ${pgRaw(INDEX_UNIQ)}
        ON ${this.table} (campaign_id, user_id)
      `);
    } catch (error) {
      const code = sqlStateOf(error);
      if (!code || !RELATION_OR_UNIQUE_RACE.has(code)) {
        throw error;
      }
    }
  }

  async claimMember(
    claim: CampaignRecipientClaim,
  ): Promise<'claimed' | 'held'> {
    if (
      !isValidObjectId(claim?.campaignId) ||
      !isValidObjectId(claim?.userId) ||
      typeof claim?.sendToken !== 'string' ||
      claim.sendToken.length === 0 ||
      !(claim?.claimedAt instanceof Date) ||
      Number.isNaN(claim.claimedAt.getTime())
    ) {
      throw new Error('Invalid campaign recipient claim');
    }
    const id = new Types.ObjectId().toHexString();
    try {
      await this.db.execute(pgSql`
        INSERT INTO ${this.table} (
          id,
          campaign_id,
          user_id,
          send_token,
          claimed_at
        ) VALUES (
          ${id},
          ${toHex(claim.campaignId)},
          ${toHex(claim.userId)},
          ${claim.sendToken},
          ${claim.claimedAt.toISOString()}::timestamptz
        )
      `);
      return 'claimed';
    } catch (error) {
      if (sqlStateOf(error) === UNIQUE_VIOLATION) {
        return 'held';
      }
      throw error;
    }
  }

  async recordDispatch(
    campaignId: Types.ObjectId,
    userId: Types.ObjectId,
    dispatch: CampaignRecipientDispatch,
  ): Promise<CampaignRecipientWrite> {
    if (!isValidObjectId(campaignId) || !isValidObjectId(userId)) {
      return 'lost';
    }
    const sets: PgSqlFragment[] = [pgSql`dispatch_status = ${dispatch.status}`];
    if (typeof dispatch.pushStatus === 'string' && dispatch.pushStatus !== '') {
      sets.push(pgSql`push_status = ${dispatch.pushStatus}`);
    }
    if (
      typeof dispatch.emailErrorKind === 'string' &&
      (dispatch.emailErrorKind as string) !== ''
    ) {
      sets.push(pgSql`email_error_kind = ${dispatch.emailErrorKind}`);
    }
    const count = await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET ${pgJoin(sets, ', ')}
      WHERE campaign_id = ${toHex(campaignId)}
        AND user_id = ${toHex(userId)}
    `);
    return count === 1 ? 'applied' : 'lost';
  }
}
