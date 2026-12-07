import {
  pgSql,
  type PgConnection,
  type PgQueryExecutor,
} from '../data-access/postgres/pg-sql';

import {
  SUPPORT_THREADS_TABLE,
  parseObjectIdHex,
  supportExecutor,
} from './support-inbox-postgres.shared';
import {
  SupportWakePushPort,
  type SupportPushSlotClaim,
} from './support-wake-push.port';

/**
 * Direct-`pg` `SupportWakePushPort` adapter backed by `support_threads`
 * (`migrations/0023_support_chats.sql`).
 */
export class PostgresSupportWakePushAdapter extends SupportWakePushPort {
  private readonly pg: PgQueryExecutor;

  constructor(connection: PgConnection) {
    super();
    this.pg = supportExecutor(connection);
  }

  async claimMemberPushSlot(claim: SupportPushSlotClaim): Promise<boolean> {
    const threadId = parseObjectIdHex(claim.threadId, 'threadId');
    const nowIso = new Date().toISOString();
    const count = await this.pg.execute(
      pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
        SET last_member_push_at = ${claim.at.toISOString()},
            last_member_push_at_is_null = NULL,
            updated_at = ${nowIso}
        WHERE id = ${threadId}
          AND (
            last_member_push_at IS NULL
            OR last_member_push_at <= ${claim.notAfter.toISOString()}
          )`,
    );
    return count > 0;
  }
}
