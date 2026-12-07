import { Types } from 'mongoose';

import { bangkokDayKey } from 'src/ads/rewarded-ads-day';
import { normalizeReferralCode } from 'src/common/referral-code';

import {
  empty,
  join,
  pgSql,
  pgTable,
  raw,
  toObjectIdHex,
  type UserPgPrisma,
  utcCol,
} from './pg-sql';
import {
  isReferralMemberStep,
  type ReferralMemberStep,
} from './referral-member-step';
import {
  type ReconcileFriendState,
  type ReconcileUserCandidate,
  type ReconcileVisitCandidate,
  ReferralReconcilePort,
} from './referral-reconcile.port';
import { REFERRAL_VISIT_TRAIL_CAP } from './referral-visit';

export type ReferralReconcilePrisma = UserPgPrisma;

interface VisitRow {
  id: string;
  converted_user_id: string | null;
  referral_code: string | null;
  first_seen_at: Date | null;
  last_seen_at: Date | null;
  consent_granted: boolean | null;
  steps_reached: string[] | null;
  step_trail: unknown;
}

interface UserRow {
  id: string;
  created_at: Date | null;
  referred_by: string | null;
  verified_phone_e164?: string | null;
}

/**
 * `ReferralReconcilePort` on PostgreSQL through Prisma's raw API (Wave 4D-4c).
 *
 * Uses `pg-sql.ts` (`pgTable`, `pgSql`, `utcCol`) so every `timestamptz` read
 * uses `AT TIME ZONE 'UTC'` and every `timestamptz` write binds ISO text cast
 * to `::timestamptz`, keeping behavior identical under `TZ=America/New_York`.
 */
export class PostgresReferralReconcileAdapter extends ReferralReconcilePort {
  private readonly usersTable: ReturnType<typeof raw>;
  private readonly visitsTable: ReturnType<typeof raw>;
  private readonly claimsTable: ReturnType<typeof raw>;
  private readonly funnelTable: ReturnType<typeof raw>;
  private readonly outboxTable: ReturnType<typeof raw>;
  private readonly reservationsTable: ReturnType<typeof raw>;
  private readonly conversionsTable: ReturnType<typeof raw>;

  constructor(
    private readonly prisma: ReferralReconcilePrisma,
    schema?: string,
  ) {
    super();
    this.usersTable = pgTable('users', schema);
    this.visitsTable = pgTable('referral_visits', schema);
    this.claimsTable = pgTable('referral_claims', schema);
    this.funnelTable = pgTable('referral_funnel_days', schema);
    this.outboxTable = pgTable('quest_outbox', schema);
    this.reservationsTable = pgTable('affiliate_mint_reservations', schema);
    this.conversionsTable = pgTable('conversions', schema);
  }

  isReady(): boolean {
    return true;
  }

  async findConvertedVisitsWithReferralCode(
    limit: number,
  ): Promise<ReconcileVisitCandidate[]> {
    const limitClause =
      Number.isFinite(limit) && limit > 0
        ? pgSql`LIMIT ${Math.trunc(limit)}`
        : empty;
    const rows = await this.prisma.$queryRaw<
      Array<{ converted_user_id: string }>
    >(
      pgSql`SELECT converted_user_id FROM ${this.visitsTable}
            WHERE converted_user_id IS NOT NULL
              AND referral_code COLLATE "C" > ''
            ${limitClause}`,
    );
    return rows
      .map((row) => toObjectIdHex(row.converted_user_id))
      .filter((hex): hex is string => hex !== null)
      .map((hex) => ({ converted_user_id: new Types.ObjectId(hex) }));
  }

  async findUsersWithoutInviter(
    candidateIds: Types.ObjectId[],
    limit: number,
  ): Promise<ReconcileUserCandidate[]> {
    const hexIds = candidateIds
      .map((id) => toObjectIdHex(id))
      .filter((hex): hex is string => hex !== null);
    if (hexIds.length === 0) return [];

    const limitClause =
      Number.isFinite(limit) && limit > 0
        ? pgSql`LIMIT ${Math.trunc(limit)}`
        : empty;
    const rows = await this.prisma.$queryRaw<UserRow[]>(
      pgSql`SELECT id, ${raw(utcCol('created_at'))}, referred_by
            FROM ${this.usersTable}
            WHERE id IN (${join(hexIds)})
              AND (referred_by IS NULL OR referred_by = '')
            ${limitClause}`,
    );
    return rows.map((row) => ({
      _id: new Types.ObjectId(row.id),
      createdAt: row.created_at ?? undefined,
      referred_by: row.referred_by,
    }));
  }

  async findVisitsByConvertedUserId(
    friendId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    const rows = await this.prisma.$queryRaw<VisitRow[]>(
      pgSql`SELECT id, converted_user_id, referral_code,
                   ${raw(utcCol('first_seen_at'))},
                   ${raw(utcCol('last_seen_at'))},
                   consent_granted, steps_reached, step_trail
            FROM ${this.visitsTable}
            WHERE converted_user_id = ${friendId.toHexString()}`,
    );
    return rows.map((row) => ({
      _id: row.id,
      converted_user_id: row.converted_user_id
        ? new Types.ObjectId(row.converted_user_id)
        : undefined,
      referral_code: row.referral_code ?? undefined,
      first_seen_at: row.first_seen_at ?? undefined,
      last_seen_at: row.last_seen_at ?? undefined,
      consent_granted: row.consent_granted ?? false,
      steps_reached: row.steps_reached ?? [],
      step_trail: Array.isArray(row.step_trail) ? row.step_trail : [],
    }));
  }

  async resolveCode(code: string): Promise<string | null> {
    const rawCode = code.trim();
    try {
      if (rawCode.length === 24 && Types.ObjectId.isValid(rawCode)) {
        const rows = await this.prisma.$queryRaw<Array<{ id: string }>>(
          pgSql`SELECT id FROM ${this.usersTable}
                WHERE id = ${rawCode.toLowerCase()}
                LIMIT 1`,
        );
        return rows[0]?.id ?? null;
      }
      const normalized = normalizeReferralCode(rawCode);
      if (!normalized) return null;
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>(
        pgSql`SELECT id FROM ${this.usersTable}
              WHERE referral_code = ${normalized} AND referral_code COLLATE "C" > ''
              LIMIT 1`,
      );
      return rows[0]?.id ?? null;
    } catch {
      return null;
    }
  }

  async readReferredBy(userId: string): Promise<string | null> {
    const hex = toObjectIdHex(userId);
    if (!hex) return null;
    const rows = await this.prisma.$queryRaw<
      Array<{ referred_by: string | null }>
    >(
      pgSql`SELECT referred_by FROM ${this.usersTable}
            WHERE id = ${hex}
            LIMIT 1`,
    );
    const referredBy = rows[0]?.referred_by;
    return typeof referredBy === 'string' ? referredBy : null;
  }

  async setInviterIfUnset(
    friendId: Types.ObjectId,
    inviterId: string,
  ): Promise<boolean> {
    const updated = await this.prisma.$executeRaw(
      pgSql`UPDATE ${this.usersTable}
            SET referred_by = ${inviterId}
            WHERE id = ${friendId.toHexString()}
              AND (referred_by IS NULL OR referred_by = '')`,
    );
    return updated > 0;
  }

  async upsertQuestOutboxRepaired(
    doc: Record<string, unknown>,
  ): Promise<boolean> {
    const id = toObjectIdHex(doc._id) ?? new Types.ObjectId().toHexString();
    const sourceType = String(doc.source_type ?? '');
    const sourceEventId = String(doc.source_event_id ?? '');
    const occurredAt =
      doc.occurred_at instanceof Date ? doc.occurred_at : new Date();
    const userId = toObjectIdHex(doc.user_id) ?? '';
    const referrerId = toObjectIdHex(doc.referrer_id);
    await this.prisma.$executeRaw(
      pgSql`INSERT INTO ${this.outboxTable}
              (id, source_type, source_event_id, user_id, referrer_id, occurred_at, payload)
            VALUES (
              ${id},
              ${sourceType},
              ${sourceEventId},
              ${userId},
              ${referrerId},
              ${occurredAt.toISOString()}::timestamptz,
              ${JSON.stringify(doc)}::jsonb
            )
            ON CONFLICT (source_type, source_event_id) DO NOTHING`,
    );
    return true;
  }

  async createApprovedClaim(doc: Record<string, unknown>): Promise<void> {
    const id = toObjectIdHex(doc._id) ?? new Types.ObjectId().toHexString();
    const claimantId = toObjectIdHex(doc.claimant_id) ?? '';
    const inviterId = toObjectIdHex(doc.inviter_id) ?? '';
    const decidedAt =
      doc.decided_at instanceof Date ? doc.decided_at : new Date();
    const decidedBy = String(doc.decided_by ?? 'auto');
    const evidence = String(doc.evidence ?? '');
    const referralCode =
      typeof doc.referral_code === 'string' ? doc.referral_code : null;
    const status = String(doc.status ?? 'approved');

    await this.prisma.$executeRaw(
      pgSql`INSERT INTO ${this.claimsTable}
              (id, claimant_id, inviter_id, decided_at, decided_by, evidence, referral_code, status)
            VALUES (
              ${id},
              ${claimantId},
              ${inviterId},
              ${decidedAt.toISOString()}::timestamptz,
              ${decidedBy},
              ${evidence},
              ${referralCode},
              ${status}
            )`,
    );
  }

  async distinctConvertedUserIds(): Promise<Types.ObjectId[]> {
    const rows = await this.prisma.$queryRaw<
      Array<{ converted_user_id: string }>
    >(
      pgSql`SELECT DISTINCT converted_user_id
            FROM ${this.visitsTable}
            WHERE converted_user_id IS NOT NULL`,
    );
    return rows
      .map((row) => toObjectIdHex(row.converted_user_id))
      .filter((hex): hex is string => hex !== null)
      .map((hex) => new Types.ObjectId(hex));
  }

  async friendState(friendId: Types.ObjectId): Promise<ReconcileFriendState> {
    const hex = friendId.toHexString();
    const [members, activations, conversions] = await Promise.all([
      this.prisma.$queryRaw<Array<{ verified_phone_e164: string | null }>>(
        pgSql`SELECT verified_phone_e164 FROM ${this.usersTable}
              WHERE id = ${hex}
              LIMIT 1`,
      ),
      this.prisma.$queryRaw<Array<{ id: string }>>(
        pgSql`SELECT id FROM ${this.reservationsTable}
              WHERE user_id = ${hex}
                AND status IN ('provider_succeeded', 'committed')
              LIMIT 1`,
      ),
      this.prisma.$queryRaw<Array<{ id: string }>>(
        pgSql`SELECT id FROM ${this.conversionsTable}
              WHERE user_id = ${hex}
                AND conversion_status IN ('approved', 'paid')
              LIMIT 1`,
      ),
    ]);

    return {
      activated: activations.length > 0,
      conversionApproved: conversions.length > 0,
      phoneVerified: Boolean(members[0]?.verified_phone_e164),
    };
  }

  async recordReferralMemberStep(input: {
    now?: Date;
    step: ReferralMemberStep;
    userId: Types.ObjectId;
  }): Promise<void> {
    if (!isReferralMemberStep(input.step)) return;
    const now = input.now ?? new Date();
    const hex = input.userId.toHexString();

    try {
      const rows = await this.prisma.$queryRaw<VisitRow[]>(
        pgSql`SELECT id, converted_user_id, referral_code,
                     ${raw(utcCol('first_seen_at'))},
                     ${raw(utcCol('last_seen_at'))},
                     consent_granted, steps_reached, step_trail
              FROM ${this.visitsTable}
              WHERE converted_user_id = ${hex}`,
      );
      if (rows.length === 0) return;

      const alreadyReached = rows.some(
        (row) =>
          Array.isArray(row.steps_reached) &&
          row.steps_reached.includes(input.step),
      );

      for (const row of rows) {
        const steps = Array.isArray(row.steps_reached)
          ? row.steps_reached.includes(input.step)
            ? row.steps_reached
            : [...row.steps_reached, input.step]
          : [input.step];
        const trail = Array.isArray(row.step_trail) ? [...row.step_trail] : [];
        if (row.consent_granted === true) {
          trail.push({ step: input.step, at: now.toISOString() });
        }
        const trimmedTrail = trail.slice(-REFERRAL_VISIT_TRAIL_CAP);

        await this.prisma.$executeRaw(
          pgSql`UPDATE ${this.visitsTable}
                SET steps_reached = ${steps}::text[],
                    last_seen_at = ${now.toISOString()}::timestamptz,
                    step_trail = ${JSON.stringify(trimmedTrail)}::jsonb
                WHERE id = ${row.id}`,
        );
      }

      if (!alreadyReached) {
        const day = bangkokDayKey(now);
        const dayRows = await this.prisma.$queryRaw<
          Array<{ step_counts: Record<string, number> | null }>
        >(
          pgSql`SELECT step_counts FROM ${this.funnelTable}
                WHERE day = ${day}
                LIMIT 1`,
        );
        const existingCounts = dayRows[0]?.step_counts ?? {};
        const nextCounts = {
          ...existingCounts,
          [input.step]: (existingCounts[input.step] ?? 0) + 1,
        };
        await this.prisma.$executeRaw(
          pgSql`INSERT INTO ${this.funnelTable} (day, step_counts)
                VALUES (${day}, ${JSON.stringify(nextCounts)}::jsonb)
                ON CONFLICT (day) DO UPDATE
                SET step_counts = ${JSON.stringify(nextCounts)}::jsonb`,
        );
      }
    } catch {
      // Never throws: funnel writes must not break member flows.
    }
  }
}
