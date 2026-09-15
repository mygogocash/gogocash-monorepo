import { Model, Types, isValidObjectId } from 'mongoose';
import { normalizeReferralCode } from 'src/common/referral-code';
import {
  REFERRAL_LINK_OPEN_RETENTION_DAYS,
  type ReferralLinkOpen,
} from './schemas/referral-link-open.schema';

/**
 * Write down that an invite link was opened (#2608, corrected by #2739).
 *
 * The caller reports the shape; this module never derives it. The first version
 * of this file read it off the value's format and hung the write on
 * `GET /user/referrer/:code`, on the belief that the landing page already told
 * the server about every open. Both halves were wrong:
 *
 *  - that endpoint is called from an effect fed by PERSISTED referral state, so
 *    it re-fires on every auth-screen mount for the life of the attribution
 *    window — it counts mounts, not opens;
 *  - the route receives only the already-extracted code, so `liff_state` is
 *    invisible to it and every LINE arrival was filed as `ref`.
 *
 * The true landing moment, and the only place all three shapes are known, is
 * the client's own capture step. That is now the caller.
 *
 * Nothing recorded here describes the person who opened the link — see the
 * schema for why that is deliberate rather than an omission.
 */

/** The legacy `?referral_id=` shape: the inviter's raw id, straight off the link. */
const REFERRAL_ID_PATTERN = /^[0-9a-f]{24}$/i;

const MS_DAY = 86_400_000;

/**
 * Mirrors `ReferralInviteLinkShape` in `@gogocash/analytics-schema` and in the
 * app's `pendingReferral.ts`. Kept as a local list because the value arrives on
 * a public endpoint as untrusted input and has to be checked, not assumed.
 */
export const REFERRAL_LINK_SHAPES = [
  'referral_id',
  'ref',
  'liff_state',
] as const;

export type ReferralLinkShape = (typeof REFERRAL_LINK_SHAPES)[number];

export function isReferralLinkShape(
  value: unknown,
): value is ReferralLinkShape {
  return (
    typeof value === 'string' &&
    (REFERRAL_LINK_SHAPES as readonly string[]).includes(value)
  );
}

export type ReferralLinkOpenInput = {
  /** The invite value exactly as the link carried it. */
  value?: string | null;
  /** How the invite arrived, as only the client can know. */
  linkShape?: ReferralLinkShape | null;
  /** Whether it matched a member whose card could be shown. */
  resolved: boolean;
  now?: Date;
};

/**
 * Never rejects, and never throws.
 *
 * The caller is a fire-and-forget beacon from a pre-authentication landing page.
 * A lost row costs one line of funnel data; a thrown write costs a friend an
 * error at the exact moment they are deciding whether to sign up. The row is
 * always the cheaper thing to lose.
 */
export async function recordReferralLinkOpen(
  linkOpenModel: Pick<Model<ReferralLinkOpen>, 'create'>,
  input: ReferralLinkOpenInput,
): Promise<void> {
  const raw = typeof input.value === 'string' ? input.value.trim() : '';
  if (!raw) return;

  // Untrusted: this arrives on a public endpoint. An unrecognised shape is
  // dropped rather than guessed at, because guessing is the exact defect this
  // rewrite exists to remove.
  if (!isReferralLinkShape(input.linkShape)) return;

  /*
   * The value still has to be one of the two things a real link carries. A
   * value that is neither was never a link this app produced — junk, a crawler,
   * or a guess at the six-character space — and recording it would put noise in
   * the funnel while teaching us nothing about a real invite.
   *
   * Note this is a check on the VALUE, not a derivation of the shape: a LINE
   * arrival carries an ordinary code, and is told apart only by what the caller
   * reports.
   */
  let code = '';
  if (REFERRAL_ID_PATTERN.test(raw) && isValidObjectId(raw)) {
    code = new Types.ObjectId(raw).toHexString();
  } else {
    const normalized = normalizeReferralCode(raw);
    if (normalized.length === 6) code = normalized;
  }
  if (!code) return;

  const now = input.now ?? new Date();
  try {
    await linkOpenModel.create({
      referral_code: code,
      link_shape: input.linkShape,
      resolved: input.resolved,
      expires_at: new Date(
        now.getTime() + REFERRAL_LINK_OPEN_RETENTION_DAYS * MS_DAY,
      ),
    });
  } catch {
    // Deliberately silent: see the contract above. There is nothing a landing
    // page can do about a failed funnel write, and nothing it should do.
  }
}
