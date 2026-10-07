import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';

import { normalizeReferralCode } from '../common/referral-code';
import { isLegacyCronEnabled } from '../common/legacy-cron-gate';
import {
  type ReferralReconcileMode,
  referralReconcileMode,
} from './referral-reconcile-gate';
import { reconcileReferralAttribution } from './referral-reconcile';
import { advanceReferralMemberSteps } from './referral-step-advance';
import { isReferralViewTrackingEnabled } from './referral-view-id';
import {
  QuestOutbox,
  QuestOutboxDocument,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import { ReferralClaim } from './schemas/referral-claim.schema';
import { ReferralFunnelDay } from './schemas/referral-funnel-day.schema';
import { ReferralVisit } from './schemas/referral-visit.schema';
import { User } from './schemas/user.schema';

/**
 * The nightly repair, and the forward funnel catching up.
 *
 * Both halves of the same idea: our own records already know things nobody is
 * reading. An inviter whose friend lost the link on their phone is sitting
 * uncredited beside a funnel row naming them, and a friend who has been
 * shopping for weeks is still filed as "signed up".
 *
 * IT REPORTS BEFORE IT WRITES. The default is a dry run — the whole read, real
 * numbers in the log, nothing changed. Writing needs its own switch, because
 * this sets `referred_by` and deploying a job must not be the same act as
 * turning money on. See `referral-reconcile-gate`.
 *
 * THE CONVERSION AND ACTIVATION READS GO THROUGH THE RAW CONNECTION rather than
 * injected models. Both collections belong to other modules, and this only ever
 * asks whether a row exists; importing their schemas to answer a yes/no would
 * couple the funnel to two modules it must stay downstream of.
 */
@Injectable()
export class ReferralReconcileService {
  private readonly logger = new Logger(ReferralReconcileService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @Optional()
    @InjectModel(ReferralVisit.name)
    private readonly visitModel?: Model<ReferralVisit>,
    @Optional()
    @InjectModel(ReferralClaim.name)
    private readonly claimModel?: Model<ReferralClaim>,
    @Optional()
    @InjectModel(ReferralFunnelDay.name)
    private readonly funnelModel?: Model<ReferralFunnelDay>,
    /*
     * Where a rescued invitation's JOIN POINTS are queued. Optional like its
     * siblings so a missing registration cannot stop the repair running, and
     * counted in the summary when it is absent rather than passing silently.
     */
    @Optional()
    @InjectModel(QuestOutbox.name)
    private readonly questOutboxModel?: Model<QuestOutboxDocument>,
  ) {}

  mode(): ReferralReconcileMode {
    if (!this.visitModel || !this.claimModel || !this.funnelModel) return 'off';
    return referralReconcileMode({
      apply: process.env.REFERRAL_RECONCILE_APPLY,
      cronEnabled: isLegacyCronEnabled(),
      trackingEnabled: isReferralViewTrackingEnabled(),
    });
  }

  /**
   * Never throws. A scheduled sweep that takes the process down with it is a
   * worse outcome than a night of no repairs.
   */
  async run(): Promise<void> {
    const mode = this.mode();
    if (mode === 'off') return;
    const apply = mode === 'apply';

    try {
      const credited = await reconcileReferralAttribution(
        {
          claimModel: this.claimModel!,
          resolveCode: (code) => this.resolveCode(code),
          questOutboxModel: this.questOutboxModel as never,
          userModel: this.userModel as never,
          visitModel: this.visitModel as never,
        },
        { apply },
      );

      const steps = await advanceReferralMemberSteps(
        {
          friendState: (friendId) => this.friendState(friendId),
          funnelModel: this.funnelModel!,
          visitModel: this.visitModel as never,
        },
        { apply },
      );

      this.logger.log(
        `Referral reconcile (${mode}): examined=${credited.examined} ` +
          `pointsQueued=${credited.pointsQueued} ` +
          `creditable=${credited.creditable} credited=${credited.credited} ` +
          `unknownCode=${credited.unknownCode} selfReferral=${credited.selfReferral} ` +
          `referralCycle=${credited.referralCycle} ` +
          `alreadyReferred=${credited.alreadyReferred} ` +
          `invitations=${credited.invitationsScanned}${credited.invitationScanCapped ? ' (CAPPED)' : ''} | ` +
          `friends=${steps.examined} stepsClaimed=${steps.stepsClaimed}`,
      );
      if (!apply && credited.creditable > 0) {
        this.logger.warn(
          `Referral reconcile is reporting only: ${credited.creditable} inviter(s) ` +
            'would be credited. Set REFERRAL_RECONCILE_APPLY=true to write.',
        );
      }
    } catch (error) {
      this.logger.error(
        'Referral reconcile failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /**
   * An invite value to an account, in either shape a link can carry.
   *
   * `?ref=K7M2QX` stores the six-character code and the older `?referral_id=`
   * stores the inviter's raw id. Plenty of the second are still in circulation,
   * so reading only the first would reconcile half the funnel to nobody.
   */
  private async resolveCode(code: string): Promise<string | null> {
    const raw = code.trim();
    try {
      if (raw.length === 24 && Types.ObjectId.isValid(raw)) {
        const byId = await this.userModel
          .findById(raw)
          .select('_id')
          .lean()
          .exec();
        return byId ? String((byId as { _id: unknown })._id) : null;
      }
      const normalized = normalizeReferralCode(raw);
      if (!normalized) return null;
      const owner = await this.userModel
        .findOne({ referral_code: normalized })
        .select('_id')
        .lean()
        .exec();
      return owner ? String((owner as { _id: unknown })._id) : null;
    } catch {
      return null;
    }
  }

  private async friendState(friendId: Types.ObjectId): Promise<{
    phoneVerified: boolean;
    activated: boolean;
    conversionApproved: boolean;
  }> {
    const db = this.connection.db;
    if (!db) {
      return {
        activated: false,
        conversionApproved: false,
        phoneVerified: false,
      };
    }

    const [member, activation, conversion] = await Promise.all([
      this.userModel
        .findById(friendId)
        .select('verified_phone_e164')
        .lean()
        .exec(),
      db.collection('affiliate_mint_reservations').findOne({
        status: { $in: ['provider_succeeded', 'committed'] },
        user_id: friendId,
      }),
      // #3107 / D7 — referral bonus waits for Confirmed (partner paid).
      db.collection('conversions').findOne({
        user_id: friendId,
        $or: [
          { conversion_status: 'paid' },
          {
            conversion_status: 'approved',
            'raw.status': 'paid',
          },
        ],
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
  }
}
