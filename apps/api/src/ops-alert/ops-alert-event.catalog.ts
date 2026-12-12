/**
 * Typed catalog of INTERNAL operations alerts — email to the ops mailbox, never
 * to a member.
 *
 * Deliberately separate from `notification-event.catalog.ts` rather than a few
 * extra keys in it. Three concrete reasons, not style:
 *  1. Every key there is member copy and ends in a `SIGN_OFF` about the
 *     recipient's own GoGoCash account. `notification-email.tsx` additionally
 *     HARDCODES an opt-out line ("turn them off in Account settings"). Sending
 *     either to info@gogocash.co would be wrong text and a nonsense instruction.
 *  2. `NotificationService.dispatch` resolves its recipient from `users.email`
 *     and gates on the member's `email_enabled` preference. An ops alert has no
 *     user and must not be silenceable by anyone's preference row.
 *  3. Keeping the consent gate free of a bypass branch is the point — see
 *     `ops-alert.service.ts`.
 *
 * Dependency-free so it is unit-testable without Nest, Mongo, or a transport.
 * As with the member catalog, an entry here does NOT mean a hook point fires it.
 *
 * PDPA: these bodies must never carry member PII. Amounts, currency, method,
 * internal ids and a MASKED user reference only — no email, phone, bank account,
 * or wallet address. Asserted in `ops-alert-event.catalog.spec.ts`.
 */

export const OPS_ALERT_EVENT_KEYS = [
  'ops.withdrawal.requested',
  'ops.withdrawal.paid',
  'ops.withdrawal.sla_due',
  'ops.withdrawal.sla_overdue',
  'ops.withdrawal.payout_details_expired',
  'ops.withdrawal.payout_details_expiry_blocked',
  'ops.withdrawal.payout_details_notice_undelivered',
  'ops.offers.pending_review_batch',
  'ops.affiliate.stuck_mint_reservations',
  'ops.conversion.attributed_quarantine',
  'ops.referral.bonus_pending_overdue',
  'ops.conversion.merchant_order_identity_conflict',
  'ops.conversion.floor_skipped_member_tag',
  'ops.fx.rate_fetch_failed',
  'ops.fx.bot_rate_unavailable',
  'ops.fx.fallback_rate_refused',
  'ops.conversion.involve_notice_silence',
  'ops.conversion.save_failed',
  'ops.conversion.overdue_confirmation',
  'ops.conversion.payment_overdue',
  'ops.conversion.partner_reread_unhealthy',
  'ops.conversion.untagged_orders',
  'ops.tracking.taps_vs_conversions',
  'ops.tracking.shop_orders_drop',
  'ops.scheduler.heartbeat_stale',
  'ops.scheduler.heartbeat_conflict',
  'ops.affiliate.tracking_hop_hidden_batch',
  'ops.affiliate.involve_mint_quota_warn',
  'ops.scheduler.heartbeat_healthy',
  'ops.account.erasure_incomplete',
  'ops.daily.report',
  'ops.affiliate.programme_rules_changed',
  'ops.affiliate.catalogue_short_list',
  'ops.affiliate.catalogue_brands_hidden',
  'ops.affiliate.catalogue_brands_returned',
  'ops.affiliate.partner_currency_held',
  'ops.archive.partner_orders_failed',
  'ops.member_merge.late_sweep_failed',
  // #6431: the Postgres monitor's seven alerts. The keys are the monitor's own
  // codes (`postgres-monitor.ts`), so a monitor event is a catalog key as is.
  'pg.connection_errors',
  'pg.pool_exhausted',
  'pg.slow_statement',
  'pg.serialization_retries',
  'pg.compute_restart',
  'pg.storage_or_cost_budget',
  'pg.scheduler_lock_owner',
] as const;

export type OpsAlertEventKey = (typeof OPS_ALERT_EVENT_KEYS)[number];

/**
 * Every field is a pre-formatted string: the caller that owns the money
 * formatting owns the string, so rendering never guesses a currency or rounding.
 */
export interface OpsAlertVars {
  /**
   * Inviter bonus owed and unpaid, in baht, already formatted for a reader.
   *
   * Baht rather than satang because a person reads this in an email; the
   * arithmetic that produced it stays in satang so a night of rows adds up
   * without drift.
   */
  readonly referralOwed?: string;
  /** How many purchases that figure covers. */
  readonly referralOwedCount?: string;
  /** The same total split by why, in plain words, largest first. */
  readonly referralOwedSplit?: string;
  /** Owed but unvaluable. Counted separately, never folded in as zero. */
  readonly referralUnvalued?: string;
  /**
   * Why tonight's referral figure cannot be believed.
   *
   * Set only when the marking step did not run, which makes a zero meaningless
   * rather than reassuring.
   */
  readonly referralWarning?: string;
  readonly amount?: string;
  readonly currency?: string;
  readonly method?: string;
  /** Internal id of the subject record (withdrawal id, batch digest). */
  readonly reference?: string;
  /** MASKED member reference, e.g. the last 6 hex of the ObjectId. Never PII. */
  readonly userRef?: string;
  /** #4157: the Involve month (`YYYY-MM`) a re-read judged. Never a member. */
  readonly cohort?: string;
  /**
   * #4157: set when the re-read stopped before the month's last page, so a list
   * built from it may be partial.
   */
  readonly partial?: string;
  readonly count?: string;
  /** #3107: the approval age, in whole days, that the payment-overdue list judges by. */
  readonly days?: string;
  /**
   * #3484 S2b: the referral bonuses waiting more than 45 days, grouped by the
   * network of the friend's purchase, e.g. "Involve Asia: 4, No matching friend
   * order: 1". Counts only, never a member.
   */
  readonly networks?: string;
  /** #3484 S2b (M4): how many waiting bonuses a re-sync can settle, listed below. */
  readonly resyncCount?: string;
  /** #3484 S2b (M4): how many waiting bonuses cannot settle under the current rule. */
  readonly decisionCount?: string;
  /** #3484 S2b (M4): how many waiting bonuses have no single friend order. */
  readonly unmatchedCount?: string;
  /**
   * How many distinct BRANDS a batch touches, when that is a different number
   * from `count`. The stuck-shopping alert counts people in `count` and brands
   * here: one person blocked on two brands is one person and two brands, and
   * printing the same figure for both would misreport the outage either way.
   */
  readonly brands?: string;
  /** Pre-truncated, comma-joined names for a batch alert. */
  /** How many records a capped digest could not list. Only when truly trimmed. */
  readonly overflowCount?: string;
  /**
   * #3473: how a digest of deadline notices that did not go out splits by reason,
   * in plain words, e.g. "send failed: 2, no verified email: 1".
   */
  readonly outcomes?: string;
  /** Which service reported, e.g. the scheduler owner's name. Never a member. */
  readonly machine?: string;
  /** The shop or partner programme a single record belongs to. Never a member. */
  readonly shop?: string;
  /**
   * One pre-composed sentence per broken flow, comma-joined — already in plain
   * words, because the reason reaches a non-technical reader unedited.
   */
  readonly failures?: string;
  /** When the failure was recorded, as opposed to the machine's check-in. */
  readonly occurredAtFailure?: string;
  /** What the reader should actually do about the failure. */
  readonly machineAction?: string;
  readonly items?: string;
  /**
   * #2781 — erased accounts whose login at Google could not be removed yet. A
   * count, beside `count` (accounts whose erasure could not run at all).
   */
  readonly loginsPending?: string;
  readonly occurredAt?: string;
  /**
   * Pre-formatted Bangkok due date: the 3-working-day bank SLA, or the
   * payout-details deadline (#3473).
   */
  readonly dueAt?: string;
  /**
   * #3113: Thai bank working days the withdrawal spent waiting for the
   * member's bank details, already worded (`3 working days`). They do not
   * count against the 3-working-day promise.
   */
  readonly pausedDays?: string;
  /**
   * #3473: why an automated payout-details expiry stopped on this request, in
   * plain words. Never a member's name or contact.
   */
  readonly blockedReason?: string;
  /**
   * #3473: `yes` only when the ending could not be confirmed, so the request may
   * already have ended. The alert then does not say the money is still reserved.
   */
  readonly unconfirmed?: string;
  /**
   * #2878 daily report. Each is a count, or one of `DAILY_REPORT_COULD_NOT_READ`
   * / `DAILY_REPORT_NOT_AVAILABLE` when the section has no number to give.
   */
  /** Missing-order claims still at New (not sent to the partner). */
  readonly unsentClaims?: string;
  /** Bangkok time the oldest of those claims was filed. */
  readonly unsentClaimsOldest?: string;
  /**
   * #3115 — of those, the claims whose partner deadline is 7 days away or
   * less, and the Bangkok day of the nearest deadline.
   */
  readonly claimsDueSoon?: string;
  readonly claimsDueFirst?: string;
  /**
   * #3115 (D27): claims sent to the partner 30 or more days ago that still
   * have no partner record, and the Bangkok day the oldest of them was sent.
   */
  readonly claimsNoAnswer?: string;
  readonly claimsNoAnswerOldest?: string;
  /**
   * #3115: the partner-record sync in words (DAILY_REPORT_PARTNER_RECORD_SYNC).
   * While it is not on, an order the partner reported is not linked to its
   * claim, so the claim still counts as having no partner answer.
   */
  readonly partnerRecordSync?: string;
  /** Brand-and-country pairs with more than one live partner link. */
  readonly refreshPairs?: string;
  /** Distinct links in those pairs, and how the 05:00 refresh left each. */
  readonly refreshLinks?: string;
  readonly refreshOk?: string;
  readonly refreshFailed?: string;
  readonly refreshNotRun?: string;
  /** Failed "Shop now" taps yesterday, Bangkok calendar day (#2873). */
  readonly failedTaps?: string;
  /**
   * #3109 — taps not recorded yesterday because the tap writer was saturated
   * (more than 200 writes waiting). A count only, never a member.
   */
  readonly droppedTaps?: string;
  /**
   * #3133 C1 — Involve order notices yesterday (Bangkok day), in total and by
   * outcome. Counts only, never a conversion id or a member.
   */
  readonly involveNotices?: string;
  readonly involveNoticesSaved?: string;
  readonly involveNoticesHeld?: string;
  readonly involveNoticesDropped?: string;
  readonly involveNoticesSaveFailed?: string;
  /**
   * #3107 D36 — Involve postbacks yesterday (Bangkok day) that waited for the
   * nightly re-read instead of approving an order or marking it paid, the
   * orders they name, and how many of those orders the re-read has confirmed
   * since (or `DAILY_REPORT_COULD_NOT_READ`). Counts only, never a conversion
   * id or a member.
   */
  readonly postbacksAwaitingPull?: string;
  readonly postbacksAwaitingPullOrders?: string;
  readonly postbacksAwaitingPullConfirmed?: string;
  /**
   * #3100: approved member purchases still without their GGQ points, approved
   * more than 2 days ago. A count, never a member.
   */
  readonly pointsOwed?: string;
  /** #3100: of those, the ones outside the nightly points job's 90-day reach. */
  readonly pointsOwedTooOld?: string;
  /** #3100: the nightly points job, in words: paying, reporting only, or off. */
  readonly pointsJob?: string;
  /**
   * #6645: erased members' analytics deletions. The waiting count is always
   * given (or `DAILY_REPORT_COULD_NOT_READ`); the others only when above zero
   * (the first four only while something is waiting). Counts and whole days
   * only, never a member, an id, a hash or an error text.
   */
  readonly privacyDeletionsWaiting?: string;
  /** Whole days since the oldest waiting deletion was requested. */
  readonly privacyDeletionsOldestDays?: string;
  /** Waiting more than 14 days, the limit the operating document sets. */
  readonly privacyDeletionsOver14?: string;
  readonly privacyDeletionsWithErrors?: string;
  readonly privacyDeletionsNotAsked?: string;
  /** Waiting rows with no usable request date, so their age is unknown. */
  readonly privacyDeletionsNoDate?: string;
  /** Closed without proof: no person found; person gone, events not checked. */
  readonly privacyDeletionsNoPerson?: string;
  readonly privacyDeletionsEventsUnverified?: string;
  /** Closed with no recorded check (before checks existed, a tombstone, or an unknown label). */
  readonly privacyDeletionsUnchecked?: string;
  readonly privacyDeletionsFailed?: string;
  /** Rows with a status the report does not know. */
  readonly privacyDeletionsOther?: string;
  /**
   * #3133 — a closed-vocabulary cause code, e.g. `ingest_exception`. A code,
   * never an error message or free text from a partner.
   */
  readonly reason?: string;
  /**
   * #5862 (#5907 review L1): the rate tables a refused backup currency was
   * seen in, by their base, pre-formatted, e.g. `MYR, USD, VND`. Currency
   * codes only.
   */
  readonly fxBases?: string;
  /** #3133 — the partner's offer id a single record belongs to. */
  readonly offerId?: string;
  /**
   * #3110: the partner whose order re-read is unhealthy, by its trading
   * name, the pre-joined `YYYY-MM` months that failed, and how many hours it
   * has answered with no orders at all.
   */
  readonly partner?: string;
  readonly failedMonths?: string;
  readonly quietHours?: string;
  /**
   * #6358 Part 2 A4 (A3 review M1): the partner ids of the orders that could
   * not be saved on at least `stuckRuns` reads, comma-joined, how many more
   * were not listed, and how many orders failed on the last read in all.
   * Partner ids and counts only, never a member.
   */
  readonly stuckOrders?: string;
  readonly stuckRuns?: string;
  readonly stuckOverflow?: string;
  readonly failedThisRun?: string;
  /**
   * #3130 — the weekly alert level a count reached, and the Bangkok ISO week
   * it covers, pre-formatted, e.g. `28-09-2026 to 04-10-2026`.
   */
  readonly threshold?: string;
  readonly week?: string;
  /**
   * #3096: last week's successful Shop Now taps we recorded (or
   * `DAILY_REPORT_NOT_AVAILABLE` while tap recording did not cover the
   * week), and the conversions we received in the same week. Counts only.
   */
  readonly recordedTaps?: string;
  readonly trackedConversions?: string;
  /**
   * #3130 slice D: what a programme's rules say about cashback after the
   * change, already worded (`Prohibited`, `Allowed`, `Not clear from the
   * text`). Programme data only, never a member.
   */
  readonly cashbackRule?: string;
  /**
   * #3112 S1: how many programmes the partner's last good catalogue list had,
   * the baseline the short-list guard compares a new list against.
   */
  readonly lastGoodCount?: string;
  /**
   * #6431: what the Postgres monitor reported, passed through as it reported it.
   * `pgState` is `firing` or `resolved`; an alert with none reads as firing.
   * `pgSeverity` and `pgOwner` are the monitor catalog's, `pgRunbook` is the
   * runbook section it names, and `pgDetail` is the monitor's own message after
   * `sanitizeAlertMessage` (no address, host, statement or id).
   */
  readonly pgState?: string;
  readonly pgSeverity?: string;
  readonly pgOwner?: string;
  readonly pgRunbook?: string;
  readonly pgDetail?: string;
}

/** #2878: printed in place of a count whose section could not be read. */
export const DAILY_REPORT_COULD_NOT_READ = 'Could not be read';
/** #2878: printed while tap recording (#2873) has no data for the day. */
export const DAILY_REPORT_NOT_AVAILABLE = 'Not available yet';
/**
 * #3100: the nightly points job in words. Only `apply` stamps rows for payment.
 * `dry` and `off` stamp nothing, but the award loop still pays any row already
 * stamped `ready`, so neither label may say the job does not pay.
 */
export const DAILY_REPORT_POINTS_JOB = {
  apply: 'Paying',
  dry: 'Reporting only: stamps nothing, pays rows already stamped ready',
  off: 'Off: stamps nothing, pays rows already stamped ready',
} as const;

/**
 * #3115: the partner-record sync, switched by
 * MISSING_ORDER_PARTNER_RECORD_SYNC_ENABLED, in words. Only `apply` links a
 * claim to the order the partner reported.
 */
export const DAILY_REPORT_PARTNER_RECORD_SYNC = {
  apply: 'On',
  'dry-run': 'Counting only: links no claim',
  off: 'Off: links no claim',
} as const;

/** One labelled fact, rendered as a row in the email's detail box. */
export interface OpsAlertRow {
  readonly label: string;
  readonly value: string;
  /**
   * Which block of the detail box this row belongs to. Rows sharing a number
   * are rendered together; a change of number is the blank line the reader
   * skims by. Undefined means "no grouping" — the whole block reads as one.
   *
   * A NUMBER, not a `startsGroup` flag on the boundary row: optional rows are
   * dropped when their value is empty, so a flag pinned to one row would
   * vanish with it and the break would land mid-block.
   */
  readonly group?: number;
}

/** The single action the reader should take, rendered as a button. */
export interface OpsAlertCta {
  readonly label: string;
  readonly href: string;
}

export interface RenderedOpsAlert {
  readonly subject: string;
  readonly text: string;
  readonly lines: readonly string[];
  /** Labelled detail rows. Absent for alerts not yet restructured. */
  readonly rows?: readonly OpsAlertRow[];
  /** Bulleted names, e.g. the offers in a batch. */
  readonly items?: readonly string[];
  /**
   * Prose that closes the alert, rendered AFTER the detail rows.
   *
   * `lines` states the situation; this states what to do about it, and it has
   * to come last because it refers to the facts above it. An instruction
   * printed before its own evidence reads as a preface nobody follows.
   */
  readonly closingLines?: readonly string[];
  /** Column names for a digest table. Present only with `table`. */
  readonly tableHeader?: readonly string[];
  /** One string per cell, per record. The renderer numbers the rows. */
  readonly table?: readonly (readonly string[])[];
  /**
   * Detail rows rendered BELOW the bullet list, as a closing footer.
   *
   * `rows` is the alert's subject matter; this is its provenance — who
   * reported it, and when. The scheduler notes put the affected flows first
   * because the flows ARE the message, and the machine vouching for them last.
   */
  readonly footerRows?: readonly OpsAlertRow[];
  /** Absent when the alert has no single destination, or no id to link to. */
  readonly cta?: OpsAlertCta;
}

export interface OpsAlertEventDefinition {
  readonly key: OpsAlertEventKey;
  readonly label: string;
  /** Short uppercase tag rendered in the email header. */
  readonly tag: string;
  readonly subject: (vars: OpsAlertVars) => string;
  readonly lines: (vars: OpsAlertVars) => readonly string[];
  /**
   * Optional structured detail. An alert that supplies these renders a detail
   * box and an action button; one that does not renders exactly as before, so
   * restructuring one alert cannot disturb the others.
   */
  readonly rows?: (vars: OpsAlertVars) => readonly OpsAlertRow[];
  readonly items?: (vars: OpsAlertVars) => readonly string[];
  /**
   * Heading above the bullet list in the plain-text part. Defaults to
   * "Offers:" so the alert that shipped with that wording keeps it; the
   * stuck-shopping alert lists brands the reader recognises and says so.
   */
  readonly itemsLabel?: string;
  /**
   * Column names for an alert that lists records rather than facts. The leading
   * number column is added by the renderer, so it is not declared here.
   */
  readonly tableHeader?: readonly string[];
  /** Prose rendered after the detail rows — what to do, once the facts are in. */
  readonly closingLines?: (vars: OpsAlertVars) => readonly string[];
  /** Closing provenance rows, rendered after the bullet list. */
  readonly footerRows?: (vars: OpsAlertVars) => readonly OpsAlertRow[];
  readonly cta?: (vars: OpsAlertVars) => OpsAlertCta | undefined;
}

/** "1,500.00 THB", or a neutral placeholder when the caller passed nothing. */
function money(vars: OpsAlertVars): string {
  const amount = vars.amount?.trim();
  const currency = vars.currency?.trim();
  if (!amount) return 'an unspecified amount';
  return currency ? `${amount} ${currency}` : amount;
}

/** True when the blocked alert's ending could not be confirmed (#3473). */
function endingUnconfirmed(vars: OpsAlertVars): boolean {
  return vars.unconfirmed === 'yes';
}

/**
 * `01-09-2026 (14:22)` on the Bangkok clock.
 *
 * Callers pass an ISO-8601 UTC timestamp. The team reads these alerts in
 * Bangkok and the admin panel shows Bangkok, so a UTC time in the email would
 * be seven hours out of step with the screen the reader opens next — on money.
 * Returns the input untouched if it is not a parseable timestamp, so a caller
 * passing something else degrades to prose rather than to "Invalid Date".
 */
function bangkokDateTime(value?: string): string {
  const raw = value?.trim();
  if (!raw) return '';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Bangkok',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(parsed);
  const at = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${at('day')}-${at('month')}-${at('year')} (${at('hour')}:${at('minute')})`;
}

/**
 * Admin deep link. Read from the environment rather than injected so this
 * catalog stays dependency-free and unit-testable without Nest, matching the
 * default in `config/env.config.ts`.
 */
function adminUrl(path: string): string {
  const base = (
    process.env.ADMIN_APP_URL?.trim() || 'https://admin.gogocash.co'
  ).replace(/\/+$/, '');
  return `${base}${path}`;
}

/**
 * #3097 (D7 follow-up): the closed cause codes `bot-fx-rates.ts` reports, in
 * words. An unknown code prints no row, so free text never reaches the email.
 */
const BOT_FX_OUTAGE_CAUSES: ReadonlyMap<string, string> = new Map([
  ['key_missing', 'The server has no Bank of Thailand key, so it does not ask'],
  [
    'request_failed',
    'The Bank of Thailand did not answer, or refused the request',
  ],
  // #5862 (R-L5): BOT answered, but its newest rate is older than
  // BOT_FX_MAX_AGE_DAYS, so it was not used.
  [
    'stale_rate',
    'The Bank of Thailand answered, but its newest rate is more than 6 days old',
  ],
]);

/**
 * #5862 (#5869 review R7): why the backup site's rate was refused, from the
 * closed `FallbackFxRefusal` reasons in `fx/fallback-fx-sanity.ts`.
 */
const FALLBACK_FX_REFUSAL_CAUSES: ReadonlyMap<string, string> = new Map([
  [
    'outside_band',
    'The rate was far outside the range this currency can be in',
  ],
  ['jumped', 'The rate moved more than 20% from the last good rate we saved'],
]);

function optionalRow(
  label: string,
  value?: string,
  group?: number,
): readonly OpsAlertRow[] {
  const trimmed = value?.trim();
  if (!trimmed) return [];
  return [{ label, value: trimmed, ...(group === undefined ? {} : { group }) }];
}

/** Splits the pre-joined, pre-truncated batch summary back into bullets. */
function bulletItems(value?: string): readonly string[] {
  const trimmed = value?.trim();
  if (!trimmed) return [];
  return trimmed
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
}

/**
 * Operator sign-off. Distinct from the member one on purpose: there is nothing
 * for the recipient to opt out of, and the useful information is where to act.
 */
const SIGN_OFF = [
  '',
  'This is an automated internal GoGoCash operations alert. Do not reply.',
];

/** The runbook the daily report names when the privacy deletion drain is due (#6645). */
const PRIVACY_DRAIN_RUNBOOK = 'docs/runbooks/posthog-deletion-drain.md';

/** A caller-supplied count as a number; anything unparseable reads as zero. */
function countOf(value?: string): number {
  const parsed = Number(value?.trim() ?? '');
  return Number.isFinite(parsed) ? parsed : 0;
}

/** The line that says how many records a capped digest did not list, if any. */
function digestOverflow(vars: OpsAlertVars): readonly string[] {
  const overflow = vars.overflowCount?.trim();
  if (!overflow) return [];
  return [
    `${overflow} more ${countOf(overflow) === 1 ? 'is' : 'are'} not listed.`,
  ];
}

/**
 * #3100: owed purchases the nightly job can still reach, past the grace period.
 * The count before it includes purchases outside the job's reach, which the job
 * cannot fail, so the subject and the closing line count only this difference.
 */
function owedPointsInReach(vars: OpsAlertVars): number {
  return Math.max(0, countOf(vars.pointsOwed) - countOf(vars.pointsOwedTooOld));
}

/**
 * #3107 D36: orders named by yesterday's Involve postbacks that waited for the
 * nightly re-read, less those it has confirmed since. Zero when the confirmed
 * count could not be read: the "could not be read" line says so instead, and
 * the subject never guesses.
 */
function awaitingPullUnconfirmed(vars: OpsAlertVars): number {
  const confirmed = vars.postbacksAwaitingPullConfirmed?.trim();
  if (confirmed === DAILY_REPORT_COULD_NOT_READ) return 0;
  return countOf(vars.postbacksAwaitingPullOrders) - countOf(confirmed);
}

/** True when the daily report was handed any section at all. */
function hasDailyReportData(vars: OpsAlertVars): boolean {
  return [
    vars.unsentClaims,
    vars.claimsDueSoon,
    vars.claimsNoAnswer,
    vars.refreshLinks,
    vars.failedTaps,
    vars.involveNotices,
    vars.pointsOwed,
    vars.privacyDeletionsWaiting,
  ].some((v) => (v?.trim() ?? '') !== '');
}

function dailyReportUnreadable(vars: OpsAlertVars): boolean {
  return [
    vars.unsentClaims,
    vars.claimsDueSoon,
    vars.claimsNoAnswer,
    vars.refreshLinks,
    vars.failedTaps,
    vars.droppedTaps,
    vars.involveNotices,
    vars.postbacksAwaitingPull,
    vars.postbacksAwaitingPullConfirmed,
    vars.pointsOwed,
    vars.privacyDeletionsWaiting,
  ].some((v) => v?.trim() === DAILY_REPORT_COULD_NOT_READ);
}

/** #3133 — why a notice was not saved, in words, never the internal code. */
function saveFailedReasonWords(reason?: string): string {
  switch (reason?.trim()) {
    case '':
    case undefined:
      return '';
    case 'ingest_exception':
      return 'Saving stopped with an error';
    case 'lookup_exception':
      return 'A lookup before the save failed';
    case 'refused':
      return 'Saving was refused: the order could not be priced, or it had no conversion ID';
    default:
      return 'Not recorded';
  }
}

/**
 * #3133 F3: the one partner a save-failure email may promise two things
 * for: it sends a notice again after an error answer, and Conversion
 * Management re-reads one of its orders by hand (Partner sync). Matched on
 * the label the notice service sends (`partnerLabel('involve')`), because
 * this catalog has no imports. partner-order-notice.service.spec.ts renders
 * a real dispatch to keep the two in step.
 */
const SAVE_FAILED_REREAD_PARTNER = 'Involve Asia';

/**
 * #3111: a closed Impact read failure, in words, never the code. A code this
 * does not know returns undefined, and its row is left out.
 */
function partnerReadReasonWords(reason?: string): string | undefined {
  const code = reason?.trim() ?? '';
  const upstream = /^IMPACT_UPSTREAM_ERROR upstream_status=(\d+)$/.exec(code);
  if (upstream) {
    return upstream[1] === '0'
      ? 'Impact did not answer'
      : `Impact answered HTTP ${upstream[1]}`;
  }
  switch (code) {
    case 'IMPACT_UPSTREAM_ERROR':
      return 'Impact did not answer';
    case 'IMPACT_UNEXPECTED_RESPONSE':
      return 'Impact sent a reply that was not an order list';
    case 'IMPACT_CONVERSIONS_PAGE_CAP':
      return 'Impact had more orders than one run reads';
    case 'IMPACT_ACTION_NO_CURRENCY':
      return 'Impact sent orders with no currency';
    case 'IMPACT_NOT_CONFIGURED':
      return 'Impact credentials are not set';
    default:
      return undefined;
  }
}

/** #3110: the archive job's closed failure reasons, in words. */
function partnerArchiveReasonWords(reason?: string): string | undefined {
  switch (reason?.trim()) {
    case 'not_configured':
      return 'The archive storage is switched on, but its settings are missing or wrong.';
    case 'too_many_rows':
      return 'The month has more rows than one archive file holds.';
    case 'upload_failed':
      return 'The storage did not accept the file after three tries.';
    case 'built_file_invalid':
    case 'restore_check_failed':
    case 'stored_file_invalid':
      return 'The stored copy did not read back correctly.';
    case 'storage_or_database_error':
      return 'The storage or the database did not answer.';
    default:
      return undefined;
  }
}

/** #3133 F3: Optimise, AccessTrade or any partner other than Involve. */
function isOtherSaveFailedPartner(vars: OpsAlertVars): boolean {
  const partner = vars.machine?.trim();
  return Boolean(partner) && partner !== SAVE_FAILED_REREAD_PARTNER;
}

/** #3133 F3: what happened, and whether the partner sends the notice again. */
function saveFailedLine(vars: OpsAlertVars): string {
  const reason = vars.reason?.trim();
  if (reason !== 'ingest_exception' && reason !== 'lookup_exception') {
    return 'A partner sent an order notice and GoGoCash could not save it. The partner was told the notice arrived, so it will not send it again by itself.';
  }
  return isOtherSaveFailedPartner(vars)
    ? 'A partner sent an order notice and GoGoCash could not save it. The partner got an error back, but it is not known whether this partner sends the notice again.'
    : 'A partner sent an order notice and GoGoCash could not save it. The partner got an error back, so it will send that notice again.';
}

/** #3133 F3: the reader's next step. Only Involve orders re-read by hand. */
function saveFailedNextStep(vars: OpsAlertVars): string {
  return isOtherSaveFailedPartner(vars)
    ? `Conversion Management re-reads single orders from Involve only. Check this order on the ${vars.machine?.trim()} dashboard, and send this email to a developer.`
    : 'Open Conversion Management and re-read this order from the partner. If it still does not save, send this email to a developer.';
}

/** Links the 05:00 refresh did not leave fresh: failed plus never refreshed. */
function staleLinks(vars: OpsAlertVars): number {
  return countOf(vars.refreshFailed) + countOf(vars.refreshNotRun);
}

/**
 * #2878 — the 06:00 daily ops report, owner-approved contents (26 Sep 2026):
 *  1. missing-order claims not yet sent to a partner (still at New),
 *     (#3115) the ones whose partner deadline is 7 days away or less, and
 *     (#3115, D27) the claims sent to a partner 30 or more days ago that
 *     still have no partner record, with whether the partner-record sync is on;
 *  2. the 05:00 multi-partner rate refresh (#2834): which links refreshed,
 *     which failed and why;
 *  3. yesterday's failed taps per shop and partner (#2873), and how many taps
 *     were not recorded because the tap writer was saturated (#3109);
 *  4. (#3133 C1) yesterday's Involve order notices by outcome;
 *  5. (#3100) approved member purchases still without their GGQ points, counted
 *     and whether the nightly points job is paying;
 *  6. (#6645) erased members' analytics deletions that are waiting for the
 *     provider (the drain is run by hand), closed without proof, or failed.
 *
 * REPORT ONLY: it changes nothing. Sent every morning, a quiet one included,
 * so a missing report is itself the signal that the worker is down. Counts
 * and shop names only, never a member.
 */
const dailyOpsReport: OpsAlertEventDefinition = {
  key: 'ops.daily.report',
  label: 'Daily ops report (ops)',
  tag: 'Daily report',
  // What a phone preview shows: the counts that need a person, or that none do.
  subject: (vars) => {
    const parts: string[] = [];
    const due = countOf(vars.claimsDueSoon);
    if (due > 0) parts.push(`${due} claim(s) due to a partner within 7 days`);
    const claims = countOf(vars.unsentClaims);
    if (claims > 0) parts.push(`${claims} claim(s) not sent to a partner`);
    const noAnswer = countOf(vars.claimsNoAnswer);
    if (noAnswer > 0) {
      parts.push(`${noAnswer} claim(s) with no partner answer after 30 days`);
    }
    const stale = staleLinks(vars);
    if (stale > 0) parts.push(`${stale} partner link(s) not refreshed`);
    const taps = countOf(vars.failedTaps);
    if (taps > 0) parts.push(`${taps} failed tap(s) yesterday`);
    const dropped = countOf(vars.droppedTaps);
    if (dropped > 0) parts.push(`${dropped} tap(s) not recorded`);
    const saveFailed = countOf(vars.involveNoticesSaveFailed);
    if (saveFailed > 0) {
      parts.push(`${saveFailed} Involve notice(s) not saved`);
    }
    const unconfirmed = awaitingPullUnconfirmed(vars);
    if (unconfirmed > 0) {
      parts.push(
        `${unconfirmed} Involve order(s) not confirmed by the re-read`,
      );
    }
    const owedPoints = owedPointsInReach(vars);
    if (owedPoints > 0)
      parts.push(`up to ${owedPoints} purchase(s) still without points`);
    const deletionsWaiting = countOf(vars.privacyDeletionsWaiting);
    if (deletionsWaiting > 0) {
      parts.push(`${deletionsWaiting} privacy deletion(s) waiting`);
    }
    const deletionsOther = countOf(vars.privacyDeletionsOther);
    if (deletionsOther > 0) {
      parts.push(
        `${deletionsOther} privacy deletion(s) with an unknown status`,
      );
    }
    const deletionsFailed = countOf(vars.privacyDeletionsFailed);
    if (deletionsFailed > 0) {
      parts.push(`${deletionsFailed} privacy deletion(s) failed`);
    }
    if (parts.length > 0) return `Daily ops report — ${parts.join(', ')}`;
    if (dailyReportUnreadable(vars)) {
      return 'Daily ops report — some numbers could not be read';
    }
    return hasDailyReportData(vars)
      ? 'Daily ops report — nothing needs action'
      : 'Daily ops report';
  },
  lines: (vars) => [
    'What happened since yesterday, how many, and what needs a person today. This email only reports. It changes nothing.',
    ...(vars.overflowCount?.trim()
      ? [
          `Showing the first 60 rows. ${vars.overflowCount.trim()} more are not listed.`,
        ]
      : []),
  ],
  rows: (vars) => [
    ...optionalRow('Claims not sent to a partner', vars.unsentClaims, 1),
    ...optionalRow('Oldest waiting since', vars.unsentClaimsOldest, 1),
    ...optionalRow(
      'Claims due to the partner within 7 days',
      vars.claimsDueSoon,
      1,
    ),
    ...optionalRow('First partner deadline', vars.claimsDueFirst, 1),
    ...optionalRow(
      'Claims with no partner answer after 30 days',
      vars.claimsNoAnswer,
      1,
    ),
    ...optionalRow('Oldest sent to the partner', vars.claimsNoAnswerOldest, 1),
    ...optionalRow('Partner-record sync', vars.partnerRecordSync, 1),
    ...optionalRow(
      'Shops with more than one partner link',
      vars.refreshPairs?.trim()
        ? `${vars.refreshPairs.trim()} shop and country pairs`
        : undefined,
      2,
    ),
    ...optionalRow('Links checked', vars.refreshLinks, 2),
    ...optionalRow('Refreshed at 05:00', vars.refreshOk, 2),
    ...optionalRow('Failed', vars.refreshFailed, 2),
    ...optionalRow('Not refreshed today', vars.refreshNotRun, 2),
    ...optionalRow('Failed taps yesterday', vars.failedTaps, 3),
    ...optionalRow(
      'Taps not recorded yesterday (server busy)',
      vars.droppedTaps,
      3,
    ),
    ...optionalRow('Involve order notices yesterday', vars.involveNotices, 4),
    ...optionalRow('Saved', vars.involveNoticesSaved, 4),
    ...optionalRow('Held', vars.involveNoticesHeld, 4),
    ...optionalRow('Dropped', vars.involveNoticesDropped, 4),
    ...optionalRow('Not saved', vars.involveNoticesSaveFailed, 4),
    ...optionalRow(
      'Postbacks waiting for the nightly re-read',
      vars.postbacksAwaitingPull,
      4,
    ),
    ...optionalRow('Orders they are for', vars.postbacksAwaitingPullOrders, 4),
    ...optionalRow(
      'Of those, confirmed by the re-read since',
      vars.postbacksAwaitingPullConfirmed,
      4,
    ),
    ...optionalRow(
      'Approved purchases still without points (upper bound)',
      vars.pointsOwed,
      5,
    ),
    ...optionalRow(
      "Of those, outside the nightly points job's reach",
      vars.pointsOwedTooOld,
      5,
    ),
    ...optionalRow('Nightly points job', vars.pointsJob, 5),
    ...optionalRow(
      'Erased members waiting for analytics deletion',
      vars.privacyDeletionsWaiting,
      6,
    ),
    ...optionalRow(
      'Oldest has waited (whole days)',
      vars.privacyDeletionsOldestDays,
      6,
    ),
    ...optionalRow('Waiting more than 14 days', vars.privacyDeletionsOver14, 6),
    ...optionalRow('Waiting with errors', vars.privacyDeletionsWithErrors, 6),
    ...optionalRow(
      'Not yet asked of the analytics provider',
      vars.privacyDeletionsNotAsked,
      6,
    ),
    ...optionalRow(
      'Waiting with no request date',
      vars.privacyDeletionsNoDate,
      6,
    ),
    ...optionalRow(
      'Closed without proof, no person found',
      vars.privacyDeletionsNoPerson,
      6,
    ),
    ...optionalRow(
      'Closed without proof, person gone but events not checked',
      vars.privacyDeletionsEventsUnverified,
      6,
    ),
    ...optionalRow('Closed with no check', vars.privacyDeletionsUnchecked, 6),
    ...optionalRow('Failed deletions', vars.privacyDeletionsFailed, 6),
    ...optionalRow(
      'Rows with an unknown status',
      vars.privacyDeletionsOther,
      6,
    ),
  ],
  // One table for all three sections: the first column says which.
  tableHeader: ['Section', 'Shop', 'Partner', 'Country', 'Result'],
  closingLines: (vars) => {
    const out: string[] = [];
    if (countOf(vars.claimsDueSoon) > 0) {
      out.push(
        'Claims due within 7 days: the partner refuses a claim after its deadline (Involve: 90 days after the purchase). ' +
          'Send these first: open Missing Orders, send each to the partner\'s claim tool, then press "Mark sent to partner".',
      );
    }
    if (countOf(vars.unsentClaims) > 0) {
      out.push(
        'Claims not sent: open Missing Orders, filter by New, send each claim to the partner\'s claim tool, then press "Mark sent to partner".',
      );
    }
    if (countOf(vars.claimsNoAnswer) > 0) {
      out.push(
        'Claims with no partner answer: we sent these to the partner 30 or more days ago and the partner has still not reported the order. ' +
          'Open Missing Orders, press "Show only no partner answer", and follow each claim up with the partner.',
      );
      const sync = vars.partnerRecordSync?.trim();
      if (sync && sync !== DAILY_REPORT_PARTNER_RECORD_SYNC.apply) {
        out.push(
          'The partner-record sync is not on, so an order the partner has already reported is not linked to its claim yet and still counts here. ' +
            'Open a claim to see any order the partner reported.',
        );
      }
    }
    const links = countOf(vars.refreshLinks);
    if (
      links > 0 &&
      countOf(vars.refreshNotRun) === links &&
      countOf(vars.refreshOk) === 0 &&
      countOf(vars.refreshFailed) === 0
    ) {
      out.push(
        'No link was refreshed today, so the 05:00 refresh did not run. Send this email to a developer.',
      );
    } else if (staleLinks(vars) > 0) {
      out.push(
        "Links that failed or were not refreshed may show an out-of-date rate. Check the rate on the partner's dashboard. If the same link fails two days in a row, send this email to a developer.",
      );
    }
    if (vars.failedTaps?.trim() === DAILY_REPORT_NOT_AVAILABLE) {
      out.push(
        'Failed taps cannot be counted yet: tap recording has not started. This line fills in on its own once it has.',
      );
    } else if (countOf(vars.failedTaps) > 0) {
      out.push(
        'Failed taps: customers tapped "Shop now" and did not get a working link. If one shop or partner has many, open its link yourself and tell the partner if it does not reach the shop.',
      );
    }
    if (countOf(vars.droppedTaps) > 0) {
      out.push(
        'Taps not recorded: the server was too busy to record some taps. Their links still opened, but their orders cannot be traced back to them. Send this email to a developer.',
      );
    }
    const notices = vars.involveNotices?.trim();
    if (countOf(vars.involveNoticesSaveFailed) > 0) {
      out.push(
        'Involve notices not saved: open Conversion Management and re-read those orders from Involve. If it happens again tomorrow, send this email to a developer.',
      );
    } else if (
      notices &&
      notices !== DAILY_REPORT_COULD_NOT_READ &&
      countOf(notices) === 0
    ) {
      out.push(
        'No Involve order notice arrived yesterday. Gaps of up to about 17 hours are normal; a full day with none is not. Check that the Involve postback URL is still set up.',
      );
    }
    if (awaitingPullUnconfirmed(vars) > 0) {
      out.push(
        'Involve orders not confirmed by the re-read: Involve sent a postback saying these orders were approved or paid. An order changes only once our own nightly re-read of Involve confirms it, and the re-read has not confirmed these yet. If this count is above zero two days in a row, send this email to a developer.',
      );
    }
    if (owedPointsInReach(vars) > 0) {
      out.push(
        vars.pointsJob?.trim() === DAILY_REPORT_POINTS_JOB.apply
          ? 'Purchases still without points (an upper bound: some may already have been paid by the retired job): the nightly points job is paying, so these could not be paid as stored or the job failed. Send this email to a developer.'
          : 'Purchases still without points (an upper bound: some may already have been paid by the retired job): these approved purchases may be owed GGQ points, and the nightly points job is not stamping them for payment. Send this email to a developer.',
      );
    }
    if (countOf(vars.pointsOwedTooOld) > 0) {
      out.push(
        "Of those, the ones outside the nightly job's reach need a one-time catch-up.",
      );
    }
    // #6645: the drain is run by hand, so this email is the only signal.
    if (countOf(vars.privacyDeletionsWaiting) > 0) {
      if (countOf(vars.privacyDeletionsOver14) > 0) {
        out.push(
          `${countOf(vars.privacyDeletionsOver14)} are past 14 days, the limit the operating document sets: "Any row older than 14 days is a PDPA SLA breach".`,
        );
      }
      if (countOf(vars.privacyDeletionsNoDate) > 0) {
        out.push(
          'Waiting with no request date: their age is unknown, so they may already be past 14 days.',
        );
      }
      // A row asked of the provider gains nothing from a run today: the event
      // deletion runs in the provider's weekend batch. Rows never asked, or
      // with an error, are moved by a run now. The report holds no count of
      // asked rows without an error, so it uses the least it can be: asked
      // rows less all the rows with errors.
      const waiting = countOf(vars.privacyDeletionsWaiting);
      const notAsked = countOf(vars.privacyDeletionsNotAsked);
      const withErrors = countOf(vars.privacyDeletionsWithErrors);
      const waitingOnProvider = Math.max(0, waiting - notAsked - withErrors);
      if (notAsked > 0 || withErrors > 0) {
        out.push(
          `Run the privacy deletion drain now: some rows have not been asked of the analytics provider yet, or ended in an error. The provider's key is kept off the hosting platform, so nothing runs it by itself. Steps: ${PRIVACY_DRAIN_RUNBOOK}. Send this email to a developer (ticket #6645).`,
        );
      }
      if (waitingOnProvider > 0) {
        out.push(
          `Rows already asked are waiting for the analytics provider's weekend batch, so a run today gains nothing for them. Run the drain once after the weekend to collect the answer: ${PRIVACY_DRAIN_RUNBOOK}. Send this email to a developer (ticket #6645).`,
        );
      }
    }
    if (countOf(vars.privacyDeletionsFailed) > 0) {
      out.push(
        'Failed deletions: nothing retries these. Send this email to a developer (ticket #6645).',
      );
    }
    if (countOf(vars.privacyDeletionsOther) > 0) {
      out.push(
        'Rows with an unknown status: these rows have a status the report does not know. Send this email to a developer (ticket #6645).',
      );
    }
    if (dailyReportUnreadable(vars)) {
      out.push(
        'Some numbers could not be read. The worker logs say why. Send this email to a developer.',
      );
    }
    if (out.length === 0 && hasDailyReportData(vars)) {
      out.push('Nothing needs action today.');
    }
    // #6645: closed without proof is for information. These rows are not
    // waiting and nothing retries them, so they never block the quiet line.
    if (countOf(vars.privacyDeletionsNoPerson) > 0) {
      out.push(
        'Closed without proof, no person found: twice, a day apart, the analytics provider had no person for these erased members. Their events were not checked, so their deletion is not proven.',
      );
    }
    if (countOf(vars.privacyDeletionsEventsUnverified) > 0) {
      out.push(
        'Closed without proof, person gone but events not checked: the person is gone at the analytics provider, but the deletion of their events could not be confirmed.',
      );
    }
    if (countOf(vars.privacyDeletionsUnchecked) > 0) {
      out.push(
        'Closed with no recorded check: these were closed without a recorded check, so nothing confirms the deletion.',
      );
    }
    return out;
  },
  footerRows: () => [
    {
      label: 'To stop this email',
      value: 'set OPS_DAILY_REPORT_ENABLED to 0 on the worker service',
    },
  ],
  cta: (vars) =>
    countOf(vars.unsentClaims) > 0 ||
    countOf(vars.claimsDueSoon) > 0 ||
    countOf(vars.claimsNoAnswer) > 0
      ? { label: 'Open Missing Orders', href: adminUrl('/missing-orders') }
      : undefined,
};

/**
 * #6431: the seven Postgres monitor alerts have one shape, so one builder. The
 * wording is what differs: a headline for the subject, what it means for the
 * reader, and the first thing to check. Severity, owner and runbook come from
 * the monitor (`postgres-monitor.ts`) in the vars, so that file stays the one
 * place they are set, and a key with no vars still renders as a firing alert.
 *
 * Nothing here may carry an address, host, statement or id: `pgDetail` is the
 * monitor's own message after `sanitizeAlertMessage`.
 */
function databaseAlert(copy: {
  readonly key: OpsAlertEventKey;
  readonly label: string;
  readonly headline: string;
  readonly meaning: string;
  readonly firstCheck: string;
}): OpsAlertEventDefinition {
  const resolved = (vars: OpsAlertVars) => vars.pgState?.trim() === 'resolved';
  return {
    key: copy.key,
    label: copy.label,
    tag: 'Database',
    subject: (vars) => {
      if (resolved(vars)) return `Database recovered: ${copy.headline}`;
      const severity = vars.pgSeverity?.trim();
      return `Database alert${severity ? ` (${severity})` : ''}: ${copy.headline}`;
    },
    lines: (vars) =>
      resolved(vars)
        ? [
            vars.pgDetail?.trim() ?? '',
            'The check that raised this alert is healthy again, so no action is needed. If the same alert keeps coming back, send the runbook below to a developer.',
          ]
        : [vars.pgDetail?.trim() ?? '', copy.meaning],
    rows: (vars) => [
      ...optionalRow('State', resolved(vars) ? 'Resolved' : 'Firing', 1),
      ...optionalRow('Severity', vars.pgSeverity, 1),
      ...optionalRow('Owner', vars.pgOwner, 1),
      ...optionalRow(
        resolved(vars) ? 'Recovered at' : 'Raised at',
        bangkokDateTime(vars.occurredAt),
        2,
      ),
    ],
    closingLines: (vars) => (resolved(vars) ? [] : [copy.firstCheck]),
    footerRows: (vars) => [...optionalRow('Runbook', vars.pgRunbook)],
  };
}

const definitions: Record<OpsAlertEventKey, OpsAlertEventDefinition> = {
  'ops.withdrawal.requested': {
    key: 'ops.withdrawal.requested',
    label: 'Withdrawal requested (ops)',
    tag: 'Withdrawals',
    subject: (vars) => `New withdrawal request — ${money(vars)}`,
    lines: (vars) => [
      `A member submitted a withdrawal request — ${money(vars)}.`,
    ],
    // Two blocks: what was asked for (and when, and how), then the references
    // the reader only needs when something looks wrong. Five flat rows read as
    // five equally important facts; the break is what makes it skimmable.
    rows: (vars) => [
      { label: 'Withdrawal request', value: money(vars), group: 1 },
      ...optionalRow('Requested at', bangkokDateTime(vars.occurredAt), 1),
      ...optionalRow('Method', vars.method, 1),
      ...optionalRow('Withdrawal id', vars.reference, 2),
      ...optionalRow('Member ref', vars.userRef, 2),
    ],
    // Lands on this withdrawal's own record, not the queue. Without an id there
    // is nothing specific to open, so no button is shown rather than one that
    // dumps the reader on a list to search by hand.
    cta: (vars) => {
      const id = vars.reference?.trim();
      return id
        ? { label: 'Review now', href: adminUrl(`/withdraw/${id}`) }
        : undefined;
    },
  },
  'ops.withdrawal.paid': {
    key: 'ops.withdrawal.paid',
    label: 'Withdrawal paid (ops)',
    tag: 'Withdrawals',
    subject: (vars) => `Cashback paid — ${money(vars)}`,
    lines: (vars) => [`A withdrawal has been marked paid — ${money(vars)}.`],
    rows: (vars) => [
      { label: 'Amount paid', value: money(vars), group: 1 },
      ...optionalRow('Paid at', bangkokDateTime(vars.occurredAt), 1),
      ...optionalRow('Method', vars.method, 1),
      ...optionalRow('Withdrawal id', vars.reference, 2),
      ...optionalRow('Member ref', vars.userRef, 2),
    ],
    closingLines: () => [
      'The member is notified on their own channel when they have a verified address and have not opted out.',
    ],
    cta: (vars) => {
      const id = vars.reference?.trim();
      return id
        ? { label: 'Open withdrawal', href: adminUrl(`/withdraw/${id}`) }
        : undefined;
    },
  },
  'ops.withdrawal.sla_due': {
    key: 'ops.withdrawal.sla_due',
    label: 'Withdrawal approaching 3 Thai bank working days (ops)',
    tag: 'Withdrawals',
    subject: (vars) => `Transfer now — ${money(vars)} due within 3 bank days`,
    lines: (vars) => [
      `A pending bank withdrawal is nearly past 3 Thai bank working days — ${money(vars)}.`,
    ],
    rows: (vars) => [
      { label: 'To transfer', value: money(vars), group: 1 },
      ...optionalRow('Requested at', bangkokDateTime(vars.occurredAt), 1),
      ...optionalRow('Due by', vars.dueAt, 1),
      ...optionalRow('Working days used', vars.count, 1),
      ...optionalRow('Paused for member details', vars.pausedDays, 1),
      ...optionalRow('Method', vars.method, 1),
      ...optionalRow('Withdrawal id', vars.reference, 2),
      ...optionalRow('Member ref', vars.userRef, 2),
    ],
    closingLines: () => [
      'Transfer today so the member is paid inside the 2–3 working-day promise.',
    ],
    cta: (vars) => {
      const id = vars.reference?.trim();
      return id
        ? { label: 'Open withdrawal', href: adminUrl(`/withdraw/${id}`) }
        : undefined;
    },
  },
  // #3473: the requests that ended at their payout-details deadline on this
  // Bangkok day, one digest a tick. Their money is back in the balances, so the
  // team has nothing to transfer.
  'ops.withdrawal.payout_details_expired': {
    key: 'ops.withdrawal.payout_details_expired',
    label: 'Withdrawals ended without payout details (ops)',
    tag: 'Withdrawals',
    subject: (vars) => {
      const count = vars.count?.trim();
      return count
        ? `${count} withdrawal(s) ended without updated bank details`
        : 'Withdrawals ended without updated bank details';
    },
    lines: () => [
      "Withdrawals waiting for updated bank details passed their deadline and have ended. The full amounts are back in the members' balances.",
    ],
    items: (vars) => bulletItems(vars.items),
    itemsLabel: 'Withdrawal ids:',
    closingLines: (vars) => [
      ...digestOverflow(vars),
      'The members have been sent the expiry notice where a channel is available. No transfer is needed.',
    ],
  },
  // #3473: the requests listed on this Bangkok day, one digest a tick: a deadline
  // notice that did not go out, or a request held because its member has no
  // verified email or no account (founder option B).
  'ops.withdrawal.payout_details_notice_undelivered': {
    key: 'ops.withdrawal.payout_details_notice_undelivered',
    label: 'Payout-details deadline notice not delivered (ops)',
    tag: 'Withdrawals',
    subject: (vars) => {
      const count = vars.count?.trim();
      return count
        ? `${count} payout-details notice(s) not delivered`
        : 'Payout-details notices not delivered';
    },
    lines: () => [
      'Withdrawals waiting for updated bank details were not sent their deadline notice today.',
    ],
    rows: (vars) => optionalRow('Why not sent', vars.outcomes, 1),
    items: (vars) => bulletItems(vars.items),
    itemsLabel: 'Withdrawal ids:',
    closingLines: (vars) => [
      ...digestOverflow(vars),
      'A request whose notice did not send stays open, and the notice is tried again at the next daily run.',
      'A request whose member has no verified email or no account never ends automatically. Its deadline is cleared while it is held, and once the member can be emailed it gets a fresh deadline and notice. Ops contacts the member or rejects the request by hand.',
    ],
  },
  // #3473: the expiry could not run for this request (a release failed, or a
  // MyCashback half is still reserved elsewhere). It stays reserved and the
  // expiry is tried again each day, one alert per request per day. When the
  // ending could not be confirmed the request may already have ended, so the
  // copy says only that, and asks ops to check it (R3-L1).
  'ops.withdrawal.payout_details_expiry_blocked': {
    key: 'ops.withdrawal.payout_details_expiry_blocked',
    label: 'Withdrawal expiry blocked (ops)',
    tag: 'Withdrawals',
    subject: (vars) =>
      endingUnconfirmed(vars)
        ? `Withdrawal expiry could not be confirmed: ${money(vars)}`
        : `Withdrawal expiry blocked: ${money(vars)}`,
    lines: (vars) =>
      endingUnconfirmed(vars)
        ? [
            `The ending of a withdrawal waiting for updated bank details could not be confirmed at its deadline (${money(vars)}).`,
          ]
        : [
            `A withdrawal waiting for updated bank details could not be ended at its deadline. ${money(vars)} is still reserved.`,
          ],
    rows: (vars) => [
      {
        label: endingUnconfirmed(vars) ? 'Amount' : 'Amount still reserved',
        value: money(vars),
        group: 1,
      },
      ...optionalRow('Why it stopped', vars.blockedReason, 1),
      ...optionalRow('Method', vars.method, 1),
      ...optionalRow('Withdrawal id', vars.reference, 2),
      ...optionalRow('Member ref', vars.userRef, 2),
    ],
    closingLines: (vars) =>
      endingUnconfirmed(vars)
        ? [
            'If it is still waiting, the next daily run looks at it again.',
            'Open the request to check whether it is still reserved.',
            'If it ended, tell the member.',
          ]
        : [
            'If it is still waiting, the next daily run looks at it again.',
            'Open the request to see its current state.',
          ],
    cta: (vars) => {
      const id = vars.reference?.trim();
      return id
        ? { label: 'Open withdrawal', href: adminUrl(`/withdraw/${id}`) }
        : undefined;
    },
  },
  // #3113: the day after the due date, once per withdrawal. The due date
  // has already moved on by any days spent waiting for the member's bank
  // details.
  'ops.withdrawal.sla_overdue': {
    key: 'ops.withdrawal.sla_overdue',
    label: 'Withdrawal past 3 Thai bank working days (ops)',
    tag: 'Withdrawals',
    subject: (vars) => `Overdue: transfer ${money(vars)} now`,
    lines: (vars) => [
      `A pending bank withdrawal has missed the 3 Thai bank working-day promise: ${money(vars)}.`,
    ],
    rows: (vars) => [
      { label: 'To transfer', value: money(vars), group: 1 },
      ...optionalRow('Requested at', bangkokDateTime(vars.occurredAt), 1),
      ...optionalRow('Was due by', vars.dueAt, 1),
      ...optionalRow('Working days used', vars.count, 1),
      ...optionalRow('Paused for member details', vars.pausedDays, 1),
      ...optionalRow('Method', vars.method, 1),
      ...optionalRow('Withdrawal id', vars.reference, 2),
      ...optionalRow('Member ref', vars.userRef, 2),
    ],
    closingLines: () => [
      'Transfer today. The member was promised the money within 3 Thai bank working days.',
    ],
    cta: (vars) => {
      const id = vars.reference?.trim();
      return id
        ? { label: 'Open withdrawal', href: adminUrl(`/withdraw/${id}`) }
        : undefined;
    },
  },
  'ops.offers.pending_review_batch': {
    key: 'ops.offers.pending_review_batch',
    label: 'Offers awaiting review (ops)',
    tag: 'Catalog',
    subject: (vars) => {
      const count = vars.count?.trim();
      return count
        ? `${count} offer(s) awaiting review`
        : 'Offers awaiting review';
    },
    // "pending_review" is the database status, not language an operator who
    // joined last week can act on. The row labels carry the same meaning.
    lines: (vars) => [
      `A catalogue sync found ${vars.count?.trim() || 'new'} offer(s) waiting for your review.`,
    ],
    rows: (vars) => [
      {
        label: 'Awaiting review',
        value: `${vars.count?.trim() || 'new'} offer(s)`,
      },
      ...optionalRow('Batch ref', vars.reference),
    ],
    items: (vars) => bulletItems(vars.items),
    // #2263 — lands on the awaiting-review list itself, not the whole
    // catalogue. `status` is the console's URL contract for the curation
    // filter (`apps/admin/src/lib/offerStatusFilter.ts`, `brandsListHref`) and
    // the same value `GET /offer/admin?status=` already takes, so the link and
    // the query behind it use one vocabulary. An unknown status is stripped by
    // the console rather than silently ignored, so a stale link degrades to
    // the full list instead of lying about a filter.
    cta: () => ({
      label: 'Review now',
      href: adminUrl('/brands?status=pending_review'),
    }),
  },
  'ops.affiliate.stuck_mint_reservations': {
    key: 'ops.affiliate.stuck_mint_reservations',
    label: 'Brand shopping flow blocked (ops)',
    tag: 'Affiliate',
    // Counts BRANDS, not records: a blocked brand is the thing losing sales,
    // and it is the unit the reader can act on. The people are counted in the
    // detail row below, because that is a different number.
    subject: (vars) => {
      const brands = vars.brands?.trim();
      return brands
        ? `${brands} brand(s) shopping flow was blocked`
        : 'Brand shopping flow was blocked';
    },
    // No "mint", no "reservation is uncertain", no "provider call". The reader
    // is an operator who needs to know what broke, what it costs, and that the
    // fix is safe — not how the affiliate mint state machine works.
    lines: () => [
      'User(s) cannot earn cashback on brand(s), because the tracking link we created never came back from our partner.',
      'User(s) can shop again, after admin clear stuck reservation(s).',
    ],
    rows: (vars) => [
      ...optionalRow('User waiting', vars.count),
      ...optionalRow('Batch ref', vars.reference),
    ],
    items: (vars) => bulletItems(vars.items),
    itemsLabel: 'Brands:',
    // The screen the operator actually clears these on. A previous review
    // concluded it was unmounted and replaced it with two curl-shaped
    // endpoints; the page exists at /stuck-reservations and is in the sidebar.
    cta: () => ({ label: 'Clear now', href: adminUrl('/stuck-reservations') }),
  },
  'ops.affiliate.tracking_hop_hidden_batch': {
    key: 'ops.affiliate.tracking_hop_hidden_batch',
    label: 'Brands hidden after their shopping link stopped working (ops)',
    tag: 'Catalog',
    // NOT a fault report. The system caught a dead shopping link and hid the
    // brand BEFORE customers could tap it and earn nothing — the old copy
    // ("a catalog hop probe hid 4 Involve shop(s) because the tracking hop is
    // a pause interstitial") read like a failure and named one supplier, which
    // implies the others are not checked. They are.
    subject: (vars) => {
      const count = vars.count?.trim();
      return count
        ? `Fail tracking link respond — ${count} shop(s) was paused currently.`
        : 'Fail tracking link respond — shop(s) was paused currently.';
    },
    lines: () => [
      'For these, the link no longer reaches the shop, so the shop(s) are hidden, so nobody taps a brand that would pay them nothing.',
    ],
    items: (vars) => bulletItems(vars.items),
    itemsLabel: 'Brands:',
    footerRows: (vars) => [...optionalRow('Batch ref', vars.reference)],
    // The warning closes the note because it is the most important sentence in
    // it: unhiding a link that is still dead puts customers straight back to
    // earning nothing, and only a human can tell the difference.
    closingLines: () => [
      'Do not put a brand back until you have opened its link yourself and reached the real shop.',
    ],
    cta: () => ({
      label: 'Review now',
      href: adminUrl('/brands/tracking-liveness'),
    }),
  },
  'ops.conversion.attributed_quarantine': {
    key: 'ops.conversion.attributed_quarantine',
    label: 'Conversions on hold (ops)',
    tag: 'Conversions',
    // #1874: an on-hold conversion is a real member's money frozen. The shop
    // recorded the sale and still pays US; only the member's share is stopped,
    // and nothing releases it but a person. Sent as ONE daily digest rather
    // than one email per record, so a growing backlog is visible as a list
    // instead of arriving as noise and being filtered.
    subject: (vars) =>
      `${vars.count?.trim() || 'Some'} conversion(s) was "On hold" and frozen.`,
    lines: (vars) => [
      'The shop told us about it and will pay us, but we have no record of sending the user there, so we put their share on hold.',
      '"On hold" needs one click from an admin.',
      '1. Open Conversion Management',
      '2. Find this conversion',
      '3. Re-check this conversion status on Partner system',
      '4. If the conversion was fine — come back to our system and press "Release"',
      // A trimmed table has to say so. Fifty rows under a subject claiming
      // three hundred reads as a broken email, not a capped one.
      ...(vars.overflowCount?.trim()
        ? [
            `Showing the newest 50. ${vars.overflowCount.trim()} more are not listed.`,
          ]
        : []),
    ],
    // Records, not facts: one column heading rather than the same five labels
    // repeated on every row.
    tableHeader: ['Partner', 'Shop', 'Conversion ID', 'User ID', 'Date'],
    cta: () => ({ label: 'Review now', href: adminUrl('/conversion') }),
  },
  /**
   * #3484 S2b: a referral bonus waits until the partner marks the friend's purchase
   * paid. This daily digest lists the bonuses that have waited more than 45 days,
   * so a purchase the partner never confirms is seen rather than left to sit.
   */
  'ops.referral.bonus_pending_overdue': {
    key: 'ops.referral.bonus_pending_overdue',
    label: 'Referral bonuses waiting too long (ops)',
    tag: 'Conversions',
    subject: (vars) =>
      `${vars.count?.trim() || 'Some'} referral bonus(es) waiting more than 45 days for the partner`,
    lines: (vars) => [
      "Each bonus waits for the partner to mark the friend's purchase as paid. Until then the inviter cannot withdraw it.",
      // The re-sync action, for the bonuses listed below only (M4).
      ...(vars.resyncCount?.trim() && vars.resyncCount.trim() !== '0'
        ? [
            "For each one listed below, open the friend's purchase in Conversion Management and check it with the partner. If the partner has paid it and our record has not caught up, re-sync that conversion, and the next nightly run settles the bonus.",
          ]
        : []),
      // A bonus whose friend's purchase is not Involve can never settle under decision D.
      ...(vars.decisionCount?.trim()
        ? [
            'These cannot settle under the current rule (only Involve paid counts); they stay pending until their order is rejected. A founder decision is needed to settle them.',
          ]
        : []),
      ...(vars.unmatchedCount?.trim()
        ? [
            `${vars.unmatchedCount.trim()} have no single matching friend order, so no re-sync can reach them. Look at each one by hand.`,
          ]
        : []),
      // A trimmed list has to say so, as the on-hold digest does.
      ...(vars.overflowCount?.trim()
        ? [
            `Showing the oldest 20 a re-sync can settle. ${vars.overflowCount.trim()} more are not listed.`,
          ]
        : []),
    ],
    rows: (vars) => [
      ...(vars.networks?.trim()
        ? [{ label: 'By friend-order source', value: vars.networks.trim() }]
        : []),
      ...(vars.decisionCount?.trim()
        ? [
            {
              label: 'Cannot settle under the current rule',
              value: vars.decisionCount.trim(),
            },
          ]
        : []),
    ],
    tableHeader: ['Payout key'],
    cta: () => ({ label: 'Review now', href: adminUrl('/conversion') }),
  },
  /**
   * #3093 — the merchant-order fence held back an update because a different
   * conversion already holds the same order number. That is the guard against
   * paying one order twice; when the order number was read wrongly it is also
   * how 715 Shopee approvals went quiet. One email per shop per Bangkok day;
   * every conflict is in the API log. Shop, conversion id and the field that
   * matched only: never the order number, the product name or the member.
   */
  'ops.conversion.merchant_order_identity_conflict': {
    key: 'ops.conversion.merchant_order_identity_conflict',
    label: 'Order held back as a possible repeat (ops)',
    tag: 'Conversions',
    subject: (vars) => {
      const shop = vars.shop?.trim();
      return shop
        ? `A ${shop} order was held back as a possible repeat`
        : 'An order was held back as a possible repeat';
    },
    lines: () => [
      'Another conversion already holds the same order number, so this update was set aside and the order was not paid a second time.',
      'The member still sees this order as Pending until someone checks it.',
    ],
    rows: (vars) => [
      ...optionalRow('Shop', vars.shop, 1),
      ...optionalRow('Conversion ID', vars.reference, 1),
      ...optionalRow('Matched on', vars.method, 1),
      ...optionalRow('Noticed at', bangkokDateTime(vars.occurredAt), 2),
    ],
    closingLines: () => [
      'If the two are separate purchases, send this email to a developer. Do not pay the member by hand: that is how one order gets paid twice.',
      'Other orders from this shop held back today are logged without another email.',
    ],
    cta: () => ({ label: 'Open conversions', href: adminUrl('/conversion') }),
  },
  /**
   * #4157: partner rows the never-stored floor skipped named a member. An
   * Involve re-read did not import them, so the reader checks each order on
   * Involve and imports it by hand. One email per month per Bangkok day, listing
   * up to 20 Involve conversion IDs and counting the rest. Month, IDs, count and
   * time only: never the member or the tag.
   */
  'ops.conversion.floor_skipped_member_tag': {
    key: 'ops.conversion.floor_skipped_member_tag',
    label: 'Legacy row named a member (ops)',
    tag: 'Conversions',
    subject: (vars) => {
      const count = countOf(vars.count);
      const rows =
        count === 1
          ? '1 partner row'
          : count > 1
            ? `${count} partner rows`
            : 'Partner rows';
      const cohort = vars.cohort?.trim();
      return cohort
        ? `${rows} from ${cohort} skipped by the 2026-01 floor named a member`
        : `${rows} skipped by the 2026-01 floor named a member`;
    },
    // The first line names the list, because the HTML email shows the items
    // without itemsLabel.
    lines: (vars) =>
      countOf(vars.count) === 1
        ? [
            'An Involve re-read did not import the row with the Involve conversion ID listed below, because GoGoCash has never stored it and its month is before 2026-01.',
            "It names a member, which was not expected, so it may be a member's order.",
          ]
        : [
            'An Involve re-read did not import the rows with the Involve conversion IDs listed below, because GoGoCash has never stored them and their month is before 2026-01.',
            "They name a member, which was not expected, so they may be members' orders.",
          ],
    rows: (vars) => [
      ...optionalRow('Month', vars.cohort, 1),
      ...optionalRow('Rows', vars.count, 1),
      ...optionalRow('Noticed at', bangkokDateTime(vars.occurredAt), 2),
    ],
    items: (vars) => bulletItems(vars.items),
    itemsLabel: 'Involve conversion IDs:',
    closingLines: (vars) => {
      const overflow = vars.overflowCount?.trim();
      const one = countOf(vars.count) === 1;
      return [
        ...(overflow
          ? [
              `${overflow} more ${countOf(overflow) === 1 ? 'is' : 'are'} not listed; the API log line involve_reconciliation_floor_skipped_member_tag names every row.`,
            ]
          : []),
        ...(vars.partial?.trim()
          ? [
              // Not "more may follow later": a page-cap stop repeats every run.
              "This month's re-read stopped before its last page, so this list may be incomplete.",
            ]
          : []),
        // Partner sync looks up one ID per request; IDs joined with | fail.
        one
          ? 'Check the order on Involve. To import it, open Conversions, enter its Involve conversion ID under Partner sync, and press Sync now.'
          : 'Check each order on Involve. To import one, open Conversions, enter one Involve conversion ID at a time under Partner sync, and press Sync now.',
        'Rows counts the run that sent this email. A later run on the same Bangkok day sends no second email.',
      ];
    },
    cta: () => ({ label: 'Open conversions', href: adminUrl('/conversion') }),
  },
  /**
   * #3097 — the free exchange-rate site did not answer, and this server had no
   * rate for the currency young enough to use (none in memory, and the stored
   * one is missing or more than a day old). Orders in that currency are saved
   * as pending in their original amount instead of being dropped; the US
   * dollar value fills in when a rate returns. Currency code only — no
   * conversion ids, no member.
   */
  'ops.fx.rate_fetch_failed': {
    key: 'ops.fx.rate_fetch_failed',
    label: 'Exchange rate unavailable (ops)',
    tag: 'Exchange rate',
    subject: (vars) => {
      const currency = vars.currency?.trim();
      return currency
        ? `No exchange rate for ${currency} — its orders are waiting`
        : 'No exchange rate — some orders are waiting';
    },
    // What happened, then the reassuring part the reader asks about first:
    // nothing is lost and nobody can withdraw money we have not valued.
    lines: () => [
      'We could not get an exchange rate for this currency, and the last rate we saved is missing or more than a day old.',
      'No order is lost. Orders in this currency are saved as pending in their original amount, and nobody can withdraw them until a rate returns.',
    ],
    rows: (vars) => [
      ...optionalRow('Currency', vars.currency),
      ...optionalRow('Noticed at', bangkokDateTime(vars.occurredAt)),
    ],
    closingLines: () => [
      'The rate comes from a free public website. If this email comes again tomorrow, send it to a developer.',
    ],
  },
  /**
   * #3097 (D7 follow-up) — with the Bank of Thailand switch on, BOT has given
   * no rate for 24 hours in a row, so every currency is priced by the free
   * backup site. Raised by `BotFxOutageService` at most once per Bangkok day.
   * Times and a closed cause code only: no order, no member, no key.
   */
  'ops.fx.bot_rate_unavailable': {
    key: 'ops.fx.bot_rate_unavailable',
    label: 'Bank of Thailand rate unavailable (ops)',
    tag: 'Exchange rate',
    subject: () =>
      'The Bank of Thailand exchange rate has not worked for a day',
    lines: () => [
      'For at least 24 hours in a row we could not get an exchange rate from the Bank of Thailand, our main rate source.',
      'No order is lost. While the free backup website answers, orders are priced from it.',
    ],
    rows: (vars) => [
      ...optionalRow('Failing since', bangkokDateTime(vars.occurredAt)),
      ...optionalRow('Last failure', bangkokDateTime(vars.occurredAtFailure)),
      ...optionalRow(
        'Cause',
        BOT_FX_OUTAGE_CAUSES.get(vars.reason?.trim() ?? ''),
      ),
    ],
    closingLines: () => [
      'Send this email to a developer: the key and the server log show why. While the outage lasts, this email comes once a day.',
    ],
  },
  /**
   * #5862 (#5869 review R7, #5907 review L1): the free exchange-rate website
   * has given implausible rates for one currency for 6 hours in a row, so the
   * orders that need them wait for a rate. Raised by
   * `FallbackFxRefusalAlertService` once per currency per episode, however
   * many tables the currency was refused in. The currency, the tables, times
   * and a closed cause code only: no rate, no order, no member.
   */
  'ops.fx.fallback_rate_refused': {
    key: 'ops.fx.fallback_rate_refused',
    label: 'Exchange rate refused for 6 hours (ops)',
    tag: 'Exchange rate',
    subject: (vars) => {
      const currency = vars.currency?.trim();
      return currency
        ? `The ${currency} exchange rate has looked wrong for 6 hours, so orders that need it are waiting`
        : 'An exchange rate has looked wrong for 6 hours, so orders that need it are waiting';
    },
    lines: () => [
      'For at least 6 hours in a row, the rates the free exchange-rate website gave for this currency looked wrong, so we did not use them.',
      'No order is lost. Orders that need these rates are saved as pending in their original amount, and nobody can withdraw them until a plausible rate returns.',
    ],
    rows: (vars) => [
      ...optionalRow('Currency', vars.currency),
      ...optionalRow('Refused in the rates for', vars.fxBases),
      ...optionalRow('Refused since', bangkokDateTime(vars.occurredAt)),
      ...optionalRow('Last refused', bangkokDateTime(vars.occurredAtFailure)),
      ...optionalRow(
        'Cause',
        FALLBACK_FX_REFUSAL_CAUSES.get(vars.reason?.trim() ?? ''),
      ),
    ],
    closingLines: () => [
      'Send this email to a developer: the server log shows the refused rate. While the refusals last, this email does not come again.',
    ],
  },
  /**
   * #3133 C1. Raised by `InvolveNoticeSilenceService` when no Involve order
   * notice has been logged for 24 hours. Gaps of up to ~17 hours are normal;
   * a silent stop would otherwise go unseen. OPT-IN via
   * `INVOLVE_NOTICE_SILENCE_ALERT_ENABLED=1`. Times and the partner only.
   */
  'ops.conversion.involve_notice_silence': {
    key: 'ops.conversion.involve_notice_silence',
    label: 'No Involve order notices for 24 hours (ops)',
    tag: 'Conversions',
    subject: (vars) => {
      const hours = vars.count?.trim();
      return hours
        ? `Involve order notices have stopped — none for ${hours} hours`
        : 'Involve order notices have stopped — none for 24 hours';
    },
    lines: () => [
      'Involve sends a notice for every order it tracks. None has arrived for at least 24 hours, so new purchases may not be reaching GoGoCash.',
      'Gaps of up to about 17 hours can be normal. A full day with none is not.',
    ],
    rows: (vars) => [
      ...optionalRow('Hours without a notice', vars.count, 1),
      ...optionalRow('Alert after', '24 hours', 1),
      ...optionalRow('Last notice at', bangkokDateTime(vars.occurredAt), 2),
      ...optionalRow('Checked at', bangkokDateTime(vars.occurredAtFailure), 2),
      ...optionalRow('Partner', vars.machine, 2),
    ],
    closingLines: () => [
      'Check on the Involve dashboard that the postback URL is still set up and that Involve has recent orders. If it looks fine there, send this email to a developer.',
    ],
  },
  /**
   * #3133 F3. Raised when an Involve, Optimise or AccessTrade order notice
   * could not be saved. One email per partner, conversion, reason and Bangkok
   * day, so a partner retry does not page again and a new day of the same loss
   * does. OPT-IN via `CONVERSION_SAVE_FAILURE_ALERT_ENABLED=1`.
   *
   * `ingest_exception` and `lookup_exception`: saving, or a lookup before the
   * save, threw and the postback answered with an error. Involve sends the
   * notice again; Optimise and AccessTrade are not known to. Any other reason
   * was answered 200 OK, so the partner will not send it again by itself.
   * Only Involve orders can be re-read by hand (`saveFailedNextStep`).
   */
  'ops.conversion.save_failed': {
    key: 'ops.conversion.save_failed',
    label: 'Order notice could not be saved (ops)',
    tag: 'Conversions',
    subject: (vars) => {
      const partner = vars.machine?.trim();
      return partner
        ? `An order notice from ${partner} could not be saved`
        : 'An order notice could not be saved';
    },
    lines: (vars) => [saveFailedLine(vars)],
    rows: (vars) => [
      ...optionalRow('Why', saveFailedReasonWords(vars.reason), 1),
      ...optionalRow('Partner', vars.machine, 1),
      ...optionalRow('Offer ID', vars.offerId, 1),
      ...optionalRow('Conversion ID', vars.reference, 2),
      ...optionalRow('When', bangkokDateTime(vars.occurredAt), 2),
    ],
    closingLines: (vars) => [saveFailedNextStep(vars)],
    cta: () => ({ label: 'Open conversions', href: adminUrl('/conversion') }),
  },
  /**
   * #3133 F3. A daily list of Pending orders past their shop's confirmation
   * time (the Tracking -> Confirm window the customer was promised). OPT-IN
   * via `OVERDUE_CONFIRMATION_ALERT_ENABLED=1`. Shop, partner, conversion id
   * and dates only, never a member.
   */
  'ops.conversion.overdue_confirmation': {
    key: 'ops.conversion.overdue_confirmation',
    label: 'Orders past their shop confirmation time (ops)',
    tag: 'Conversions',
    subject: (vars) => {
      const count = vars.count?.trim();
      return count
        ? `${count} pending order(s) are past their shop confirmation time`
        : 'Pending orders are past their shop confirmation time';
    },
    lines: (vars) => [
      'These orders are still Pending after the time the shop gives to confirm them. The member is still waiting for the cashback.',
      ...(vars.overflowCount?.trim()
        ? [
            `Showing the oldest 50. ${vars.overflowCount.trim()} more are not listed.`,
          ]
        : []),
    ],
    tableHeader: [
      'Partner',
      'Shop',
      'Conversion ID',
      'Purchase day',
      'Confirm within',
    ],
    closingLines: () => [
      'Check each order on the partner dashboard. If the partner already approved or rejected it, re-read it in Conversion Management. If the partner still has it open, leave it Pending.',
    ],
    cta: () => ({ label: 'Open conversions', href: adminUrl('/conversion') }),
  },
  /**
   * #3107: a daily list of approved Involve orders that Involve has not marked
   * paid more than `days` days after their stamped approval (Involve TH pays
   * about 45 days after approval). Sent with the overdue-confirmation list,
   * OPT-IN via `OVERDUE_CONFIRMATION_ALERT_ENABLED=1`. Shop, conversion id and
   * dates only, never a member.
   */
  'ops.conversion.payment_overdue': {
    key: 'ops.conversion.payment_overdue',
    label: 'Approved orders Involve has not paid (ops)',
    tag: 'Conversions',
    subject: (vars) => {
      const count = vars.count?.trim();
      return count
        ? `${count} approved Involve order(s) are still waiting for Involve's payment`
        : "Approved Involve orders are still waiting for Involve's payment";
    },
    lines: (vars) => {
      const days = vars.days?.trim();
      return [
        `Involve approved these orders${days ? ` more than ${days} days ago` : ''} and has not marked them paid yet. Involve usually pays about 45 days after it approves an order. Once paid-only withdrawals are on, the member cannot withdraw this cashback until Involve pays.`,
        ...(vars.overflowCount?.trim()
          ? [
              `Showing the oldest 50. ${vars.overflowCount.trim()} more are not listed.`,
            ]
          : []),
      ];
    },
    tableHeader: ['Shop', 'Conversion ID', 'Approved day', 'Waiting'],
    closingLines: () => [
      'Check each order on the Involve dashboard. If Involve shows it paid, the nightly re-read records that by the next morning. If it is still unpaid, ask Involve when it will pay. Do not change the order by hand.',
    ],
    cta: () => ({ label: 'Open conversions', href: adminUrl('/conversion') }),
  },
  /**
   * #3110: the regular read of a partner's orders (the trusted way statuses
   * settle and lost notices are found) failed twice in a row, or answered
   * with no orders at all for 24 hours. A failed read writes nothing, so the
   * reader learns which partner and since when, that nothing changed, and
   * when to get a developer. Partner name, counts, months and, for Impact, the closed error in words only.
   *
   * #6358 Part 2 A4 (A3 review M1): also sent, at most once a day, while
   * an order could not be saved on two reads or more (`stuckOrders`),
   * naming those orders by the partner's id only, never a member.
   */
  'ops.conversion.partner_reread_unhealthy': {
    key: 'ops.conversion.partner_reread_unhealthy',
    label: 'Partner orders not coming back (ops)',
    tag: 'Conversions',
    subject: (vars) => {
      const partner = vars.partner?.trim();
      const count = vars.count?.trim();
      const hours = vars.quietHours?.trim();
      const stuck = bulletItems(vars.stuckOrders).length;
      const stuckRuns = vars.stuckRuns?.trim();
      if (partner && stuck > 0 && stuckRuns) {
        return `${partner}: ${stuck === 1 ? 'an order' : `${stuck} orders`} could not be saved on ${stuckRuns} or more reads`;
      }
      if (partner && hours) {
        return `${partner} sent back no orders for ${hours} hours`;
      }
      if (partner && count) {
        return `${partner} orders could not be read back ${count} times in a row`;
      }
      return 'A partner order read needs a look';
    },
    lines: (vars) =>
      bulletItems(vars.stuckOrders).length > 0
        ? [
            'We regularly read our orders back from the partner. The read works and saves the other orders, but the orders listed below could not be saved on several recent reads, so their latest status from the partner is waiting.',
            'Nothing was paid or changed for them: the save that failed wrote nothing, and the next read tries again.',
          ]
        : [
            vars.quietHours?.trim()
              ? 'We regularly read our orders back from the partner. It answers, but with no orders at all, which usually means a changed login or account rather than a quiet shop.'
              : 'We regularly read our orders back from the partner, to catch status changes and orders whose notice never reached us. That read keeps failing.',
            'Nothing was paid or changed by this: a failed read writes nothing, and the next run tries again.',
          ],
    rows: (vars) => [
      ...optionalRow('Partner', vars.partner),
      ...optionalRow('Reads each failed on, at least', vars.stuckRuns),
      ...optionalRow('More orders not listed', vars.stuckOverflow),
      ...optionalRow('Orders that failed on the last read', vars.failedThisRun),
      ...optionalRow('Failed runs in a row', vars.count),
      ...optionalRow('Months that failed', vars.failedMonths),
      ...optionalRow('Last error', partnerReadReasonWords(vars.reason)),
      ...optionalRow(
        'No orders for',
        vars.quietHours?.trim() ? `${vars.quietHours.trim()} hours` : undefined,
      ),
      ...optionalRow('Noticed at', bangkokDateTime(vars.occurredAt)),
    ],
    items: (vars) => bulletItems(vars.stuckOrders),
    itemsLabel: 'Partner conversion IDs:',
    closingLines: (vars) =>
      bulletItems(vars.stuckOrders).length > 0
        ? [
            'Send this email to a developer: the API log names the error type and its database code for each order. While orders stay stuck, this email comes again once a day.',
          ]
        : [
            'Orders from this partner may show an old status until the read works again. If this email comes again tomorrow, send it to a developer.',
          ],
    cta: () => ({ label: 'Open conversions', href: adminUrl('/conversion') }),
  },
  /**
   * #3130 slice C. Raised by `UntaggedOrdersWeeklyService` when a shop has at
   * least `UNTAGGED_ORDER_WEEKLY_THRESHOLD` (default 5) orders with no member
   * tag in one Bangkok ISO week. At most one email per shop per week, each
   * naming that one shop (occurrence `untagged-orders:<week>:<source>:<offer>`).
   * OPT-IN via `UNTAGGED_ORDER_ALERT_ENABLED=1`.
   *
   * Counts and shop names only: no order number, no member, no tag value. The
   * member's own recovery path is the missing-order claim, matched by order
   * number (#3103), so nothing here needs to identify an order.
   */
  'ops.conversion.untagged_orders': {
    key: 'ops.conversion.untagged_orders',
    label: 'Orders with no member tag over the weekly level (ops)',
    tag: 'Conversions',
    subject: (vars) => {
      const count = vars.count?.trim();
      const threshold = vars.threshold?.trim();
      return count && threshold
        ? `${count} shop(s) had ${threshold} or more orders with no member tag in one week`
        : 'Shops reached the weekly alert level for orders with no member tag';
    },
    lines: () => [
      'These orders reached the shop without a member tag, so the shop pays GoGoCash and no member gets the cashback.',
      'A sudden rise usually means a shopping link is going out without the tag.',
    ],
    rows: (vars) => [
      ...optionalRow('Week (Bangkok)', vars.week),
      ...optionalRow(
        'Alert level',
        vars.threshold?.trim()
          ? `${vars.threshold.trim()} untagged orders per shop per week`
          : undefined,
      ),
    ],
    tableHeader: ['Partner', 'Shop', 'Untagged orders', 'Week before'],
    closingLines: () => [
      'Check that every shopping link for these shops carries the member tag. A member who bought through one can still get their cashback with a missing-order claim.',
    ],
    cta: () => ({
      label: 'Open untagged orders',
      href: adminUrl('/conversion/untagged'),
    }),
  },
  /**
   * #3096. The Monday report of the last completed Bangkok ISO week: the Shop
   * Now taps we recorded next to the conversions we received, per partner
   * programme, until Involve offers a click report. Raised by
   * `TapsVsConversionsWeeklyService`, one email per week (occurrence
   * `taps-vs-conversions:<week>`). OPT-IN via
   * `TAPS_VS_CONVERSIONS_WEEKLY_ENABLED=1`. Counts and shop names only: no
   * member, link or order number.
   */
  'ops.tracking.taps_vs_conversions': {
    key: 'ops.tracking.taps_vs_conversions',
    label: 'Recorded taps vs tracked conversions (weekly, ops)',
    tag: 'Tracking',
    subject: (vars) => {
      const taps = vars.recordedTaps?.trim();
      const conversions = vars.trackedConversions?.trim();
      if (conversions && taps && taps !== DAILY_REPORT_NOT_AVAILABLE) {
        return `Last week: ${taps} recorded tap(s), ${conversions} tracked conversion(s)`;
      }
      if (conversions) {
        return `Last week: ${conversions} tracked conversion(s), recorded taps not available yet`;
      }
      return 'Last week: recorded taps vs tracked conversions';
    },
    lines: () => [
      'These are GoGoCash numbers only: the Shop Now taps we recorded, next to the conversions we received for the same partner programmes.',
      'Involve click counts are not included until Involve offers a click report. A shop with conversions and few or no recorded taps usually means taps we never recorded.',
    ],
    rows: (vars) => [
      ...optionalRow('Week (Bangkok)', vars.week),
      ...optionalRow('Recorded taps', vars.recordedTaps),
      ...optionalRow('Tracked conversions', vars.trackedConversions),
      ...optionalRow('Shops listed', vars.count),
    ],
    tableHeader: [
      'Partner',
      'Shop',
      'Recorded taps',
      'Tracked conversions',
      'Conversions per tap',
    ],
    closingLines: (vars) => [
      ...(vars.overflowCount?.trim()
        ? [
            `Showing the 60 busiest shops. ${vars.overflowCount.trim()} more are not listed.`,
          ]
        : []),
      ...(vars.recordedTaps?.trim() === DAILY_REPORT_NOT_AVAILABLE
        ? [
            'Recorded taps are left out this week because tap recording did not cover the whole week.',
          ]
        : []),
      "Conversions per tap is the shop's tracked conversions divided by its recorded taps. It is not Involve's click-to-order rate. If it stays low on a large shop for two weeks, run a real Shop Now test order on Android and iOS.",
    ],
    cta: () => ({
      label: 'Open conversion management',
      href: adminUrl('/conversion'),
    }),
  },
  /**
   * #3133 F2: shops whose orders per recorded Shop Now tap fell sharply in
   * the last 7 days against their own 14 days before. Raised by
   * `ShopOrdersWatchService`, at most one email per Bangkok day (occurrence
   * `shop-orders-drop:<day>`). OPT-IN via `SHOP_ORDERS_WATCH_ENABLED=1`.
   * Counts and shop names only: no member, link or order number.
   */
  'ops.tracking.shop_orders_drop': {
    key: 'ops.tracking.shop_orders_drop',
    label: 'Shops with far fewer orders per tap (daily, ops)',
    tag: 'Tracking',
    subject: (vars) => {
      const count = vars.count?.trim();
      return count
        ? `${count} shop(s) got far fewer orders per tap`
        : 'Shops got far fewer orders per tap';
    },
    lines: () => [
      'Each shop below got far fewer orders for its recorded Shop Now taps in the last 7 days than its own rate in the 14 days before would give. Tracking may have broken for the shop: a lost member tag, a broken link or landing page, or the partner not reporting orders.',
      'The 7 days end 2 days ago, so orders that reach us late are counted. Small shops are not judged.',
    ],
    rows: (vars) => [
      ...optionalRow('Last 7 days (Bangkok)', vars.week),
      ...optionalRow('Shops flagged', vars.count),
    ],
    tableHeader: [
      'Partner',
      'Shop',
      'Taps (7 days)',
      'Orders (7 days)',
      'Orders expected',
      'Orders per tap before',
      'Orders per tap now',
    ],
    closingLines: (vars) => [
      ...(vars.overflowCount?.trim()
        ? [
            `Showing the 30 largest drops. ${vars.overflowCount.trim()} more are not listed.`,
          ]
        : []),
      'For each shop, place a real Shop Now test order on Android and iOS and record it in Conversion Management, Test orders. If the order is not tracked, check the link and ask the partner.',
    ],
    cta: () => ({
      label: 'Open conversion management',
      href: adminUrl('/conversion'),
    }),
  },
  /**
   * The dead man's switch for the scheduler.
   *
   * `heartbeat_stale` below is the alarm, and it has an unavoidable hole: most
   * of the alerting runs on the very machine it reports on. This note inverts
   * the signal — it arrives every morning while things are FINE, so its absence
   * is the warning, and absence cannot be swallowed by a dead worker.
   *
   * When a flow has failed it says so in the same note rather than sending a
   * second one: the reader already opens this every morning.
   */
  'ops.scheduler.heartbeat_healthy': {
    key: 'ops.scheduler.heartbeat_healthy',
    label: 'Scheduled work healthy (ops)',
    tag: 'Scheduler',
    // Counts working-out-of-total. All fine is the quiet case; anything less
    // says so in the subject, because that is all a phone preview shows.
    subject: (vars) => {
      const ok = vars.count?.trim();
      const total = vars.brands?.trim();
      return ok && total && ok !== total
        ? `Operation update — ${ok}/${total} is running fine, please come checking on the fail flow.`
        : 'Operation update — everything is running fine.';
    },
    // The subject IS the headline; repeating it as a body line would print it
    // twice in the HTML. A broken flow earns a body line, because its reason
    // cannot fit in a subject.
    lines: (vars) => bulletItems(vars.failures),
    // Only the flows still WORKING. A broken one is named above with its
    // reason; leaving it in the list too would say both things at once.
    items: (vars) =>
      vars.items?.trim()
        ? bulletItems(vars.items)
        : [
            'Monthly ranking payouts',
            'Daily points',
            'Pulling new purchases in from the shops',
            'These alert emails',
          ],
    itemsLabel: '',
    // Present only when something failed: an "action" row on a healthy note
    // would be a request to do nothing.
    rows: (vars) => [
      /*
       * The referral money line. Present only when there is something to say,
       * so a healthy note stays short.
       *
       * The amount comes before the split because the amount is what decides
       * whether anybody acts, and the warning comes last so it is the line the
       * reader leaves with — a figure that cannot be trusted must never be
       * read on its own.
       */
      ...optionalRow(
        'Inviter bonuses unpaid',
        vars.referralOwed
          ? `฿${vars.referralOwed} across ${vars.referralOwedCount ?? '0'} purchases`
          : undefined,
      ),
      ...optionalRow('Of that', vars.referralOwedSplit),
      ...optionalRow(
        'Could not be valued',
        vars.referralUnvalued
          ? `${vars.referralUnvalued} purchases — a person has to look`
          : undefined,
      ),
      ...optionalRow('Careful', vars.referralWarning),
      ...optionalRow('Tracked at', bangkokDateTime(vars.occurredAtFailure)),
      ...optionalRow('Requested action', vars.machineAction),
    ],
    // Provenance, not subject matter: the flows are the message, the machine
    // vouching for them closes the note.
    footerRows: (vars) => [
      ...optionalRow('Last check-in', bangkokDateTime(vars.occurredAt)),
      ...optionalRow('Machine', vars.machine),
    ],
  },
  'ops.scheduler.heartbeat_stale': {
    key: 'ops.scheduler.heartbeat_stale',
    label: 'Scheduled work has stopped (ops)',
    tag: 'Scheduler',
    // The twin of heartbeat_conflict: that one is TWO machines doing the
    // scheduled work, this is none. Named in the same words as the healthy
    // note so the pair can be read against each other at a glance.
    subject: () =>
      'Operation update — the machine stopped, nothing on a timer is running.',
    lines: () => [
      // The reader's first question, and the answer is mostly reassuring —
      // most of these jobs ask "what still needs doing?" on their next run, so
      // a customer is paid late rather than never.
      'Most of this catches up by itself once the machine is back.',
      // The exception is the expensive one and it earns its own sentence:
      // `addConversionReward` fires once, at 01:00 on the 7th, and a missed
      // firing is not retried by the scheduler.
      'The one exception is the monthly ranking payout — it runs once, on the 7th, and does not try again. If the machine is down that morning, someone has to run it by hand.',
    ],
    items: () => [
      'Monthly ranking payouts',
      'Daily points',
      'Pulling new purchases in from the shops',
      'These alert emails',
    ],
    itemsLabel: 'Stopped until it is back:',
    footerRows: (vars) => [
      ...optionalRow('Last check-in', bangkokDateTime(vars.occurredAt)),
      ...optionalRow('Machine', vars.items),
    ],
    // `owner_token` is deliberately NOT shown, and neither are the two Railway
    // commands this used to end with: they were written for a developer and
    // sent to whoever reads the ops mailbox.
    closingLines: () => [
      'Send this email to a developer — the scheduled work runs outside the admin panel, and it does not restart itself.',
    ],
  },
  'ops.scheduler.heartbeat_conflict': {
    key: 'ops.scheduler.heartbeat_conflict',
    label: 'Two machines running the scheduled work (ops)',
    tag: 'Scheduler',
    // The twin of heartbeat_stale: that one is NOBODY doing the scheduled
    // work, this is two machines doing it at once.
    subject: () =>
      'Two machines is running — both think they own the scheduled work.',
    lines: () => [
      // Second, because it is the reader's first question. The claim is
      // load-bearing and true: `adminAddRewardConversionForQuest` refuses to
      // run at all unless the unique reward-idempotency index is attested
      // live, so a double run cannot double-pay.
      'Customer money is safe. — The system physically refuses to pay the same reward twice, and refuses to pay at all if that protection is not switched on.',
      // Third, because it is what is actually being spent while nobody looks.
      // Doubling every provider call eats the monthly mint quota that
      // `ops.affiliate.involve_mint_quota_warn` exists to ration.
      'The cost is with our partners. — Every purchase pull and every link request is being made twice, which burns through the monthly limits they give us.',
    ],
    rows: (vars) => [
      ...optionalRow('Machines', vars.items),
      ...optionalRow('Found at', bangkokDateTime(vars.occurredAt)),
    ],
    // `owner_token` is deliberately NOT shown. It is the credential a service
    // presents to claim cron ownership — it identifies nothing the reader can
    // act on, and the old copy printed both of them side by side.
    closingLines: () => [
      'This is a settings problem, not a code problem. Send this email to a developer — only one machine should be doing this work.',
    ],
  },
  'ops.account.erasure_incomplete': {
    key: 'ops.account.erasure_incomplete',
    label: 'Deleted accounts not fully erased (ops)',
    tag: 'Privacy',
    // #2781. Accounts come first: a person whose data is still here is the
    // larger problem than a login left at Google after the data is gone.
    subject: (vars) => {
      const accounts = Number(vars.count ?? '0');
      const logins = Number(vars.loginsPending ?? '0');
      if (accounts > 0) {
        return `${accounts} deleted account(s) could not be erased`;
      }
      if (logins > 0) {
        return `${logins} deleted account(s) still have a login to remove`;
      }
      return 'A deleted account could not be fully erased';
    },
    // No system names. The reader needs to know it is a legal duty, that it
    // retries by itself, and when it stops being something to wait out.
    lines: () => [
      "Customer(s) asked us to delete their account, and tonight's erasure could not finish for them. The law requires it to happen.",
      'We will try again automatically tomorrow night. If this email comes again, ask a developer to look.',
    ],
    rows: (vars) => [
      ...optionalRow('Accounts not erased', vars.count),
      ...optionalRow('Logins still to remove', vars.loginsPending),
      // Non-PII machine reason. The erasure run sends one value only,
      // `missing_credential`: the worker has no FIREBASE_SERVICE_ACCOUNT_JSON,
      // so login removal was skipped for the night. It shows for the whole
      // night, also beside "Accounts not erased", which that skip never
      // causes. A login held for the cutover project's missing key
      // (`secondary_credential_missing`) is counted above with no Cause; that
      // reason is in the worker's ERROR log only. Ops asks a developer; the
      // code name is enough to open the right runbook.
      ...optionalRow('Cause', vars.reason),
      ...optionalRow('Night of', vars.occurredAt),
    ],
  },
  /**
   * #3110: the monthly archive of orders, taps and missing-order claims
   * (member id only, private storage, kept two years) did not finish. Month,
   * the reason in words and when; never a member, a file or a storage address.
   */
  'ops.archive.partner_orders_failed': {
    key: 'ops.archive.partner_orders_failed',
    label: 'Monthly orders archive not stored (ops)',
    tag: 'Privacy',
    subject: (vars) => {
      const month = vars.cohort?.trim();
      return month
        ? `The orders archive for ${month} was not stored`
        : 'The monthly orders archive was not stored';
    },
    lines: () => [
      "Each month we keep a private copy of the month's orders, taps and missing-order claims, with the member id only, for two years. This month's copy did not finish.",
      'Nothing in the database changed: the archive is a copy, and it is tried again every morning.',
    ],
    rows: (vars) => [
      ...optionalRow('Month', vars.cohort),
      ...optionalRow('What went wrong', partnerArchiveReasonWords(vars.reason)),
      ...optionalRow('Noticed at', bangkokDateTime(vars.occurredAt)),
    ],
    closingLines: () => [
      'If this email comes again tomorrow, send it to a developer.',
    ],
  },
  // #4336 slice B2 review M1: the late sweep of a member merge could not
  // finish. Money a member earned can sit on an account nobody can open
  // until it does, and nothing else moves it.
  'ops.member_merge.late_sweep_failed': {
    key: 'ops.member_merge.late_sweep_failed',
    label: 'Merged account money not fully moved (ops)',
    tag: 'Money',
    subject: (vars) => {
      const count = Number(vars.count ?? '0');
      return count > 1
        ? `${count} merged accounts still have orders to move`
        : 'A merged account still has orders to move';
    },
    lines: () => [
      'When two member accounts are merged, orders that arrive for the closed account while the merge runs are moved to the kept account afterwards. That move did not finish for the merge(s) below, so some cashback may still sit on an account the member cannot open.',
      'It is tried again automatically every 10 minutes. Nothing was paid or taken back.',
    ],
    rows: (vars) => [
      ...optionalRow('Merges affected', vars.count),
      ...optionalRow('Noticed at', bangkokDateTime(vars.occurredAt)),
    ],
    closingLines: () => [
      'If this email comes again tomorrow, send it to a developer.',
    ],
  },
  'ops.affiliate.involve_mint_quota_warn': {
    key: 'ops.affiliate.involve_mint_quota_warn',
    label: 'Tracking links running low (ops)',
    tag: 'Affiliate',
    // #2588 — the last alert still written for a developer. It used to end with
    // an API path, an environment variable pattern and two issue numbers, sent
    // to whoever reads the ops mailbox. `stuck_mint_reservations` had exactly
    // that removed already and has a test forbidding it; this one was missed.
    //
    // "Mint" and "quota" are both internal words. The thing being counted is a
    // tracking link, and the thing at stake is a member earning cashback.
    subject: (vars) => {
      const used = vars.count?.trim();
      const cap = vars.reference?.trim();
      return used && cap
        ? `Tracking links — ${used} of ${cap} used, and they run out`
        : 'Tracking links are running low';
    },
    // What happened, what it costs, and the one thing that is reassuring —
    // in that order, because the reader's second question is always "is anyone
    // losing money right now".
    lines: () => [
      'Our partner gives us a limited number of new tracking links each month, and we are close to using them up.',
      'Links we have already made keep working, so shopping at a brand someone has used before is unaffected.',
      'If we run out, a member opening a brand for the FIRST time cannot be sent there with tracking, so that trip earns them no cashback.',
    ],
    rows: (vars) => [
      ...optionalRow('Used so far', vars.count, 1),
      ...optionalRow('Limit', vars.reference, 1),
      ...optionalRow('Observed at', bangkokDateTime(vars.occurredAt), 2),
    ],
    // No CTA: there is no admin screen that raises this. Same shape as the two
    // scheduler alerts, which also hand off rather than pretend the reader can
    // fix it from the panel.
    closingLines: () => [
      'Nothing in the admin panel changes this. Send this email to a developer — the limit is a setting, and raising it or adding a second partner is their call.',
    ],
  },
  'ops.daily.report': dailyOpsReport,
  /**
   * #3130 slice D. Raised once per programme per change (the occurrence is the
   * programme's record sequence) when the partner's terms text changes, or
   * when an admin records rules that differ from the programme's last record.
   * OPT-IN via `PROGRAMME_RULES_ALERT_ENABLED=1`. Programme data only.
   */
  'ops.affiliate.programme_rules_changed': {
    key: 'ops.affiliate.programme_rules_changed',
    label: 'Partner programme rules changed (ops)',
    tag: 'Catalog',
    subject: (vars) => {
      const shop = vars.shop?.trim() || vars.offerId?.trim() || 'a programme';
      return vars.reason?.trim() === 'rules_record_changed'
        ? `Promotion rules updated for ${shop}`
        : `Partner terms changed for ${shop}`;
    },
    lines: (vars) =>
      vars.reason?.trim() === 'rules_record_changed'
        ? [
            "An admin recorded new promotion rules for this programme. They differ from the programme's last record.",
          ]
        : [
            "The partner's terms text for this programme changed since we last saw it. The promotion methods it allows may have changed.",
          ],
    rows: (vars) => [
      ...optionalRow('Programme', vars.shop, 1),
      ...optionalRow('Partner', vars.partner, 1),
      ...optionalRow('Partner offer id', vars.offerId, 1),
      ...optionalRow('Cashback', vars.cashbackRule, 2),
      ...optionalRow('Changed at', bangkokDateTime(vars.occurredAt), 2),
      ...optionalRow('Record', vars.reference, 2),
    ],
    items: (vars) =>
      (vars.items ?? '')
        .split('|')
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    itemsLabel: 'Methods:',
    closingLines: (vars) =>
      vars.reason?.trim() === 'rules_record_changed'
        ? [
            'Nothing was switched off by this. A programme whose rules prohibit cashback cannot be put live again until its rules allow it.',
          ]
        : [
            "Check the partner's programme page and record the rules again in admin.",
            'Nothing was switched off by this. If the new terms prohibit cashback, the programme cannot be put live again until its rules are recorded.',
          ],
    cta: () => ({
      label: 'Open programme rules',
      href: adminUrl('/brands/programme-rules'),
    }),
  },
  // #3112 S1: the short-list guard refused to hide anything this run.
  'ops.affiliate.catalogue_short_list': {
    key: 'ops.affiliate.catalogue_short_list',
    label: 'Partner list looked short, nothing was hidden (ops)',
    tag: 'Catalog',
    subject: (vars) => {
      const partner = vars.partner?.trim() || 'A partner';
      return `${partner} sent a short brand list, so no brand was hidden`;
    },
    lines: (vars) => {
      switch (vars.reason?.trim()) {
        case 'feed_incomplete':
          return [
            'The brand list stopped before its last page, so it is incomplete. A brand missing from it may still be live with the partner.',
          ];
        case 'baseline_unavailable':
          return [
            'The size of the last good list could not be read, so this list could not be checked. Nothing was hidden.',
          ];
        default:
          return [
            "This list is under 80% of the partner's last good list, which looks like an outage rather than brands leaving. Hiding every brand missing from it would hide brands that are still live.",
          ];
      }
    },
    rows: (vars) => [
      ...optionalRow('Partner', vars.partner, 1),
      ...optionalRow('Brands in this list', vars.count, 1),
      ...optionalRow('Brands in the last good list', vars.lastGoodCount, 1),
      ...optionalRow('Smallest list that may hide brands', vars.threshold, 1),
      ...optionalRow('Run ref', vars.reference, 2),
    ],
    closingLines: (vars) => [
      'Rates and new brands from this list were still saved. Brands that were live stay live.',
      // #3112 "accept this list": a real drop keeps every list short, so the
      // guard refuses until a super admin accepts the list in admin.
      vars.reason?.trim() === 'short_list'
        ? "Check the partner's dashboard. If the brands really did leave, every list stays this short and nothing is hidden until a super admin accepts this list on Tracking health (Partner lists, Accept this list). The next sync then hides the brands that left."
        : "Check the partner's dashboard. The next complete list hides any brand that really left.",
    ],
    cta: () => ({
      label: 'Open tracking health',
      href: adminUrl('/brands/tracking-liveness'),
    }),
  },
  // #3112 S2: "alert email when a brand hides or returns" (owner decision A5).
  'ops.affiliate.catalogue_brands_hidden': {
    key: 'ops.affiliate.catalogue_brands_hidden',
    label: 'Brands hidden because the partner stopped listing them (ops)',
    tag: 'Catalog',
    // #4108: the mint circuit hides a brand whose shopping links kept failing.
    // It is still listed, so the "no longer listed" copy is wrong for it. The
    // failures may be the partner's or our own allowlist refusing its host (N2),
    // so the copy names the links, not the partner.
    subject: (vars) => {
      const count = vars.count?.trim();
      const partner = vars.partner?.trim() || 'the partner';
      const why =
        vars.reason === 'mint_failures'
          ? `shopping links kept failing for ${partner}`
          : `no longer listed by ${partner}`;
      return count
        ? `${count} brand(s) hidden: ${why}`
        : `Brands hidden: ${why}`;
    },
    lines: (vars) => [
      vars.reason === 'mint_failures'
        ? 'Shopping links for these brands failed 10 times in a row, so they are hidden from members. Nothing was switched off or deleted.'
        : "These brands are no longer in the partner's brand list, so they are hidden from members. Nothing was switched off or deleted.",
    ],
    items: (vars) => bulletItems(vars.items),
    itemsLabel: 'Brands:',
    footerRows: (vars) => [...optionalRow('Batch ref', vars.reference)],
    closingLines: (vars) => [
      vars.reason === 'mint_failures'
        ? 'A brand comes back by itself after a 6-hour wait, at the next catalogue run, once it is still listed and its link opens the shop. A brand whose rules or partner terms prohibit cashback, or with no member rate, stays hidden until an admin acts.'
        : 'A brand comes back by itself when the partner lists it again and its link opens the shop. A brand whose rules or partner terms prohibit cashback, or with no member rate, stays hidden until an admin acts.',
    ],
    cta: () => ({
      label: 'Open tracking health',
      href: adminUrl('/brands/tracking-liveness'),
    }),
  },
  'ops.affiliate.catalogue_brands_returned': {
    key: 'ops.affiliate.catalogue_brands_returned',
    label: 'Hidden brands brought back (ops)',
    tag: 'Catalog',
    // #4108 N2: a return passes the auto-return checks whatever hid the brand, so
    // the copy does not say why it was hidden.
    subject: (vars) => {
      const count = vars.count?.trim();
      return count
        ? `${count} brand(s) are back: they passed the auto-return checks again`
        : 'Brands are back: they passed the auto-return checks again';
    },
    lines: () => [
      'These brands passed the auto-return checks again, so members can see them again.',
    ],
    items: (vars) => bulletItems(vars.items),
    itemsLabel: 'Brands:',
    footerRows: (vars) => [...optionalRow('Batch ref', vars.reference)],
    cta: () => ({
      label: 'Open tracking health',
      href: adminUrl('/brands/tracking-liveness'),
    }),
  },
  // #5438 (founder decision C): a partner sync kept a capped program's
  // currency, or would keep it (dry run). One email per sync run.
  'ops.affiliate.partner_currency_held': {
    key: 'ops.affiliate.partner_currency_held',
    label: 'Partner currency change held on a capped program (ops)',
    tag: 'Catalog',
    subject: (vars) => {
      const count = vars.count?.trim();
      const partner = vars.partner?.trim() || 'A partner';
      const programs = count ? `${count} capped program(s)` : 'Capped programs';
      return vars.reason?.trim() === 'dry_run'
        ? `Dry run: ${programs} would keep their currency: ${partner} sent another one`
        : `${programs} kept their currency: ${partner} sent another one`;
    },
    lines: (vars) =>
      vars.reason?.trim() === 'dry_run'
        ? [
            'The partner now sends these programs in another currency, and each has a Max cap or an upsize Max cap. With the guard on, the sync would keep each program in its currency.',
            'This is a dry run: the new currency was saved, so a cap may now show in the other currency.',
          ]
        : [
            'The partner now sends these programs in another currency, and each has a Max cap or an upsize Max cap. The caps were typed in the program currency, so the sync kept it. Rates and other partner fields were saved.',
          ],
    items: (vars) => bulletItems(vars.items),
    itemsLabel: 'Programs:',
    footerRows: (vars) => [...optionalRow('Batch ref', vars.reference)],
    closingLines: (vars) =>
      vars.reason?.trim() === 'dry_run'
        ? [
            'Until the caps are re-entered, a purchase that comes in the new currency is capped at the same number: in THB for a THB purchase, in USD for any other.',
            'The new currency was saved, so check each program: clear both caps and save, then type them again in the currency its program page now shows.',
          ]
        : [
            'A new purchase that comes in the new currency is held, so the caps never count it in the wrong currency; the member sees it On hold. Purchases already held stay held after the caps are re-entered: there is no Release for them yet, and only switching the guard off pays them.',
            // #5438 slice 3: the one-step accept on the redesigned program page,
            // and the classic steps where that page is off (review round 1, M3).
            'To accept the new currency on the redesigned program page (the "brands" piece of the admin design mix), a Super Admin opens the program and types the caps again in it: the currency and the caps are saved together.',
            'On the classic admin, clear both caps and save, let a partner sync save the new currency, then type the caps again in the currency the program page shows. While both caps are cleared, a new purchase on the program is capped only by the Fee Structure Max cap: for an Involve program, a super admin runs the full Involve sync right after clearing the caps; AccessTrade and Optimise programs wait for the next catalogue run.',
            'This email comes once for each change: a later run that finds the same currency sends nothing more.',
          ],
    cta: () => ({ label: 'Open brands', href: adminUrl('/brands') }),
  },
  // #6431: the Postgres monitor's alerts. The owner labels (backend-platform,
  // infra-oncall, infra-billing, ops-oncall) are the monitor catalog's, and all
  // four reach the same mailbox for now; docs/runbooks/postgres-alerts.md says so.
  'pg.connection_errors': databaseAlert({
    key: 'pg.connection_errors',
    label: 'Database connection errors (ops)',
    headline: 'connection errors',
    meaning:
      'The API could not open or keep connections to the database. Requests that need the database may be failing right now.',
    firstCheck:
      'Check the Neon status page and the project console, then the API and worker container logs on Cloudflare. If it clears by itself, a database restart is the likely cause.',
  }),
  'pg.pool_exhausted': databaseAlert({
    key: 'pg.pool_exhausted',
    label: 'Database connection pool full (ops)',
    headline: 'connection pool full',
    meaning:
      'Every database connection the API may open is busy, or requests are waiting for one. Pages that need the database are slow or timing out.',
    firstCheck:
      'Look for a slow or stuck statement first (the slow statement alert), then for a burst of traffic. Raise the pool size only if neither explains it.',
  }),
  'pg.slow_statement': databaseAlert({
    key: 'pg.slow_statement',
    label: 'Slow database statements (ops)',
    headline: 'slow statements',
    meaning:
      'Database statements are finishing far slower than normal, so the pages behind them are slow too.',
    firstCheck:
      'Find the statement in the Neon console query list for the time shown, and check for a lock or a missing index before anything else.',
  }),
  'pg.serialization_retries': databaseAlert({
    key: 'pg.serialization_retries',
    label: 'Database transactions retrying (ops)',
    headline: 'transactions retrying',
    meaning:
      'Transactions keep conflicting with each other and being run again. After repeated tries a transaction gives up and its request fails.',
    firstCheck:
      'Look for one row that many requests write at once, such as a single member or a shared counter.',
  }),
  'pg.compute_restart': databaseAlert({
    key: 'pg.compute_restart',
    label: 'Database restart detected (ops)',
    headline: 'restart detected',
    meaning:
      'The database server restarted or was stopped by its host. Connections open at that moment were dropped, and a few requests may have failed once.',
    firstCheck:
      'Check the Neon console for a planned restart, a plan change or an autosuspend. One restart that clears by itself needs no action; repeated restarts go to the infrastructure owner. The alert clears itself once the pool has opened two new connections, so on a quiet system it can stay open until the next requests arrive.',
  }),
  // Storage only, on purpose: nothing feeds the monitor's cost inputs (a Neon API
  // key for the gogocash project is not allowed, `knowledge/platform/neon.md`),
  // so this alert cannot fire for cost. Whoever adds a cost feed changes this
  // headline, meaning and first check with it.
  'pg.storage_or_cost_budget': databaseAlert({
    key: 'pg.storage_or_cost_budget',
    label: 'Database storage nearly full (ops)',
    headline: 'storage budget',
    meaning:
      'The database is using most of the storage limit set for it. Past the limit, new writes may be refused.',
    firstCheck:
      'Find what is growing (the largest tables), then archive old rows or raise the storage limit. This alert covers storage only: the monthly bill is covered by the spending email Neon sends.',
  }),
  'pg.scheduler_lock_owner': databaseAlert({
    key: 'pg.scheduler_lock_owner',
    label: 'Scheduled work lock is wrong (ops)',
    headline: 'scheduler lock',
    meaning:
      'The record that says which machine runs the scheduled work has run out, or names a different machine than the one that should hold it. Scheduled work may be running twice or not at all.',
    firstCheck:
      'Check the scheduled work alerts (stopped, or two machines) and the API and worker container logs on Cloudflare.',
  }),
};

export const OPS_ALERT_EVENT_CATALOG: Readonly<
  Record<OpsAlertEventKey, OpsAlertEventDefinition>
> = definitions;

export function renderOpsAlertEvent(
  key: OpsAlertEventKey,
  vars: OpsAlertVars,
  table?: readonly (readonly string[])[],
): RenderedOpsAlert {
  const definition = OPS_ALERT_EVENT_CATALOG[key];
  const lines = definition.lines(vars).filter((line) => line.trim().length > 0);
  const rows = definition.rows?.(vars).filter((row) => row.value.trim() !== '');
  const items = definition.items?.(vars);
  const cta = definition.cta?.(vars);
  const closingLines = definition
    .closingLines?.(vars)
    .filter((line) => line.trim().length > 0);
  const tableHeader = definition.tableHeader;
  const tableRows = tableHeader && table?.length ? table : undefined;
  const footerRows = definition
    .footerRows?.(vars)
    .filter((row) => row.value.trim() !== '');

  // The plain-text part mirrors the HTML so a text-only client loses nothing:
  // headline, the same rows, the same bullets, then the button as a bare URL.
  const textBlocks: string[] = [...lines];
  const pushRowBlock = (block?: readonly OpsAlertRow[]) => {
    if (!block?.length) return;
    textBlocks.push('');
    block.forEach((row, i) => {
      // Same break as the HTML spacer, so a text-only client reads the same
      // two blocks rather than one undifferentiated list.
      if (i > 0 && row.group !== block[i - 1].group) textBlocks.push('');
      textBlocks.push(`${row.label} : ${row.value}`);
    });
  };
  pushRowBlock(rows);
  if (items?.length) {
    // Its own block, like the identifier rows above: the brand list is what the
    // reader scans, and running it straight on from the last detail row turned
    // the two into one paragraph.
    textBlocks.push(
      '',
      ...(definition.itemsLabel === ''
        ? []
        : [definition.itemsLabel ?? 'Offers:']),
      ...items.map((name) => `• ${name}`),
    );
  }
  if (tableRows) {
    // The operator's own one-line record shape, numbered to match the leading
    // column of the HTML table so the two parts read against each other.
    textBlocks.push(
      '',
      ...tableRows.map((row, i) => `${i + 1}. ${row.join(' — ')}`),
    );
  }
  pushRowBlock(footerRows);
  if (closingLines?.length) {
    textBlocks.push('', ...closingLines);
  }
  if (cta) {
    textBlocks.push('', `${cta.label}: ${cta.href}`);
  }

  return {
    subject: definition.subject(vars),
    lines,
    ...(rows?.length ? { rows } : {}),
    ...(items?.length ? { items } : {}),
    ...(tableRows ? { tableHeader, table: tableRows } : {}),
    ...(footerRows?.length ? { footerRows } : {}),
    ...(closingLines?.length ? { closingLines } : {}),
    ...(cta ? { cta } : {}),
    text: [...textBlocks, ...SIGN_OFF].join('\n'),
  };
}
