/**
 * Safe MyCashback link gap resolver runner (#1120).
 *
 * Complements `backfill-mycashback-links.ts` (#810), which only links users
 * whose legacy heuristic resolves to exactly ONE uncontested account. The
 * residual funded cohort — exclusive multi-candidate bundles, and contested
 * pairs decidable by settled withdraw history or phone-over-email — is handled
 * here via `resolveMyCashbackLinkGaps`.
 *
 * HISTORICAL AUDIT ONLY: apply mode is product-disabled. No flags (or
 * `--dry-run`) remains a zero-write preview for investigation. The source-owned
 * linking gate aborts before any database connection in apply mode.
 *
 * Never logs a full phone number or email — contacts are `maskTail`-reduced.
 *
 * Run:
 *   npm run resolve:mycashback-link-gaps:dry     # preview, writes nothing
 *   npm run resolve:mycashback-link-gaps:apply   # blocked by product policy
 * Reads MONGO_URI from the environment. Take a mongodump before APPLY.
 */

import 'dotenv/config';
import mongoose, { Model, PipelineStage, Types } from 'mongoose';
import type { Pool } from 'pg';
import { User, UserSchema } from '../src/user/schemas/user.schema';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from '../src/user/schemas/user-my-cashback.schema';
import {
  Withdraw,
  WithdrawSchema,
} from '../src/withdraw/schemas/withdraw.schema';
import { escapeRegexLiteral } from '../src/common/escape-regex';
import {
  maskTail,
  resolveLegacyMyCashbackCandidates,
} from '../src/user/mycashback-backfill-claims';
import type { LegacyMyCashbackLookup } from '../src/user/mycashback-backfill-claims';
import {
  resolveMyCashbackLinkGaps,
  sumMyCashbackThb,
  summarizeGapFunding,
  type GapUserScan,
} from '../src/user/mycashback-link-gaps';
import {
  SETTLED_WITHDRAW_STATUSES,
  buildSettledMyCashbackWithdrawPipeline,
  findMyCashbackHistoryConflict,
  formatMyCashbackHistoryConflict,
  indexSettledMyCashbackWithdraws,
} from '../src/user/mycashback-withdraw-history';
import type { SettledMyCashbackWithdrawRow } from '../src/user/mycashback-withdraw-history';
import { assertMyCashbackAccountLinkingEnabled } from '../src/user/mycashback-linking-availability';
import {
  isPostgresScriptStore,
  openScriptPgPool,
  pgAsNumber,
  pgScriptTable,
  redactPostgresSecrets,
} from './pg-script-pool';

/** Provenance stamped on every link this script creates (audit trail for #1120). */
const LINKED_BY = 'backfill:gap-resolve-1120';

type UserRow = {
  _id: Types.ObjectId;
  email?: string;
  mobile?: string;
  mycashback_linked_ids?: Types.ObjectId[] | null;
};

type MyCashbackRow = {
  _id: Types.ObjectId;
  buyerId?: string;
  balance?: { amount?: number; currency?: string }[];
};

function formatBalances(row: {
  balance?: { amount?: number; currency?: string }[];
}): string {
  const balances = Array.isArray(row.balance) ? row.balance : [];
  if (balances.length === 0) return 'no balance';
  const thb = sumMyCashbackThb(balances);
  const detail = balances
    .map((entry) => `${entry.amount ?? 0} ${entry.currency || 'THB'}`)
    .join(', ');
  return `${thb} THB {${detail}}`;
}

function legacyCandidateLookup(
  myCashbackModel: Model<UserMyCashback>,
): LegacyMyCashbackLookup<MyCashbackRow> {
  const projection = { _id: 1, buyerId: 1, balance: 1 } as const;
  return {
    findByPhone: async (variants) =>
      (await myCashbackModel
        .find({ phoneNumber: { $in: variants } }, projection)
        .lean()) as unknown as MyCashbackRow[],
    findByEmail: async (email) =>
      (await myCashbackModel
        .find(
          {
            email: { $regex: `^${escapeRegexLiteral(email)}$`, $options: 'i' },
          },
          projection,
        )
        .lean()) as unknown as MyCashbackRow[],
  };
}

type PostgresGapRow = {
  _id: string;
  buyerId?: string;
  balance: { amount?: number; currency?: string }[];
};

export async function runResolveMyCashbackLinkGapsPostgres(
  pool: Pool,
  options: { dryRun: boolean; now?: Date },
  schema?: string,
) {
  const { dryRun } = options;
  if (!dryRun) {
    assertMyCashbackAccountLinkingEnabled();
  }
  const usersTable = pgScriptTable('users', schema);
  const linksTable = pgScriptTable('user_mycashback_links', schema);
  const mycashbacksTable = pgScriptTable('user_mycashbacks', schema);
  const balancesTable = pgScriptTable('user_mycashback_balances', schema);
  const withdrawsTable = pgScriptTable('withdraws', schema);

  async function hydrateBalances(
    accounts: Array<{ id: string; buyer_id: string | null }>,
  ): Promise<PostgresGapRow[]> {
    if (accounts.length === 0) return [];
    const ids = accounts.map((a) => a.id);
    const { rows: balances } = await pool.query<{
      user_mycashback_id: string;
      amount: unknown;
      currency: string | null;
    }>(
      `SELECT user_mycashback_id, amount, currency
       FROM ${balancesTable}
       WHERE user_mycashback_id = ANY($1::text[])
       ORDER BY user_mycashback_id, array_index ASC`,
      [ids],
    );
    const byAccount = new Map<
      string,
      { amount?: number; currency?: string }[]
    >();
    for (const entry of balances) {
      const list = byAccount.get(entry.user_mycashback_id) ?? [];
      list.push({
        amount: pgAsNumber(entry.amount) ?? 0,
        currency: entry.currency ?? undefined,
      });
      byAccount.set(entry.user_mycashback_id, list);
    }
    return accounts.map((a) => ({
      _id: a.id,
      buyerId: a.buyer_id ?? undefined,
      balance: byAccount.get(a.id) ?? [],
    }));
  }

  const candidateLookup: LegacyMyCashbackLookup<PostgresGapRow> = {
    async findByPhone(variants) {
      if (variants.length === 0) return [];
      const { rows } = await pool.query<{
        id: string;
        buyer_id: string | null;
      }>(
        `SELECT id, buyer_id
         FROM ${mycashbacksTable}
         WHERE phone_number = ANY($1::text[])`,
        [variants],
      );
      return hydrateBalances(rows);
    },
    async findByEmail(email) {
      const { rows } = await pool.query<{
        id: string;
        buyer_id: string | null;
      }>(
        `SELECT id, buyer_id
         FROM ${mycashbacksTable}
         WHERE LOWER(email) = LOWER($1)`,
        [email],
      );
      return hydrateBalances(rows);
    },
  };

  let scanned = 0;
  let alreadyLinked = 0;
  let zero = 0;
  let historyConflict = 0;
  let wouldLink = 0;
  let linked = 0;
  let linkRaceSkipped = 0;
  let duplicateKeySkipped = 0;
  let errors = 0;
  const scans: GapUserScan[] = [];
  const thbByAccount = new Map<string, number>();
  const linkedAccountOwners = new Map<string, string>();
  const historyConflictReport: string[] = [];

  const { rows: userRows } = await pool.query<{
    id: string;
    email: string | null;
    mobile: string | null;
    mycashback_linked_ids: string[];
  }>(
    `SELECT u.id,
            u.email,
            u.mobile,
            COALESCE(
              array_agg(l.mycashback_id ORDER BY l.array_index)
              FILTER (WHERE l.mycashback_id IS NOT NULL),
              ARRAY[]::text[]
            ) AS mycashback_linked_ids
     FROM ${usersTable} u
     LEFT JOIN ${linksTable} l ON l.user_id = u.id
     GROUP BY u.id, u.email, u.mobile
     ORDER BY u.id ASC`,
  );

  for (const row of userRows) {
    scanned += 1;
    const userId = row.id;
    const linkedIds = Array.isArray(row.mycashback_linked_ids)
      ? row.mycashback_linked_ids
      : [];
    const isLinked = linkedIds.length > 0;

    if (isLinked) {
      alreadyLinked += 1;
      for (const id of linkedIds) {
        linkedAccountOwners.set(String(id), userId);
      }
    }

    const { candidates, matchedBy } = await resolveLegacyMyCashbackCandidates(
      {
        email: row.email ?? undefined,
        mobile: row.mobile ?? undefined,
      },
      candidateLookup,
    );

    for (const candidate of candidates) {
      thbByAccount.set(
        String(candidate._id),
        sumMyCashbackThb(candidate.balance),
      );
    }

    if (candidates.length === 0) {
      zero += 1;
      scans.push({
        userId,
        matchedBy: 'none',
        maskedMobile: maskTail(row.mobile ?? undefined),
        maskedEmail: maskTail(row.email ?? undefined),
        alreadyLinked: isLinked,
        candidates: [],
      });
      continue;
    }

    scans.push({
      userId,
      matchedBy: matchedBy === 'none' ? 'none' : matchedBy,
      maskedMobile: maskTail(row.mobile ?? undefined),
      maskedEmail: maskTail(row.email ?? undefined),
      alreadyLinked: isLinked,
      candidates: candidates.map((candidate) => ({
        mycashbackId: String(candidate._id),
        buyerId: candidate.buyerId ?? '(none)',
        balanceSummary: formatBalances(candidate),
      })),
    });
  }

  const { rows: settledRows } = await pool.query<{
    userId: string;
    mycashbackId: string;
    currency: string;
    statuses: string[];
    withdrawCount: number;
    amountNet: number;
  }>(
    `SELECT w.user_id AS "userId",
            mcb_id AS "mycashbackId",
            COALESCE(w.currency, '') AS currency,
            array_agg(DISTINCT w.status) AS statuses,
            COUNT(*)::int AS "withdrawCount",
            COALESCE(SUM(w.amount_net::double precision), 0) AS "amountNet"
     FROM ${withdrawsTable} w
     CROSS JOIN LATERAL unnest(w.mycashback_id) AS mcb_id
     WHERE w.status = ANY($1::text[])
       AND array_length(w.mycashback_id, 1) > 0
     GROUP BY w.user_id, mcb_id, COALESCE(w.currency, '')
     ORDER BY w.user_id, mcb_id, COALESCE(w.currency, '')`,
    [[...SETTLED_WITHDRAW_STATUSES]],
  );
  const settledHistory = indexSettledMyCashbackWithdraws(
    settledRows as SettledMyCashbackWithdrawRow[],
  );

  const { links, skips } = resolveMyCashbackLinkGaps(
    scans,
    { usersByAccount: settledHistory.usersByAccount },
    linkedAccountOwners,
  );

  for (const decision of links) {
    let blockedByHistory = false;
    for (const mycashbackId of decision.mycashbackIds) {
      const conflict = findMyCashbackHistoryConflict(settledHistory, {
        userId: decision.userId,
        mycashbackId,
      });
      if (!conflict) continue;
      blockedByHistory = true;
      historyConflict += 1;
      historyConflictReport.push(
        ...formatMyCashbackHistoryConflict(conflict, {
          matchedBy: decision.matchedBy,
          maskedMobile: decision.maskedMobile,
          maskedEmail: decision.maskedEmail,
        }),
      );
      break;
    }
    if (blockedByHistory) continue;

    if (dryRun) {
      wouldLink += 1;
      console.log(
        `[resolve-mycashback-link-gaps] WOULD LINK kind=${decision.kind} user=${decision.userId} mycashback_ids=[${decision.mycashbackIds.join(',')}] matched_by=${decision.matchedBy} mobile=${decision.maskedMobile} email=${decision.maskedEmail} balance=[${decision.mycashbackIds
          .map((id) => {
            const scan = scans.find(
              (entry) => entry.userId === decision.userId,
            );
            return (
              scan?.candidates.find((c) => c.mycashbackId === id)
                ?.balanceSummary ?? '?'
            );
          })
          .join(' | ')}]`,
      );
      continue;
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM ${linksTable} WHERE user_id = $1`,
        [decision.userId],
      );
      if ((existing.rows[0]?.cnt ?? 0) > 0) {
        await client.query('ROLLBACK');
        linkRaceSkipped += 1;
        console.warn(
          `[resolve-mycashback-link-gaps] user=${decision.userId} gained a link mid-run; left untouched.`,
        );
        continue;
      }
      for (let i = 0; i < decision.mycashbackIds.length; i += 1) {
        await client.query(
          `INSERT INTO ${linksTable} (user_id, array_index, mycashback_id)
           VALUES ($1, $2, $3)`,
          [decision.userId, i, decision.mycashbackIds[i]],
        );
      }
      await client.query(
        `UPDATE ${usersTable}
         SET mycashback_linked_at = $2,
             mycashback_linked_by = $3,
             mycashback_linked_ids_kind = 'array',
             mycashback_linked_ids_raw = NULL,
             stored_null_keys = CASE
               WHEN stored_null_keys IS NULL THEN NULL
               ELSE NULLIF(
                 array_remove(
                   array_remove(
                     array_remove(stored_null_keys, 'mycashback_linked_ids'),
                     'mycashback_linked_at'
                   ),
                   'mycashback_linked_by'
                 ),
                 ARRAY[]::text[]
               )
             END,
             updated_at = NOW()
         WHERE id = $1`,
        [decision.userId, options.now ?? new Date(), LINKED_BY],
      );
      await client.query('COMMIT');
      linked += 1;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      if ((err as { code?: string }).code === '23505') {
        duplicateKeySkipped += 1;
        console.warn(
          `[resolve-mycashback-link-gaps] user=${decision.userId} mycashback_ids=[${decision.mycashbackIds.join(',')}] duplicate key mid-run; left unlinked.`,
        );
        continue;
      }
      errors += 1;
      console.error(
        `[resolve-mycashback-link-gaps] failed user=${decision.userId}:`,
        redactPostgresSecrets(
          err instanceof Error ? err.message : String(err),
          process.env.POSTGRES_URL,
        ),
      );
    } finally {
      client.release();
    }
  }

  const funding = summarizeGapFunding({ links, skips }, thbByAccount);
  return {
    scanned,
    alreadyLinked,
    zero,
    decisions: links,
    skips,
    historyConflict,
    historyConflictReport,
    wouldLink,
    linked,
    linkRaceSkipped,
    duplicateKeySkipped,
    errors,
    funding,
  };
}

async function main() {
  const dryRun =
    !process.argv.includes('--apply') || process.argv.includes('--dry-run');
  if (!dryRun) {
    assertMyCashbackAccountLinkingEnabled();
  }

  if (isPostgresScriptStore(process.env)) {
    const opened = openScriptPgPool(process.env);
    console.log(
      `[resolve-mycashback-link-gaps] connecting Postgres ${opened.target.label} (${dryRun ? 'DRY RUN' : 'APPLY'})…`,
    );
    try {
      const result = await runResolveMyCashbackLinkGapsPostgres(opened.pool, {
        dryRun,
      });
      if (result.skips.length > 0) {
        console.log(
          `[resolve-mycashback-link-gaps] SKIPPED — ${result.skips.length} gap(s) need operator review:`,
        );
        for (const skip of result.skips) {
          console.log(
            `  - kind=${skip.kind} user=${skip.userId} mobile=${skip.maskedMobile} email=${skip.maskedEmail} matched_by=${skip.matchedBy} mycashback_ids=[${skip.mycashbackIds.join(',')}] other_users=[${skip.otherUserIds.join(',')}]`,
          );
        }
      }
      if (result.historyConflictReport.length > 0) {
        console.log(
          `[resolve-mycashback-link-gaps] WITHDRAW HISTORY CONFLICT — ${result.historyConflict} decision(s) withheld:`,
        );
        for (const line of result.historyConflictReport) {
          console.log(line);
        }
      }
      console.log('[resolve-mycashback-link-gaps] FUNDED RESIDUAL (THB):');
      for (const [kind, bucket] of Object.entries(result.funding.links)) {
        console.log(
          `  auto-linkable  ${kind.padEnd(28)} users=${bucket.users} accounts=${bucket.accounts} thb=${bucket.thb.toFixed(2)}`,
        );
      }
      for (const [kind, bucket] of Object.entries(result.funding.skips)) {
        console.log(
          `  operator-only  ${kind.padEnd(28)} users=${bucket.users} accounts=${bucket.accounts} thb=${bucket.thb.toFixed(2)}`,
        );
      }
      console.log(
        `  TOTAL (each account counted once) thb=${result.funding.totalThb.toFixed(2)}`,
      );
      console.log(
        `[resolve-mycashback-link-gaps] done (${
          dryRun ? 'DRY RUN' : 'APPLY'
        }) — scanned=${result.scanned} already-linked=${result.alreadyLinked} zero=${result.zero} decisions=${result.decisions.length} skips=${result.skips.length} history-conflict=${result.historyConflict} ${
          dryRun ? 'would-link' : 'linked'
        }=${dryRun ? result.wouldLink : result.linked} link-race-skipped=${result.linkRaceSkipped} duplicate-key-skipped=${result.duplicateKeySkipped} errors=${result.errors}`,
      );
      if (dryRun) {
        console.log(
          '[resolve-mycashback-link-gaps] DRY RUN — no writes. Re-run with --apply to link the safe gaps.',
        );
      }
      return;
    } finally {
      await opened.pool.end().catch(() => undefined);
    }
  }

  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }

  console.log(
    `[resolve-mycashback-link-gaps] connecting (${dryRun ? 'DRY RUN' : 'APPLY'})…`,
  );
  await mongoose.connect(mongoUri);

  const UserModel = (mongoose.models[User.name] ??
    mongoose.model(User.name, UserSchema)) as Model<User>;
  const MyCashbackModel = (mongoose.models[UserMyCashback.name] ??
    mongoose.model(
      UserMyCashback.name,
      UserMyCashbackSchema,
    )) as Model<UserMyCashback>;
  const WithdrawModel = (mongoose.models[Withdraw.name] ??
    mongoose.model(Withdraw.name, WithdrawSchema)) as Model<Withdraw>;
  const candidateLookup = legacyCandidateLookup(MyCashbackModel);

  let scanned = 0;
  let alreadyLinked = 0;
  let zero = 0;
  let historyConflict = 0;
  let wouldLink = 0;
  let linked = 0;
  let linkRaceSkipped = 0;
  let duplicateKeySkipped = 0;
  let errors = 0;
  const scans: GapUserScan[] = [];
  // Raw THB per candidate account, for the funding summary below. The scan's
  // `balanceSummary` is display text ("100 THB"), not a number.
  const thbByAccount = new Map<string, number>();
  const linkedAccountOwners = new Map<string, string>();
  const historyConflictReport: string[] = [];

  const cursor = UserModel.find(
    {},
    { _id: 1, email: 1, mobile: 1, mycashback_linked_ids: 1 },
  )
    .lean()
    .cursor();

  for await (const doc of cursor) {
    const row = doc as unknown as UserRow;
    scanned += 1;
    const userId = String(row._id);
    const linkedIds = Array.isArray(row.mycashback_linked_ids)
      ? row.mycashback_linked_ids
      : [];
    const isLinked = linkedIds.length > 0;

    if (isLinked) {
      alreadyLinked += 1;
      for (const id of linkedIds) {
        linkedAccountOwners.set(String(id), userId);
      }
    }

    const { candidates, matchedBy } = await resolveLegacyMyCashbackCandidates(
      row,
      candidateLookup,
    );

    for (const candidate of candidates) {
      thbByAccount.set(
        String(candidate._id),
        sumMyCashbackThb(candidate.balance),
      );
    }

    if (candidates.length === 0) {
      zero += 1;
      scans.push({
        userId,
        matchedBy: 'none',
        maskedMobile: maskTail(row.mobile),
        maskedEmail: maskTail(row.email),
        alreadyLinked: isLinked,
        candidates: [],
      });
      continue;
    }

    scans.push({
      userId,
      matchedBy: matchedBy === 'none' ? 'none' : matchedBy,
      maskedMobile: maskTail(row.mobile),
      maskedEmail: maskTail(row.email),
      alreadyLinked: isLinked,
      candidates: candidates.map((candidate) => ({
        mycashbackId: String(candidate._id),
        buyerId: candidate.buyerId ?? '(none)',
        balanceSummary: formatBalances(candidate),
      })),
    });
  }

  const settledHistory = indexSettledMyCashbackWithdraws(
    (await WithdrawModel.aggregate(
      buildSettledMyCashbackWithdrawPipeline() as unknown as PipelineStage[],
    )) as SettledMyCashbackWithdrawRow[],
  );

  const { links, skips } = resolveMyCashbackLinkGaps(
    scans,
    { usersByAccount: settledHistory.usersByAccount },
    linkedAccountOwners,
  );

  for (const decision of links) {
    const userId = new Types.ObjectId(decision.userId);
    const candidateIds = decision.mycashbackIds.map(
      (id) => new Types.ObjectId(id),
    );

    let blockedByHistory = false;
    for (const mycashbackId of decision.mycashbackIds) {
      const conflict = findMyCashbackHistoryConflict(settledHistory, {
        userId: decision.userId,
        mycashbackId,
      });
      if (!conflict) continue;
      blockedByHistory = true;
      historyConflict += 1;
      historyConflictReport.push(
        ...formatMyCashbackHistoryConflict(conflict, {
          matchedBy: decision.matchedBy,
          maskedMobile: decision.maskedMobile,
          maskedEmail: decision.maskedEmail,
        }),
      );
      break;
    }
    if (blockedByHistory) continue;

    if (dryRun) {
      wouldLink += 1;
      console.log(
        `[resolve-mycashback-link-gaps] WOULD LINK kind=${decision.kind} user=${decision.userId} mycashback_ids=[${decision.mycashbackIds.join(',')}] matched_by=${decision.matchedBy} mobile=${decision.maskedMobile} email=${decision.maskedEmail} balance=[${decision.mycashbackIds
          .map((id) => {
            const scan = scans.find(
              (entry) => entry.userId === decision.userId,
            );
            return (
              scan?.candidates.find((c) => c.mycashbackId === id)
                ?.balanceSummary ?? '?'
            );
          })
          .join(' | ')}]`,
      );
      continue;
    }

    try {
      const result = await UserModel.updateOne(
        {
          _id: userId,
          $or: [
            { mycashback_linked_ids: null },
            { mycashback_linked_ids: { $size: 0 } },
          ],
        },
        {
          $set: {
            mycashback_linked_ids: candidateIds,
            mycashback_linked_at: new Date(),
            mycashback_linked_by: LINKED_BY,
          },
        },
      );
      if (result.matchedCount === 1) {
        linked += 1;
      } else {
        linkRaceSkipped += 1;
        console.warn(
          `[resolve-mycashback-link-gaps] user=${decision.userId} gained a link mid-run; left untouched.`,
        );
      }
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        duplicateKeySkipped += 1;
        console.warn(
          `[resolve-mycashback-link-gaps] user=${decision.userId} mycashback_ids=[${decision.mycashbackIds.join(',')}] duplicate key mid-run; left unlinked.`,
        );
        continue;
      }
      errors += 1;
      console.error(
        `[resolve-mycashback-link-gaps] failed user=${decision.userId}:`,
        redactPostgresSecrets(
          err instanceof Error ? err.message : String(err),
          process.env.POSTGRES_URL,
        ),
      );
    }
  }

  if (skips.length > 0) {
    console.log(
      `[resolve-mycashback-link-gaps] SKIPPED — ${skips.length} gap(s) need operator review:`,
    );
    for (const skip of skips) {
      console.log(
        `  - kind=${skip.kind} user=${skip.userId} mobile=${skip.maskedMobile} email=${skip.maskedEmail} matched_by=${skip.matchedBy} mycashback_ids=[${skip.mycashbackIds.join(',')}] other_users=[${skip.otherUserIds.join(',')}]`,
      );
    }
  }

  if (historyConflictReport.length > 0) {
    console.log(
      `[resolve-mycashback-link-gaps] WITHDRAW HISTORY CONFLICT — ${historyConflict} decision(s) withheld:`,
    );
    for (const line of historyConflictReport) {
      console.log(line);
    }
  }

  // #1468 — the counts above never said how much money is behind each bucket,
  // so "N gaps need review" could be N baht or N thousand. That figure is what
  // the decision to reopen linking actually turns on. Accounts are counted once
  // per bucket and once overall: a contested gap is 2+ claimants on ONE account,
  // so a naive per-claimant sum reports the same money twice.
  const funding = summarizeGapFunding({ links, skips }, thbByAccount);
  console.log('[resolve-mycashback-link-gaps] FUNDED RESIDUAL (THB):');
  for (const [kind, bucket] of Object.entries(funding.links)) {
    console.log(
      `  auto-linkable  ${kind.padEnd(28)} users=${bucket.users} accounts=${bucket.accounts} thb=${bucket.thb.toFixed(2)}`,
    );
  }
  for (const [kind, bucket] of Object.entries(funding.skips)) {
    console.log(
      `  operator-only  ${kind.padEnd(28)} users=${bucket.users} accounts=${bucket.accounts} thb=${bucket.thb.toFixed(2)}`,
    );
  }
  console.log(
    `  TOTAL (each account counted once) thb=${funding.totalThb.toFixed(2)}`,
  );

  console.log(
    `[resolve-mycashback-link-gaps] done (${
      dryRun ? 'DRY RUN' : 'APPLY'
    }) — scanned=${scanned} already-linked=${alreadyLinked} zero=${zero} decisions=${links.length} skips=${skips.length} history-conflict=${historyConflict} ${
      dryRun ? 'would-link' : 'linked'
    }=${dryRun ? wouldLink : linked} link-race-skipped=${linkRaceSkipped} duplicate-key-skipped=${duplicateKeySkipped} errors=${errors}`,
  );

  if (dryRun) {
    console.log(
      '[resolve-mycashback-link-gaps] DRY RUN — no writes. Re-run with --apply to link the safe gaps.',
    );
  }

  await mongoose.disconnect();
}

if (require.main === module) {
  main().catch((err) => {
    console.error(
      redactPostgresSecrets(
        err instanceof Error ? err.message : String(err),
        process.env.POSTGRES_URL,
      ),
    );
    process.exit(1);
  });
}
