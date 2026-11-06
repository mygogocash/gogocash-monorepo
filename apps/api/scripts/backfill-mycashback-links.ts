/**
 * One-time AUDITED backfill (#810): persist the EXPLICIT MyCashback link for the
 * users whose legacy phone/email heuristic resolves to exactly ONE account that
 * no other user also resolves to.
 *
 * Why: money used to settle against a per-request heuristic — match
 * `usermycashbacks.phoneNumber` against the user's stored `mobile` and one
 * derived form of it, fall back to a case-insensitive `email`, then aggregate
 * every hit. #810 replaced that with an explicit persisted link on the user
 * (`mycashback_linked_ids`, read only through `resolveLinkedMyCashbackIds`). No
 * user carries a link yet, so MyCashback withdrawals currently fail CLOSED for
 * everyone. This script re-runs the legacy match once, offline, and persists it
 * only where it is provably unambiguous.
 *
 * The point of re-running the LEGACY match specifically is that a link must
 * record the account the user was already drawing against. `legacyPhoneVariants`
 * / `legacyEmailQueryValue` in `src/user/mycashback-backfill-claims.ts` therefore
 * transcribe the deleted money-path query verbatim, garbage variants and all — a
 * "better" matcher here produces a link that is a fresh guess rather than a
 * record, and `resolveLegacyMyCashbackCandidates` explains why widening even one
 * stage silently re-points the answer.
 *
 * Classification — every scanned user lands in exactly one class:
 *   zero        → 0 candidates. Nothing to link; left unlinked.
 *   unambiguous → exactly 1 candidate for that user. Linked unless one of the
 *                 three cross-checks below withholds it.
 *   ambiguous   → more than 1 candidate. NEVER auto-linked; printed for manual
 *                 review. A recycled Thai mobile means "matches" is not "owns",
 *                 so picking one of several would hand a stranger's balance to
 *                 whoever asked first — the exact failure #810 closed.
 * and each `unambiguous` user is then either linked or withheld by exactly one
 * of:
 *   contested                 → the account they resolved to is also the one
 *                               another user resolved to. Withheld from EVERY
 *                               claimant (see below).
 *   account-already-claimed   → another user already HOLDS a link to it.
 *   withdraw-history-conflict → a SETTLED withdrawal already contradicts the
 *                               attribution (see below).
 *
 * NO COUNTS ARE QUOTED HERE ANY MORE. The 373 unambiguous / 361 distinct
 * accounts / 12 contested accounts / 24 contested users previously reported from
 * production were produced by an earlier version of this script whose phone
 * matcher was NOT the legacy one (it derived a `0…` → `+66…` variant the money
 * path never used) and which never consulted `withdraws` at all. Those figures
 * are blind to both and WILL change. Re-measure with a dry run before applying.
 *
 * WHY CONTESTED IS ITS OWN CLASS: `unambiguous` counts candidates for ONE user,
 * and per-user uniqueness is not ownership. Two users whose stored mobiles are
 * the two Thai formats of the same number (`+66812345678` and `0812345678`) both
 * resolve `0812345678` as a candidate, so an account stored under that number is
 * the single match for each of them — the SAME account. Each looks unambiguous
 * alone; together they are a contest.
 *
 * WHY WITHDRAW HISTORY IS ITS OWN CLASS: `contested` and `account-already-claimed`
 * both ask "does another LINK point here?". Links are new (#810); `withdraws` is
 * where money that has already MOVED is recorded, and every settled row carries
 * the `mycashback_id` set it settled against. Two disqualifying shapes: the
 * candidate account has settled rows under a different `user_id` (somebody has
 * already been paid out of that balance), or this user's own settled rows are
 * stamped with a set of accounts DISJOINT from the candidate (so the candidate is
 * not what they were drawing against — and because
 * `getMyCashbackBalance` scopes its deduction to the linked ids, the new link
 * would stop those historical rows being subtracted at all, making
 * already-withdrawn money withdrawable a second time). An OVERLAPPING stamp set
 * is deliberately fine: legacy aggregated every match, so one person's migration
 * duplicates were routinely stamped 2-3 ids onto one withdrawal. See
 * `src/user/mycashback-withdraw-history.ts`.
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
 *   pass 2 → link only the accounts exactly one user claimed, minus the ones
 *            settled withdraw history contradicts.
 * Pass 1 holds one small claim record per unambiguous user (~750 users) and
 * never reads the 1.4M-document MyCashback collection into memory — it keeps
 * only the single candidate each user resolved to. Between the passes, ONE
 * server-side aggregation reduces `withdraws` to a row per (user, account,
 * currency) that has already settled; the raw collection is never loaded either.
 *
 * HISTORICAL AUDIT ONLY: apply mode is product-disabled. No flags (or
 * `--dry-run`) remains a zero-write preview for investigation. The dormant
 * compare-and-set implementation is retained as migration history, but the
 * source-owned linking gate aborts before any database connection in apply mode.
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
 *   npm run backfill:mycashback-links:apply   # blocked by product policy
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
  partitionMyCashbackClaims,
  resolveLegacyMyCashbackCandidates,
} from '../src/user/mycashback-backfill-claims';
import type {
  LegacyMyCashbackLookup,
  MyCashbackClaim,
} from '../src/user/mycashback-backfill-claims';
import {
  buildSettledMyCashbackWithdrawPipeline,
  findMyCashbackHistoryConflict,
  formatMyCashbackHistoryConflict,
  indexSettledMyCashbackWithdraws,
} from '../src/user/mycashback-withdraw-history';
import type { SettledMyCashbackWithdrawRow } from '../src/user/mycashback-withdraw-history';
import { assertMyCashbackAccountLinkingEnabled } from '../src/user/mycashback-linking-availability';
import { NOT_ERASED } from '../src/user/erased-member-refusal';

/** Provenance stamped on every link this script creates (audit trail for #810). */
const LINKED_BY = 'backfill:unambiguous-phone';

/**
 * The link write's compare-and-set: only a user whose link set is still
 * absent or empty, so a concurrent admin link is never clobbered and a re-run
 * is a no-op, and (#4786) never a member the purge erased, whose link set it
 * emptied. Exported for its spec.
 */
export function backfillLinkFilter(userId: Types.ObjectId) {
  return {
    _id: userId,
    ...NOT_ERASED,
    $or: [
      { mycashback_linked_ids: null },
      { mycashback_linked_ids: { $size: 0 } },
    ],
  };
}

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
 * The Mongo half of the legacy money-path match. The STAGE ORDER — phone first,
 * email only when the phone stage found nothing, first non-empty stage wins — is
 * `resolveLegacyMyCashbackCandidates`, so that precedence is unit-tested; this
 * only supplies the two queries the deleted code issued.
 */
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

function parseOptionalUserIdFilter(argv: string[]): string | null {
  const flag = argv.find((arg) => arg.startsWith('--user-id='));
  if (!flag) return null;
  const value = flag.slice('--user-id='.length).trim();
  if (!Types.ObjectId.isValid(value)) {
    throw new Error(
      `--user-id must be a 24-hex ObjectId (got ${JSON.stringify(value)})`,
    );
  }
  return value;
}

async function main() {
  // SAFE BY DEFAULT: nothing is written unless --apply is passed, and an
  // explicit --dry-run always wins so pasting either sibling script's flag can
  // never write by accident.
  const dryRun =
    !process.argv.includes('--apply') || process.argv.includes('--dry-run');
  if (!dryRun) {
    assertMyCashbackAccountLinkingEnabled();
  }
  // Optional focus filter (#963): still scans EVERY user in pass 1 so contested
  // detection stays honest; only pass-2 link/would-link + focused reports are
  // narrowed to this id.
  const userIdFilter = parseOptionalUserIdFilter(process.argv);
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }

  console.log(
    `[backfill-mycashback-links] connecting (${dryRun ? 'DRY RUN' : 'APPLY'}${
      userIdFilter ? `; focus user=${userIdFilter}` : ''
    })…`,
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
  let noContact = 0;
  let unambiguous = 0;
  let ambiguous = 0;
  let wouldLink = 0;
  let linked = 0;
  let linkRaceSkipped = 0;
  let alreadyClaimed = 0;
  let withdrawHistoryConflict = 0;
  let duplicateKeySkipped = 0;
  let matchedByEmail = 0;
  let errors = 0;
  const ambiguousReport: string[] = [];
  const claimedReport: string[] = [];
  const historyConflictReport: string[] = [];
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

    const { candidates, matchedBy } = await resolveLegacyMyCashbackCandidates(
      row,
      candidateLookup,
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

  // Existing LINKS are not the only record of who owns an account: `withdraws`
  // records money that has already MOVED, and every settled row carries the
  // `mycashback_id` set it settled against. One grouped aggregation gives the
  // whole picture — Mongo returns a single small row per (user, account,
  // currency) that already settled, so this never loads the collection.
  const settledHistory = indexSettledMyCashbackWithdraws(
    (await WithdrawModel.aggregate(
      // The pipeline builder is deliberately mongoose-free so it can be unit
      // tested as plain data; this is the one cast at the driver boundary.
      buildSettledMyCashbackWithdrawPipeline() as unknown as PipelineStage[],
    )) as SettledMyCashbackWithdrawRow[],
  );

  // PASS 2 — link only the accounts exactly one user claimed, and only where no
  // settled withdrawal already contradicts the attribution.
  //
  // The three skip reasons below are checked in a fixed order and every claim
  // lands in exactly ONE of them or gets linked, so the summary counters stay
  // disjoint and sum to `linkable.length` (asserted at the end of the run).
  for (const claim of linkable) {
    if (userIdFilter && claim.userId !== userIdFilter) {
      continue;
    }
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

    // Money already moved against one of these two, and it disagrees with the
    // link we were about to write. Withheld — see `mycashback-withdraw-history.ts`
    // for why a merely OVERLAPPING stamp set is not treated as disagreement.
    // Checked in dry-run too, so the preview counts are the real ones.
    const historyConflict = findMyCashbackHistoryConflict(settledHistory, {
      userId: claim.userId,
      mycashbackId: claim.mycashbackId,
    });
    if (historyConflict) {
      withdrawHistoryConflict += 1;
      historyConflictReport.push(
        ...formatMyCashbackHistoryConflict(historyConflict, claim),
      );
      continue;
    }

    if (dryRun) {
      wouldLink += 1;
      console.log(
        `[backfill-mycashback-links] WOULD LINK user=${claim.userId} mycashback_id=${claim.mycashbackId} matched_by=${claim.matchedBy} mobile=${claim.maskedMobile} email=${claim.maskedEmail} buyerId=${claim.buyerId} balance=[${claim.balanceSummary}]`,
      );
      continue;
    }

    try {
      // Compare-and-set: only link a user whose link set is still absent/empty,
      // so a concurrent admin link is never clobbered and a re-run is a no-op.
      const result = await UserModel.updateOne(backfillLinkFilter(userId), {
        $set: {
          mycashback_linked_ids: [candidateId],
          mycashback_linked_at: new Date(),
          mycashback_linked_by: LINKED_BY,
        },
      });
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

  if (historyConflictReport.length > 0) {
    console.log(
      `[backfill-mycashback-links] WITHDRAW HISTORY CONFLICT — ${withdrawHistoryConflict} user(s) were NOT linked because a SETTLED withdrawal (status approved/pending/paid) already contradicts the attribution: either the candidate account has settled withdrawals under a different user, or this user's own settled withdrawals are stamped with a disjoint set of accounts. Linking anyway would either pay the same balance to a second person or stop the historical deduction from applying, making already-withdrawn money withdrawable again. An operator must reconcile each one:`,
    );
    for (const line of historyConflictReport) {
      console.log(line);
    }
  }

  console.log(
    `[backfill-mycashback-links] done (${
      dryRun ? 'DRY RUN' : 'APPLY'
    }) — scanned=${scanned} already-linked(skipped)=${alreadyLinked} zero=${zero} (no-contact=${noContact}) unambiguous=${unambiguous} (matched-by-email=${matchedByEmail}) ambiguous(needs-review)=${ambiguous} contested(needs-review)=${contestedUserCount} (contested-accounts=${
      contested.length
    }) account-already-claimed(needs-review)=${alreadyClaimed} withdraw-history-conflict(needs-review)=${withdrawHistoryConflict} ${
      dryRun ? 'would-link' : 'linked'
    }=${dryRun ? wouldLink : linked} link-race-skipped=${linkRaceSkipped} duplicate-key-skipped=${duplicateKeySkipped} errors=${errors}`,
  );

  // The classes above are meant to be exhaustive and mutually exclusive. If they
  // stop adding up, a user has been silently dropped or double-counted and the
  // counts an operator is about to make a money decision from are wrong.
  const pass1Total = alreadyLinked + zero + ambiguous + unambiguous;
  const pass2Total =
    alreadyClaimed +
    withdrawHistoryConflict +
    (dryRun ? wouldLink : linked) +
    linkRaceSkipped +
    duplicateKeySkipped +
    errors;
  if (pass1Total !== scanned || pass2Total !== linkable.length) {
    console.warn(
      `[backfill-mycashback-links] COUNTER MISMATCH — pass1 buckets=${pass1Total} vs scanned=${scanned}, pass2 buckets=${pass2Total} vs linkable=${linkable.length}. Treat the counts above as unreliable.`,
    );
  }
  if (dryRun) {
    console.log(
      '[backfill-mycashback-links] DRY RUN — no writes. Re-run with --apply to link the unambiguous users.',
    );
  }

  await mongoose.disconnect();
}

// Only run when invoked directly, so the spec can import backfillLinkFilter.
if (process.argv[1]?.includes('backfill-mycashback-links')) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
