import { Model, Types, isValidObjectId } from 'mongoose';
import { normalizeReferralCode } from 'src/common/referral-code';
import type { User } from './schemas/user.schema';
import { resolveReferrerCard, type ReferrerCard } from './referrer-card';
import {
  REFERRAL_LINK_OPEN_RETENTION_DAYS,
  type ReferralLinkOpen,
} from './schemas/referral-link-open.schema';

/**
 * Write down that an invite link was opened (#2608).
 *
 * Called from the public landing endpoint, which already learns of every open
 * and until now threw the fact away. Nothing recorded here describes the person
 * who opened the link — see the schema for why that is deliberate rather than
 * an omission.
 */

/** The legacy `?referral_id=` shape: the inviter's raw id, straight off the link. */
const REFERRAL_ID_PATTERN = /^[0-9a-f]{24}$/i;

const MS_DAY = 86_400_000;

export type ReferralLinkOpenInput = {
  /** The invite value exactly as the link carried it. */
  value?: string | null;
  /** Whether it matched a member whose card could be shown. */
  resolved: boolean;
  now?: Date;
};

/**
 * Never rejects, and never throws.
 *
 * The caller is a pre-authentication page render: a lost row costs one line of
 * funnel data, while a thrown write costs a friend the sight of who invited
 * them, at the exact moment they are deciding whether to sign up. The row is
 * always the cheaper thing to lose.
 */
export async function recordReferralLinkOpen(
  linkOpenModel: Pick<Model<ReferralLinkOpen>, 'create'>,
  input: ReferralLinkOpenInput,
): Promise<void> {
  const raw = typeof input.value === 'string' ? input.value.trim() : '';
  if (!raw) return;

  /*
   * The same two shapes the resolver accepts, recognised the same way. A value
   * that is neither was never a link this app produced — junk, a crawler, or a
   * guess at the six-character space — and recording it would put noise in the
   * funnel while teaching us nothing about a real invite.
   */
  let code = '';
  let shape = '';
  if (REFERRAL_ID_PATTERN.test(raw) && isValidObjectId(raw)) {
    code = new Types.ObjectId(raw).toHexString();
    shape = 'referral_id';
  } else {
    const normalized = normalizeReferralCode(raw);
    if (normalized.length === 6) {
      code = normalized;
      shape = 'ref';
    }
  }
  if (!code) return;

  const now = input.now ?? new Date();
  try {
    await linkOpenModel.create({
      referral_code: code,
      link_shape: shape,
      resolved: input.resolved,
      expires_at: new Date(
        now.getTime() + REFERRAL_LINK_OPEN_RETENTION_DAYS * MS_DAY,
      ),
    });
  } catch {
    // Deliberately silent: see the contract above. There is nothing the landing
    // page can do about a failed funnel write, and nothing it should do.
  }
}

/**
 * Read the inviter's card AND write down that the link was opened.
 *
 * The two belong together. "Every card read is recorded" is what the whole
 * funnel rests on, and as two separate calls at the call site it is a thing
 * somebody has to remember at every future one. Here it is a fact with a test
 * holding it.
 *
 * The card is returned whatever happens to the row: `recordReferralLinkOpen`
 * swallows its own failures, and a missing model — a construction with no
 * funnel wired — simply records nothing.
 */
export async function readReferrerCardRecordingOpen(
  userModel: Pick<Model<User>, 'findOne'>,
  linkOpenModel: Pick<Model<ReferralLinkOpen>, 'create'> | null | undefined,
  value?: string | null,
): Promise<ReferrerCard | null> {
  const card = await resolveReferrerCard(userModel, value);
  if (linkOpenModel) {
    await recordReferralLinkOpen(linkOpenModel, {
      value,
      resolved: card !== null,
    });
  }
  return card;
}
