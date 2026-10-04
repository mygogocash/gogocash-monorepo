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
  buildSettledMyCashbackWithdrawPipeline,
  findMyCashbackHistoryConflict,
  formatMyCashbackHistoryConflict,
  indexSettledMyCashbackWithdraws,
} from '../src/user/mycashback-withdraw-history';
import type { SettledMyCashbackWithdrawRow } from '../src/user/mycashback-withdraw-history';
import { assertMyCashbackAccountLinkingEnabled } from '../src/user/mycashback-linking-availability';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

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

function formatBalances(row: MyCashbackRow): string {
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

async function main() {
  const dryRun =
    !process.argv.includes('--apply') || process.argv.includes('--dry-run');
  if (!dryRun) {
    assertMyCashbackAccountLinkingEnabled();
  }
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }

  console.log(
    `[resolve-mycashback-link-gaps] connecting (${dryRun ? 'DRY RUN' : 'APPLY'})…`,
  );
  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('resolve-mycashback-link-gaps'),
  );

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
            const scan = scans.find((entry) => entry.userId === decision.userId);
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
        err,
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

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
