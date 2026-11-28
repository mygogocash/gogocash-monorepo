import { Injectable } from '@nestjs/common';
import { isMyCashbackAdjudicationEnabled } from 'src/admin/money-operations/mycashback-adjudication-enabled';
import { isRewardListEnabled } from 'src/admin/rewards/reward-list-switch';
import { isRewardScheduleEnabled } from 'src/admin/rewards/reward-schedule-switch';
import { isBrandAffiliateRoutingEnabled } from 'src/brand/brand.service';
import { areRevenueCatEntitlementsEnabled } from 'src/customer-billing/revenuecat.options';
import { isFloatingWidgetEnabled } from 'src/floating-widget/floating-widget-enabled';
import { areNotificationCampaignsEnabled } from 'src/notification-campaign/notification-campaign-enabled';
import { isAutoBrandCardTagsEnabled } from 'src/offer/auto-brand-card-tags.enabled';
import { isMissingOrderEvidenceEnabled } from 'src/offer/missing-order-evidence.constraints';
import { isAdminPointGrantScheduleEnabled } from 'src/point/admin-point-grant-schedule-switch';
import { isQuestRevisionWorkflowEnabled } from 'src/point/quest-revision-readiness';
import { isQuestTaskV2Enabled } from 'src/quest-task-engine/quest-task-v2-enabled';
import { isSupportChatEnabled } from 'src/support-inbox/support-chat-enabled';
import { isInvolveReconciliationEnabled } from 'src/withdraw/involve-reconciliation-enabled';

export type AdminFeatureKey =
  | 'notification_campaign_sending'
  | 'quest_revisions'
  | 'brand_affiliate_linking'
  | 'missing_order_evidence'
  | 'floating_widget'
  | 'quest_tasks_v2'
  | 'partner_reread'
  | 'support_chat'
  | 'gogopass'
  | 'mycashback_adjudication'
  | 'auto_brand_card_tags'
  | 'reward_list'
  | 'reward_schedule'
  | 'point_grant_schedule';

export type AdminFeatureStatus = {
  key: AdminFeatureKey;
  label: string;
  enabled: boolean;
  /** Plain words for an admin: what "off" means for them, and who turns it on. */
  when_off: string;
};

type FeatureDefinition = Omit<AdminFeatureStatus, 'enabled'> & {
  isEnabled: () => boolean;
};

/*
 * Each entry asks the owning module's own predicate, never the variable, so
 * this view cannot disagree with what the API enforces. The switches do not
 * share a spelling ('1' for campaigns and evidence, 'true' for the others),
 * and a second reader of the raw variable would drift.
 */
const FEATURES: readonly FeatureDefinition[] = [
  {
    key: 'notification_campaign_sending',
    label: 'Send notification campaigns',
    when_off:
      'Campaigns can be written, previewed and saved, but not sent. Engineering turns sending on after a dry run.',
    isEnabled: () => areNotificationCampaignsEnabled(),
  },
  {
    key: 'quest_revisions',
    label: "Change a running quest's rewards (future revisions)",
    when_off:
      'A quest that has started keeps its rewards. To offer different rewards, create a new quest.',
    isEnabled: () => isQuestRevisionWorkflowEnabled(),
  },
  {
    key: 'brand_affiliate_linking',
    label: 'Link a brand to Involve or a tracking URL',
    when_off:
      'Brands can be created without a link. Engineering must finish a one-time database step before linking can be turned on.',
    isEnabled: () => isBrandAffiliateRoutingEnabled(),
  },
  {
    key: 'missing_order_evidence',
    label: 'Customer proof on missing-order claims',
    when_off:
      'Customers cannot attach proof yet, so claims arrive without it. This turns on once the app can upload proof.',
    isEnabled: () => isMissingOrderEvidenceEnabled(),
  },
  {
    key: 'floating_widget',
    label: 'Floating bubble on the app home',
    when_off: 'Members see no floating bubble. Engineering turns it on.',
    isEnabled: () => isFloatingWidgetEnabled(),
  },
  {
    key: 'quest_tasks_v2',
    label: 'New quest tasks',
    when_off:
      'Quests keep the old task list; the new task types cannot be saved.',
    isEnabled: () => isQuestTaskV2Enabled(),
  },
  {
    key: 'partner_reread',
    // #5211: the switch also stops the admin re-reads on this service and,
    // since 4 Nov 2026, the quest provisional-score re-read where it runs. It
    // does not stop the 12-hour pull or the month previews (round 1 review).
    label: 'Partner re-read (nightly, quest and admin)',
    when_off:
      'Until it is back on, the nightly re-read and its manual runs are skipped, the quest-score re-read stops (the 12-hour pull still updates quest scores), and the admin re-reads are refused. The 12-hour pull and the month previews still read the partner.',
    isEnabled: () => isInvolveReconciliationEnabled(),
  },
  {
    key: 'support_chat',
    label: 'In-app chat',
    when_off:
      'Members cannot start a chat in the app. Chats already open stay readable here.',
    isEnabled: () => isSupportChatEnabled(),
  },
  {
    key: 'gogopass',
    label: 'GoGoPass purchases',
    when_off:
      // With the switch off nothing refreshes last_verified_at, and benefits
      // need a check from the last 24 hours (revenuecat-benefit-eligibility).
      // The store or RevenueCat still charges auto-renewals; only our record
      // of them stops (the webhook answers 503).
      "Members cannot buy GoGoPass. Renewals are still charged, but current members' benefits stop within a day, because their membership is no longer checked.",
    isEnabled: () => areRevenueCatEntitlementsEnabled(),
  },
  {
    key: 'mycashback_adjudication',
    label: 'Link a MyCashback account to its owner',
    when_off:
      'Link owner answers that it is switched off. The contested list still works.',
    isEnabled: () => isMyCashbackAdjudicationEnabled(),
  },
  {
    key: 'auto_brand_card_tags',
    label: 'Automatic Grab Coupon and Extra cashback tags',
    when_off:
      'App brand cards still follow the hand-set Extra cashback and Grab Coupon switches. Brand info already shows live Upsize and Coupon rows. Engineering turns this on when the Brands redesign goes live.',
    isEnabled: () => isAutoBrandCardTagsEnabled(),
  },
  {
    key: 'reward_list',
    label: 'Give a list of rewards',
    when_off:
      'Rewards are given one at a time with Create Reward. Engineering turns the list on after a check on preview.',
    isEnabled: () => isRewardListEnabled(),
  },
  {
    key: 'reward_schedule',
    label: 'Pay a reward later',
    when_off:
      'Every reward in a list pays when it is given; a row with a later time is refused. Engineering turns later payouts on after a check on preview.',
    isEnabled: () => isRewardScheduleEnabled(),
  },
  {
    key: 'point_grant_schedule',
    label: 'Give points later or after approval',
    when_off:
      'Give now still works. Giving points at a later time, or after a second person approves, is refused and nothing is given. Engineering turns it on after a check on preview.',
    isEnabled: () => isAdminPointGrantScheduleEnabled(),
  },
];

/** Read-only state of the server switches admins run into (#2886). */
@Injectable()
export class FeatureStatusService {
  list(): { features: AdminFeatureStatus[] } {
    return {
      features: FEATURES.map(({ isEnabled, ...feature }) => ({
        ...feature,
        enabled: isEnabled(),
      })),
    };
  }
}
