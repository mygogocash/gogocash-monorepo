import path from 'node:path';

import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { postgresTransactionClient } from 'src/data-access/postgres/transaction.postgres.adapter';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';

import {
  CREDIT_CLAIM_FRIEND,
  CREDIT_CLAIM_INVITER,
  CREDIT_CLAIM_RECORDED_AT,
  CREDIT_CLAIM_STEPS,
  type CreditClaimTrail,
  creditClaimCall,
  isoOrNull,
} from './testing/referral-credit-claim.steps';
import {
  startUserPg,
  truncateUserPgTables,
  type UserPgContext,
} from './testing/user.recorded.postgres.kit';
import { PostgresUserServiceAuxAdapter } from './user-service-aux.postgres.adapter';

type Row = Record<string, unknown>;

const skipReason = postgresTestSkipReason();
const describePg = skipReason === null ? describe : describe.skip;

describePg(
  'instant referral credit on PostgreSQL 19, replayed against the MongoDB recordings (#9098)',
  () => {
    jest.setTimeout(60_000);
    let ctx: UserPgContext;
    let port: PostgresUserServiceAuxAdapter;

    async function trail(): Promise<CreditClaimTrail> {
      const [friend] = await ctx.db.query<Row>(
        pgSql`SELECT referred_by FROM ${pgTable('users', ctx.schema)}
              WHERE id = ${CREDIT_CLAIM_FRIEND.toHexString()}`,
      );
      const claims = await ctx.db.query<Row>(
        pgSql`SELECT * FROM ${pgTable('referralclaims', ctx.schema)} ORDER BY id`,
      );
      const queued = await ctx.db.query<Row>(
        pgSql`SELECT * FROM ${pgTable('quest_outbox', ctx.schema)} ORDER BY id`,
      );
      return {
        referredBy: (friend?.referred_by as string | null) ?? null,
        claims: claims.map((row) => ({
          claimant_id: row.claimant_id as string | null,
          inviter_id: row.inviter_id as string,
          named_by: row.named_by as string | null,
          evidence: row.evidence as string | null,
          masked: row.masked as string | null,
          referral_code: row.referral_code as string | null,
          status: row.status as string,
          decided_by: row.decided_by as string | null,
          decided_at: isoOrNull(row.decided_at),
          decided_reason: row.decided_reason as string | null,
          created_at: isoOrNull(row.created_at),
          updated_at: isoOrNull(row.updated_at),
          version: row.version as number | null,
        })),
        joinPoints: queued.map((row) => ({
          source_type: row.source_type as string,
          source_event_id: row.source_event_id as string,
          aggregate_id: row.aggregate_id as string,
          event_type: row.event_type as string,
          transition_version: row.transition_version as number,
          occurred_at: String(isoOrNull(row.occurred_at)),
          payload: row.payload,
          status: row.status as string,
          attempts: row.attempts as number,
        })),
      };
    }

    const replay = recordedServiceCalls(
      path.join(
        __dirname,
        '..',
        'test-support',
        'recorded',
        'referral-credit-claim',
      ),
      { effects: { trail: { begin: () => undefined, end: trail } } },
    );

    beforeAll(async () => {
      ctx = await startUserPg('credit_claim_pg');
      port = new PostgresUserServiceAuxAdapter(
        await postgresTransactionClient.open(ctx.pool),
        ctx.schema,
      );
      jest.useFakeTimers({
        now: CREDIT_CLAIM_RECORDED_AT,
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
    });

    afterAll(async () => {
      jest.useRealTimers();
      await ctx?.close();
    });

    it.each(CREDIT_CLAIM_STEPS.map((step) => [step.name, step] as const))(
      '%s',
      (name, step) =>
        replay(
          name,
          creditClaimCall(step),
          () => port.creditReferralClaimNow(step.input),
          async () => {
            await truncateUserPgTables(ctx, [
              'referralclaims',
              'quest_outbox',
              'users',
            ]);
            await ctx.db.execute(
              pgSql`INSERT INTO ${pgTable('users', ctx.schema)} (id, id_firebase, referred_by)
                    VALUES (${CREDIT_CLAIM_FRIEND.toHexString()}, 'synthetic-friend', ${step.friendInviter}),
                           (${CREDIT_CLAIM_INVITER.toHexString()}, 'synthetic-inviter', NULL)`,
            );
          },
        ),
    );

    it('replays every recording', () => {
      expect(replay.unreplayed()).toEqual([]);
    });
  },
);
