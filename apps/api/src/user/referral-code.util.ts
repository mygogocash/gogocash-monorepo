import { ClientSession, Model, Types } from 'mongoose';
import {
  generateReferralCode,
  normalizeReferralCode,
} from 'src/common/referral-code';
import {
  MERGE_LINK_PROJECTION,
  followMergedAccount,
  rawMergeLinkLoader,
  type MergeLinkRow,
} from './merged-account';
import { User } from './schemas/user.schema';

/** Random candidates to try before giving up on allocating a free code. */
const ALLOCATION_ATTEMPTS = 5;

/** Only match a user who has no code yet — never overwrite an existing one. */
const NO_CODE_FILTER = {
  $or: [
    { referral_code: { $exists: false } },
    { referral_code: null },
    { referral_code: '' },
  ],
};

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: number }).code === 11000
  );
}

/**
 * Give `userId` a referral code if they don't have one yet.
 *
 * Deliberately a separate guarded update rather than part of the create/upsert
 * document: it composes with every registration path (engine transaction,
 * legacy upsert, Telegram bot) without touching their write shapes, and the
 * "no code yet" filter + unique index make it race-safe — a concurrent
 * allocation simply wins and this one becomes a no-op.
 *
 * Returns the allocated code, or '' when the user already had one or
 * allocation failed. Never throws: a missing code is backfillable, a failed
 * registration is not.
 *
 * Never takes a session (#6564). Inside a transaction a duplicate candidate
 * aborts the whole transaction, the retry in the same session fails with
 * NoSuchTransaction, and the caller would get '' and a dead transaction with
 * no error. Call it after the transaction commits, as registration does.
 */
export async function ensureUserReferralCode(
  userModel: Pick<Model<User>, 'updateOne'>,
  userId: Types.ObjectId,
): Promise<string> {
  for (let attempt = 0; attempt < ALLOCATION_ATTEMPTS; attempt += 1) {
    const candidate = generateReferralCode();
    try {
      const result = await userModel.updateOne(
        { _id: userId, ...NO_CODE_FILTER },
        { $set: { referral_code: candidate } },
      );
      return (result?.modifiedCount ?? 0) > 0 ? candidate : '';
    } catch (error) {
      // E11000 = another user got this exact candidate between generate and
      // write (astronomically rare). Retry with a fresh one; anything else
      // is not worth failing a registration over.
      if (!isDuplicateKeyError(error)) {
        return '';
      }
    }
  }
  return '';
}

/**
 * Resolve a typed or link-carried referral code to its owner's user id.
 * Folds typos (lowercase, separators, O→0, I/L→1) before lookup. Returns null
 * for unknown/junk codes and on database errors — a referral that cannot be
 * resolved must degrade to "no referral", never fail the sign-up.
 *
 * #4336 slice C: a code still held by a closed (merged) account resolves to
 * the account it was merged into, so a friend using it lands on the kept
 * account (AC 10). A merge link that cannot be followed resolves to null, the
 * same "no referral": no inviter is ever credited on a guess. The owner is
 * read raw (`.lean()`, review round 1 money L4): a full document drops a
 * pointer it cannot cast, which would credit the closed account instead.
 */
export async function resolveReferralCodeToUserId(
  userModel: Pick<Model<User>, 'findOne' | 'findById'>,
  value?: string | null,
  session?: ClientSession,
): Promise<Types.ObjectId | null> {
  const code = normalizeReferralCode(value);
  if (!code) {
    return null;
  }

  try {
    const owner = await userModel.findOne(
      { referral_code: code },
      MERGE_LINK_PROJECTION,
      { session, lean: true },
    );
    if (!(owner as { _id?: unknown } | null)?._id) return null;
    return await forwardMergedInviter(
      userModel,
      owner as unknown as MergeLinkRow,
      session,
    );
  } catch {
    return null;
  }
}

/**
 * #4336 slice C: the account an inviter row ends on after merges: the row's
 * own id when it was never merged (no read). Throws when the merge link
 * cannot be followed; callers treat that as "no referral".
 *
 * `inviter` must be a RAW row (`.lean()`, or `rawMergeLinkLoader`), and every
 * chain step is read raw too (review round 1 money L4): a full Mongoose
 * document reads a broken pointer as "not merged".
 */
export async function forwardMergedInviter(
  userModel: Pick<Model<User>, 'findById'>,
  inviter: MergeLinkRow,
  session?: ClientSession,
): Promise<Types.ObjectId> {
  const { account } = await followMergedAccount<MergeLinkRow>(
    inviter,
    rawMergeLinkLoader(userModel, session),
  );
  return new Types.ObjectId(String(account._id));
}
