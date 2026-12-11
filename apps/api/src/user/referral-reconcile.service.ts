import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { Types } from 'mongoose';

import { isLegacyCronEnabled } from '../common/legacy-cron-gate';
import {
  type ReferralReconcileMode,
  referralReconcileMode,
} from './referral-reconcile-gate';
import {
  reconcileReferralAttribution,
  type ReferralReconcileDeps,
} from './referral-reconcile';
import {
  ReferralReconcilePort,
  type ReconcileFriendState,
} from './referral-reconcile.port';
import {
  advanceReferralMemberSteps,
  type ReferralStepAdvanceDeps,
} from './referral-step-advance';
import type { ReferralMemberStep } from './referral-member-step';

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
    @Optional()
    @Inject(ReferralReconcilePort)
    private readonly port?: ReferralReconcilePort,
  ) {}

  mode(): ReferralReconcileMode {
    if (!this.port || !this.port.isReady()) return 'off';
    return referralReconcileMode({
      apply: process.env.REFERRAL_RECONCILE_APPLY,
      cronEnabled: isLegacyCronEnabled(),
    });
  }

  /**
   * Never throws. A scheduled sweep that takes the process down with it is a
   * worse outcome than a night of no repairs.
   */
  async run(): Promise<void> {
    const mode = this.mode();
    if (mode === 'off' || !this.port) return;
    const apply = mode === 'apply';

    try {
      const { credited, steps } = await executeReferralReconcile(this.port, {
        apply,
      });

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
      /*
       * A line of its own, and only when it happened: each of these friends
       * stays uncredited until somebody repairs the merge link, and the
       * recorded nightly line above stays as it was (#9000).
       */
      if (credited.mergeUnresolved > 0) {
        this.logger.warn(
          `Referral reconcile refused ${credited.mergeUnresolved} friend(s) ` +
            'whose inviter chain runs through a merge link it cannot follow. ' +
            'The pass went on; repair the link to credit them.',
        );
      }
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
}

export interface ExecuteReferralReconcileOptions {
  apply: boolean;
  limit?: number;
}

export async function executeReferralReconcile(
  port: ReferralReconcilePort,
  options: ExecuteReferralReconcileOptions,
): Promise<{
  credited: Awaited<ReturnType<typeof reconcileReferralAttribution>>;
  steps: Awaited<ReturnType<typeof advanceReferralMemberSteps>>;
}> {
  const apply = options.apply === true;
  const reconcileDeps: ReferralReconcileDeps = {
    claimModel: {
      create: (doc) => port.createApprovedClaim(doc),
    },
    resolveCode: (code) => port.resolveCode(code),
    questOutboxModel: {
      updateOne: (_filter, update) => {
        const doc = (update.$setOnInsert ?? {}) as Record<string, unknown>;
        return port.upsertQuestOutboxRepaired(doc);
      },
    },
    userModel: {
      find: (filter) => ({
        limit: (count) => ({
          lean: () => ({
            exec: async () => {
              const rawIn = (filter._id as { $in?: unknown[] } | undefined)
                ?.$in;
              const ids = Array.isArray(rawIn)
                ? (rawIn as Types.ObjectId[])
                : [];
              return (await port.findUsersWithoutInviter(
                ids,
                count,
              )) as unknown as Record<string, unknown>[];
            },
          }),
        }),
      }),
      findById: (id) => ({
        select: () => ({
          lean: () => ({ exec: () => port.readInviterLink(String(id)) }),
        }),
      }),
      // `recordInviterIfUnset` sends two shapes: the write and, when the
      // re-walk finds a loop, the take-back. Any other shape is refused
      // rather than read as one of them.
      updateOne: async (filter, update) => {
        const friendId = filter._id as Types.ObjectId;
        const set = update.$set as { referred_by?: unknown } | undefined;
        const unset = update.$unset as Record<string, unknown> | undefined;
        if (!unset && typeof set?.referred_by === 'string') {
          const modified = await port.setInviterIfUnset(
            friendId,
            set.referred_by,
          );
          return { modifiedCount: modified ? 1 : 0 };
        }
        if (
          !set &&
          unset &&
          'referred_by' in unset &&
          typeof filter.referred_by === 'string'
        ) {
          const cleared = await port.clearInviterIfStill(
            friendId,
            filter.referred_by,
          );
          return { modifiedCount: cleared ? 1 : 0 };
        }
        throw new Error('Unsupported member update in the referral repair');
      },
    },
    visitModel: {
      find: (filter) => ({
        lean: () => ({
          exec: () =>
            port.findVisitsByConvertedUserId(
              filter.converted_user_id as Types.ObjectId,
            ),
        }),
        limit: (count) => ({
          lean: () => ({
            exec: async () =>
              (await port.findConvertedVisitsWithReferralCode(
                count,
              )) as unknown as Record<string, unknown>[],
          }),
        }),
      }),
    },
  };

  const credited = await reconcileReferralAttribution(reconcileDeps, {
    apply,
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
  });

  const stepDeps: ReferralStepAdvanceDeps = {
    friendState: (friendId): Promise<ReconcileFriendState> =>
      port.friendState(friendId),
    funnelModel: {
      updateOne: async () => undefined,
    },
    visitModel: {
      distinct: () => port.distinctConvertedUserIds(),
      find: (filter) => ({
        lean: () => ({
          exec: () =>
            port.findVisitsByConvertedUserId(
              filter.converted_user_id as Types.ObjectId,
            ),
        }),
      }),
      updateMany: async (filter, update) => {
        const userId = filter.converted_user_id as Types.ObjectId;
        const step = (
          update.$addToSet as { steps_reached?: ReferralMemberStep }
        )?.steps_reached;
        const now = (update.$set as { last_seen_at?: Date } | undefined)
          ?.last_seen_at;
        if (step) {
          await port.recordReferralMemberStep({ now, step, userId });
        }
      },
    },
  };

  const steps = await advanceReferralMemberSteps(stepDeps, { apply });
  return { credited, steps };
}
