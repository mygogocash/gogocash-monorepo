/**
 * Credit the inviters our own funnel already knows about.
 *
 * WHY THIS EXISTS: an invitation is remembered in two places that fail
 * independently. The friend's phone remembers the link and is what writes
 * `referred_by` at signup; our own server writes a funnel row from the
 * install's consent id. A friend who opens the link in LINE and finishes in
 * Safari loses the first and keeps the second — and nothing ever read the
 * second. The result is an inviter who earned nothing and a friend who never
 * knew, which is the complaint this whole programme keeps generating.
 *
 * WHAT THIS TOUCHES: members with no inviter at all. For each, it reads their
 * own converted funnel rows, takes the most recent invite those rows name, and
 * writes `referred_by`. An existing inviter is NEVER replaced — the condition
 * rides in the update filter, so a friend credited between the read and the
 * write is left exactly as they are.
 *
 * WHAT IT DELIBERATELY DOES NOT TOUCH: money. `referred_by` is what the bonus
 * engine reads at the friend's NEXT approved conversion, so a credit here earns
 * from the next purchase forward. Settled purchases are not reopened and no
 * payout is recalculated.
 *
 * PDPA: no email, phone, name or raw id is printed. Output is counts only.
 *
 * Usage:
 *   MONGO_URI='<uri>' npm run reconcile:referral-attribution:dry
 *   MONGO_URI='<uri>' npm run reconcile:referral-attribution:apply
 *
 * Default is a dry run. `--dry-run` beats `--apply`.
 */

import 'dotenv/config';
import mongoose, { Types } from 'mongoose';

import { normalizeReferralCode } from '../src/common/referral-code';
import {
  type ReferralReconcileSummary,
  reconcileReferralAttribution,
} from '../src/user/referral-reconcile';
import { advanceReferralMemberSteps } from '../src/user/referral-step-advance';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

export type ReferralReconcileOptions = { apply: boolean; limit: number };

export function parseReferralReconcileOptions(
  argv: readonly string[],
): ReferralReconcileOptions {
  const limitArg = argv.find((arg) => arg.startsWith('--limit='));
  const parsed = Number(limitArg?.split('=')[1]);
  return {
    apply: argv.includes('--apply') && !argv.includes('--dry-run'),
    limit: Number.isInteger(parsed) && parsed > 0 ? parsed : 500,
  };
}

async function main(): Promise<void> {
  const options = parseReferralReconcileOptions(process.argv.slice(2));
  const uri = process.env.MONGO_URI;
  if (!uri) {
    throw new Error('MONGO_URI is required.');
  }

  await mongoose.connect(
    uri,
    scriptMongoAppNameOption('reconcile-referral-attribution'),
  );
  try {
    const db = mongoose.connection.db;
    if (!db) throw new Error('No database handle after connect.');

    const users = db.collection('users');
    const visits = db.collection('referralvisits');
    const claims = db.collection('referralclaims');
    // A manual repair queues the inviter's join points exactly as the nightly
    // one does. Without it, running this by hand recreates the very gap the
    // reconciler was changed to close.
    const questOutbox = db.collection('quest_outbox');

    const summary: ReferralReconcileSummary =
      await reconcileReferralAttribution(
        {
          claimModel: {
            create: (doc) =>
              claims.insertOne({ ...doc, createdAt: new Date() }),
          },
          /*
           * A link can carry either shape: a six-character code, or the
           * inviter's raw id from the older `?referral_id=` links. Both are
           * still in circulation, so both have to resolve or the older half of
           * the funnel silently reconciles to nobody.
           */
          resolveCode: async (code) => {
            const raw = code.trim();
            if (Types.ObjectId.isValid(raw) && raw.length === 24) {
              const byId = await users.findOne(
                { _id: new Types.ObjectId(raw) },
                { projection: { _id: 1 } },
              );
              return byId ? String(byId._id) : null;
            }
            const normalized = normalizeReferralCode(raw);
            if (!normalized) return null;
            const owner = await users.findOne(
              { referral_code: normalized },
              { projection: { _id: 1 } },
            );
            return owner ? String(owner._id) : null;
          },
          userModel: {
            find: (filter) => ({
              limit: (count: number) => ({
                lean: () => ({
                  exec: () => users.find(filter).limit(count).toArray(),
                }),
              }),
            }),
            // The loop guard's walk (#2608): the member's id and inviter only.
            findById: (id) => ({
              select: () => ({
                lean: () => ({
                  exec: () =>
                    users.findOne(
                      { _id: id as Types.ObjectId },
                      { projection: { _id: 1, referred_by: 1 } },
                    ),
                }),
              }),
            }),
            updateOne: (filter, update) => users.updateOne(filter, update),
          },
          questOutboxModel: {
            updateOne: (filter, update, options) =>
              questOutbox.updateOne(filter, update, options),
          },
          visitModel: {
            find: (filter) => ({
              lean: () => ({ exec: () => visits.find(filter).toArray() }),
              limit: (count: number) => ({
                lean: () => ({
                  exec: () => visits.find(filter).limit(count).toArray(),
                }),
              }),
            }),
          },
        },
        { apply: options.apply, limit: options.limit },
      );

    /*
     * The forward half. Each of these moments lives in a different module —
     * phone verification, the affiliate mint, the payout worker — so the
     * funnel reads their state rather than being hooked into all three. That
     * keeps it entirely downstream of the money paths it describes, and it
     * fills in every friend who converted before any of this existed.
     */
    const steps = await advanceReferralMemberSteps(
      {
        friendState: async (friendId) => {
          const [member, activation, conversion] = await Promise.all([
            users.findOne(
              { _id: friendId },
              { projection: { verified_phone_e164: 1 } },
            ),
            db.collection('affiliate_mint_reservations').findOne({
              status: { $in: ['provider_succeeded', 'committed'] },
              user_id: friendId,
            }),
            db.collection('conversions').findOne({
              conversion_status: { $in: ['approved', 'paid'] },
              user_id: friendId,
            }),
          ]);
          return {
            activated: Boolean(activation),
            conversionApproved: Boolean(conversion),
            phoneVerified: Boolean(
              (member as { verified_phone_e164?: unknown } | null)
                ?.verified_phone_e164,
            ),
          };
        },
        funnelModel: {
          updateOne: (filter, update, opts) =>
            db
              .collection('referralfunneldays')
              .updateOne(filter, update, opts ?? {}),
        },
        visitModel: {
          distinct: (field, filter) => visits.distinct(field, filter),
          find: (filter) => ({
            lean: () => ({ exec: () => visits.find(filter).toArray() }),
          }),
          updateMany: (filter, update) => visits.updateMany(filter, update),
        },
      },
      { apply: options.apply },
    );

    const mode = options.apply ? 'applied' : 'dry run';
    console.log(
      `[reconcile-referral-attribution] ${mode} — examined ${summary.examined}, ` +
        `creditable ${summary.creditable}, credited ${summary.credited}, ` +
        `unknown code ${summary.unknownCode}, self-referral ${summary.selfReferral}, ` +
        `referral loop ${summary.referralCycle}, ` +
        `already referred ${summary.alreadyReferred}`,
    );
    console.log(
      `[reconcile-referral-attribution] ${mode} — forward funnel: ` +
        `${steps.examined} invited friends examined, ${steps.stepsClaimed} steps claimed`,
    );
    if (!options.apply && summary.creditable > 0) {
      console.log(
        'Nothing was written. Re-run with --apply to credit these inviters.',
      );
    }
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error('[reconcile-referral-attribution]', error);
    process.exitCode = 1;
  });
}
