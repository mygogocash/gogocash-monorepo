/**
 * Per-account spend table for the CI reviewer's job summary (CI reviewer pilot, step B).
 *
 * `renderSpendTable(table, ledgerRows, now, statusByLabel, options)` returns one
 * Markdown table with a row per account and credit, in table order. It is pure: the
 * clock is `now`, and it reads no file, key or environment variable.
 *
 * Inputs
 *   table          the parsed accounts.json: `ledger_since`, `daily_cap_usd_all` and
 *                  `accounts[]` with `label`, `daily_cap_usd`, `total_cap_usd` and
 *                  `credits[]` of `{ name, allowed_usd }`. Anything else is ignored; in
 *                  particular `secret_name` is never printed.
 *   ledgerRows     one object per ledger comment: `{ account, credit, costUsd, at }`,
 *                  where `at` is an ISO 8601 time string WITH a zone (`Z` or an offset)
 *                  or a Date. A number is not accepted: seconds and milliseconds look
 *                  alike, and a wrong guess would place the row in 1970 and drop it as
 *                  older than `ledger_since`. A time without a zone, or on a day that
 *                  does not exist (31 November), is not accepted either.
 *   now            a Date, epoch milliseconds or an ISO time string with a zone.
 *                  Anything else is a caller bug and throws a TypeError.
 *   statusByLabel  a Map or plain object from account label to the Status text
 *                  (`used`, or `skipped: <reason>`). It is printed as given, after the
 *                  cleaning below; a label with no text shows `unknown`.
 *   options        `{ unreadableRowCostUsd }`, default 5: the largest per-review cap.
 *
 * What is counted
 *   Rows before `ledger_since` are ignored. "Today" is the UTC day of `now`. A row of
 *   an account and credit is shown on that account and credit row. Account caps use all
 *   of the account's rows, whatever the credit; the all-accounts cap uses every row.
 *   Room left on a row is the smallest of the credit's `allowed_usd` (credit row only),
 *   the account's `total_cap_usd`, its `daily_cap_usd` and `daily_cap_usd_all`, each
 *   less what is spent against it, and never below zero. The cell names the limit that
 *   binds (`credit`, `total cap`, `daily cap` or `all-accounts daily cap`; on a tie the
 *   first of those wins).
 *
 * Money. Every amount is held as an integer number of micro-dollars, so sums have no
 * float drift. A cost is rounded UP to a micro-dollar and a limit DOWN, ignoring the
 * float noise in `usd * 1e6` (4.03 * 1e6 is 4030000.0000000005, and a plain round-up
 * would make it 4030001). Spend is shown rounded UP to a cent and room rounded DOWN.
 * So the table never shows less spent or more room than the truth, and a positive
 * cost is never counted as zero.
 *
 * Nothing is dropped silently
 *   An account or credit it cannot read gives `unreadable` cells, and a table it
 *   cannot read gives one `(table)` row. A ledger row that cannot be read is counted at
 *   `unreadableRowCostUsd` (0 or an unusable value falls back to the default, so the rule
 *   cannot be switched off) against every account and credit (once against the
 *   all-accounts cap) and listed on a `(ledger)` row. A ledger that is not a list makes
 *   every spend and room `unreadable`. Rows that match no account and credit are
 *   still counted against the caps and listed on a `(not in table)` row.
 *
 * Output cleaning. Each cell has its white space collapsed, key-shaped strings
 * replaced by `[redacted]` (`sk-ant-`, `ghp_`, `ghs_`, `gho_`, `ghu_`, `ghr_` and
 * `github_pat_` with the rest of the token, and `-----BEGIN`; a superset of the
 * pilot's secret-scan list), a length limit of 120 characters, and its pipes escaped.
 */

const DAY_MS = 86_400_000;
const MICROS_PER_USD = 1_000_000;
const MICROS_PER_CENT = 10_000;
const DEFAULT_UNREADABLE_ROW_COST_USD = 5;
const MAX_CELL_LENGTH = 120;
const UNREADABLE = 'unreadable';
const NOT_APPLICABLE = 'n/a';

// Year, month, day and hour are captured so a time that does not exist can be refused.
const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
// The token shapes the CI reviewer treats as keys; a match is replaced, never printed.
const KEY_SHAPE = /(?:sk-ant-|ghp_|ghs_|gho_|ghu_|ghr_|github_pat_)[A-Za-z0-9_-]*|-----BEGIN/g;
// A float product such as 4.03 * 1e6 can land a hair above or below a whole number;
// this much (in micro-dollars) is noise, not money.
const FLOAT_NOISE_MICROS = 1e-6;
// The range of a JavaScript Date, in milliseconds.
const MAX_TIME_MS = 8.64e15;

// A cost is rounded UP to a micro-dollar, so a positive cost is never counted as zero.
function microsUp(usd) {
  if (!Number.isFinite(usd) || usd < 0) return null;
  const micros = Math.ceil(usd * MICROS_PER_USD - FLOAT_NOISE_MICROS);
  return Number.isSafeInteger(micros) ? micros : null;
}

// A limit is rounded DOWN, so it is never larger than written.
function microsDown(usd) {
  if (!Number.isFinite(usd) || usd < 0) return null;
  const micros = Math.floor(usd * MICROS_PER_USD + FLOAT_NOISE_MICROS);
  return Number.isSafeInteger(micros) ? micros : null;
}

// An ISO 8601 time with a zone, as a real moment. Date.parse moves an impossible day
// (31 November) into the next month and reads 24:00 as the next day; neither is a time
// a ledger comment can carry, so both are unreadable.
function readIsoTime(text) {
  const match = ISO_TIME.exec(text);
  if (match === null) return null;
  const [year, month, day, hour] = match.slice(1).map(Number);
  // A day that does not exist rolls forward, so the day of the month changes; a year
  // below 100 is read as 19xx, so the year changes.
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (hour > 23 || calendar.getUTCFullYear() !== year || calendar.getUTCDate() !== day) {
    return null;
  }
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : null;
}

// A moment from a Date, epoch milliseconds or an ISO string; null when it is none of them.
function readInstant(value) {
  let ms = null;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'number') ms = value;
  else if (typeof value === 'string') ms = readIsoTime(value);
  return Number.isFinite(ms) && Math.abs(ms) <= MAX_TIME_MS ? ms : null;
}

const centsDown = (micros) => (micros - (micros % MICROS_PER_CENT)) / MICROS_PER_CENT;
const centsUp = (micros) => centsDown(micros) + (micros % MICROS_PER_CENT === 0 ? 0 : 1);
const dollars = (cents) => `$${(cents - (cents % 100)) / 100}.${String(cents % 100).padStart(2, '0')}`;
const spentText = (micros) => dollars(centsUp(micros));

function cell(value) {
  const text = String(value).replace(/\s+/g, ' ').trim().replace(KEY_SHAPE, '[redacted]');
  const clipped = text.length > MAX_CELL_LENGTH ? `${text.slice(0, MAX_CELL_LENGTH - 3)}...` : text;
  return clipped.replaceAll('|', '\\|');
}

const isObject = (value) => value !== null && typeof value === 'object';
const isName = (value) => typeof value === 'string' && value !== '';

function statusOf(statusByLabel, label) {
  const status = statusByLabel instanceof Map ? statusByLabel.get(label) : statusByLabel?.[label];
  return isName(status) ? status : 'unknown';
}

function readLedgerRow(entry) {
  if (!isObject(entry)) return null;
  const micros = microsUp(entry.costUsd);
  // Only a Date or an ISO string: a bare number could be seconds or milliseconds.
  const atMs = entry.at instanceof Date || typeof entry.at === 'string' ? readInstant(entry.at) : null;
  if (!isName(entry.account) || !isName(entry.credit) || micros === null || atMs === null) {
    return null;
  }
  return { account: entry.account, credit: entry.credit, micros, atMs };
}

function readAccount(entry, index) {
  if (!isObject(entry) || !isName(entry.label)) {
    return { label: null, display: `(account #${index + 1})` };
  }
  const credits = Array.isArray(entry.credits)
    ? entry.credits.map((c) =>
        isObject(c) && isName(c.name)
          ? { name: c.name, allowed: microsDown(c.allowed_usd) }
          : { name: null },
      )
    : null;
  return {
    label: entry.label,
    display: entry.label,
    dailyCap: microsDown(entry.daily_cap_usd),
    totalCap: microsDown(entry.total_cap_usd),
    credits,
  };
}

const newSpend = () => ({ today: 0, total: 0 });

function spendFor(map, key) {
  if (!map.has(key)) map.set(key, newSpend());
  return map.get(key);
}

const creditKey = (label, creditName) => `${label}\u0000${creditName}`;

// The smallest remaining limit, as text, or `unreadable` when any limit is unreadable.
function roomText(limits) {
  if (limits.some(([, room]) => room === null)) return UNREADABLE;
  let binding = limits[0];
  for (const limit of limits) {
    if (limit[1] < binding[1]) binding = limit;
  }
  return `${dollars(centsDown(Math.max(0, binding[1])))} (${binding[0]})`;
}

const remaining = (cap, spent) => (cap === null ? null : cap - spent);

export function renderSpendTable(table, ledgerRows, now, statusByLabel, options) {
  const nowMs = readInstant(now);
  if (nowMs === null) {
    throw new TypeError('now must be a Date, epoch milliseconds or an ISO time string');
  }
  const unreadableCost = microsUp(options?.unreadableRowCostUsd);
  const unreadableMicros = unreadableCost || DEFAULT_UNREADABLE_ROW_COST_USD * MICROS_PER_USD;

  const sinceText = typeof table?.ledger_since === 'string' ? table.ledger_since : null;
  const since = sinceText === null ? null : readIsoTime(sinceText);
  const dayStart = Math.floor(nowMs / DAY_MS) * DAY_MS;
  const allCap = microsDown(table?.daily_cap_usd_all);

  const accounts = Array.isArray(table?.accounts) ? table.accounts : null;
  const views = (accounts ?? []).map(readAccount);
  const shown = new Set();
  for (const view of views) {
    for (const c of view.credits ?? []) {
      if (c.name !== null) shown.add(creditKey(view.label, c.name));
    }
  }

  // Spend from the ledger.
  const entries = Array.isArray(ledgerRows) ? ledgerRows : null;
  const everything = newSpend();
  const perAccount = new Map();
  const perCredit = new Map();
  const unmatched = { ...newSpend(), count: 0 };
  let unreadableCount = 0;
  for (const entry of entries ?? []) {
    const parsed = readLedgerRow(entry);
    if (parsed === null) {
      unreadableCount += 1;
      continue;
    }
    if (since !== null && parsed.atMs < since) continue;
    const isToday = parsed.atMs >= dayStart && parsed.atMs < dayStart + DAY_MS;
    const key = creditKey(parsed.account, parsed.credit);
    for (const spend of [everything, spendFor(perAccount, parsed.account), spendFor(perCredit, key)]) {
      spend.total += parsed.micros;
      if (isToday) spend.today += parsed.micros;
    }
    if (!shown.has(key)) {
      unmatched.count += 1;
      unmatched.total += parsed.micros;
      if (isToday) unmatched.today += parsed.micros;
    }
  }
  // A row that cannot be read counts at the largest per-review cap against everything.
  const penalty = unreadableCount * unreadableMicros;
  const allToday = everything.today + penalty;

  const body = [];
  if (accounts === null) body.push(['(table)', UNREADABLE, UNREADABLE, UNREADABLE, UNREADABLE, UNREADABLE]);
  for (const view of views) {
    if (view.label === null) {
      body.push([view.display, UNREADABLE, UNREADABLE, UNREADABLE, UNREADABLE, UNREADABLE]);
      continue;
    }
    const status = statusOf(statusByLabel, view.label);
    if (view.credits === null) {
      body.push([view.display, UNREADABLE, UNREADABLE, UNREADABLE, UNREADABLE, status]);
      continue;
    }
    const account = perAccount.get(view.label) ?? newSpend();
    const accountToday = account.today + penalty;
    const accountTotal = account.total + penalty;
    const credits = view.credits.length === 0 ? [{ none: true }] : view.credits;
    for (const c of credits) {
      if (c.name === null) {
        body.push([view.display, UNREADABLE, UNREADABLE, UNREADABLE, UNREADABLE, status]);
        continue;
      }
      const spend = (!c.none && perCredit.get(creditKey(view.label, c.name))) || newSpend();
      const today = spend.today + penalty;
      const total = spend.total + penalty;
      const limits = [
        ['total cap', remaining(view.totalCap, accountTotal)],
        ['daily cap', remaining(view.dailyCap, accountToday)],
        ['all-accounts daily cap', remaining(allCap, allToday)],
      ];
      if (!c.none) limits.unshift(['credit', remaining(c.allowed, total)]);
      body.push([
        view.display,
        c.none ? '(none)' : c.name,
        entries === null ? UNREADABLE : spentText(today),
        entries === null ? UNREADABLE : spentText(total),
        entries === null ? UNREADABLE : roomText(limits),
        status,
      ]);
    }
  }
  if (entries === null) {
    body.push(['(ledger)', UNREADABLE, UNREADABLE, UNREADABLE, NOT_APPLICABLE, UNREADABLE]);
  }
  if (unmatched.count > 0) {
    body.push([
      '(not in table)',
      `${unmatched.count} ledger row(s)`,
      spentText(unmatched.today),
      spentText(unmatched.total),
      NOT_APPLICABLE,
      NOT_APPLICABLE,
    ]);
  }
  if (unreadableCount > 0) {
    body.push([
      '(ledger)',
      `${unreadableCount} unreadable row(s), each counted at ${spentText(unreadableMicros)}`,
      UNREADABLE,
      UNREADABLE,
      NOT_APPLICABLE,
      UNREADABLE,
    ]);
  }

  const header = [
    'Account',
    'Credit',
    `Spent today (UTC ${new Date(dayStart).toISOString().slice(0, 10)})`,
    `Spent in total since ${since === null ? UNREADABLE : sinceText}`,
    'Room left',
    'Status',
  ];
  const lines = [header, ['---', '---', '---:', '---:', '---:', '---'], ...body].map(
    (line) => `| ${line.map(cell).join(' | ')} |`,
  );
  return `${lines.join('\n')}\n`;
}
