/** Account pool, ledger tally, and the in-flight spend reserve. */

import fs from 'node:fs';
import { credentialSkip } from './credentials.mjs';

export const SONNET_CAP_CENTS = 150;
export const OPUS_CAP_CENTS = 500;
const IN_FLIGHT_RESERVE_CENTS = 500;

const UNPARSABLE_CENTS = 500;
const EMPTY_UNTIL = '9999-12-31T23:59:59Z';
const LABEL = /^[A-Z0-9_]{2,20}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const MONEY = /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/;

export const LEDGER_LINE =
  /account ([A-Z0-9_]{2,20}|none), credit (.+?), model ([^,\s]+), cost_usd ([0-9]+(?:\.[0-9]+)?)/;

const POSTER_LOGIN = 'depot-code-access[bot]';
const POSTER_APP = 'depot-code-access';

function parseIso(value) {
  if (typeof value !== 'string' || !ISO.test(value)) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return ms;
}

function parseMoneyString(value) {
  if (typeof value !== 'string' || !MONEY.test(value)) return null;
  const [dollars, frac = ''] = value.split('.');
  const cents = Number(dollars) * 100 + Number((frac + '00').slice(0, 2));
  if (!Number.isSafeInteger(cents)) return null;
  return cents;
}

export function usdToCents(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  const cents = Math.round(value * 100);
  if (!Number.isSafeInteger(cents)) return null;
  return cents;
}

function formatCents(cents) {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(cents));
  const dollars = Math.trunc(abs / 100);
  const rem = abs % 100;
  if (rem === 0) return `${sign}${dollars}`;
  return `${sign}${dollars}.${String(rem).padStart(2, '0')}`;
}

function moneyField(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function inspectAccount(account) {
  if (!account || typeof account !== 'object' || Array.isArray(account)) return 'bad label';
  if (typeof account.label !== 'string' || !LABEL.test(account.label)) return 'bad label';
  if (
    !moneyField(account.priority) ||
    !moneyField(account.daily_cap_usd) ||
    !moneyField(account.total_cap_usd)
  ) {
    return 'bad number';
  }
  if (!Array.isArray(account.credits)) return 'bad number';
  const enabled = account.enabled === true;
  for (const credit of account.credits) {
    if (!credit || typeof credit !== 'object' || Array.isArray(credit)) return 'bad number';
    if (typeof credit.name !== 'string') return 'bad number';
    if (!moneyField(credit.allowed_usd)) return 'bad number';
    if (parseIso(credit.use_until) == null) return 'bad date';
  }
  if (enabled && account.credits.length === 0) return 'empty credits';
  if (account.provider === 'anthropic') {
    for (const field of [
      'federation_rule_id',
      'organization_id',
      'service_account_id',
      'workspace_id',
    ]) {
      if (typeof account[field] !== 'string') return 'bad number';
    }
  }
  return null;
}

export function classifyAccounts(accounts) {
  const rows = [];
  for (const account of accounts ?? []) {
    const problem = inspectAccount(account);
    if (problem) {
      rows.push({ account, problem, skip: null, shapeOk: false, validated: false });
      continue;
    }
    let skip = credentialSkip(account);
    if (skip == null && account.enabled !== true) skip = 'disabled';
    rows.push({ account, problem: null, skip, shapeOk: true, validated: true });
  }
  const labelCount = new Map();
  const priorityCount = new Map();
  for (const row of rows) {
    if (!row.shapeOk) continue;
    labelCount.set(row.account.label, (labelCount.get(row.account.label) ?? 0) + 1);
    priorityCount.set(row.account.priority, (priorityCount.get(row.account.priority) ?? 0) + 1);
  }
  for (const row of rows) {
    if (!row.shapeOk) continue;
    if ((labelCount.get(row.account.label) ?? 0) > 1) {
      row.skip = 'duplicate label';
      row.validated = false;
    } else if ((priorityCount.get(row.account.priority) ?? 0) > 1) {
      row.skip = 'duplicate priority';
      row.validated = false;
    }
  }
  return rows;
}

function validatedAccounts(rows) {
  return rows.filter((row) => row.validated).map((row) => row.account);
}

function soonestUntil(account) {
  if (!Array.isArray(account.credits) || account.credits.length === 0) return EMPTY_UNTIL;
  let best = EMPTY_UNTIL;
  for (const credit of account.credits) {
    if (typeof credit.use_until === 'string' && credit.use_until < best) best = credit.use_until;
  }
  return best;
}

function compareAccounts(a, b) {
  if (a.priority !== b.priority) return a.priority - b.priority;
  const left = soonestUntil(a);
  const right = soonestUntil(b);
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function loadTable(source) {
  try {
    let data = source;
    if (data == null) {
      data = JSON.parse(fs.readFileSync(new URL('./accounts.json', import.meta.url), 'utf8'));
    } else if (typeof data === 'string') {
      const text = data.trim();
      data = text.startsWith('{')
        ? JSON.parse(text)
        : JSON.parse(fs.readFileSync(data, 'utf8'));
    }
    if (!data || data.version !== 1 || !Array.isArray(data.accounts)) {
      return { ok: false, reason: 'unreadable' };
    }
    if (parseIso(data.ledger_since) == null) return { ok: false, reason: 'unreadable' };
    if (usdToCents(data.daily_cap_usd_all) == null) return { ok: false, reason: 'unreadable' };
    return {
      ok: true,
      version: data.version,
      ledger_since: data.ledger_since,
      daily_cap_usd_all: data.daily_cap_usd_all,
      accounts: data.accounts,
    };
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
}

/**
 * A comment of the bot whose cost cannot be read: the most one review can
 * cost, on every account. It counts toward the totals whenever it was
 * written, and toward a day only on its own day, like a comment whose cost
 * can be read. A comment with no readable date counts toward today.
 */
function addUnparsable(global, slots, countsToday) {
  if (countsToday) global.daily += UNPARSABLE_CENTS;
  for (const slot of slots.values()) {
    if (countsToday) slot.daily += UNPARSABLE_CENTS;
    slot.total += UNPARSABLE_CENTS;
  }
}

export function tallyLedger({ comments, rows, ledgerSince, now }) {
  const since = parseIso(ledgerSince);
  const today = (now instanceof Date ? now : new Date(now)).toISOString().slice(0, 10);
  const validated = validatedAccounts(rows ?? []);
  const labels = new Set(validated.map((account) => account.label));
  const global = { daily: 0 };
  const slots = new Map();
  for (const account of validated) slots.set(account.label, { daily: 0, total: 0 });
  const credits = new Map();
  for (const comment of comments ?? []) {
    const body = typeof comment?.body === 'string' ? comment.body : '';
    const user = comment?.user;
    if (user?.type !== 'Bot' || user?.login !== POSTER_LOGIN) continue;
    if (comment?.performed_via_github_app?.slug !== POSTER_APP) continue;
    if (!body.startsWith('CI review ')) continue;
    const created = parseIso(comment?.created_at);
    if (created != null && since != null && created < since) continue;
    const countsToday = created == null || new Date(created).toISOString().slice(0, 10) === today;
    const match = LEDGER_LINE.exec(body.split(/\r?\n/)[4] ?? '');
    if (created == null || !match) {
      addUnparsable(global, slots, countsToday);
      continue;
    }
    const label = match[1];
    const creditName = match[2];
    const costRaw = match[4];
    if (/\.\d{3,}/.test(costRaw)) {
      addUnparsable(global, slots, countsToday);
      continue;
    }
    const costCents = parseMoneyString(costRaw);
    if (costCents == null) {
      addUnparsable(global, slots, countsToday);
      continue;
    }
    if (label === 'none') {
      if (costCents === 0) continue;
      addUnparsable(global, slots, countsToday);
      continue;
    }
    if (!labels.has(label)) {
      addUnparsable(global, slots, countsToday);
      continue;
    }
    const slot = slots.get(label);
    slot.total += costCents;
    const key = `${label}\0${creditName}`;
    credits.set(key, (credits.get(key) ?? 0) + costCents);
    if (countsToday) {
      slot.daily += costCents;
      global.daily += costCents;
    }
  }
  return { globalDaily: global.daily, accounts: slots, credits };
}

function roomOk(counted, capCents, limitCents) {
  if (limitCents == null) return false;
  return counted + IN_FLIGHT_RESERVE_CENTS + capCents <= limitCents;
}

export function selectAccount({ table, tally, now, capCents, hasCredential, ledgerFlag }) {
  if (ledgerFlag === 'missing') return { ok: false, reason: 'no account' };
  if (!table?.ok) return { ok: false, reason: 'unreadable' };
  const nowMs = now instanceof Date ? now.getTime() : parseIso(now) ?? Date.parse(now);
  const rows = classifyAccounts(table.accounts)
    .filter((row) => row.shapeOk)
    .sort((a, b) => compareAccounts(a.account, b.account));
  const globalLimit = usdToCents(table.daily_cap_usd_all);
  const globalDaily = tally?.globalDaily ?? 0;
  const slots = tally?.accounts ?? new Map();
  const creditSpent = tally?.credits ?? new Map();
  let usable = 0;
  let sawExpiryOnly = false;
  let sawBudgetOnly = false;
  let sawInDate = false;
  for (const row of rows) {
    if (row.skip !== null) continue;
    if (hasCredential(row.account) !== true) continue;
    usable += 1;
    const account = row.account;
    const slot = slots.get(account.label) ?? { daily: 0, total: 0 };
    const dailyLimit = usdToCents(account.daily_cap_usd);
    const totalLimit = usdToCents(account.total_cap_usd);
    const credits = [...account.credits].sort((a, b) =>
      a.use_until < b.use_until ? -1 : a.use_until > b.use_until ? 1 : 0,
    );
    let inDate = false;
    let picked = null;
    for (const credit of credits) {
      const until = parseIso(credit.use_until);
      if (until == null || until <= nowMs) continue;
      inDate = true;
      sawInDate = true;
      const spent = creditSpent.get(`${account.label}\0${credit.name}`) ?? 0;
      const allowed = usdToCents(credit.allowed_usd);
      if (
        roomOk(globalDaily, capCents, globalLimit) &&
        roomOk(slot.daily, capCents, dailyLimit) &&
        roomOk(slot.total, capCents, totalLimit) &&
        roomOk(spent, capCents, allowed)
      ) {
        picked = credit;
        break;
      }
    }
    if (picked) {
      return { ok: true, account: account.label, credit: picked.name, entry: account };
    }
    if (!inDate) sawExpiryOnly = true;
    else sawBudgetOnly = true;
  }
  if (usable > 0 && sawExpiryOnly && !sawBudgetOnly && !sawInDate) {
    return { ok: false, reason: 'credit expired' };
  }
  if (sawBudgetOnly && !sawExpiryOnly) return { ok: false, reason: 'budget' };
  return { ok: false, reason: 'no account' };
}

function accountLine(label, credit, model) {
  return `account ${label}, credit ${credit}, model ${model}`;
}

export function summaryLine({ label, credit, model, costCents, verdict }) {
  return `${accountLine(label, credit, model)}, cost_usd ${formatCents(costCents)}, ${verdict}`;
}
