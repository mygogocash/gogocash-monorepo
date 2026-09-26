export const QUEST_REVISION_WORKFLOW_DISABLED =
  'QUEST_REVISION_WORKFLOW_DISABLED';
export const QUEST_DIRECT_CREATE_DISABLED = 'QUEST_DIRECT_CREATE_DISABLED';
export const QUEST_TASK_V2_UNAVAILABLE = 'QUEST_TASK_V2_UNAVAILABLE';
export const QUEST_REVISION_PUBLISH_NOT_READY =
  'QUEST_REVISION_PUBLISH_NOT_READY';
export const QUEST_REVISION_PREFLIGHT_REQUIRED =
  'QUEST_REVISION_PREFLIGHT_REQUIRED';
export const QUEST_REVISION_WINDOW_INVALID = 'QUEST_REVISION_WINDOW_INVALID';
export const QUEST_REVISION_SOURCE_STALE = 'QUEST_REVISION_SOURCE_STALE';
export const QUEST_REVISION_OFFERS_UNAVAILABLE =
  'QUEST_REVISION_OFFERS_UNAVAILABLE';
export const QUEST_REVISION_WINDOW_OVERLAP = 'QUEST_REVISION_WINDOW_OVERLAP';
export const QUEST_REVISION_NOT_DRAFT = 'QUEST_REVISION_NOT_DRAFT';
// #1060 Phase 8 — partner_action tasks force a delayed reward distribution so
// the ledger never mints ahead of the partner's own settlement window. The
// pair below is the "wrong mode" and "delay too short" split; the delta is
// deliberately two codes so ops can distinguish "policy misconfig" (mode) from
// "cutoff too tight" (delay) in a preflight receipt without parsing free-text.
export const QUEST_REVISION_PARTNER_DISTRIBUTION_MODE_REQUIRED =
  'QUEST_REVISION_PARTNER_DISTRIBUTION_MODE_REQUIRED';
export const QUEST_REVISION_PARTNER_DISTRIBUTION_DELAY_INSUFFICIENT =
  'QUEST_REVISION_PARTNER_DISTRIBUTION_DELAY_INSUFFICIENT';
// A partner_action task on a draft that names a partner_key the registry
// does not know is a hard-fail rather than "treat as zero-hold and hope" —
// otherwise a typo silently downgrades the settlement guard.
export const QUEST_REVISION_PARTNER_UNKNOWN = 'QUEST_REVISION_PARTNER_UNKNOWN';
// #2352 — a `first_earning_conversion` referral pays half on the friend's
// account and half on their approved cashback. An odd point value cannot be
// halved into two whole awards, so publish refuses it rather than silently
// handing one half the spare point.
export const QUEST_REVISION_REFERRAL_SPLIT_UNEVEN =
  'QUEST_REVISION_REFERRAL_SPLIT_UNEVEN';
// #2819 (owner decision D1) — referral points are capped again, reversing
// #2538. A quest's board pays prizes by rank, and uncapped referral points let
// cheap sign-ups farm that rank. `max_referrals_per_user` is the number of
// distinct friends one inviter can score in one quest, whichever completion
// rule the task uses; it is required, and its value stays the operator's.
export const QUEST_REVISION_REFERRAL_CAP_REQUIRED =
  'QUEST_REVISION_REFERRAL_CAP_REQUIRED';
// #2819 — two enabled referral tasks would each pay for the same friend: the
// once-per-pair fence carries no task key, and the award rows are keyed with
// it. One referral task per quest, so one friend is one award.
export const QUEST_REVISION_REFERRAL_TASK_DUPLICATE =
  'QUEST_REVISION_REFERRAL_TASK_DUPLICATE';
export const QUEST_REVISION_TASKS_REQUIRED = 'QUEST_REVISION_TASKS_REQUIRED';
export const QUEST_REVISION_TASKS_INVALID = 'QUEST_REVISION_TASKS_INVALID';
export const QUEST_REVISION_REWARDS_REQUIRED =
  'QUEST_REVISION_REWARDS_REQUIRED';
export const QUEST_REVISION_REWARDS_INVALID = 'QUEST_REVISION_REWARDS_INVALID';
export const QUEST_REVISION_MEDIA_REQUIRED = 'QUEST_REVISION_MEDIA_REQUIRED';
export const QUEST_REVISION_DECISION_REQUIRED =
  'QUEST_REVISION_DECISION_REQUIRED';

export type QuestRevisionWorkflowReadiness = {
  workflow_enabled: boolean;
  task_v2_enabled: boolean;
  publish_ready: boolean;
  can_create_revision: boolean;
  can_publish: boolean;
  blockers: string[];
};

export type QuestRevisionPublishPreflight = {
  checked: true;
  blockers: string[];
};

type QuestRevisionReadinessRecord = {
  publication_status?: unknown;
  reward_model?: unknown;
  tasks?: Array<Record<string, unknown>>;
  rewards?: Array<Record<string, unknown>>;
  banner_en?: unknown;
  banner_th?: unknown;
  sub_banner_en?: unknown;
  sub_banner_th?: unknown;
  banner_assets?: Record<string, { url?: unknown } | undefined>;
  reward_caps?: { max_referrals_per_user?: unknown } | null;
  blocked_decisions?: unknown[];
};

/**
 * The per-inviter referral ceiling as stored: a whole number of friends, 1 or
 * more. Anything else — null, zero, a fraction, a numeric string — is no
 * ceiling. Shared by publish readiness, the task save and the award path so
 * the three cannot disagree about what counts as a cap.
 */
export function isPositiveReferralCap(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

/** Referral tasks that can pay. A switched-off task pays nothing. */
export function enabledReferralTaskCount(
  tasks: ReadonlyArray<{ task_type?: unknown; enabled?: unknown }>,
): number {
  return tasks.filter(
    (task) => task.enabled !== false && task.task_type === 'friend_referral',
  ).length;
}

function enabled(name: string): boolean {
  return process.env[name]?.trim().toLowerCase() === 'true';
}

export function isQuestRevisionWorkflowEnabled(): boolean {
  return enabled('QUEST_REVISION_WORKFLOW_ENABLED');
}

function hasMedia(
  quest: QuestRevisionReadinessRecord,
  key: 'banner_en' | 'banner_th' | 'sub_banner_en' | 'sub_banner_th',
): boolean {
  return Boolean(
    String(quest[key] ?? '').trim() ||
    String(quest.banner_assets?.[key]?.url ?? '').trim(),
  );
}

function hasValidTask(task: Record<string, unknown>): boolean {
  const taskKey = String(task.task_key ?? '').trim();
  const points = Number(task.points ?? task.extra_point);
  const wordingEn =
    String(task.wording_en ?? '').trim() || String(task.wording ?? '').trim();
  const wordingTh = String(task.wording_th ?? '').trim();
  if (
    !/^task_[A-Za-z0-9_-]{12,80}$/.test(taskKey) ||
    !Number.isSafeInteger(points) ||
    points < 2 ||
    points > 10_000 ||
    (!wordingEn && !wordingTh) ||
    wordingEn.length > 140 ||
    wordingTh.length > 140
  ) {
    return false;
  }

  if (task.task_type === 'brand_purchase') {
    const offerId = Number(task.offer_id);
    const merchantId = Number(task.merchant_id);
    return Boolean(
      String(task.offer ?? '').trim() &&
      Number.isSafeInteger(offerId) &&
      offerId > 0 &&
      Number.isSafeInteger(merchantId) &&
      merchantId > 0,
    );
  }
  if (task.task_type === 'friend_referral') {
    return (
      task.completion_rule === 'account_created' ||
      task.completion_rule === 'first_earning_conversion'
    );
  }
  if (task.task_type === 'spend_target') {
    const target = Number(task.target_thb_minor);
    return (
      task.spend_scope === 'any_shop_via_ggc' &&
      Number.isSafeInteger(target) &&
      target >= 1
    );
  }
  if (task.task_type === 'partner_action') {
    // Same pattern the ingest path (`partner_key`, `action_key`) and DTO enforce.
    // Kept literal here so a snapshot with a manually-tampered key never survives
    // the readiness check on the way to publish preflight (see
    // `partnerActionPublishPreflightBlockers` for the settlement-delay guard).
    const keyPattern = /^[a-z0-9][a-z0-9_-]*$/;
    const partnerKey = String(task.partner_key ?? '').trim();
    const actionKey = String(task.action_key ?? '').trim();
    return (
      partnerKey.length > 0 &&
      partnerKey.length <= 64 &&
      keyPattern.test(partnerKey) &&
      actionKey.length > 0 &&
      actionKey.length <= 64 &&
      keyPattern.test(actionKey)
    );
  }
  return false;
}

/**
 * Number of days of safety buffer we require on top of the longest
 * settlement hold in a partner_action quest. Rationale: MiniPay's own
 * clearing window can slip up to 24h, and we want at least a full week of
 * headroom for ops to intercept a wrong-side receipt before the reward
 * distribution cron mints against it. Extracted so the preflight and any
 * future partner-side tooling agree on the same constant.
 */
const PARTNER_REWARD_DISTRIBUTION_SAFETY_DAYS = 7;

/**
 * Pure helper — evaluates whether a draft's reward-distribution settings
 * meet the partner-action gate. Split out of the preflight service so it
 * can be exercised as a unit and reused by the admin-side dry-run when we
 * introduce it. The `settlementHoldHoursByPartnerKey` map is the caller's
 * responsibility: it should be built from the partner registry AT preflight
 * time so a partner action's hold is read from the same source of truth
 * the ingest path uses.
 *
 * Returns the specific blockers ('' if none). Consumers may push the codes
 * into their own blockers array.
 */
export function partnerActionPublishPreflightBlockers(input: {
  tasks: Array<Record<string, unknown>>;
  rewardDistributionMode: unknown;
  rewardDistributionDelayDays: unknown;
  settlementHoldHoursByPartnerKey: Map<string, number>;
}): string[] {
  const blockers: string[] = [];
  const enabledPartnerTasks = input.tasks.filter(
    (task) =>
      task &&
      typeof task === 'object' &&
      task.enabled !== false &&
      task.task_type === 'partner_action',
  );
  if (enabledPartnerTasks.length === 0) return blockers;

  // Any missing/unknown partner_key is a hard fail — otherwise a typo would
  // silently drop the settlement guard for that task.
  let sawUnknown = false;
  let maxHoldHours = 0;
  for (const task of enabledPartnerTasks) {
    const partnerKey = String(task.partner_key ?? '')
      .trim()
      .toLowerCase();
    if (!partnerKey) {
      sawUnknown = true;
      continue;
    }
    const hold = input.settlementHoldHoursByPartnerKey.get(partnerKey);
    if (hold === undefined) {
      sawUnknown = true;
      continue;
    }
    if (Number.isFinite(hold) && hold > maxHoldHours) {
      maxHoldHours = hold;
    }
  }
  if (sawUnknown) {
    blockers.push(QUEST_REVISION_PARTNER_UNKNOWN);
  }

  if (input.rewardDistributionMode !== 'after_days') {
    blockers.push(QUEST_REVISION_PARTNER_DISTRIBUTION_MODE_REQUIRED);
  }

  const delayDays = Number(input.rewardDistributionDelayDays);
  // Convert settlement hold hours to whole days, rounding UP so a 25h hold
  // still requires 2 days of settlement before the +7 safety pad kicks in.
  const holdDays = Math.ceil(maxHoldHours / 24);
  const requiredDelayDays = holdDays + PARTNER_REWARD_DISTRIBUTION_SAFETY_DAYS;
  if (
    !Number.isFinite(delayDays) ||
    !Number.isSafeInteger(delayDays) ||
    delayDays < requiredDelayDays
  ) {
    blockers.push(QUEST_REVISION_PARTNER_DISTRIBUTION_DELAY_INSUFFICIENT);
  }
  return blockers;
}

function hasValidRewards(rewards: Array<Record<string, unknown>>): boolean {
  const ranks = new Set<number>();
  return rewards.every((item) => {
    const rank = Number(item.rank);
    const reward = Number(item.reward);
    const currency = String(item.currency ?? 'THB').trim();
    if (
      !Number.isInteger(rank) ||
      rank < 1 ||
      rank > 1_000 ||
      !Number.isFinite(reward) ||
      reward < 0 ||
      reward > 1_000_000 ||
      !currency ||
      currency.length > 12 ||
      ranks.has(rank)
    ) {
      return false;
    }
    ranks.add(rank);
    return true;
  });
}

export function questRevisionContentBlockers(
  quest: QuestRevisionReadinessRecord,
): string[] {
  const blockers: string[] = [];
  const enabledTasks = (quest.tasks ?? []).filter(
    (task) => task.enabled !== false,
  );
  if (quest.reward_model !== 'task_v2' || enabledTasks.length === 0) {
    blockers.push(QUEST_REVISION_TASKS_REQUIRED);
  } else if (
    !enabledTasks.every(hasValidTask) ||
    new Set(enabledTasks.map((task) => String(task.task_key))).size !==
      enabledTasks.length
  ) {
    blockers.push(QUEST_REVISION_TASKS_INVALID);
  }
  const referralTasks = enabledReferralTaskCount(enabledTasks);
  if (referralTasks > 1) {
    blockers.push(QUEST_REVISION_REFERRAL_TASK_DUPLICATE);
  }
  if (
    referralTasks > 0 &&
    !isPositiveReferralCap(quest.reward_caps?.max_referrals_per_user)
  ) {
    blockers.push(QUEST_REVISION_REFERRAL_CAP_REQUIRED);
  }
  if (
    enabledTasks.some(
      (task) =>
        task.task_type === 'friend_referral' &&
        task.completion_rule === 'first_earning_conversion' &&
        Number(task.points) % 2 !== 0,
    )
  ) {
    blockers.push(QUEST_REVISION_REFERRAL_SPLIT_UNEVEN);
  }
  if (!Array.isArray(quest.rewards) || quest.rewards.length === 0) {
    blockers.push(QUEST_REVISION_REWARDS_REQUIRED);
  } else if (!hasValidRewards(quest.rewards)) {
    blockers.push(QUEST_REVISION_REWARDS_INVALID);
  }
  if (
    !['banner_en', 'banner_th', 'sub_banner_en', 'sub_banner_th'].every((key) =>
      hasMedia(
        quest,
        key as 'banner_en' | 'banner_th' | 'sub_banner_en' | 'sub_banner_th',
      ),
    )
  ) {
    blockers.push(QUEST_REVISION_MEDIA_REQUIRED);
  }
  if ((quest.blocked_decisions ?? []).length > 0) {
    blockers.push(QUEST_REVISION_DECISION_REQUIRED);
  }
  return blockers;
}

export function questRevisionWorkflowReadiness(
  quest: QuestRevisionReadinessRecord,
  options: {
    canCreateRevision: boolean;
    publishPreflight?: QuestRevisionPublishPreflight;
  },
): QuestRevisionWorkflowReadiness {
  const workflowEnabled = isQuestRevisionWorkflowEnabled();
  const taskV2Enabled = enabled('QUEST_TASK_V2_ENABLED');
  const publishReady = enabled('QUEST_REVISION_PUBLISH_READY');
  const isDraft = quest.publication_status === 'draft';
  const blockers: string[] = [];

  if (!workflowEnabled) blockers.push(QUEST_REVISION_WORKFLOW_DISABLED);
  if (!taskV2Enabled) blockers.push(QUEST_TASK_V2_UNAVAILABLE);
  if (!publishReady) blockers.push(QUEST_REVISION_PUBLISH_NOT_READY);
  if (isDraft) {
    if (!options.publishPreflight?.checked) {
      blockers.push(QUEST_REVISION_PREFLIGHT_REQUIRED);
    } else {
      blockers.push(...options.publishPreflight.blockers);
    }
  }
  if (!isDraft) blockers.push(QUEST_REVISION_NOT_DRAFT);
  blockers.push(...questRevisionContentBlockers(quest));

  const uniqueBlockers = [...new Set(blockers)];
  return {
    workflow_enabled: workflowEnabled,
    task_v2_enabled: taskV2Enabled,
    publish_ready: publishReady,
    can_create_revision:
      workflowEnabled && options.canCreateRevision && !isDraft,
    can_publish: uniqueBlockers.length === 0,
    blockers: uniqueBlockers,
  };
}
