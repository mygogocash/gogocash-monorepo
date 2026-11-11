import mongoose from 'mongoose';
import { bangkokDayKey } from '../ads/rewarded-ads-day';
import type { ReferralVisitDevice } from './referral-device';
import type { ReferralLinkShape } from './referral-link-open';
import { REFERRAL_VIEW_RETENTION_DAYS } from './referral-view-id';

/**
 * Where an invited friend got to, and where they stopped.
 *
 * Two things are written, and they are deliberately different in kind:
 *
 *  1. THE VISIT — one row per (view id × invite code), holding the device, the
 *     steps reached, and for a friend who agreed, a timed trail. While the
 *     friend is a visitor it carries a rolling ninety-day expiry and is meant
 *     to be lost. Once sign-up links it to their account it carries none and
 *     is kept until the account is deleted; no later beacon gives it one back.
 *  2. THE DAY TALLY — how many people reached each step, on each device, on
 *     each day. It holds no identity at all and is meant to be kept.
 *
 * The tally is not computed from the visits at deletion time; it is incremented
 * as each step is first reached. That ordering is the whole reliability story:
 * a nightly job that had to rescue statistics before a TTL fired would lose
 * them permanently the first night it did not run, and nobody would notice for
 * three months. Writing forward means the ninety-day delete has nothing to
 * rescue and can never be too late.
 *
 * Founder's rules, 2026-09-15:
 *  - ticked the permission box  -> record the full set, trail included;
 *  - did not tick              -> device, dead spot, and the refusal itself.
 * The consent flag is therefore not a gate on whether a visitor is recorded. It
 * is a gate on how much, which is what makes a refusal visible in the funnel
 * instead of invisible.
 */

/**
 * Ordered landing-to-signup. Position IS rank, so the furthest step a friend
 * reached is just the highest index they touched.
 *
 * `consent_declined` sits BELOW `consent_accepted` on purpose. Someone who
 * closes the box, thinks, and then ticks it has accepted; ranking the refusal
 * higher would file a friend who converted as a refusal for the life of the
 * row.
 */
export const REFERRAL_VISIT_STEPS = [
  'link_opened',
  'inviter_shown',
  'consent_shown',
  'consent_declined',
  'consent_accepted',
  'signup_started',
  'signup_completed',
  // Everything below happens after the friend stops being a visitor, and is
  // written by the server against their account rather than their install —
  // see `referral-member-step.ts`. They extend the same ranked list because
  // the furthest step a friend reached is still the answer to "where did this
  // invitation stop", and for a converted friend that answer now runs all the
  // way to the purchase the inviter is actually paid for.
  'phone_verified',
  'first_activation',
  'first_conversion_approved',
] as const;

export type ReferralVisitStep = (typeof REFERRAL_VISIT_STEPS)[number];

const MS_DAY = 86_400_000;

/**
 * A trail is evidence of a journey, not a log. Fifty entries is far past any
 * real landing and stops a stuck client growing one document without bound.
 */
export const REFERRAL_VISIT_TRAIL_CAP = 50;

/**
 * The only steps a BROWSER may report, and the security boundary of the public
 * step endpoint.
 *
 * Three steps are deliberately missing:
 *  - `link_opened` belongs to the landing beacon, which decides `resolved` in
 *    the same breath; accepting it here would split one arrival across two
 *    writers that could disagree.
 *  - `inviter_shown` is the server's own answer about whether a code resolved.
 *  - `signup_completed` is the difference between a stranger and a member. A
 *    caller able to assert it could manufacture members in the funnel who never
 *    created an account, so it is written server-side at the real moment.
 */
export const CLIENT_REPORTABLE_REFERRAL_STEPS = [
  'consent_shown',
  'consent_declined',
  'consent_accepted',
  'signup_started',
] as const;

export type ClientReportableReferralStep =
  (typeof CLIENT_REPORTABLE_REFERRAL_STEPS)[number];

export function isClientReportableReferralStep(
  value: unknown,
): value is ClientReportableReferralStep {
  return (
    typeof value === 'string' &&
    (CLIENT_REPORTABLE_REFERRAL_STEPS as readonly string[]).includes(value)
  );
}

export function isReferralVisitStep(
  value: unknown,
): value is ReferralVisitStep {
  return (
    typeof value === 'string' &&
    (REFERRAL_VISIT_STEPS as readonly string[]).includes(value)
  );
}

/** The dead spot: the furthest step reached, whatever order they arrived in. */
export function referralVisitFurthestStep(
  steps: readonly string[],
): ReferralVisitStep | null {
  let furthest = -1;
  for (const step of steps) {
    const rank = (REFERRAL_VISIT_STEPS as readonly string[]).indexOf(step);
    if (rank > furthest) furthest = rank;
  }
  return furthest < 0 ? null : REFERRAL_VISIT_STEPS[furthest];
}

/** Only the field this module reads back; the rest of the row is not its business. */
export interface ReferralVisitBefore {
  steps_reached?: string[] | null;
}

export interface ReferralVisitDeps {
  visitModel: {
    findOneAndUpdate(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
      options?: Record<string, unknown>,
    ): Promise<ReferralVisitBefore | null>;
  };
  funnelModel: {
    updateOne(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
      options?: Record<string, unknown>,
    ): Promise<unknown>;
  };
}

export interface ReferralVisitInput {
  /** From `resolveReferralViewId`. Null when the caller sent no consent id. */
  viewId: string | null;
  /** Already normalised by the caller — this module does not re-derive it. */
  referralCode: string;
  linkShape?: ReferralLinkShape | null;
  device: ReferralVisitDevice;
  step: ReferralVisitStep;
  /** Whether this friend has agreed to be followed through the flow. */
  consentGranted: boolean;
  now?: Date;
}

/**
 * Never throws.
 *
 * Same contract as the link-open beacon it rides beside: the friend is standing
 * in front of a sign-up form, and nothing they can see depends on this write. A
 * lost row costs one line of funnel data. An error costs a signup.
 */
export async function recordReferralVisitStep(
  deps: ReferralVisitDeps,
  input: ReferralVisitInput,
): Promise<void> {
  if (!isReferralVisitStep(input.step)) return;

  const code =
    typeof input.referralCode === 'string' ? input.referralCode.trim() : '';
  if (!code) return;

  const now = input.now ?? new Date();
  const viewId = typeof input.viewId === 'string' ? input.viewId.trim() : '';

  try {
    /*
     * Without a view id the same person cannot be told from a new one, so the
     * tally counts every report. That over-counts a returning visitor, and it
     * is still the better error: the alternative drops anyone on an older build
     * or with storage the browser refuses, and those are exactly the people
     * most likely to be stuck.
     */
    let firstTimeAtThisStep = true;

    if (viewId) {
      const update: VisitUpdate = mongoose.trusted({
        // Idempotent by construction: a replayed beacon adds no second entry
        // and needs no read-then-write to be safe under concurrency.
        $addToSet: { steps_reached: input.step },
        $set: {
          consent_granted: input.consentGranted,
          device: input.device,
          last_seen_at: now,
        },
      });

      if (input.consentGranted) {
        update.$push = {
          trail: mongoose.trusted({
            $each: [{ at: now, step: input.step }],
            $slice: -REFERRAL_VISIT_TRAIL_CAP,
          }),
        };
      }

      const before = await writeVisit(
        deps,
        { referral_code: code, view_id: viewId },
        update,
        {
          // Rolling, not fixed: ninety days of SILENCE expires a trail, not
          // ninety days of age. Founder's decision — a friend who opens the
          // link again on day eighty is still deciding.
          expiresAt: new Date(
            now.getTime() + REFERRAL_VIEW_RETENTION_DAYS * MS_DAY,
          ),
          onInsert: {
            first_seen_at: now,
            link_shape: input.linkShape ?? null,
          },
        },
      );
      const reached = before?.steps_reached;
      firstTimeAtThisStep =
        !Array.isArray(reached) || !reached.includes(input.step);
    }

    if (!firstTimeAtThisStep) return;

    await deps.funnelModel.updateOne(
      {
        consent_granted: input.consentGranted,
        day: bangkokDayKey(now),
        device: input.device,
        step: input.step,
      },
      { $inc: { count: 1 } },
      { upsert: true },
    );
  } catch {
    /*
     * Deliberately silent: see the contract above. Worth naming the one error
     * that looks alarming and is not — a duplicate key on the unique
     * (view_id, referral_code) index that gets this far has already been
     * retried once in `writeVisit`. It means the record changed hands between
     * two writes milliseconds apart, such as a sign-up landing mid-beacon.
     * Dropping that one beacon costs one step of funnel data and never makes a
     * second row for the same person.
     */
  }
}

type VisitUpdate = { $set: Record<string, unknown> } & Record<string, unknown>;

/**
 * The one write a beacon makes to its (view id × invite code) record, shaped
 * by whose record it is.
 *
 * A VISITOR's record is upserted and its ninety days start again from this
 * click. A record LINKED to an account at sign-up (`converted_user_id`, see
 * `referral-visit-conversion.ts`) gets the same steps, trail and tally, but
 * never an expiry and never an unlink: it is kept until the account is
 * deleted. A beacon does reach it — the same phone opening the same invite
 * again while signed out still resolves to the same view id.
 *
 * The visitor filter refuses a linked record, so on one the upsert tries to
 * insert a second row for the same pair and the unique index rejects it. That
 * rejection is the signal to write the linked record instead. Each write
 * carries its own condition, so there is no read-then-write window for a
 * sign-up to fall into.
 *
 * The same rejection is also what two first beacons from one visitor racing
 * each other look like. Mongo retries that case by itself only when the filter
 * is nothing but the unique key, which the visitor filter no longer is. So
 * when no linked record answers, the visitor write is made once more, and now
 * finds the row the other request created.
 */
async function writeVisit(
  deps: ReferralVisitDeps,
  key: { referral_code: string; view_id: string },
  update: VisitUpdate,
  visitorOnly: { expiresAt: Date; onInsert: Record<string, unknown> },
): Promise<ReferralVisitBefore | null> {
  // The pre-image is what says whether this step is new to this person. The
  // tally must count people, not requests: it is the only thing that outlives
  // the visit, so a double count is permanent.
  const writeVisitorRecord = () =>
    deps.visitModel.findOneAndUpdate(
      { ...key, converted_user_id: mongoose.trusted({ $exists: false }) },
      {
        ...update,
        $set: { ...update.$set, expires_at: visitorOnly.expiresAt },
        $setOnInsert: visitorOnly.onInsert,
      },
      { returnDocument: 'before', upsert: true },
    );

  try {
    return await writeVisitorRecord();
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
  }

  const linked = await deps.visitModel.findOneAndUpdate(
    { ...key, converted_user_id: mongoose.trusted({ $exists: true }) },
    update,
    { returnDocument: 'before' },
  );
  return linked ?? writeVisitorRecord();
}

function isDuplicateKeyError(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 11000;
}
