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
  'ops.offers.pending_review_batch',
  'ops.affiliate.stuck_mint_reservations',
  'ops.conversion.attributed_quarantine',
  'ops.scheduler.heartbeat_stale',
  'ops.scheduler.heartbeat_conflict',
  'ops.affiliate.tracking_hop_hidden_batch',
  'ops.affiliate.involve_mint_quota_warn',
] as const;

export type OpsAlertEventKey = (typeof OPS_ALERT_EVENT_KEYS)[number];

/**
 * Every field is a pre-formatted string: the caller that owns the money
 * formatting owns the string, so rendering never guesses a currency or rounding.
 */
export interface OpsAlertVars {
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
  readonly items?: string;
  readonly occurredAt?: string;
}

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

function optionalLine(label: string, value?: string): readonly string[] {
  const trimmed = value?.trim();
  return trimmed ? [`${label}: ${trimmed}`] : [];
}

/**
 * Operator sign-off. Distinct from the member one on purpose: there is nothing
 * for the recipient to opt out of, and the useful information is where to act.
 */
const SIGN_OFF = [
  '',
  'This is an automated internal GoGoCash operations alert. Do not reply.',
];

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
    label: 'Involve shops hidden after a paused tracking hop (ops)',
    tag: 'Affiliate',
    subject: (vars) => {
      const count = vars.count?.trim();
      return count
        ? `${count} Involve shop(s) hidden after a paused tracking hop`
        : 'Involve shops hidden after a paused tracking hop';
    },
    lines: (vars) => [
      `A catalog hop probe hid ${vars.count?.trim() || 'one or more'} Involve shop(s) because the tracking hop is a pause interstitial.`,
      ...optionalLine('Shops', vars.items),
      ...optionalLine('Batch ref', vars.reference),
      'Review them in Admin → Brands Management → Tracking liveness. Do not unhide unless the hop is a live merchant and the campaign is still in the Involve feed.',
    ],
  },
  'ops.conversion.attributed_quarantine': {
    key: 'ops.conversion.attributed_quarantine',
    label: 'Attributed conversion quarantined (ops)',
    tag: 'Conversions',
    // #1874: a quarantined ATTRIBUTED conversion is a real member's money
    // stuck in a state the wallet shows as Pending forever. The unattributed
    // buckets (hand-pasted links, guest clicks) are expected volume and never
    // reach this alert — burying this signal under them is how the last
    // backlog sat unnoticed for months.
    subject: (vars) => {
      const offer = vars.items?.trim();
      return offer
        ? `Attributed conversion quarantined — ${offer}`
        : 'Attributed conversion quarantined';
    },
    lines: (vars) => [
      'A conversion attributed to a real member was quarantined at ingest ' +
        '(no matching click-mint record).',
      ...optionalLine('Offer', vars.items),
      ...optionalLine('Conversion id', vars.reference),
      ...optionalLine('Member ref', vars.userRef),
      ...optionalLine('Source', vars.method),
      ...optionalLine('Quarantined at', vars.occurredAt),
      'While quarantined it can never pay out. Review it with the release ' +
        'flow in Conversion Management (#1874).',
    ],
  },
  'ops.scheduler.heartbeat_stale': {
    key: 'ops.scheduler.heartbeat_stale',
    label: 'Scheduled-job owner heartbeat stale (ops)',
    tag: 'Scheduler',
    subject: () => 'Scheduled-job owner is down — money crons are not running',
    lines: (vars) => [
      'The legacy-cron owner has stopped writing its liveness heartbeat (the last writer is named below — normally gogocash-worker).',
      'Monthly rank payout, daily point awards, conversion sync, and media recovery are NOT running while it is down.',
      ...optionalLine('Last beat at', vars.occurredAt),
      ...optionalLine('Last writer', vars.items),
      ...optionalLine('Owner token', vars.reference),
      'Check the gogocash-worker service in Railway (deployment status, crash loop past its restart budget, App Sleeping).',
      'Verify recovery with: railway logs --service gogocash-worker | grep scheduler-ownership',
    ],
  },
  'ops.scheduler.heartbeat_conflict': {
    key: 'ops.scheduler.heartbeat_conflict',
    label: 'Multiple scheduled-job owners detected (ops)',
    tag: 'Scheduler',
    subject: (vars) => {
      const count = vars.count?.trim();
      return `${count || 'Multiple'} scheduled-job owners detected — legacy crons multi-firing`;
    },
    lines: (vars) => [
      `${vars.count?.trim() || 'Multiple'} services wrote a FRESH legacy-cron heartbeat: CRON_ENABLED is on for more than one service.`,
      'Every legacy cron is multi-firing (duplicate provider calls and scans). Money writes are DB-fenced, but this violates the audited single-owner invariant.',
      ...optionalLine('Services', vars.items),
      ...optionalLine('Owner tokens', vars.reference),
      ...optionalLine('Detected at', vars.occurredAt),
      'Set CRON_ENABLED=false on every service except gogocash-worker — see docs/railway-env-matrix.md, Legacy cron gate.',
    ],
  },
  'ops.affiliate.involve_mint_quota_warn': {
    key: 'ops.affiliate.involve_mint_quota_warn',
    label: 'Involve mint quota warning (ops)',
    tag: 'Affiliate',
    subject: (vars) => {
      const used = vars.count?.trim();
      const cap = vars.reference?.trim();
      return used && cap
        ? `Involve mint quota ${used}/${cap} in the rolling window`
        : 'Involve mint quota warning';
    },
    lines: (vars) => [
      'Rolling 30-day Involve /deeplink/generate use has crossed the warning line (#2258).',
      'Cache hits are free. New unique member×brand×destination mints spend the cap.',
      ...optionalLine('Used', vars.count),
      ...optionalLine('Cap', vars.reference),
      ...optionalLine('Observed at', vars.occurredAt),
      'Inspect with GET /admin/affiliate/involve-quota. Floors are env (INVOLVE_MINT_QUOTA_*). Plan B is a second network (#2257).',
    ],
  },
};

export const OPS_ALERT_EVENT_CATALOG: Readonly<
  Record<OpsAlertEventKey, OpsAlertEventDefinition>
> = definitions;

export function renderOpsAlertEvent(
  key: OpsAlertEventKey,
  vars: OpsAlertVars,
): RenderedOpsAlert {
  const definition = OPS_ALERT_EVENT_CATALOG[key];
  const lines = definition.lines(vars).filter((line) => line.trim().length > 0);
  const rows = definition.rows?.(vars).filter((row) => row.value.trim() !== '');
  const items = definition.items?.(vars);
  const cta = definition.cta?.(vars);

  // The plain-text part mirrors the HTML so a text-only client loses nothing:
  // headline, the same rows, the same bullets, then the button as a bare URL.
  const textBlocks: string[] = [...lines];
  if (rows?.length) {
    textBlocks.push('');
    rows.forEach((row, i) => {
      // Same break as the HTML spacer, so a text-only client reads the same
      // two blocks rather than one undifferentiated list.
      if (i > 0 && row.group !== rows[i - 1].group) textBlocks.push('');
      textBlocks.push(`${row.label} : ${row.value}`);
    });
  }
  if (items?.length) {
    // Its own block, like the identifier rows above: the brand list is what the
    // reader scans, and running it straight on from the last detail row turned
    // the two into one paragraph.
    textBlocks.push(
      '',
      definition.itemsLabel ?? 'Offers:',
      ...items.map((name) => `• ${name}`),
    );
  }
  if (cta) {
    textBlocks.push('', `${cta.label}: ${cta.href}`);
  }

  return {
    subject: definition.subject(vars),
    lines,
    ...(rows?.length ? { rows } : {}),
    ...(items?.length ? { items } : {}),
    ...(cta ? { cta } : {}),
    text: [...textBlocks, ...SIGN_OFF].join('\n'),
  };
}
