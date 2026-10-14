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
  'ops.offers.pending_review_batch',
  'ops.affiliate.stuck_mint_reservations',
  'ops.conversion.attributed_quarantine',
  'ops.conversion.merchant_order_identity_conflict',
  'ops.conversion.untagged_orders',
  'ops.tracking.taps_vs_conversions',
  'ops.fx.rate_fetch_failed',
  'ops.conversion.partner_reread_unhealthy',
  'ops.conversion.involve_notice_silence',
  'ops.conversion.save_failed',
  'ops.conversion.overdue_confirmation',
  'ops.scheduler.heartbeat_stale',
  'ops.scheduler.heartbeat_conflict',
  'ops.scheduler.heartbeat_owner_missing',
  'ops.affiliate.tracking_hop_hidden_batch',
  'ops.affiliate.involve_mint_quota_warn',
  'ops.scheduler.heartbeat_healthy',
  'ops.account.erasure_incomplete',
  'ops.gogopass.paid_not_member',
  'ops.gogopass.member_not_paid',
  'ops.gogopass.refund_abuse_review',
  'ops.rewards.daily_checkin_coupon_budget',
  'ops.daily.report',
  'ops.solana.flow_stale',
  'ops.solana.rail_halted',
  'ops.solana.allowlist_changed',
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
  readonly count?: string;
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
  /** Which service reported, e.g. the scheduler owner's name. Never a member. */
  readonly machine?: string;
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
  /** Pre-formatted Bangkok due date for the 3-working-day bank SLA. */
  readonly dueAt?: string;
  /** GoGoPass reconciliation: mismatches the nightly check already fixed. */
  readonly healed?: string;
  /** GoGoPass reconciliation: mismatches still waiting for a person or the store. */
  readonly unresolved?: string;
  /** The configured limit a count went past, e.g. the D8 coupons-per-day alert. */
  readonly threshold?: string;
  /**
   * #3130 — the Bangkok ISO week a weekly count covers, pre-formatted, e.g.
   * `28-09-2026 to 04-10-2026`.
   */
  readonly week?: string;
  /**
   * #2878 daily report. Each is a count, or one of `DAILY_REPORT_COULD_NOT_READ`
   * / `DAILY_REPORT_NOT_AVAILABLE` when the section has no number to give.
   */
  /** Missing-order claims still at New (not sent to the partner). */
  readonly unsentClaims?: string;
  /** Bangkok time the oldest of those claims was filed. */
  readonly unsentClaimsOldest?: string;
  /** Shop-and-country pairs with more than one live partner link. */
  readonly refreshPairs?: string;
  /** Distinct links in those pairs, and how the 05:00 refresh left each. */
  readonly refreshLinks?: string;
  readonly refreshOk?: string;
  readonly refreshFailed?: string;
  readonly refreshNotRun?: string;
  /** Failed "Shop now" taps yesterday, Bangkok calendar day (#2873). */
  readonly failedTaps?: string;
  /**
   * #3109 — taps dropped yesterday when the in-flight write queue was full
   * (counts only; never a member).
   */
  readonly droppedTaps?: string;
  /**
   * #3096 slice C — successful recorded taps in the completed Bangkok week
   * (or `Not available yet` while tap recording has no data).
   */
  readonly recordedTaps?: string;
  /** #3096 — conversions we ingested in that same week. */
  readonly trackedConversions?: string;
  /**
   * #3133 C1 — Involve order notices yesterday (Bangkok day), by outcome.
   * Counts only; never a conversion id or member.
   */
  readonly involveNotices?: string;
  readonly involveNoticesSaved?: string;
  readonly involveNoticesHeld?: string;
  readonly involveNoticesDropped?: string;
  readonly involveNoticesSaveFailed?: string;
  /**
   * A closed-vocabulary cause code, e.g. the Solana halt-latch `reason`
   * (contract v0 §7.8). A code, never evidence or a free-text error.
   */
  readonly reason?: string;
  /** Solana allowlist change (#3123): `added` or `removed`. A code only. */
  readonly allowlistChange?: string;
  /** Solana cluster key (contract v0 §2.1): `devnet` or `mainnet`. */
  readonly cluster?: string;
  /** MASKED admin reference, e.g. the last 6 hex of the admin id. */
  readonly actorRef?: string;
}

/** #2878: printed in place of a count whose section could not be read. */
export const DAILY_REPORT_COULD_NOT_READ = 'Could not be read';
/** #2878: printed while tap recording (#2873) has no data for the day. */
export const DAILY_REPORT_NOT_AVAILABLE = 'Not available yet';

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

/** A caller-supplied count as a number; anything unparseable reads as zero. */
function countOf(value?: string): number {
  const parsed = Number(value?.trim() ?? '');
  return Number.isFinite(parsed) ? parsed : 0;
}

/** True when the daily report was handed any section at all. */
function hasDailyReportData(vars: OpsAlertVars): boolean {
  return [
    vars.unsentClaims,
    vars.refreshLinks,
    vars.failedTaps,
    vars.droppedTaps,
    vars.involveNotices,
  ].some((v) => (v?.trim() ?? '') !== '');
}

function dailyReportUnreadable(vars: OpsAlertVars): boolean {
  return [
    vars.unsentClaims,
    vars.refreshLinks,
    vars.failedTaps,
    vars.droppedTaps,
    vars.involveNotices,
  ].some((v) => v?.trim() === DAILY_REPORT_COULD_NOT_READ);
}

/** Links the 05:00 refresh did not leave fresh: failed plus never refreshed. */
function staleLinks(vars: OpsAlertVars): number {
  return countOf(vars.refreshFailed) + countOf(vars.refreshNotRun);
}

/** Contract v0 §2.1 cluster keys, in the reader's words. */
const SOLANA_CLUSTER_WORDS: Readonly<Record<string, string>> = {
  devnet: 'Solana devnet (test USDC)',
  mainnet: 'Solana mainnet (real USDC)',
};

function solanaClusterWords(vars: OpsAlertVars): string | undefined {
  const key = vars.cluster?.trim() ?? '';
  return Object.prototype.hasOwnProperty.call(SOLANA_CLUSTER_WORDS, key)
    ? SOLANA_CLUSTER_WORDS[key]
    : undefined;
}

function allowlistChange(vars: OpsAlertVars): 'added' | 'removed' | undefined {
  const change = vars.allowlistChange?.trim();
  return change === 'added' || change === 'removed' ? change : undefined;
}

/**
 * #3123, contract v0 §7.3: every change to the USDC (Solana) withdrawal
 * allowlist, raised after the change and its audit row committed. Who may
 * withdraw is a money decision, so each change gets a second pair of eyes.
 *
 * Masked member and admin references only: never the wallet address and never
 * the admin's free-text reason, which stays in the admin activity log.
 */
const solanaAllowlistChanged: OpsAlertEventDefinition = {
  key: 'ops.solana.allowlist_changed',
  label: 'USDC withdrawal allowlist changed (ops)',
  tag: 'Withdrawals',
  subject: (vars) => {
    switch (allowlistChange(vars)) {
      case 'added':
        return 'Operation update — a member was added to USDC withdrawals.';
      case 'removed':
        return 'Operation update — a member was removed from USDC withdrawals.';
      default:
        return 'Operation update — the USDC withdrawal allowlist changed.';
    }
  },
  lines: (vars) => {
    switch (allowlistChange(vars)) {
      case 'added':
        return [
          'A super admin let one more member withdraw cashback as USDC. Nothing is sent until that member asks for a withdrawal and signs it with their wallet.',
        ];
      case 'removed':
        return [
          'A super admin took one member off USDC withdrawals, together with the wallet that member had linked. Their next USDC withdrawal is refused.',
        ];
      default:
        return ['A super admin changed who can withdraw cashback as USDC.'];
    }
  },
  rows: (vars) => [
    ...optionalRow(
      'Change',
      allowlistChange(vars) === 'added'
        ? 'Added'
        : allowlistChange(vars) === 'removed'
          ? 'Removed'
          : undefined,
    ),
    ...optionalRow('Network', solanaClusterWords(vars)),
    ...optionalRow('Member ref', vars.userRef),
    ...optionalRow('Changed by (admin ref)', vars.actorRef),
    ...optionalRow('Changed at', bangkokDateTime(vars.occurredAt)),
  ],
  closingLines: () => [
    'If you did not expect this change, check the admin activity log for the reason the admin gave, and remove the member again if it is wrong.',
  ],
};

/**
 * Contract v0 §9.6: the three scheduled parts of USDC (Solana) withdrawals, in
 * the reader's words, keyed by the flow key the watchdog passes as
 * `reference`. `effect` is what members feel while that part is not working.
 */
const SOLANA_FLOW_WORDS: Readonly<
  Record<string, { readonly name: string; readonly effect: string }>
> = {
  solana_sender: {
    name: 'sending payouts',
    effect:
      'Members cannot start a new USDC withdrawal, and requests already made wait in line.',
  },
  solana_reconciler: {
    name: 'confirming payouts',
    effect:
      'Payouts already sent can stay pending for members, and one that did not go through is not tried again until it works.',
  },
  solana_watcher: {
    name: 'watching the payout wallet',
    // D-W6: the sender holds while the watcher is stale.
    effect:
      'Nothing is sent while nobody watches the payout wallet, so USDC payouts pause by themselves.',
  },
};

function solanaFlowWords(vars: OpsAlertVars) {
  const key = vars.reference?.trim() ?? '';
  return Object.prototype.hasOwnProperty.call(SOLANA_FLOW_WORDS, key)
    ? SOLANA_FLOW_WORDS[key]
    : undefined;
}

/**
 * Contract v0 §9.6. Raised by the scheduler watchdog's tick, on the services
 * that do not run the loops, when a Solana loop has not succeeded within its
 * limit (sending 60 s, confirming 60 s, watching the wallet 300 s). One alert
 * per part, at most once a UTC day while the same stall lasts.
 *
 * A part switched off on purpose reads the same way by design (§9.6), so the
 * copy says so rather than sounding an emergency nobody can act on. No wallet
 * address, no signature and no internal key (§9.3).
 */
const solanaFlowStale: OpsAlertEventDefinition = {
  key: 'ops.solana.flow_stale',
  label: 'USDC withdrawal job not working (ops)',
  tag: 'Withdrawals',
  subject: (vars) => {
    const flow = solanaFlowWords(vars);
    return flow
      ? `Operation update — USDC withdrawals: ${flow.name} is not working.`
      : 'Operation update — part of USDC withdrawals is not working.';
  },
  lines: (vars) => [
    solanaFlowWords(vars)?.effect ??
      'Part of the USDC withdrawal system has not done its work on time.',
    // The reader's first question. Both halves are guarantees of the design:
    // a payout stays reserved until the chain proves it landed or never can,
    // and the program records each payout once, so it cannot pay it twice.
    "Member money is safe. — A payout that has not gone out stays reserved in the member's balance, and the same payout can never be paid twice.",
    'If someone switched USDC withdrawals off on purpose, this is expected, and this email comes once a day until they are back on.',
  ],
  rows: (vars) => {
    const flow = solanaFlowWords(vars);
    const name = flow
      ? `${flow.name.charAt(0).toUpperCase()}${flow.name.slice(1)}`
      : undefined;
    return [
      ...optionalRow('Not working', name),
      ...optionalRow(
        'Last worked',
        bangkokDateTime(vars.occurredAt) ||
          (flow ? 'No successful run on record' : undefined),
      ),
      ...optionalRow('Found at', bangkokDateTime(vars.occurredAtFailure)),
    ];
  },
  closingLines: () => [
    'Nothing in the admin panel restarts it. Send this email to a developer.',
  ],
};

/**
 * #2878 — the 06:00 daily ops report, owner-approved contents (26 Sep 2026):
 *  1. missing-order claims not yet sent to a partner (still at New);
 *  2. the 05:00 multi-partner rate refresh (#2834): which links refreshed,
 *     which failed and why;
 *  3. yesterday's failed taps per shop and partner (#2873).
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
    const claims = countOf(vars.unsentClaims);
    if (claims > 0) parts.push(`${claims} claim(s) not sent to a partner`);
    const stale = staleLinks(vars);
    if (stale > 0) parts.push(`${stale} partner link(s) not refreshed`);
    const taps = countOf(vars.failedTaps);
    if (taps > 0) parts.push(`${taps} failed tap(s) yesterday`);
    const saveFailed = countOf(vars.involveNoticesSaveFailed);
    if (saveFailed > 0) {
      parts.push(`${saveFailed} Involve notice(s) failed to save`);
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
    ...optionalRow('Dropped taps yesterday (queue full)', vars.droppedTaps, 3),
    ...optionalRow('Involve notices yesterday', vars.involveNotices, 4),
    ...optionalRow('Saved', vars.involveNoticesSaved, 4),
    ...optionalRow('Held', vars.involveNoticesHeld, 4),
    ...optionalRow('Dropped', vars.involveNoticesDropped, 4),
    ...optionalRow('Failed to save', vars.involveNoticesSaveFailed, 4),
  ],
  // One table for all three sections: the first column says which.
  tableHeader: ['Section', 'Shop', 'Partner', 'Country', 'Result'],
  closingLines: (vars) => {
    const out: string[] = [];
    if (countOf(vars.unsentClaims) > 0) {
      out.push(
        'Claims not sent: open Missing Orders, filter by New, send each claim to the partner\'s claim tool, then press "Submit".',
      );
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
    if (countOf(vars.involveNoticesSaveFailed) > 0) {
      out.push(
        'Involve notices that failed to save were acknowledged to the partner, so they will not arrive again by themselves. Re-read those orders or send this email to a developer.',
      );
    } else if (
      vars.involveNotices?.trim() &&
      vars.involveNotices.trim() !== DAILY_REPORT_COULD_NOT_READ &&
      countOf(vars.involveNotices) === 0
    ) {
      out.push(
        'No Involve order notice arrived yesterday. If that lasts a full day, the 24-hour silence alert will page separately.',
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
    return out;
  },
  footerRows: () => [
    {
      label: 'To stop this email',
      value: 'set OPS_DAILY_REPORT_ENABLED to false on the worker service',
    },
  ],
  cta: (vars) =>
    countOf(vars.unsentClaims) > 0
      ? { label: 'Open Missing Orders', href: adminUrl('/missing-orders') }
      : undefined,
};

const gogopassPaidNotMember: OpsAlertEventDefinition = {
  key: 'ops.gogopass.paid_not_member',
  label: 'GoGoPass paid but not a member (ops)',
  tag: 'GoGoPass',
  // Brief §5.5 `paid_not_member`, the P1 integrity alert: someone is being
  // charged for benefits they do not have. Counts only; no member identity.
  subject: (vars) => {
    const count = vars.count?.trim();
    return count
      ? `GoGoPass — ${count} member(s) paid but did not have their membership`
      : 'GoGoPass — a member paid but did not have their membership';
  },
  lines: () => [
    'A member paid for GoGoPass through the app store or the website, but their membership was not switched on. They are paying for benefits they are not getting.',
    'The system checks this every night and switches the membership on by itself when it can.',
  ],
  rows: (vars) => [
    ...optionalRow('Fixed automatically', vars.healed, 1),
    ...optionalRow('Still not fixed', vars.unresolved, 1),
    ...optionalRow('Checked at', bangkokDateTime(vars.occurredAt), 2),
  ],
  closingLines: (vars) => {
    if (countOf(vars.unresolved) > 0) {
      return [
        'Send this email to a developer today. The members still not fixed have paid, and their membership has to be checked by hand.',
      ];
    }
    if (countOf(vars.healed) > 0) {
      return [
        'Nothing is left to fix. This email is sent so someone can ask why the membership did not switch on at the time of payment.',
      ];
    }
    return [];
  },
};

const gogopassMemberNotPaid: OpsAlertEventDefinition = {
  key: 'ops.gogopass.member_not_paid',
  label: 'GoGoPass membership on after payment stopped (ops)',
  tag: 'GoGoPass',
  subject: (vars) => {
    const ended = countOf(vars.count);
    const unchecked = countOf(vars.unresolved);
    if (ended > 0) {
      return `GoGoPass — ${ended} membership(s) were still on after payment stopped`;
    }
    if (unchecked > 0) {
      return `GoGoPass — ${unchecked} membership(s) could not be checked against the store`;
    }
    return 'GoGoPass — memberships did not match the store';
  },
  lines: () => [
    'The nightly check found GoGoPass memberships still switched on although the member is no longer paying. It switched them off.',
    'Benefits already stop when a membership has gone a day without a check, so these members were not getting fee waivers in the meantime. Nothing is taken back.',
  ],
  rows: (vars) => [
    ...optionalRow('Ended now', vars.count, 1),
    ...optionalRow('Could not check', vars.unresolved, 1),
    ...optionalRow('Checked at', bangkokDateTime(vars.occurredAt), 2),
  ],
  closingLines: (vars) =>
    countOf(vars.unresolved) > 0
      ? [
          'If this email arrives two nights in a row, send it to a developer: the memberships that could not be checked are still waiting on the store.',
        ]
      : [],
};

const gogopassRefundAbuseReview: OpsAlertEventDefinition = {
  key: 'ops.gogopass.refund_abuse_review',
  label: 'GoGoPass member refunded twice or more (ops review)',
  tag: 'GoGoPass',
  // Owner rule: 2+ refunds = no future trial benefits + ops review. Sent once
  // per account, when its net refunds reach 2. The member is named by the
  // internal account id the GoGoPass console filters on (never an app user
  // id, a store receipt or contact data).
  subject: (vars) => {
    const count = vars.count?.trim();
    return `GoGoPass — a member has been refunded ${count || '2 or more'} times; review the account`;
  },
  lines: () => [
    'A GoGoPass member has been refunded by the App Store, Google Play or the website at least twice.',
    'Under the GoGoPass refund rule this member no longer gets free-trial benefits (fee waiver, Quest and rating boosts). Nothing already used is taken back, and a paid membership keeps its benefits.',
  ],
  rows: (vars) => [
    ...optionalRow('Refunds', vars.count, 1),
    ...optionalRow('Recorded at', bangkokDateTime(vars.occurredAt), 1),
    ...optionalRow('Member id', vars.reference, 2),
    ...optionalRow('Member ref', vars.userRef, 2),
  ],
  closingLines: () => [
    'Open the GoGoPass console, filter the ledger by this member id and review the refunds. Decide whether the account needs any further action.',
  ],
  cta: () => ({ label: 'Open GoGoPass console', href: adminUrl('/gogopass') }),
};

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
   * #3093: merchant-order fence rejected a provider identity. At most once per
   * ambiguity key (ledger occurrence id). No order number, product name, or
   * member id — those flooded the previous silent quarantine path.
   */
  'ops.conversion.merchant_order_identity_conflict': {
    key: 'ops.conversion.merchant_order_identity_conflict',
    label: 'Merchant-order identity conflict (ops)',
    tag: 'Conversions',
    subject: () =>
      'A conversion was set aside: another identity already claimed its merchant order',
    lines: () => [
      'The merchant-order fence refused an approval because a different provider identity already owns that order claim.',
      'The conversion row was not updated, so the member may still see Pending while the partner shows Approved.',
      'Check quest_conversion_quarantine for reason merchant_order_identity_conflict, then re-run the #3093 repair dry-run before any apply.',
    ],
    rows: (vars) => [
      ...optionalRow('Strategy', vars.method),
      ...optionalRow('Merchant id', vars.reference),
      ...optionalRow('Source', vars.machine),
      ...optionalRow('Observed at', bangkokDateTime(vars.occurredAt)),
    ],
    cta: () => ({ label: 'Open conversions', href: adminUrl('/conversion') }),
  },
  /**
   * #3130 slice C. Raised by `UntaggedOrdersWeeklyService` when a shop has at
   * least `UNTAGGED_ORDER_WEEKLY_THRESHOLD` (default 5) orders with no member
   * tag in one Bangkok ISO week. At most one email per shop per week, each
   * naming that one shop (occurrence `untagged-orders:<week>:<source>:<offer>`).
   *
   * Counts and shop names only: no order number, no member, no tag value. The
   * member's own recovery path is the missing-order claim, matched by order
   * number (#3108), so nothing here needs to identify an order.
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
   * #3096 slice C. Monday report of last completed Bangkok ISO week: Shop Now
   * taps we recorded vs conversions we ingested, per programme/shop. Stand-in
   * until Involve exposes a click report (founder/partner). Counts and shop
   * names only — no member, URL, or order number.
   */
  'ops.tracking.taps_vs_conversions': {
    key: 'ops.tracking.taps_vs_conversions',
    label: 'Recorded taps vs tracked conversions (weekly, ops)',
    tag: 'Tracking',
    subject: (vars) => {
      const taps = vars.recordedTaps?.trim();
      const conversions = vars.trackedConversions?.trim();
      if (taps && conversions) {
        return `Last week: ${taps} recorded tap(s), ${conversions} tracked conversion(s)`;
      }
      return 'Last week: recorded taps vs tracked conversions';
    },
    lines: () => [
      'These are GoGoCash numbers only: successful Shop Now taps we saved, next to conversions we ingested for the same programmes.',
      'Involve click counts are not included until a publisher click report is available. A shop with conversions and few or no taps usually means clicks we never recorded.',
    ],
    rows: (vars) => [
      ...optionalRow('Week (Bangkok)', vars.week),
      ...optionalRow('Recorded taps', vars.recordedTaps),
      ...optionalRow('Tracked conversions', vars.trackedConversions),
      ...optionalRow(
        'Shops listed',
        vars.count?.trim() ? vars.count.trim() : undefined,
      ),
    ],
    tableHeader: [
      'Partner',
      'Shop',
      'Recorded taps',
      'Tracked conversions',
      'Orders per tap',
    ],
    closingLines: (vars) => [
      ...(vars.overflowCount?.trim()
        ? [
            `Showing the first 60 shops by tap volume. ${vars.overflowCount.trim()} more are not listed.`,
          ]
        : []),
      "Orders per tap is conversions ÷ recorded taps for that shop. It is not Involve's click-to-order rate. If it stays low on a large shop for two weeks, run a real Shop Now → order check on Android and iOS.",
    ],
    cta: () => ({
      label: 'Open conversion management',
      href: adminUrl('/conversion'),
    }),
  },
  /**
   * #3097 — the free FX upstream was unreachable and this process had neither
   * an in-memory rate nor a stored last-good snapshot for the base currency.
   * Non-THB/USD orders still save as Pending in their original currency; USD
   * fills in when a rate returns. Currency code only — no conversion ids.
   */
  'ops.fx.rate_fetch_failed': {
    key: 'ops.fx.rate_fetch_failed',
    label: 'Exchange rate fetch failed (ops)',
    tag: 'FX',
    subject: (vars) => {
      const currency = vars.currency?.trim();
      return currency
        ? `Could not fetch the ${currency} exchange rate`
        : 'Could not fetch an exchange rate';
    },
    lines: () => [
      'The free exchange-rate site did not answer, and this server had no saved rate for that currency after a restart.',
      'Orders in that currency are still saved as Pending in their original amount. The USD value fills in when a rate returns.',
    ],
    rows: (vars) => [
      ...optionalRow('Currency', vars.currency),
      ...optionalRow('When', bangkokDateTime(vars.occurredAt)),
    ],
    closingLines: () => [
      'Check that api.exchangerate-api.com is reachable from the API hosts. A later purchase pull or postback reprices any Pending rows still waiting for USD.',
    ],
  },
  /**
   * #3110 / #3127 F3 — partner re-read health. Raised when the nightly (or
   * CLI) re-read fails twice in a row, or when successful pulls return 0 rows
   * for 24 hours. Counts and partner name only — no member or order ids.
   */
  'ops.conversion.partner_reread_unhealthy': {
    key: 'ops.conversion.partner_reread_unhealthy',
    label: 'Partner order re-read unhealthy (ops)',
    tag: 'Conversions',
    subject: (vars) => {
      const partner = vars.machine?.trim() || 'partner';
      const detail = vars.failures?.trim();
      return detail
        ? `Partner re-read unhealthy — ${partner} (${detail})`
        : `Partner re-read unhealthy — ${partner}`;
    },
    lines: () => [
      'The trusted re-read of partner orders is not healthy: the partner API failed, or it returned no rows for too long.',
      'Notices are still the fast path in; the re-read is the source of truth for Confirmed and Rejected.',
    ],
    rows: (vars) => [
      ...optionalRow('Partner', vars.machine),
      ...optionalRow('Streak / count', vars.count),
      ...optionalRow('Detail', vars.failures),
      ...optionalRow('What to do', vars.machineAction),
    ],
    closingLines: () => [
      'A failed purchase month fails the whole run. Fix the partner call, then let the next nightly sweep (03:30 Bangkok) or a founder-authorized CLI apply recover.',
    ],
    cta: () => ({
      label: 'Open conversions',
      href: adminUrl('/conversion'),
    }),
  },
  /**
   * #3133 C1. Raised by `InvolveNoticeSilenceService` when no Involve order
   * notice has been logged for 24 hours. Gaps of up to ~17 hours are normal;
   * a silent stop would otherwise go unseen. OPT-IN via
   * `INVOLVE_NOTICE_SILENCE_ALERT_ENABLED` until the email plan names who
   * gets it.
   */
  'ops.conversion.involve_notice_silence': {
    key: 'ops.conversion.involve_notice_silence',
    label: 'No Involve order notices for 24 hours (ops)',
    tag: 'Conversions',
    subject: (vars) => {
      const hours = vars.count?.trim();
      return hours
        ? `Involve order notices have stopped — nothing for ${hours} hours`
        : 'Involve order notices have stopped — nothing for 24 hours';
    },
    lines: () => [
      'Involve normally sends order notices through the day. None have arrived for at least 24 hours, so new purchases may not be reaching GoGoCash.',
      'Gaps of up to about 17 hours can be normal. A full day with none is not.',
    ],
    rows: (vars) => [
      ...optionalRow('Hours without a notice', vars.count, 1),
      ...optionalRow(
        'Alert after',
        vars.threshold?.trim() ? `${vars.threshold.trim()} hours` : '24 hours',
        1,
      ),
      ...optionalRow('Last notice at', bangkokDateTime(vars.occurredAt), 2),
      ...optionalRow('Checked at', bangkokDateTime(vars.occurredAtFailure), 2),
      ...optionalRow('Partner', vars.machine, 2),
    ],
    closingLines: () => [
      'Check the Involve postback URL is still live and that the API accepted recent notices. Send this email to a developer if the partner side looks fine.',
    ],
  },
  /**
   * #3133 F3. Raised when a partner notice could not be saved (pricing refuse,
   * write failure). One email per conversion + reason + Bangkok day, so a
   * retry does not re-page and a new day of the same stall does. OPT-IN via
   * `CONVERSION_SAVE_FAILURE_ALERT_ENABLED`.
   *
   * `reason=ingest_exception` means upsert threw and the postback returned
   * 5xx, so the partner can retry. Any other reason, including
   * `pricing_refused`, was ACKed with 200.
   */
  'ops.conversion.save_failed': {
    key: 'ops.conversion.save_failed',
    label: 'Order notice could not be saved (ops)',
    tag: 'Conversions',
    subject: (vars) => {
      const reason = vars.reason?.trim();
      return reason
        ? `Order notice could not be saved (${reason})`
        : 'Order notice could not be saved';
    },
    lines: (vars) => [
      vars.reason?.trim() === 'ingest_exception'
        ? 'A partner sent an order notice and GoGoCash could not save it. The partner got an error, so it can send that order again.'
        : 'A partner sent an order notice and GoGoCash could not save it. The partner was told the notice was received, so it will not send that order again by itself.',
    ],
    rows: (vars) => [
      ...optionalRow('Reason', vars.reason, 1),
      ...optionalRow('Partner', vars.machine, 1),
      ...optionalRow('Offer id', vars.brands, 1),
      ...optionalRow('Conversion id', vars.reference, 2),
      ...optionalRow('When', bangkokDateTime(vars.occurredAt), 2),
    ],
    closingLines: () => [
      'If the reason is a temporary rate problem, re-read that order from the partner. If it keeps failing, send this email to a developer.',
    ],
    cta: () => ({ label: 'Open conversions', href: adminUrl('/conversion') }),
  },
  /**
   * #3133 F3. Daily digest of Pending orders past their shop's confirmation
   * window. OPT-IN via `OVERDUE_CONFIRMATION_ALERT_ENABLED`.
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
      'These orders are still Pending after the confirmation window the shop promised. Re-read them on the partner, or the member will keep waiting.',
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
      'Confirm window',
    ],
    closingLines: () => [
      'Open Conversion Management, re-check each order on the partner, and leave Pending only when the partner still has it open.',
    ],
    cta: () => ({ label: 'Open conversions', href: adminUrl('/conversion') }),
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
  /**
   * Migration program P1 step 2. SCHEDULER_EXPECTED_OWNER_NAME names the one
   * machine that should run the scheduled work, and it is not checking in:
   * it never has, or another machine checks in in its place. The third twin of
   * heartbeat_stale (nobody) and heartbeat_conflict (two at once). It says
   * whether another machine is doing the work, so the reader does not start a
   * second owner beside it.
   */
  'ops.scheduler.heartbeat_owner_missing': {
    key: 'ops.scheduler.heartbeat_owner_missing',
    label: 'Scheduled work is not on the expected machine (ops)',
    tag: 'Scheduler',
    subject: () =>
      'Operation update — the machine meant to run the scheduled work is not checking in.',
    lines: (vars) => [
      'It is the one machine named to run everything on a timer, and it has not checked in recently, or ever.',
      vars.items?.trim()
        ? 'Another machine is checking in instead, so the scheduled work may be running where nobody expects it.'
        : 'No other machine is checking in, so nothing on a timer is running.',
    ],
    rows: (vars) => [
      ...optionalRow('Expected machine', vars.machine),
      ...optionalRow(
        'Last check-in',
        vars.occurredAt?.trim() ? bangkokDateTime(vars.occurredAt) : 'Never',
      ),
      ...optionalRow('Checking in instead', vars.items),
    ],
    // Boot tokens are deliberately absent, as in heartbeat_conflict.
    closingLines: () => [
      'This is a settings problem, not a code problem. Send this email to a developer — the scheduled work must run on the machine named here, and on no other.',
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
      ...optionalRow('Night of', vars.occurredAt),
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
  'ops.gogopass.paid_not_member': gogopassPaidNotMember,
  'ops.gogopass.member_not_paid': gogopassMemberNotPaid,
  'ops.gogopass.refund_abuse_review': gogopassRefundAbuseReview,
  /**
   * D8, owner decision 2026-09-27. Raised at most once per Bangkok day by
   * `DailyCheckinCouponBudgetAlert` when more Daily Rewards coupons were issued
   * that day than `DAILY_CHECKIN_COUPON_DAILY_ALERT` (default 50).
   *
   * Counts only. A coupon code is a bearer secret and a member is not needed to
   * act, so neither is ever passed in. The switch is named because it is the
   * brake and the runbook uses that name; the prose around it stays plain.
   */
  'ops.rewards.daily_checkin_coupon_budget': {
    key: 'ops.rewards.daily_checkin_coupon_budget',
    label: 'Daily Rewards coupons over the daily limit (ops)',
    tag: 'Rewards',
    subject: (vars) => {
      const count = vars.count?.trim();
      const threshold = vars.threshold?.trim();
      return count && threshold
        ? `Daily Rewards — ${count} free-withdrawal coupons issued today, over the daily limit of ${threshold}`
        : 'Daily Rewards — free-withdrawal coupons issued today are over the daily limit';
    },
    lines: () => [
      'More Daily Rewards free-withdrawal coupons were issued today (Bangkok time) than the daily limit the owner set.',
      'Each coupon waives one bank-transfer withdrawal fee, which GoGoCash pays when it is used.',
    ],
    rows: (vars) => [
      ...optionalRow('Issued today (Bangkok)', vars.count),
      ...optionalRow('Daily limit', vars.threshold),
      ...optionalRow('Went over at', bangkokDateTime(vars.occurredAt)),
    ],
    closingLines: () => [
      'To stop new coupons, turn off the Daily Rewards coupon switch on the API service (DAILY_CHECKIN_COUPON_ENABLED). Points keep working, and coupons already issued stay valid. If you cannot change service settings, send this email to a developer.',
      'To cancel coupons already issued, a super admin opens Withdraw-fee coupons, chooses "System-issued (Daily Rewards)", and disables them.',
    ],
    cta: () => ({
      label: 'Open coupons',
      href: adminUrl('/coupon/withdraw-fee'),
    }),
  },
  'ops.daily.report': dailyOpsReport,
  'ops.solana.flow_stale': solanaFlowStale,
  /**
   * Solana payout rail halt latch (contract v0 §7.8, #2985). Raised once per
   * newly recorded cause by `SolanaHaltLatchService`, whether or not the latch
   * was already set. CRITICAL is wording in the subject: the catalog has no
   * severity field.
   *
   * The cause code, the setter and the time only. The latch evidence (ids,
   * slots, onchain values) stays in `solana_rail_state`, and nothing here can
   * carry a key or the RPC URL, which may embed the provider's API key.
   */
  'ops.solana.rail_halted': {
    key: 'ops.solana.rail_halted',
    label: 'Solana payout rail halted (ops)',
    tag: 'Solana',
    subject: (vars) => {
      const reason = vars.reason?.trim();
      return reason
        ? `CRITICAL — Solana payouts are halted (${reason})`
        : 'CRITICAL — Solana payouts are halted';
    },
    lines: () => [
      'The Solana USDC payout rail found something it cannot explain and stopped itself. No Solana payout is sent until an admin resumes it.',
      'Bank transfers and other withdrawals are not affected, and the rail keeps recording what happens onchain.',
    ],
    rows: (vars) => [
      ...optionalRow('Cause', vars.reason),
      ...optionalRow('Raised by', vars.machine),
      ...optionalRow('Halted at', bangkokDateTime(vars.occurredAt)),
    ],
    // No CTA: the audited resume screen does not exist yet (#2991).
    closingLines: () => [
      'Follow the guardian runbook: if anything onchain looks wrong, pause the vault with the guardian key first. Then send this email to a developer. Resume only once the cause is understood; a condition that still holds halts the rail again.',
    ],
  },
  'ops.solana.allowlist_changed': solanaAllowlistChanged,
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
