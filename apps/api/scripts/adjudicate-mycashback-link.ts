/**
 * adjudicate-mycashback-link — record ONE operator ownership decision.
 *
 * #1468. The #810 backfill left a residual it cannot resolve. Measured on
 * production: 774 users scanned, 407 linked and working, 345 with no candidate,
 * and 20 stranded holding 16,843.59 THB. Every one of the 20 falls in an
 * operator-only bucket — `resolve-mycashback-link-gaps.ts` recovers ZERO of them,
 * because there is no deterministic evidence of ownership to act on.
 *
 * The reported case is the shape of it: two GoGoCash accounts on one recycled
 * Thai mobile, both claiming an account holding 220.87 THB, no settled
 * withdrawal either way. A matcher would pick whichever row it read first. That
 * is the #810 defect, and it is why nothing here infers anything.
 *
 * So the operator names BOTH sides and this records the decision. The admin
 * withdraw modal has been telling them to "link it to a user before releasing a
 * payout" while no code path in the monorepo could do it.
 *
 * Reads MONGO_URI. Dry run by default.
 *
 *   npm run adjudicate:mycashback-link -- --user <24hex> --account <24hex> \
 *     --reason "verified via MyCashback registration email 2026-08-04"
 *   ... --apply        # writes, requires MYCASHBACK_ADJUDICATION_ENABLED=true
 *
 * WHY ITS OWN SWITCH, not MYCASHBACK_ACCOUNT_LINKING_ENABLED: that flag closes
 * MEMBER self-linking, a commitment published in the Terms of Service on
 * 2 August 2026 ("New MyCashBack account linking is closed"). Recording a
 * verified pre-existing ownership decision is a different act, and
 * mycashback-linking-availability.ts already states existing links and their
 * history sit outside that gate. Conflating them would either reopen member
 * linking or leave stranded funds permanently unreachable.
 */
import { HttpException } from '@nestjs/common';
import mongoose, { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  pgSql,
  pgTable,
  toPgExecutor,
} from '../src/data-access/postgres/pg-sql';
import { sqlStateOf } from '../src/data-access/postgres/transaction-retry';
import { User, UserSchema } from '../src/user/schemas/user.schema';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from '../src/user/schemas/user-my-cashback.schema';
import {
  Withdraw,
  WithdrawSchema,
} from '../src/withdraw/schemas/withdraw.schema';
import { adjudicateMyCashbackLink } from '../src/user/mycashback-adjudication';
import {
  MYCASHBACK_OBJECT_ID,
  observeMyCashbackAccount,
  type MyCashbackObservationModels,
} from '../src/user/mycashback-adjudication-observations';
import { maskTail } from '../src/user/mycashback-backfill-claims';
import {
  assertMyCashbackLinkSubject,
  writeAdjudicatedLink,
} from '../src/user/mycashback-link-subject';
import { createMongoMyCashbackLinkSubjectStore } from '../src/user/mycashback-link-subject.mongo.adapter';
import { sumMyCashbackThb } from '../src/user/mycashback-link-gaps';
import { SETTLED_WITHDRAW_STATUSES } from '../src/user/mycashback-withdraw-history';
import {
  createScriptPgPool,
  describePgTarget,
  normalizeHexId,
  resolveScriptDataStore,
  withPgTransaction,
} from './pg-script-client';

const TAG = '[adjudicate-mycashback-link]';
const OBJECT_ID = MYCASHBACK_OBJECT_ID;

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

// claimantPhoneVariants and the evidence reads live in
// src/user/mycashback-adjudication-observations.ts, shared with the admin
// Contested screen (#2889).

/** The three collections one adjudication reads, and the one it writes. */
export type AdjudicationModels = {
  users: Model<User>;
  accounts: Model<UserMyCashback>;
  withdraws: Model<Withdraw>;
};

type AdjudicationLog = Pick<Console, 'log' | 'error'>;

/** An HttpException's words (a refusal), or rethrows anything else. */
function refusalWords(error: unknown): string {
  if (error instanceof HttpException) return error.message;
  throw error;
}

/**
 * One adjudication once the arguments are checked: the reads, the verdict
 * and, with `apply`, the fenced write. Returns the exit code: 0 when it is
 * done (or a permitted dry run), 1 when it is refused or nothing is found.
 * Exported so its spec runs the script's own path on fakes.
 */
export async function adjudicate(
  models: AdjudicationModels,
  input: { userId: string; accountId: string; reason: string; apply: boolean },
  log: AdjudicationLog = console,
): Promise<number> {
  const { userId, accountId, reason, apply } = input;
  const accountOid = new Types.ObjectId(accountId);
  const user = await models.users.findById(userId).lean();
  const account = await models.accounts.findById(accountOid).lean();

  if (!user) {
    log.error(`${TAG} user ${userId} not found. Aborting.`);
    return 1;
  }
  if (!account) {
    log.error(`${TAG} MyCashback account ${accountId} not found. Aborting.`);
    return 1;
  }
  // #4786: the admin Link's refusals, in its words: an erased member, then
  // one who asked for deletion.
  try {
    assertMyCashbackLinkSubject(user);
  } catch (error) {
    log.error(`${TAG} REFUSED: ${refusalWords(error)}`);
    return 1;
  }

  // Shared with the admin Contested screen (#2889): the same evidence, read
  // the same way. Other claimants are reported so the operator sees who loses
  // by this decision — NEVER used to choose, only ever to warn.
  const observation = await observeMyCashbackAccount(
    {
      users: models.users,
      accounts: models.accounts,
      withdraws: models.withdraws,
    } as unknown as MyCashbackObservationModels,
    accountId,
  );
  const otherClaimants = observation.contactClaimantUserIds
    .filter((id) => id !== String(user._id))
    .map((id) => ({ _id: id }));
  const owner = observation.ownerUserId
    ? { _id: observation.ownerUserId }
    : null;
  const settledOwnerUserIds = observation.settledOwnerUserIds;

  log.log(`${TAG} subject`);
  log.log(`   user     ${userId} mobile=${maskTail(user.mobile)}`);
  log.log(
    `   account  ${accountId} buyerId=${account.buyerId ?? '(none)'} thb=${sumMyCashbackThb(account.balance).toFixed(2)}`,
  );
  log.log(`   reason   ${reason.trim()}`);

  const verdict = adjudicateMyCashbackLink({
    userId,
    accountId,
    userHasExistingLinks: (user.mycashback_linked_ids ?? []).length > 0,
    accountOwnerUserId: owner ? String(owner._id) : null,
    settledOwnerUserIds,
    otherClaimantUserIds: otherClaimants.map((row) => String(row._id)),
    erasedUserIds: observation.erasedUserIds,
  });

  if ('refusal' in verdict) {
    log.error(`${TAG} REFUSED (${verdict.refusal})`);
    log.error(`   ${verdict.message}`);
    return 1;
  }

  for (const warning of verdict.warnings) {
    log.log(`${TAG} ! ${warning}`);
  }

  if (!apply) {
    log.log(
      `${TAG} DRY RUN — permitted, nothing written. Re-run with --apply (and MYCASHBACK_ADJUDICATION_ENABLED=true) to record it.`,
    );
    return 0;
  }

  // The admin Link's fence (`writeAdjudicatedLink`): only onto an EMPTY link
  // set, so a link acquired mid-run is never overwritten (the unique partial
  // index rejects a second user taking the same account), and (#4786) never
  // onto a member erased or deleting since the read.
  let written: 'linked' | 'user_gained_link';
  try {
    written = await writeAdjudicatedLink(
      createMongoMyCashbackLinkSubjectStore(models.users),
      {
        userId: user._id,
        accountId: accountOid,
        linkedBy: `admin:adjudication:${reason.trim().slice(0, 120)}`,
      },
    );
  } catch (error) {
    log.error(`${TAG} REFUSED: ${refusalWords(error)} Nothing was written.`);
    return 1;
  }

  if (written === 'linked') {
    log.log(`${TAG} LINKED user=${userId} account=${accountId}`);
    log.log(
      `${TAG} reversible: clear mycashback_linked_ids and set mycashback_link_released_at.`,
    );
    return 0;
  }
  log.error(
    `${TAG} user gained a link mid-run; nothing written. Re-check and retry.`,
  );
  return 1;
}

async function writeAdjudicatedLinkPg(
  pool: Pool,
  input: {
    userId: Types.ObjectId;
    accountId: Types.ObjectId;
    linkedBy: string;
  },
): Promise<'linked' | 'user_gained_link'> {
  const userHex = normalizeHexId(input.userId.toHexString(), 'userId');
  const accountHex = normalizeHexId(input.accountId.toHexString(), 'accountId');
  const usersTable = pgTable('users');
  const linksTable = pgTable('user_mycashback_links');

  return withPgTransaction(pool, async (client) => {
    const db = toPgExecutor(client);
    const current = await db.queryOne<{
      id: string;
      anonymized_at: Date | null;
      deletion_requested_at: Date | null;
      mycashback_linked_ids_raw: unknown;
    }>(pgSql`
      SELECT
        id,
        anonymized_at,
        deletion_requested_at,
        mycashback_linked_ids_raw
      FROM ${usersTable}
      WHERE id = ${userHex}
      FOR UPDATE
    `);
    if (!current) return 'user_gained_link';
    assertMyCashbackLinkSubject(current);

    const hasNonEmptyRawLinks =
      current.mycashback_linked_ids_raw !== null &&
      (!Array.isArray(current.mycashback_linked_ids_raw) ||
        current.mycashback_linked_ids_raw.length > 0);
    if (hasNonEmptyRawLinks) {
      return 'user_gained_link';
    }

    const existingLinks = await db.queryOne<{ has_link: boolean }>(pgSql`
      SELECT EXISTS (
        SELECT 1 FROM ${linksTable} WHERE user_id = ${userHex}
      ) AS has_link
    `);
    if (existingLinks?.has_link) {
      return 'user_gained_link';
    }

    try {
      await db.execute(pgSql`
        INSERT INTO ${linksTable} (user_id, array_index, mycashback_id)
        VALUES (${userHex}, 0, ${accountHex})
      `);
    } catch (error) {
      if (sqlStateOf(error) === '23505') {
        throw new HttpException(
          'This MyCashback account is already linked to another user.',
          409,
        );
      }
      throw error;
    }

    const nowIso = new Date().toISOString();
    const updated = await db.execute(pgSql`
      UPDATE ${usersTable}
      SET mycashback_linked_at = ${nowIso}::timestamptz,
          mycashback_linked_by = ${input.linkedBy},
          mycashback_linked_ids_kind = 'array',
          mycashback_linked_ids_raw = NULL,
          updated_at = ${nowIso}::timestamptz,
          stored_null_keys = NULLIF(
            array_remove(
              array_remove(
                array_remove(COALESCE(stored_null_keys, '{}'), 'mycashback_linked_ids'),
                'mycashback_linked_at'
              ),
              'mycashback_linked_by'
            ),
            '{}'
          )
      WHERE id = ${userHex}
        AND anonymized_at IS NULL
        AND deletion_requested_at IS NULL
    `);
    if (updated !== 1) {
      throw new Error(
        'Failed to update user link metadata during adjudication.',
      );
    }
    return 'linked';
  });
}

function createPgObservationModels(pool: Pool): {
  users: MyCashbackObservationModels['users'] & {
    findSubject(id: string): Promise<{
      _id: Types.ObjectId;
      mobile?: string | null;
      anonymized_at?: Date | null;
      deletion_requested_at?: Date | null;
      mycashback_linked_ids?: Types.ObjectId[];
    } | null>;
  };
  accounts: MyCashbackObservationModels['accounts'] & {
    findSubject(id: string): Promise<{
      _id: Types.ObjectId;
      buyerId?: string | null;
      phoneNumber?: string | null;
      email?: string | null;
      balance?: Array<{ amount?: number | null; currency?: string | null }>;
    } | null>;
  };
  withdraws: MyCashbackObservationModels['withdraws'];
} {
  const db = toPgExecutor(pool);
  const usersTable = pgTable('users');
  const linksTable = pgTable('user_mycashback_links');
  const mcbTable = pgTable('user_mycashbacks');
  const balancesTable = pgTable('user_mycashback_balances');
  const withdrawsTable = pgTable('withdraws');

  const wrapLean = <T>(loader: () => Promise<T>) => ({
    select: () => wrapLean(loader),
    lean: loader,
  });

  const loadUserSubject = async (id: string) => {
    const userHex = normalizeHexId(id, 'userId');
    const row = await db.queryOne<{
      id: string;
      mobile: string | null;
      anonymized_at: Date | null;
      deletion_requested_at: Date | null;
      mycashback_linked_ids_raw: unknown;
    }>(pgSql`
      SELECT
        id,
        mobile,
        anonymized_at,
        deletion_requested_at,
        mycashback_linked_ids_raw
      FROM ${usersTable}
      WHERE id = ${userHex}
      LIMIT 1
    `);
    if (!row) return null;
    const links = await db.query<{ mycashback_id: string }>(pgSql`
      SELECT mycashback_id
      FROM ${linksTable}
      WHERE user_id = ${userHex}
      ORDER BY array_index ASC
    `);
    const linkedIds: Types.ObjectId[] = links.map(
      (l) => new Types.ObjectId(l.mycashback_id),
    );
    if (
      linkedIds.length === 0 &&
      row.mycashback_linked_ids_raw !== null &&
      row.mycashback_linked_ids_raw !== undefined
    ) {
      if (Array.isArray(row.mycashback_linked_ids_raw)) {
        for (const entry of row.mycashback_linked_ids_raw) {
          const hex = typeof entry === 'string' ? entry.trim() : '';
          if (OBJECT_ID.test(hex)) {
            linkedIds.push(new Types.ObjectId(hex));
          } else if (entry !== null && entry !== undefined) {
            throw new Error(
              'User carries an unreadable raw mycashback_linked_ids entry.',
            );
          }
        }
      } else {
        throw new Error(
          'User carries a non-array raw mycashback_linked_ids value.',
        );
      }
    }
    return {
      _id: new Types.ObjectId(row.id),
      mobile: row.mobile,
      anonymized_at: row.anonymized_at,
      deletion_requested_at: row.deletion_requested_at,
      mycashback_linked_ids: linkedIds,
    };
  };

  const loadAccountSubject = async (id: string) => {
    const accountHex = normalizeHexId(id, 'accountId');
    const row = await db.queryOne<{
      id: string;
      buyer_id: string | null;
      phone_number: string | null;
      email: string | null;
    }>(pgSql`
      SELECT id, buyer_id, phone_number, email
      FROM ${mcbTable}
      WHERE id = ${accountHex}
      LIMIT 1
    `);
    if (!row) return null;
    const balanceRows = await db.query<{
      amount: string | null;
      currency: string | null;
    }>(pgSql`
      SELECT amount, currency
      FROM ${balancesTable}
      WHERE user_mycashback_id = ${accountHex}
      ORDER BY array_index ASC
    `);
    return {
      _id: new Types.ObjectId(row.id),
      buyerId: row.buyer_id,
      phoneNumber: row.phone_number,
      email: row.email,
      balance: balanceRows.map((b) => ({
        amount: b.amount === null ? undefined : Number(b.amount),
        currency: b.currency ?? undefined,
      })),
    };
  };

  return {
    users: {
      findSubject: loadUserSubject,
      findById: (id) => wrapLean(() => loadUserSubject(String(id))),
      findOne: (filter) =>
        wrapLean(async () => {
          const linked = filter.mycashback_linked_ids;
          if (linked !== undefined) {
            const hex = normalizeHexId(String(linked), 'accountId');
            const row = await db.queryOne<{ user_id: string }>(pgSql`
              SELECT user_id FROM ${linksTable}
              WHERE mycashback_id = ${hex}
              LIMIT 1
            `);
            return row ? { _id: new Types.ObjectId(row.user_id) } : null;
          }
          return null;
        }),
      find: (filter) =>
        wrapLean(async () => {
          if (Array.isArray(filter.$or)) {
            const phones = new Set<string>();
            let emailRegexPattern: string | null = null;
            for (const branch of filter.$or as Array<Record<string, unknown>>) {
              const mobileClause = branch.mobile as
                { $in?: string[] } | undefined;
              if (mobileClause?.$in) {
                for (const p of mobileClause.$in) phones.add(String(p));
              }
              const verifiedClause = branch.verified_phone_e164 as
                { $in?: string[] } | undefined;
              if (verifiedClause?.$in) {
                for (const p of verifiedClause.$in) phones.add(String(p));
              }
              const emailClause = branch.email as
                { $regex?: string } | undefined;
              if (typeof emailClause?.$regex === 'string') {
                emailRegexPattern = emailClause.$regex;
              }
            }
            const phoneList = [...phones];
            if (phoneList.length === 0 && emailRegexPattern === null) return [];
            const predicates = [
              ...(phoneList.length > 0
                ? [
                    pgSql`mobile = ANY(${phoneList}::text[])`,
                    pgSql`verified_phone_e164 = ANY(${phoneList}::text[])`,
                  ]
                : []),
              ...(emailRegexPattern !== null
                ? [pgSql`email ~* ${emailRegexPattern}`]
                : []),
            ];
            let where = predicates[0];
            for (let i = 1; i < predicates.length; i += 1) {
              where = pgSql`${where} OR ${predicates[i]}`;
            }
            const matched = await db.query<{ id: string }>(pgSql`
              SELECT id FROM ${usersTable} WHERE ${where}
            `);
            return matched.map((r) => ({ _id: new Types.ObjectId(r.id) }));
          }

          const idIn = (filter._id as { $in?: unknown[] } | undefined)?.$in;
          if (Array.isArray(idIn)) {
            const hexes = idIn.map((v) => normalizeHexId(String(v), 'userId'));
            if (hexes.length === 0) return [];
            const matched = await db.query<{ id: string }>(pgSql`
              SELECT id FROM ${usersTable}
              WHERE id = ANY(${hexes}::text[])
                AND anonymized_at IS NOT NULL
            `);
            return matched.map((r) => ({ _id: new Types.ObjectId(r.id) }));
          }
          return [];
        }),
    },
    accounts: {
      findSubject: loadAccountSubject,
      findById: (id) => wrapLean(() => loadAccountSubject(String(id))),
    },
    withdraws: {
      aggregate: async (pipeline) => {
        const matchStage = pipeline.find((s) => '$match' in s) as
          { $match?: { mycashback_id?: { $in?: unknown[] } } } | undefined;
        const candidates = matchStage?.$match?.mycashback_id?.$in ?? [];
        const accountHex = candidates
          .map((v) => String(v).toLowerCase())
          .find((v) => OBJECT_ID.test(v));
        if (!accountHex) return [];
        const statuses = [...SETTLED_WITHDRAW_STATUSES];
        const rows = await db.query<{
          user_id: string;
          currency: string | null;
          statuses: string[];
          withdraw_count: number;
          amount_net: string;
        }>(pgSql`
          SELECT
            user_id,
            COALESCE(currency, '') AS currency,
            ARRAY_AGG(DISTINCT status) AS statuses,
            COUNT(*)::int AS withdraw_count,
            COALESCE(SUM(amount_net), 0)::text AS amount_net
          FROM ${withdrawsTable}
          WHERE status = ANY(${statuses}::text[])
            AND mycashback_id IS NOT NULL
            AND mycashback_id @> ARRAY[${accountHex}]::text[]
          GROUP BY user_id, COALESCE(currency, '')
        `);
        return rows.map((row) => ({
          userId: row.user_id,
          mycashbackId: accountHex,
          currency: row.currency ?? '',
          statuses: row.statuses ?? [],
          withdrawCount: Number(row.withdraw_count),
          amountNet: Number(row.amount_net),
        }));
      },
    },
  };
}

/**
 * Postgres equivalent of {@link adjudicate}, sharing 100% of observation,
 * verdict, refusal, and link-fence semantics.
 */
export async function adjudicatePg(
  pool: Pool,
  input: { userId: string; accountId: string; reason: string; apply: boolean },
  log: AdjudicationLog = console,
): Promise<number> {
  const { userId, accountId, reason, apply } = input;
  const models = createPgObservationModels(pool);
  const user = await models.users.findSubject(userId);
  const account = await models.accounts.findSubject(accountId);

  if (!user) {
    log.error(`${TAG} user ${userId} not found. Aborting.`);
    return 1;
  }
  if (!account) {
    log.error(`${TAG} MyCashback account ${accountId} not found. Aborting.`);
    return 1;
  }
  try {
    assertMyCashbackLinkSubject(user);
  } catch (error) {
    log.error(`${TAG} REFUSED: ${refusalWords(error)}`);
    return 1;
  }

  const observation = await observeMyCashbackAccount(models, accountId);
  const otherClaimants = observation.contactClaimantUserIds
    .filter((id) => id !== String(user._id))
    .map((id) => ({ _id: id }));
  const owner = observation.ownerUserId
    ? { _id: observation.ownerUserId }
    : null;

  log.log(`${TAG} subject`);
  log.log(`   user     ${userId} mobile=${maskTail(user.mobile)}`);
  log.log(
    `   account  ${accountId} buyerId=${account.buyerId ?? '(none)'} thb=${sumMyCashbackThb(account.balance).toFixed(2)}`,
  );
  log.log(`   reason   ${reason.trim()}`);

  const verdict = adjudicateMyCashbackLink({
    userId,
    accountId,
    userHasExistingLinks: (user.mycashback_linked_ids ?? []).length > 0,
    accountOwnerUserId: owner ? String(owner._id) : null,
    settledOwnerUserIds: observation.settledOwnerUserIds,
    otherClaimantUserIds: otherClaimants.map((row) => String(row._id)),
    erasedUserIds: observation.erasedUserIds,
  });

  if ('refusal' in verdict) {
    log.error(`${TAG} REFUSED (${verdict.refusal})`);
    log.error(`   ${verdict.message}`);
    return 1;
  }

  for (const warning of verdict.warnings) {
    log.log(`${TAG} ! ${warning}`);
  }

  if (!apply) {
    log.log(
      `${TAG} DRY RUN — permitted, nothing written. Re-run with --apply (and MYCASHBACK_ADJUDICATION_ENABLED=true) to record it.`,
    );
    return 0;
  }

  let written: 'linked' | 'user_gained_link';
  try {
    written = await writeAdjudicatedLinkPg(pool, {
      userId: user._id,
      accountId: account._id,
      linkedBy: `admin:adjudication:${reason.trim().slice(0, 120)}`,
    });
  } catch (error) {
    log.error(`${TAG} REFUSED: ${refusalWords(error)} Nothing was written.`);
    return 1;
  }

  if (written === 'linked') {
    log.log(`${TAG} LINKED user=${userId} account=${accountId}`);
    log.log(
      `${TAG} reversible: clear mycashback_linked_ids and set mycashback_link_released_at.`,
    );
    return 0;
  }
  log.error(
    `${TAG} user gained a link mid-run; nothing written. Re-check and retry.`,
  );
  return 1;
}

function readArg(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? undefined : argv[index + 1];
}

export async function runAdjudicateCli(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
  log: AdjudicationLog = console,
  deps: { connectPg?: (uri: string) => Promise<Pool> } = {},
): Promise<number> {
  const apply = argv.includes('--apply');
  const userId = readArg(argv, 'user') ?? arg('user');
  const accountId = readArg(argv, 'account') ?? arg('account');
  const reason = readArg(argv, 'reason') ?? arg('reason');

  if (!userId || !OBJECT_ID.test(userId)) {
    log.error(`${TAG} --user must be a 24-hex ObjectId. Aborting.`);
    return 2;
  }
  if (!accountId || !OBJECT_ID.test(accountId)) {
    log.error(`${TAG} --account must be a 24-hex ObjectId. Aborting.`);
    return 2;
  }
  // The reason IS the audit trail. A contested link with no recorded basis is
  // indistinguishable from a guess six months from now.
  if (!reason || reason.trim().length < 10) {
    log.error(
      `${TAG} --reason is required (>=10 chars): what verified this ownership? Aborting.`,
    );
    return 2;
  }
  if (apply && env.MYCASHBACK_ADJUDICATION_ENABLED !== 'true') {
    log.error(
      `${TAG} --apply requires MYCASHBACK_ADJUDICATION_ENABLED=true. Aborting.`,
    );
    return 2;
  }

  const store = resolveScriptDataStore(env);
  if (store === 'postgres') {
    const pgUri = env.POSTGRES_URL?.trim();
    const target = describePgTarget(pgUri);
    log.log(
      `${TAG} connecting (${apply ? 'APPLY' : 'DRY RUN'}) target=${target.target}…`,
    );
    const pool = deps.connectPg
      ? await deps.connectPg(pgUri!)
      : createScriptPgPool(pgUri!, {
          applicationName: 'adjudicate-mycashback-link',
        });
    try {
      return await adjudicatePg(
        pool,
        { userId, accountId, reason, apply },
        log,
      );
    } finally {
      await pool.end().catch(() => undefined);
    }
  }

  const mongoUri = env.MONGO_URI;
  if (!mongoUri) {
    log.error(`${TAG} MONGO_URI is not set. Aborting.`);
    return 1;
  }

  log.log(`${TAG} connecting (${apply ? 'APPLY' : 'DRY RUN'})…`);
  await mongoose.connect(mongoUri);
  try {
    const UserModel = (mongoose.models[User.name] ??
      mongoose.model(User.name, UserSchema)) as Model<User>;
    const MyCashbackModel = (mongoose.models[UserMyCashback.name] ??
      mongoose.model(
        UserMyCashback.name,
        UserMyCashbackSchema,
      )) as Model<UserMyCashback>;
    const WithdrawModel = (mongoose.models[Withdraw.name] ??
      mongoose.model(Withdraw.name, WithdrawSchema)) as Model<Withdraw>;

    return await adjudicate(
      { users: UserModel, accounts: MyCashbackModel, withdraws: WithdrawModel },
      { userId, accountId, reason, apply },
      log,
    );
  } finally {
    await mongoose.disconnect().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const code = await runAdjudicateCli(process.argv.slice(2), process.env);
  if (code !== 0) process.exit(code);
}

// Only run when invoked directly, so the spec can import `adjudicate`.
if (process.argv[1]?.includes('adjudicate-mycashback-link')) {
  main().catch(async (err) => {
    console.error(`${TAG} failed:`, err);
    await mongoose.disconnect().catch(() => undefined);
    process.exit(1);
  });
}
