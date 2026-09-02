/**
 * Allowlist projection for the customer-facing quest payload.
 *
 * Extracted from point.service so the slot contract-parity spec can assert
 * against it without booting the whole Nest dependency graph. A media slot
 * missing here uploads and stores fine but never reaches the app.
 */
export const PUBLIC_QUEST_FIELDS = [
  '_id',
  // The customer's quest list renders GGQ and sponsor quests together and has
  // to tell them apart. `name` deliberately stays out — it is the operator's
  // internal label and customers never see it.
  'quest_type',
  // The card's own line, per language. `name` still stays out.
  'description_en',
  'description_th',
  'campaign_revision',
  'config_revision',
  'reward_model',
  'timezone',
  'audience',
  'reward_caps',
  'start_date',
  'end_date',
  'status',
  'reward_status',
  'reward_distribution_mode',
  'reward_distribution_delay_days',
  'reward_distribution_scheduled_at',
  'facebook_post',
  'facebook_page',
  'line',
  'banner_en',
  'banner_th',
  'sub_banner_en',
  'sub_banner_th',
  'sub_banner_right_en',
  'sub_banner_right_th',
  // The quest card's own art, for the list screen.
  'card_banner_en',
  'card_banner_th',
  'tasks',
  'rewards',
] as const;
