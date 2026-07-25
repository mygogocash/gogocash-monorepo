/**
 * One-time AUDITED backfill (#810): persist the EXPLICIT MyCashback link for the
 * users whose legacy phone/email heuristic resolves to exactly ONE account that
 * no other user also resolves to.
 *
 * Why: money used to settle against a per-request heuristic — match
 * `usermycashbacks.phoneNumber` in either Thai format, fall back to a
 * case-insensitive `email`, then aggregate every hit. #810 replaced that with an
 * explicit persisted link on the user (`mycashback_linked_ids`, read only
 * through `resolveLinkedMyCashbackIds`). No user carries a link yet, so
 * MyCashback withdrawals currently fail CLOSED for everyone. This script re-runs
 * the legacy match once, offline, and persists it only where it is provably
 * unambiguous.
 *
 * Classification (measured on production 2026-07-25 — 746 users vs 1,410,613
 * `usermycashbacks`):
 *   zero        (326) → 0 candidates. Nothing to link; left unlinked.
 *   unambiguous (373) → exactly 1 candidate for that user. Of these, 349 are
 *                       LINKED and 24 are `contested` (below) and withheld.
 *   ambiguous   ( 47) → more than 1 candidate. NEVER auto-linked; printed for
 *                       manual review. A recycled Thai mobile means "matches" is
 *                       not "owns", so picking one of several would hand a
 *                       stranger's balance to whoever asked first — the exact
 *                       failure #810 closed.
 *   contested   ( 24) → unambiguous PER USER, but the account they resolved to is
 *                       also the one another user resolved to. Withheld from
 *                       EVERY claimant and printed for manual review.
 *
 * WHY CONTESTED IS ITS OWN CLASS: `unambiguous` counts candidates for ONE user,
 * and per-user uniqueness is not ownership. Two users whose stored mobiles are
 * the two Thai formats of the same number (`+66812345678` and `0812345678`) each
 * match exactly one account — the SAME account. On production the 373
 * unambiguous users resolve to only 361 distinct accounts: 12 accounts are each
 * claimed by 2 different users, 24 users in total.
 *
 * WHY NOT FIRST-WRITER-WINS: refusing only the SECOND writer (the earlier
 * `already claimed` check below, kept as defence-in-depth) still links ONE
 * arbitrary user of each contested pair to an account that may belong to the
 * other, and which of the two wins depends on Mongo cursor order — which is not
 * guaranteed and can differ between runs of the same data. Arbitrary attribution
 * of real money is not an acceptable outcome, and "we linked the wrong one" is
 * far more expensive to unwind than "we linked neither": an unlinked user simply
 * has nothing to withdraw until an operator decides, while a wrongly linked one
 * can withdraw a stranger's balance before anybody notices. So a contested
 * account is linked to NOBODY.
 *
 * That verdict cannot be reached one user at a time, so the run is TWO-PASS:
 *   pass 1 → classify every user and record each unambiguous claim. No writes.
 *   pass 2 → link only the accounts exactly one user claimed.
 * Pass 1 holds one small claim record per unambiguous user (~750 users) and
 * never reads the 1.4M-document MyCashback collection into memory — it keeps
 * only the single candidate each user resolved to.
 *
 * SAFE BY DEFAULT: writes require an explicit `--apply`. No flags (or
 * `--dry-run`) is a zero-write preview, and `--dry-run` wins when both are
 * passed. Every write is compare-and-set on an absent/empty
 * `mycashback_linked_ids`, so a user who already has a link is never touched and
 * a re-run links nothing new.
 *
 * A MyCashback account may fund AT MOST ONE user: two users linked to the same
 * account could each withdraw the same balance, paying out the same real money
 * twice. Contested accounts are how that is prevented within a run; a candidate
 * already claimed by another user (from an earlier run, or an operator) is
 * likewise skipped and reported rather than linked, and the
 * `uniq_user_mycashback_linked_id` unique index is the backstop if a concurrent
 * writer wins the race between the check and the write (E11000 is counted, not
 * fatal — one contended user must not abort the remaining hundreds).
 *
 * Never logs a full phone number or email address — contact details are masked
 * to their last 4 characters.
 *
 * Run:
 *   npm run backfill:mycashback-links:dry     # preview, writes nothing
 *   npm run backfill:mycashback-links:apply   # apply
 * Reads MONGO_URI from the environment. Take a mongodump before APPLY.
 */

import 'dotenv/config';
import mongoose, { Model, Types } from 'mongoose';
import { User, UserSchema } from '../src/user/schemas/user.schema';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from '../src/user/schemas/user-my-cashback.schema';
import { escapeRegexLiteral } from '../src/common/escape-regex';
import {
  maskTail,
  partitionMyCashbackClaims,
  phoneVariants,
} from '../src/user/mycashback-backfill-claims';
import type { MyCashbackClaim } from '../src/user/mycashback-backfill-claims';

/** Provenance stamped on every link this script creates (audit trail for #810). */
const LINKED_BY = 'backfill:unambiguous-phone';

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
  return balances
    .map((entry) => `${entry.amount ?? 0} ${entry.currency || 'THB'}`)
    .join(', ');
}

/**
 * Reproduces the legacy match exactly: phone first (both Thai formats), and the
 * anchored case-insensitive email ONLY when the phone matched nothing.
 */
async function findLegacyCandidates(
  myCashbackModel: Model<UserMyCashback>,
  row: UserRow,
): Promise<{
  candidates: MyCashbackRow[];
  matchedBy: 'phone' | 'email' | 'none';
}> {
  const projection = { _id: 1, buyerId: 1, balance: 1 } as const;

  const variants = phoneVariants(row.mobile);
  if (variants.length > 0) {
    const byPhone = (await myCashbackModel
      .find({ phoneNumber: { $in: variants } }, projection)
      .lean()) as unknown as MyCashbackRow[];
    if (byPhone.length > 0) {
      return { candidates: byPhone, matchedBy: 'phone' };
    }
  }

  const email = typeof row.email === 'string' ? row.email.trim() : '';
  if (email.length > 0) {
    const byEmail = (await myCashbackModel
      .find(
        {
          email: {
            $regex: `^${escapeRegexLiteral(email)}$`,
            $options: 'i',
          },
        },
        projection,
      )
      .lean()) as unknown as MyCashbackRow[];
    if (byEmail.length > 0) {
      return { candidates: byEmail, matchedBy: 'email' };
    }
  }

  return { candidates: [], matchedBy: 'none' };
}

async function main() {
  // SAFE BY DEFAULT: nothing is written unless --apply is passed, and an
  // explicit --dry-run always wins so pasting either sibling script's flag can
  // never write by accident.
  const dryRun =
    !process.argv.includes('--apply') || process.argv.includes('--dry-run');
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }

  console.log(
    `[backfill-mycashback-links] connecting (${dryRun ? 'DRY RUN' : 'APPLY'})…`,
  );
  await mongoose.connect(mongoUri);

  const UserModel = (mongoose.models[User.name] ??
    mongoose.model(User.name, UserSchema)) as Model<User>;
  const MyCashbackModel = (mongoose.models[UserMyCashback.name] ??
    mongoose.model(
      UserMyCashback.name,
      UserMyCashbackSchema,
    )) as Model<UserMyCashback>;

  let scanned = 0;
  let alreadyLinked = 0;
  let zero = 0;
  let noContact = 0;
  let unambiguous = 0;
  let ambiguous = 0;
  let wouldLink = 0;
  let linked = 0;
  let linkRaceSkipped = 0;
  let alreadyClaimed = 0;
  let duplicateKeySkipped = 0;
  let matchedByEmail = 0;
  let errors = 0;
  const ambiguousReport: string[] = [];
  const claimedReport: string[] = [];
  const claims: MyCashbackClaim[] = [];

  // PASS 1 — classify every user, write nothing. A candidate account cannot be
  // known to be uncontested until the last user has been classified.
  const cursor = UserModel.find(
    {},
    { _id: 1, email: 1, mobile: 1, mycashback_linked_ids: 1 },
  )
    .lean()
    .cursor();

  for await (const doc of cursor) {
    const row = doc as unknown as UserRow;
    scanned += 1;

    // Deliberately a literal non-empty check rather than
    // `resolveLinkedMyCashbackIds`: the resolver drops malformed ids, so a user
    // holding only a malformed id would look unlinked and get overwritten. Any
    // existing value at all means "an operator has already decided" — hands off.
    if (
      Array.isArray(row.mycashback_linked_ids) &&
      row.mycashback_linked_ids.length > 0
    ) {
      alreadyLinked += 1;
      continue;
    }

    const hasContact =
      (typeof row.mobile === 'string' && row.mobile.trim().length > 0) ||
      (typeof row.email === 'string' && row.email.trim().length > 0);
    if (!hasContact) {
      noContact += 1;
    }

    const { candidates, matchedBy } = await findLegacyCandidates(
      MyCashbackModel,
      row,
    );

    if (candidates.length === 0) {
      zero += 1;
      continue;
    }

    if (candidates.length > 1) {
      ambiguous += 1;
      ambiguousReport.push(
        `  - user=${String(row._id)} mobile=${maskTail(row.mobile)} email=${maskTail(
          row.email,
        )} matched_by=${matchedBy} candidates=${candidates.length}`,
      );
      for (const candidate of candidates) {
        ambiguousReport.push(
          `      buyerId=${candidate.buyerId ?? '(none)'} mycashback_id=${String(
            candidate._id,
          )} balance=[${formatBalances(candidate)}]`,
        );
      }
      continue;
    }

    unambiguous += 1;
    if (matchedBy === 'email') matchedByEmail += 1;

    const candidate = candidates[0];
    claims.push({
      userId: String(row._id),
      mycashbackId: String(candidate._id),
      // `matchedBy` is 'phone' or 'email' here: 'none' only accompanies zero
      // candidates, which returned above.
      matchedBy: matchedBy === 'email' ? 'email' : 'phone',
      maskedMobile: maskTail(row.mobile),
      maskedEmail: maskTail(row.email),
      buyerId: candidate.buyerId ?? '(none)',
      balanceSummary: formatBalances(candidate),
    });
  }

  // Two users can be unambiguous and still resolve to the SAME account (the two
  // Thai formats of one number, or a shared email). Neither may be linked: see
  // the header on why first-writer-wins was rejected.
  const { linkable, contested, contestedUserCount } =
    partitionMyCashbackClaims(claims);

  // PASS 2 — link only the accounts exactly one user claimed.
  for (const claim of linkable) {
    const userId = new Types.ObjectId(claim.userId);
    const candidateId = new Types.ObjectId(claim.mycashbackId);

    // Defence-in-depth behind the contested partition: catches an account a
    // PREVIOUS run or an operator already linked to somebody else. Checked in
    // dry-run too, so the preview counts are the real ones.
    const claimedBy = (await UserModel.findOne(
      { _id: { $ne: userId }, mycashback_linked_ids: candidateId },
      { _id: 1 },
    ).lean()) as { _id: Types.ObjectId } | null;
    if (claimedBy) {
      alreadyClaimed += 1;
      claimedReport.push(
        `  - user=${claim.userId} mobile=${claim.maskedMobile} email=${
          claim.maskedEmail
        } matched_by=${claim.matchedBy} mycashback_id=${
          claim.mycashbackId
        } already_linked_to_user=${String(claimedBy._id)}`,
      );
      continue;
    }

    if (dryRun) {
      wouldLink += 1;
      continue;
    }

    try {
      // Compare-and-set: only link a user whose link set is still absent/empty,
      // so a concurrent admin link is never clobbered and a re-run is a no-op.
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
            mycashback_linked_ids: [candidateId],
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
          `[backfill-mycashback-links] user=${claim.userId} gained a link mid-run; left untouched.`,
        );
      }
    } catch (err) {
      // E11000 from uniq_user_mycashback_linked_id: another writer claimed this
      // account between the check above and this write. The index did its job —
      // the user is simply left unlinked. Count it and keep going rather than
      // aborting the remaining users.
      if ((err as { code?: number }).code === 11000) {
        duplicateKeySkipped += 1;
        console.warn(
          `[backfill-mycashback-links] user=${claim.userId} mycashback_id=${claim.mycashbackId} was claimed by another user mid-run (duplicate key); left unlinked.`,
        );
        continue;
      }
      errors += 1;
      console.error(
        `[backfill-mycashback-links] failed user=${claim.userId}:`,
        err,
      );
    }
  }

  if (ambiguousReport.length > 0) {
    console.log(
      `[backfill-mycashback-links] AMBIGUOUS — ${ambiguous} user(s) match more than one MyCashback account and were NOT linked. Review and link each one manually:`,
    );
    for (const line of ambiguousReport) {
      console.log(line);
    }
  }

  if (contested.length > 0) {
    console.log(
      `[backfill-mycashback-links] CONTESTED — ${contested.length} MyCashback account(s) were each resolved by more than one user (${contestedUserCount} user(s) in total). NONE of those users was linked: each is individually unambiguous, so linking either would attribute the same real money arbitrarily. An operator must decide who owns each account:`,
    );
    for (const account of contested) {
      console.log(
        `  - mycashback_id=${account.mycashbackId} buyerId=${account.buyerId} balance=[${account.balanceSummary}] claimed_by=${account.claimants.length} users`,
      );
      for (const claimant of account.claimants) {
        console.log(
          `      user=${claimant.userId} mobile=${claimant.maskedMobile} email=${claimant.maskedEmail} matched_by=${claimant.matchedBy}`,
        );
      }
    }
  }

  if (claimedReport.length > 0) {
    console.log(
      `[backfill-mycashback-links] ACCOUNT ALREADY CLAIMED — ${alreadyClaimed} user(s) resolved to a MyCashback account another user is already linked to, and were NOT linked. Linking both would let each withdraw the same balance. Review each one:`,
    );
    for (const line of claimedReport) {
      console.log(line);
    }
  }

  console.log(
    `[backfill-mycashback-links] done (${
      dryRun ? 'DRY RUN' : 'APPLY'
    }) — scanned=${scanned} already-linked(skipped)=${alreadyLinked} zero=${zero} (no-contact=${noContact}) unambiguous=${unambiguous} (matched-by-email=${matchedByEmail}) ambiguous(needs-review)=${ambiguous} contested(needs-review)=${contestedUserCount} (contested-accounts=${
      contested.length
    }) account-already-claimed(needs-review)=${alreadyClaimed} ${
      dryRun ? 'would-link' : 'linked'
    }=${dryRun ? wouldLink : linked} link-race-skipped=${linkRaceSkipped} duplicate-key-skipped=${duplicateKeySkipped} errors=${errors}`,
  );
  if (dryRun) {
    console.log(
      '[backfill-mycashback-links] DRY RUN — no writes. Re-run with --apply to link the unambiguous users.',
    );
  }

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
