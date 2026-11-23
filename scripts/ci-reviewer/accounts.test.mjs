import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  LEDGER_LINE,
  classifyAccounts,
  loadTable,
  selectAccount,
  summaryLine,
  tallyLedger,
} from './accounts.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const NOW = new Date('2026-11-23T12:00:00Z');
const UNTIL = '2026-12-02T17:00:00Z';

function credit(until = UNTIL, allowed = 480, name = 'API credit (Team)') {
  return { name, allowed_usd: allowed, use_until: until };
}

function account(overrides = {}) {
  return {
    label: 'BH1',
    provider: 'anthropic',
    enabled: true,
    priority: 1,
    federation_rule_id: 'rule-test',
    organization_id: 'org-test',
    service_account_id: 'sa-test',
    workspace_id: 'ws-test',
    daily_cap_usd: 45,
    total_cap_usd: 480,
    credits: [credit()],
    ...overrides,
  };
}

function table(accounts, daily = 45) {
  return {
    ok: true,
    version: 1,
    ledger_since: '2026-11-23T00:00:00Z',
    daily_cap_usd_all: daily,
    accounts,
  };
}

function tally({
  globalDaily = 0,
  daily = 0,
  total = 0,
  creditSpent = 0,
  label = 'BH1',
  creditName = 'API credit (Team)',
} = {}) {
  return {
    globalDaily,
    accounts: new Map([[label, { daily, total }]]),
    credits: new Map([[`${label}\0${creditName}`, creditSpent]]),
  };
}

function pick(overrides = {}) {
  return selectAccount({
    table: table([account()]),
    tally: tally(),
    now: NOW,
    capCents: 150,
    hasCredential: () => true,
    ledgerFlag: 'ok',
    ...overrides,
  });
}

test('the in-flight reserve leaves 3850 cents of a 45 USD day and refuses 3851', () => {
  const wide = account({ daily_cap_usd: 100, total_cap_usd: 480 });
  const fit = pick({
    table: table([wide], 45),
    tally: tally({ globalDaily: 3850 }),
  });
  const refuse = pick({
    table: table([wide], 45),
    tally: tally({ globalDaily: 3851 }),
  });
  assert.equal(fit.ok, true);
  assert.equal(refuse.ok, false);
  assert.equal(refuse.reason, 'budget');
});

test('4350 cents plus a 150 cent review no longer fits under a 45 USD day', () => {
  const picked = pick({ tally: tally({ daily: 4350, globalDaily: 4350 }) });
  assert.equal(picked.ok, false);
  assert.equal(picked.reason, 'budget');
});

test('account daily room keeps the 500 cent reserve', () => {
  const fit = pick({ tally: tally({ daily: 3850 }) });
  const refuse = pick({ tally: tally({ daily: 3851 }) });
  assert.equal(fit.ok, true);
  assert.equal(fit.account, 'BH1');
  assert.equal(refuse.reason, 'budget');
});

test('credit room keeps the 500 cent reserve at a 10 USD credit', () => {
  const narrow = account({
    daily_cap_usd: 1000,
    total_cap_usd: 1000,
    credits: [credit(UNTIL, 10)],
  });
  const run = (creditSpent) => pick({
    table: table([narrow], 1000),
    tally: tally({ creditSpent }),
  });
  assert.equal(run(350).ok, true);
  assert.equal(run(351).reason, 'budget');
  assert.equal(run(850).reason, 'budget');
});

test('a credit at exactly use_until is expired and one second earlier is selected', () => {
  const at = new Date(UNTIL);
  const expired = pick({ now: at });
  const before = pick({ now: new Date(at.getTime() - 1000) });
  assert.equal(expired.reason, 'credit expired');
  assert.equal(before.ok, true);
  assert.equal(before.credit, 'API credit (Team)');
});

test('a duplicate label is preferred over a duplicate priority and nothing is selected', () => {
  const accounts = [
    account({ label: 'ONE', priority: 1 }),
    account({ label: 'ONE', priority: 2 }),
    account({ label: 'TWO', priority: 2 }),
  ];
  const rows = classifyAccounts(accounts);
  assert.equal(rows[0].skip, 'duplicate label');
  assert.equal(rows[1].skip, 'duplicate label');
  assert.equal(rows[2].skip, 'duplicate priority');
  assert.equal(rows[2].validated, false);
  const picked = pick({
    table: table(accounts),
    tally: { globalDaily: 0, accounts: new Map(), credits: new Map() },
  });
  assert.equal(picked.reason, 'no account');
});

test('cursor is not wired yet before the disabled check', () => {
  const rows = classifyAccounts([
    account({
      label: 'CURSOR',
      provider: 'cursor',
      enabled: false,
      priority: 9,
      daily_cap_usd: 0,
      total_cap_usd: 0,
      credits: [],
    }),
  ]);
  assert.equal(rows[0].skip, 'not wired yet');
});

test('the checked-in account table selects no account', () => {
  const loaded = loadTable(readFileSync(resolve(here, 'accounts.json'), 'utf8'));
  assert.equal(loaded.ok, true);
  const picked = selectAccount({
    table: loaded,
    tally: tallyLedger({
      comments: [],
      rows: classifyAccounts(loaded.accounts),
      ledgerSince: loaded.ledger_since,
      now: NOW,
    }),
    now: NOW,
    capCents: 500,
    hasCredential: () => true,
    ledgerFlag: 'ok',
  });
  assert.equal(picked.reason, 'no account');
});

test('a ledger comment at the same instant as ledger_since counts and reparses', () => {
  const line = summaryLine({
    label: 'BH1',
    credit: 'API credit (Team)',
    model: 'claude-opus-5-5',
    costCents: 150,
    verdict: 'VERDICT: PASS',
  });
  assert.match(line, LEDGER_LINE);
  const rows = classifyAccounts([account()]);
  const counted = tallyLedger({
    comments: [{
      body: `CI review VERDICT: PASS at aaaaaaa\n\n${line}`,
      created_at: '2026-11-23T00:00:00.000Z',
    }],
    rows,
    ledgerSince: '2026-11-23T00:00:00Z',
    now: NOW,
  });
  assert.equal(counted.globalDaily, 150);
  assert.equal(counted.accounts.get('BH1').total, 150);
  assert.equal(counted.credits.get('BH1\0API credit (Team)'), 150);
});

test('an unknown label is unparsable once and does not land on a credit total', () => {
  const rows = classifyAccounts([account()]);
  const counted = tallyLedger({
    comments: [{
      body: 'CI review VERDICT: PASS at aaaaaaa\n\naccount NOPE, credit API credit (Team), model claude-opus-5-5, cost_usd 1, VERDICT: PASS',
      created_at: '2026-11-23T01:00:00Z',
    }],
    rows,
    ledgerSince: '2026-11-23T00:00:00Z',
    now: NOW,
  });
  assert.equal(counted.globalDaily, 500);
  assert.equal(counted.accounts.get('BH1').total, 500);
  assert.equal(counted.credits.get('BH1\0API credit (Team)') ?? 0, 0);
});

test('none with a zero cost is ignored and a missing ledger selects no account', () => {
  const rows = classifyAccounts([account()]);
  const counted = tallyLedger({
    comments: [{
      body: 'CI review NO VERDICT (dry run) at aaaaaaa\n\naccount none, credit none, model none, cost_usd 0, NO VERDICT (dry run)',
      created_at: '2026-11-23T01:00:00Z',
    }],
    rows,
    ledgerSince: '2026-11-23T00:00:00Z',
    now: NOW,
  });
  assert.equal(counted.globalDaily, 0);
  assert.equal(selectAccount({
    table: table([account()]),
    tally: counted,
    now: NOW,
    capCents: 150,
    hasCredential: () => true,
    ledgerFlag: 'missing',
  }).reason, 'no account');
});
