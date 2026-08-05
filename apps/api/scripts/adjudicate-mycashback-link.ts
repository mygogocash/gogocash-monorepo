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
import mongoose, { Model, Types } from 'mongoose';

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
  legacyPhoneVariants,
  maskTail,
} from '../src/user/mycashback-backfill-claims';
import {
  buildSettledMyCashbackWithdrawPipeline,
  indexSettledMyCashbackWithdraws,
} from '../src/user/mycashback-withdraw-history';
import type { SettledMyCashbackWithdrawRow } from '../src/user/mycashback-withdraw-history';
import { sumMyCashbackThb } from '../src/user/mycashback-link-gaps';
import { escapeRegexLiteral } from '../src/common/escape-regex';

const TAG = '[adjudicate-mycashback-link]';
const OBJECT_ID = /^[a-f0-9]{24}$/i;

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}


/**
 * Every stored rendering of one mobile, for the CONTESTED WARNING only.
 *
 * Starts from the repo's own `legacyPhoneVariants`, which reproduces the exact
 * quirks of the deleted matcher (including the unconditional `0` prefix that
 * turns 0812345678 into 00812345678). Whatever that matcher could reach, this
 * reaches too — so the warning can never be narrower than the contest that
 * actually exists.
 *
 * Then deliberately widens further with the 0… → +66… direction.
 * mycashback-backfill-claims warns that adding that derivation is NOT harmless
 * — true where it decides which accounts a user RESOLVES to, because a newly
 * reachable row suppresses the email stage. Here it decides nothing: it only
 * asks who else might claim this account. Over-warning costs an operator a
 * second look; under-warning moves money to the wrong person.
 */
function claimantPhoneVariants(raw?: string): string[] {
  const value = String(raw ?? '').trim();
  if (value.length === 0) return [];
  const out = new Set<string>(legacyPhoneVariants(value));
  out.add(value);
  if (value.startsWith('+66')) out.add('0' + value.slice(3));
  if (value.startsWith('66')) out.add('0' + value.slice(2));
  if (value.startsWith('0')) {
    out.add('+66' + value.slice(1));
    out.add('66' + value.slice(1));
  }
  return [...out];
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const userId = arg('user');
  const accountId = arg('account');
  const reason = arg('reason');

  if (!userId || !OBJECT_ID.test(userId)) {
    console.error(`${TAG} --user must be a 24-hex ObjectId. Aborting.`);
    process.exit(2);
  }
  if (!accountId || !OBJECT_ID.test(accountId)) {
    console.error(`${TAG} --account must be a 24-hex ObjectId. Aborting.`);
    process.exit(2);
  }
  // The reason IS the audit trail. A contested link with no recorded basis is
  // indistinguishable from a guess six months from now.
  if (!reason || reason.trim().length < 10) {
    console.error(
      `${TAG} --reason is required (>=10 chars): what verified this ownership? Aborting.`,
    );
    process.exit(2);
  }
  if (apply && process.env.MYCASHBACK_ADJUDICATION_ENABLED !== 'true') {
    console.error(
      `${TAG} --apply requires MYCASHBACK_ADJUDICATION_ENABLED=true. Aborting.`,
    );
    process.exit(2);
  }

  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error(`${TAG} MONGO_URI is not set. Aborting.`);
    process.exit(1);
  }

  console.log(`${TAG} connecting (${apply ? 'APPLY' : 'DRY RUN'})…`);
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

  const accountOid = new Types.ObjectId(accountId);
  const user = await UserModel.findById(userId).lean();
  const account = await MyCashbackModel.findById(accountOid).lean();

  if (!user) {
    console.error(`${TAG} user ${userId} not found. Aborting.`);
    await mongoose.disconnect();
    process.exit(1);
  }
  if (!account) {
    console.error(`${TAG} MyCashback account ${accountId} not found. Aborting.`);
    await mongoose.disconnect();
    process.exit(1);
  }

  const owner = await UserModel.findOne({
    mycashback_linked_ids: accountOid,
  })
    .select({ _id: 1 })
    .lean();

  // Anyone else the legacy heuristic also matches — reported so the operator
  // sees who loses by this decision. NEVER used to choose; only ever to warn.
  //
  // Matched from the ACCOUNT's contact fields, across BOTH Thai mobile formats.
  // Matching the subject's own mobile exactly found nobody for the reported
  // case: the two claimants share a recycled number stored as +66… for one and
  // 0… for the other, so this printed "permitted, no warnings" on a contested
  // account. A missing warning reads as uncontested, which is worse than
  // shipping no tool at all.
  const contactFilters: Record<string, unknown>[] = [];
  const phoneVariants = claimantPhoneVariants(account.phoneNumber);
  if (phoneVariants.length > 0) {
    contactFilters.push({ mobile: { $in: phoneVariants } });
    contactFilters.push({ verified_phone_e164: { $in: phoneVariants } });
  }
  if (account.email) {
    contactFilters.push({
      email: {
        $regex: `^${escapeRegexLiteral(account.email)}$`,
        $options: 'i',
      },
    });
  }
  const otherClaimants = contactFilters.length
    ? await UserModel.find({
        _id: { $ne: user._id },
        $or: contactFilters,
      })
        .select({ _id: 1 })
        .lean()
    : [];

  const settled = indexSettledMyCashbackWithdraws(
    (await WithdrawModel.aggregate(
      buildSettledMyCashbackWithdrawPipeline() as unknown as Parameters<
        typeof WithdrawModel.aggregate
      >[0],
    )) as SettledMyCashbackWithdrawRow[],
  );
  const settledOwnerUserIds = [
    ...(settled.usersByAccount.get(String(accountOid)) ?? new Set<string>()),
  ];

  console.log(`${TAG} subject`);
  console.log(`   user     ${userId} mobile=${maskTail(user.mobile)}`);
  console.log(
    `   account  ${accountId} buyerId=${account.buyerId ?? '(none)'} thb=${sumMyCashbackThb(account.balance).toFixed(2)}`,
  );
  console.log(`   reason   ${reason.trim()}`);

  const verdict = adjudicateMyCashbackLink({
    userId,
    accountId,
    userHasExistingLinks: (user.mycashback_linked_ids ?? []).length > 0,
    accountOwnerUserId: owner ? String(owner._id) : null,
    settledOwnerUserIds,
    otherClaimantUserIds: otherClaimants.map((row) => String(row._id)),
  });

  if ('refusal' in verdict) {
    console.error(`${TAG} REFUSED (${verdict.refusal})`);
    console.error(`   ${verdict.message}`);
    await mongoose.disconnect();
    process.exit(1);
    return;
  }

  for (const warning of verdict.warnings) {
    console.log(`${TAG} ! ${warning}`);
  }

  if (!apply) {
    console.log(
      `${TAG} DRY RUN — permitted, nothing written. Re-run with --apply (and MYCASHBACK_ADJUDICATION_ENABLED=true) to record it.`,
    );
    await mongoose.disconnect();
    return;
  }

  // Same fence the #1120 resolver uses: only ever writes onto an EMPTY link set,
  // so a link acquired mid-run is never overwritten. The unique partial index
  // rejects a second user taking the same account.
  const result = await UserModel.updateOne(
    {
      _id: user._id,
      $or: [
        { mycashback_linked_ids: null },
        { mycashback_linked_ids: { $size: 0 } },
      ],
    },
    {
      $set: {
        mycashback_linked_ids: [accountOid],
        mycashback_linked_at: new Date(),
        mycashback_linked_by: `admin:adjudication:${reason.trim().slice(0, 120)}`,
      },
    },
  );

  if (result.matchedCount === 1) {
    console.log(`${TAG} LINKED user=${userId} account=${accountId}`);
    console.log(
      `${TAG} reversible: clear mycashback_linked_ids and set mycashback_link_released_at.`,
    );
  } else {
    console.error(
      `${TAG} user gained a link mid-run; nothing written. Re-check and retry.`,
    );
    await mongoose.disconnect();
    process.exit(1);
  }

  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(`${TAG} failed:`, err);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
