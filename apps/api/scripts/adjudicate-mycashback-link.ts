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

  const code = await adjudicate(
    { users: UserModel, accounts: MyCashbackModel, withdraws: WithdrawModel },
    { userId, accountId, reason, apply },
  );
  await mongoose.disconnect();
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
