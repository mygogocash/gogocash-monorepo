import {
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Types } from 'mongoose';

import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { requireObjectId } from 'src/common/mongo-query';
import { assertQuestVisible } from 'src/point/quest-geo-scope';
import { isPositiveReferralCap } from 'src/point/quest-revision-readiness';

import {
  summariseQuestReferralEarnings,
  type ReferralEarningsInviter,
} from './quest-referral-earnings';
import { QuestReferralEarningsPort } from './quest-referral-earnings.port';
import { referralStageAwardPoints } from './quest-task-progress.service';
import {
  isReferralV2Enabled,
  REFERRAL_V2_START_LINE_PROVIDER,
  type ReferralV2StartLineProvider,
} from './referral-v2';

/** Rows read per request. A quest past this is reported as truncated. */
const REFERRAL_EARNINGS_ROW_LIMIT = 5000;

export type QuestReferralEarningsResponse = {
  quest_id: string;
  /** False when the quest has no enabled friend-referral task. */
  has_referral_task: boolean;
  rules: {
    referral_v2_enabled: boolean;
    referral_v2_started_at: string | null;
    completion_rule: 'account_created' | 'first_earning_conversion' | null;
    points: number;
    joined_points: number;
    purchased_points: number;
    max_referrals_per_user: number | null;
  };
  totals: {
    inviters: number;
    friends_counted: number;
    points_active: number;
    /**
     * Under the approved rules only: friends who joined inside the quest (and
     * after the start line) and have not verified a phone, so their join half
     * is waiting. Null with the switch off.
     */
    friends_awaiting_phone: number | null;
  };
  inviters: ReferralEarningsInviter[];
  truncated: boolean;
};

/**
 * #2586 — the admin read side of the referral quest: the rules a quest runs
 * and who earned what under them. Read only; it writes nothing.
 */
@Injectable()
export class QuestReferralEarningsService {
  constructor(
    private readonly store: QuestReferralEarningsPort,
    @Optional()
    @Inject(REFERRAL_V2_START_LINE_PROVIDER)
    private readonly referralV2StartLine?: ReferralV2StartLineProvider,
  ) {}

  async getQuestReferralEarnings(
    questId: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<QuestReferralEarningsResponse> {
    const oid = requireObjectId(questId, 'quest id');
    const quest = await this.store.questWithTaskOffers(oid);
    if (!quest) throw new NotFoundException('Quest not found.');
    assertQuestVisible(quest as never, access);

    const task = [...(quest.tasks ?? [])]
      .filter(
        (candidate) =>
          candidate.enabled !== false &&
          candidate.task_type === 'friend_referral',
      )
      .sort(
        (left, right) => Number(left.sort_order) - Number(right.sort_order),
      )[0];
    const completionRule =
      task?.completion_rule === 'account_created' ||
      task?.completion_rule === 'first_earning_conversion'
        ? task.completion_rule
        : null;
    const points = Number.isInteger(Number(task?.points))
      ? Number(task?.points)
      : 0;
    const splitInput = {
      points,
      completion_rule: completionRule ?? undefined,
    };
    const cap = quest.reward_caps?.max_referrals_per_user;

    const v2Enabled = isReferralV2Enabled();
    const startedAt =
      v2Enabled && this.referralV2StartLine
        ? await this.referralV2StartLine()
        : null;

    const rows = await this.store.friendReferralRows(
      oid,
      REFERRAL_EARNINGS_ROW_LIMIT + 1,
    );
    const truncated = rows.length > REFERRAL_EARNINGS_ROW_LIMIT;
    const kept = truncated ? rows.slice(0, REFERRAL_EARNINGS_ROW_LIMIT) : rows;

    const ids = new Set<string>();
    for (const row of kept) {
      for (const value of [row.beneficiary_user_id, row.referee_user_id]) {
        const id = String(value ?? '');
        if (Types.ObjectId.isValid(id)) ids.add(id);
      }
    }
    const users = ids.size
      ? await this.store.usernames([...ids].map((id) => new Types.ObjectId(id)))
      : [];
    const names = new Map<string, string>();
    for (const user of users) {
      if (typeof user.username === 'string' && user.username.trim()) {
        names.set(String(user._id), user.username.trim());
      }
    }
    const inviters = summariseQuestReferralEarnings(kept, names);

    let awaitingPhone: number | null = null;
    if (v2Enabled && startedAt && task) {
      const questStart = new Date(quest.start_date);
      const from = startedAt > questStart ? startedAt : questStart;
      awaitingPhone = await this.store.countAwaitingPhone(
        from,
        new Date(quest.end_date),
      );
    }

    return {
      quest_id: String(quest._id),
      has_referral_task: Boolean(task),
      rules: {
        referral_v2_enabled: v2Enabled,
        referral_v2_started_at: startedAt ? startedAt.toISOString() : null,
        completion_rule: completionRule,
        points,
        joined_points: task
          ? referralStageAwardPoints(splitInput, 'joined')
          : 0,
        purchased_points:
          task && completionRule === 'first_earning_conversion'
            ? referralStageAwardPoints(splitInput, 'purchased')
            : 0,
        max_referrals_per_user: isPositiveReferralCap(cap) ? Number(cap) : null,
      },
      totals: {
        inviters: inviters.length,
        friends_counted: inviters.reduce(
          (sum, inviter) => sum + inviter.friends_counted,
          0,
        ),
        points_active: inviters.reduce(
          (sum, inviter) => sum + inviter.points_active,
          0,
        ),
        friends_awaiting_phone: awaitingPhone,
      },
      inviters,
      truncated,
    };
  }
}
