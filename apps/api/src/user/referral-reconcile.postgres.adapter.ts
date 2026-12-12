import { Types } from 'mongoose';

import { bangkokDayKey } from 'src/ads/rewarded-ads-day';
import { normalizeReferralCode } from 'src/common/referral-code';

import {
  empty,
  join,
  PG_INVITER_LINK_COLUMNS,
  pgInviterLink,
  type PgInviterLinkRow,
  pgSql,
  pgStoredMergePointer,
  pgTable,
  raw,
  toObjectIdHex,
  type UserPgPrisma,
  utcCol,
} from './pg-sql';
import { pgInviterSetSql } from './inviter-write-pg.helpers';
import type { InviterRow } from './referral-chain';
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
  converted_at: Date | null;
  referral_code: string | null;
  device: string | null;
  first_seen_at: Date | null;
  last_seen_at: Date | null;
  consent_granted: boolean | null;
  steps_reached: string[] | null;
  trail: unknown;
}

interface UserRow {
  id: string;
  created_at: Date | null;
  referred_by: string | null;
  merged_into_user_id: string | null;
  merged_into_user_id_raw: unknown;
  stored_null_keys: string[] | null;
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
    this.visitsTable = pgTable('referralvisits', schema);
    this.claimsTable = pgTable('referralclaims', schema);
    this.funnelTable = pgTable('referralfunneldays', schema);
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
    // A closed (merged) member is left out before the LIMIT (#9000), as the
    // MongoDB read's `NO_MERGE_POINTER` does: an id, or any pointer the import
    // kept raw (an array included).
    // The repair never writes to one, so it would hold the same place every
    // night.
    const rows = await this.prisma.$queryRaw<UserRow[]>(
      pgSql`SELECT id, ${raw(utcCol('created_at'))}, referred_by,
                   merged_into_user_id, merged_into_user_id_raw,
                   stored_null_keys
            FROM ${this.usersTable}
            WHERE id IN (${join(hexIds)})
              AND (referred_by IS NULL OR referred_by = '')
              AND referred_by_raw IS NULL
              AND merged_into_user_id IS NULL
              AND merged_into_user_id_raw IS NULL
            ${limitClause}`,
    );
    return rows.map((row) => ({
      _id: new Types.ObjectId(row.id),
      createdAt: row.created_at ?? undefined,
      referred_by: row.referred_by,
      // As stored, so the repair's own check still sees one (#9000).
      ...pgStoredMergePointer(row),
    }));
  }

  async findVisitsByConvertedUserId(
    friendId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    const rows = await this.prisma.$queryRaw<VisitRow[]>(
      pgSql`SELECT id, converted_user_id,
                   ${raw(utcCol('converted_at'))},
                   referral_code, device,
                   ${raw(utcCol('first_seen_at'))},
                   ${raw(utcCol('last_seen_at'))},
                   consent_granted, steps_reached, trail
            FROM ${this.visitsTable}
            WHERE converted_user_id = ${friendId.toHexString()}`,
    );
    return rows.map((row) => ({
      _id: row.id,
      converted_user_id: row.converted_user_id
        ? new Types.ObjectId(row.converted_user_id)
        : undefined,
      converted_at: row.converted_at ?? undefined,
      referral_code: row.referral_code ?? undefined,
      first_seen_at: row.first_seen_at ?? undefined,
      last_seen_at: row.last_seen_at ?? undefined,
      consent_granted: row.consent_granted ?? false,
      steps_reached: row.steps_reached ?? [],
      trail: Array.isArray(row.trail) ? row.trail : [],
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

  async readInviterLink(userId: string): Promise<InviterRow | null> {
    const hex = toObjectIdHex(userId);
    if (!hex) return null;
    const rows = await this.prisma.$queryRaw<PgInviterLinkRow[]>(
      pgSql`SELECT ${PG_INVITER_LINK_COLUMNS} FROM ${this.usersTable}
            WHERE id = ${hex}
            LIMIT 1`,
    );
    return rows[0] ? pgInviterLink(rows[0]) : null;
  }

  async setInviterIfUnset(
    friendId: Types.ObjectId,
    inviterId: string,
  ): Promise<boolean> {
    const updated = await this.prisma.$executeRaw(
      pgSql`UPDATE ${this.usersTable}
            SET ${pgInviterSetSql(inviterId)}
            WHERE id = ${friendId.toHexString()}
              AND (referred_by IS NULL OR referred_by = '')
              AND referred_by_raw IS NULL`,
    );
    return updated > 0;
  }

  async clearInviterIfStill(
    friendId: Types.ObjectId,
    inviterId: string,
  ): Promise<boolean> {
    const updated = await this.prisma.$executeRaw(
      pgSql`UPDATE ${this.usersTable}
            SET ${pgInviterSetSql(null)}
            WHERE id = ${friendId.toHexString()}
              AND referred_by = ${inviterId}
              AND referred_by_raw IS NULL`,
    );
    return updated > 0;
  }

  /**
   * The join-points row the nightly repair queues, stored as the MongoDB
   * adapter's `$setOnInsert: doc` stores it. The payload column holds the
   * document's own `payload`, because the consumer reads `user_id` and
   * `referrer_id` from it and nothing else (#9114). A document with no
   * payload object is refused before anything is written: its row would pay
   * nobody and spend the event id, so the repair could never queue it again.
   */
  async upsertQuestOutboxRepaired(
    doc: Record<string, unknown>,
  ): Promise<boolean> {
    const payload = doc.payload;
    if (
      payload === null ||
      typeof payload !== 'object' ||
      Array.isArray(payload)
    ) {
      throw new Error(
        'The repaired join-points row has no payload object, so nothing was queued.',
      );
    }
    const id = toObjectIdHex(doc._id) ?? new Types.ObjectId().toHexString();
    const sourceType = String(doc.source_type ?? '');
    const sourceEventId = String(doc.source_event_id ?? '');
    const aggregateId = String(
      doc.aggregate_id ?? toObjectIdHex(doc.user_id) ?? '',
    );
    const eventType = String(doc.event_type ?? 'referral_repaired');
    const transitionVersion =
      typeof doc.transition_version === 'number' &&
      Number.isInteger(doc.transition_version)
        ? doc.transition_version
        : 1;
    const occurredAt =
      doc.occurred_at instanceof Date ? doc.occurred_at : new Date();
    const status = String(doc.status ?? 'pending');
    const attempts =
      typeof doc.attempts === 'number' && Number.isInteger(doc.attempts)
        ? doc.attempts
        : 0;
    const availableAt =
      doc.available_at instanceof Date &&
      !Number.isNaN(doc.available_at.getTime())
        ? doc.available_at.toISOString()
        : null;
    // Stamped when written, as MongoDB's schema timestamps stamp the insert;
    // the drain takes the oldest row first by this time.
    const writtenAt = new Date().toISOString();
    await this.prisma.$executeRaw(
      pgSql`INSERT INTO ${this.outboxTable}
              (id, source_type, source_event_id, aggregate_id, event_type,
               transition_version, occurred_at, payload, status, attempts,
               available_at, created_at, updated_at)
            VALUES (
              ${id},
              ${sourceType},
              ${sourceEventId},
              ${aggregateId},
              ${eventType},
              ${transitionVersion},
              ${occurredAt.toISOString()}::timestamptz,
              ${JSON.stringify(payload)}::jsonb,
              ${status},
              ${attempts},
              ${availableAt}::timestamptz,
              ${writtenAt}::timestamptz,
              ${writtenAt}::timestamptz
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
    // Stamped when written, as MongoDB's schema timestamps stamp the insert.
    // The admin claim list orders by creation time, so a row without one
    // sorts last and shows no date (#9118).
    const writtenAt = new Date().toISOString();

    await this.prisma.$executeRaw(
      pgSql`INSERT INTO ${this.claimsTable}
              (id, claimant_id, inviter_id, decided_at, decided_by, evidence,
               referral_code, status, created_at, updated_at)
            VALUES (
              ${id},
              ${claimantId},
              ${inviterId},
              ${decidedAt.toISOString()}::timestamptz,
              ${decidedBy},
              ${evidence},
              ${referralCode},
              ${status},
              ${writtenAt}::timestamptz,
              ${writtenAt}::timestamptz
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
        pgSql`SELECT id, converted_user_id, referral_code, device,
                     ${raw(utcCol('first_seen_at'))},
                     ${raw(utcCol('last_seen_at'))},
                     consent_granted, steps_reached, trail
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
        const trail = Array.isArray(row.trail) ? [...row.trail] : [];
        if (row.consent_granted === true) {
          trail.push({ step: input.step, at: now.toISOString() });
        }
        const trimmedTrail = trail.slice(-REFERRAL_VISIT_TRAIL_CAP);

        await this.prisma.$executeRaw(
          pgSql`UPDATE ${this.visitsTable}
                SET steps_reached = ${steps}::text[],
                    last_seen_at = ${now.toISOString()}::timestamptz,
                    trail = ${JSON.stringify(trimmedTrail)}::jsonb
                WHERE id = ${row.id}`,
        );
      }

      if (!alreadyReached) {
        const day = bangkokDayKey(now);
        const device = rows[0].device ?? 'web';
        const consentGranted = rows[0].consent_granted === true;
        const newId = new Types.ObjectId().toHexString();
        await this.prisma.$executeRaw(
          pgSql`INSERT INTO ${this.funnelTable}
                  (id, day, device, step, consent_granted, count, created_at, updated_at)
                VALUES (
                  ${newId},
                  ${day},
                  ${device},
                  ${input.step},
                  ${consentGranted},
                  1,
                  ${now.toISOString()}::timestamptz,
                  ${now.toISOString()}::timestamptz
                )
                ON CONFLICT (day, device, step, consent_granted) DO UPDATE
                SET count = ${this.funnelTable}.count + 1,
                    updated_at = ${now.toISOString()}::timestamptz`,
        );
      }
    } catch {
      // Never throws: funnel writes must not break member flows.
    }
  }
}
