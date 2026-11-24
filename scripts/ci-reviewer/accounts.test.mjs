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

function postedBody(verdictLine, accountLine, head = 'a'.repeat(40)) {
  return [
    `CI review ${verdictLine} at ${head.slice(0, 7)}`,
    '',
    verdictLine,
    `HEAD: ${head}`,
    accountLine,
  ].join('\n');
}

// Sanitized from issue comment 6858517041 on #6316 (2026-11-13).
// The live body is not a CI review line. Only the poster fields are kept.
const DEPOT_POSTER = {
  user: {
    login: 'depot-code-access[bot]',
    id: 109253809,
    type: 'Bot',
  },
  performed_via_github_app: {
    slug: 'depot-code-access',
    id: 219785,
  },
};

function botComment(body, created, poster = DEPOT_POSTER) {
  if (poster?.user) {
    return {
      body,
      created_at: created,
      user: poster.user,
      performed_via_github_app: poster.performed_via_github_app,
    };
  }
  return { body, created_at: created, user: poster };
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

// The rule is tested on a fixture. The checked-in table is Fronk's to edit:
// filling the four ids and setting enabled to true must not turn a test red.
function shippedShape() {
  const off = (label, priority) => account({
    label,
    priority,
    enabled: false,
    federation_rule_id: '',
    organization_id: '',
    service_account_id: '',
    workspace_id: '',
  });
  return [
    off('BH1', 1),
    off('BH2', 2),
    off('GOGOCASH', 3),
    account({
      label: 'CURSOR',
      provider: 'cursor',
      enabled: false,
      priority: 9,
      daily_cap_usd: 0,
      total_cap_usd: 0,
      credits: [],
    }),
  ];
}

function pickFrom(accounts) {
  const loaded = loadTable(JSON.stringify({
    version: 1,
    ledger_since: '2026-11-23T00:00:00Z',
    daily_cap_usd_all: 45,
    accounts,
  }));
  assert.equal(loaded.ok, true);
  return selectAccount({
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
}

test('a table whose accounts are all off selects no account, and one enabled account is selected', () => {
  const accounts = shippedShape();
  assert.deepEqual(classifyAccounts(accounts).map((row) => row.skip), [
    'unmapped',
    'unmapped',
    'unmapped',
    'not wired yet',
  ]);
  assert.equal(pickFrom(accounts).reason, 'no account');
  // Ids alone do not enable an account, and neither does the switch alone.
  const mapped = { federation_rule_id: 'rule-test', organization_id: 'org-test', service_account_id: 'sa-test', workspace_id: 'ws-test' };
  assert.equal(pickFrom([{ ...accounts[0], ...mapped }, ...accounts.slice(1)]).reason, 'no account');
  assert.equal(pickFrom([{ ...accounts[0], enabled: true }, ...accounts.slice(1)]).reason, 'no account');
  // The edit the docs page describes: the four ids and enabled set to true.
  const enabled = pickFrom([{ ...accounts[0], ...mapped, enabled: true }, ...accounts.slice(1)]);
  assert.equal(enabled.ok, true);
  assert.equal(enabled.account, 'BH1');
});

test('the checked-in account table loads, whichever accounts it enables', () => {
  const loaded = loadTable(readFileSync(resolve(here, 'accounts.json'), 'utf8'));
  assert.equal(loaded.ok, true);
  const rows = classifyAccounts(loaded.accounts);
  assert.equal(rows.length > 0, true);
  for (const row of rows) {
    assert.equal(row.problem, null, row.account?.label);
    assert.equal(row.shapeOk, true, row.account?.label);
  }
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
    comments: [botComment(postedBody('VERDICT: PASS', line), '2026-11-23T00:00:00.000Z')],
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
    comments: [botComment(
      postedBody(
        'VERDICT: PASS',
        'account NOPE, credit API credit (Team), model claude-opus-5-5, cost_usd 1, VERDICT: PASS',
      ),
      '2026-11-23T01:00:00Z',
    )],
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
    comments: [botComment(
      postedBody(
        'NO VERDICT (dry run)',
        'account none, credit none, model none, cost_usd 0, NO VERDICT (dry run)',
      ),
      '2026-11-23T01:00:00Z',
    )],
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

test('the runner account line is counted when the title contains a none line', () => {
  const head = 'c'.repeat(40);
  const modelLine = 'NO VERDICT (account none, credit none, model none, cost_usd 0)';
  const real = 'account BH1, credit API credit (Team), model claude-opus-5-5, cost_usd 4.87, VERDICT: PASS';
  const rows = classifyAccounts([account()]);
  const counted = tallyLedger({
    comments: [botComment(postedBody(modelLine, real, head), '2026-11-23T01:00:00Z')],
    rows,
    ledgerSince: '2026-11-23T00:00:00Z',
    now: NOW,
  });
  assert.equal(counted.globalDaily, 487);
  assert.equal(counted.accounts.get('BH1').total, 487);
});

test('twenty depot reviews at 4.87 USD refuse the day budget', () => {
  const line = 'account BH1, credit API credit (Team), model claude-opus-5-5, cost_usd 4.87, VERDICT: PASS';
  const comments = Array.from({ length: 20 }, (_, index) => botComment(
    postedBody('VERDICT: PASS', line),
    `2026-11-23T${String(index).padStart(2, '0')}:10:00Z`,
  ));
  const rows = classifyAccounts([account()]);
  const counted = tallyLedger({
    comments,
    rows,
    ledgerSince: '2026-11-23T00:00:00Z',
    now: NOW,
  });
  assert.equal(counted.globalDaily, 9740);
  const picked = selectAccount({
    table: table([account()]),
    tally: counted,
    now: NOW,
    capCents: 500,
    hasCredential: () => true,
    ledgerFlag: 'ok',
  });
  assert.equal(picked.ok, false);
  assert.equal(picked.reason, 'budget');
});

test('a github-actions comment and a depot comment without the app add nothing', () => {
  const line = 'account BH1, credit API credit (Team), model claude-opus-5-5, cost_usd 4.87, VERDICT: PASS';
  const body = postedBody('VERDICT: PASS', line);
  const rows = classifyAccounts([account()]);
  const counted = tallyLedger({
    comments: [
      botComment(body, '2026-11-23T01:00:00Z', {
        user: { login: 'github-actions[bot]', type: 'Bot' },
        performed_via_github_app: DEPOT_POSTER.performed_via_github_app,
      }),
      botComment(body, '2026-11-23T01:30:00Z', {
        user: { login: 'someone', type: 'User' },
        performed_via_github_app: DEPOT_POSTER.performed_via_github_app,
      }),
      botComment(body, '2026-11-23T02:00:00Z', {
        user: { login: 'depot-code-access[bot]', id: 109253809, type: 'Bot' },
        performed_via_github_app: { slug: 'other-app', id: 1 },
      }),
      botComment(body, '2026-11-23T03:00:00Z', {
        user: { login: 'depot-code-access[bot]', id: 109253809, type: 'Bot' },
      }),
    ],
    rows,
    ledgerSince: '2026-11-23T00:00:00Z',
    now: NOW,
  });
  assert.equal(counted.globalDaily, 0);
  assert.equal(counted.accounts.get('BH1').total, 0);
});

test('ordinary comments and a user ledger line add nothing', () => {
  const rows = classifyAccounts([account()]);
  const waiting = 'Waiting for the CI review on #6969 before merge.';
  const user = { login: 'someone', type: 'User' };
  const ledger = postedBody(
    'VERDICT: PASS',
    'account BH1, credit API credit (Team), model claude-opus-5-5, cost_usd 1.50, VERDICT: PASS',
  );
  const buried = 'Waiting for the CI review before account BH1, credit API credit (Team), model claude-opus-5-5, cost_usd 1.50, VERDICT: PASS';
  const comments = [
    ...Array.from({ length: 8 }, () => botComment(waiting, '2026-11-23T01:00:00Z', user)),
    botComment(ledger, '2026-11-23T02:00:00Z', user),
    botComment(buried, '2026-11-23T03:00:00Z'),
  ];
  const counted = tallyLedger({
    comments,
    rows,
    ledgerSince: '2026-11-23T00:00:00Z',
    now: NOW,
  });
  assert.equal(counted.globalDaily, 0);
  assert.equal(counted.accounts.get('BH1').total, 0);
});

test('a bot CI review comment with no account line stays unparsable', () => {
  const head = 'a'.repeat(40);
  const body = `CI review VERDICT: PASS at ${head.slice(0, 7)}\n\nVERDICT: PASS\nHEAD: ${head}\n`;
  const counted = tallyLedger({
    comments: [botComment(body, '2026-11-23T01:00:00Z')],
    rows: classifyAccounts([account()]),
    ledgerSince: '2026-11-23T00:00:00Z',
    now: NOW,
  });
  assert.equal(counted.globalDaily, 500);
});

test('a comment whose cost cannot be read counts toward its own day only, and toward the totals whenever it was written', () => {
  const head = 'a'.repeat(40);
  // The bare line of the post job: no account line at all.
  const bare = `CI review NO VERDICT (redacted) at ${head.slice(0, 7)}\n`;
  const rows = classifyAccounts([account(), account({ label: 'BH2', priority: 2 })]);
  const tally = (comments) => tallyLedger({ comments, rows, ledgerSince: '2026-11-20T00:00:00Z', now: NOW });
  const at = (created) => tally([botComment(bare, created)]);
  const day = (counted) => [counted.globalDaily, counted.accounts.get('BH1').daily, counted.accounts.get('BH2').daily];
  const totals = (counted) => [counted.accounts.get('BH1').total, counted.accounts.get('BH2').total];
  // Written today: the most one review can cost, on the day and on the totals, on every account.
  const today = at('2026-11-23T01:00:00Z');
  assert.deepEqual(day(today), [500, 500, 500]);
  assert.deepEqual(totals(today), [500, 500]);
  // Written three days ago: it is still on the totals, and it is no longer on today.
  const old = at('2026-11-20T10:00:00Z');
  assert.deepEqual(day(old), [0, 0, 0]);
  assert.deepEqual(totals(old), [500, 500]);
  // The day is the UTC day, to the second.
  assert.deepEqual(day(at('2026-11-22T23:59:59Z')), [0, 0, 0]);
  assert.deepEqual(day(at('2026-11-23T00:00:00Z')), [500, 500, 500]);
  // A line whose cost can be read and one whose cost cannot are both counted on their own day.
  const priced = postedBody('VERDICT: PASS', 'account BH1, credit API credit (Team), model claude-opus-5-5, cost_usd 4.20, VERDICT: PASS');
  const mixed = tally([botComment(priced, '2026-11-20T10:00:00Z'), botComment(bare, '2026-11-20T11:00:00Z')]);
  assert.deepEqual(day(mixed), [0, 0, 0]);
  assert.deepEqual(totals(mixed), [920, 500]);
  // Eight bare lines of an earlier day would have stopped every review of
  // today: 4,000 cents of a 4,500 cent day. They leave today as it is.
  const eight = tally(Array.from({ length: 8 }, () => botComment(bare, '2026-11-21T10:00:00Z')));
  assert.deepEqual(day(eight), [0, 0, 0]);
  assert.deepEqual(totals(eight), [4000, 4000]);
  assert.equal(selectAccount({ table: table([account()]), tally: eight, now: NOW, capCents: 500, hasCredential: () => true, ledgerFlag: 'ok' }).ok, true);
  // A comment with no date that can be read: its day is not known, so it counts toward today.
  for (const created of [undefined, null, 'yesterday', '2026-11-20', 20261120]) {
    const undated = at(created);
    assert.deepEqual(day(undated), [500, 500, 500], String(created));
    assert.deepEqual(totals(undated), [500, 500], String(created));
  }
  // The other kinds of line that cannot be read are counted the same way: an
  // unknown label, a cost with three decimals, and a cost with no account.
  const unreadable = [
    'account ZZ9, credit API credit (Team), model claude-opus-5-5, cost_usd 1.00, VERDICT: PASS',
    'account BH1, credit API credit (Team), model claude-opus-5-5, cost_usd 1.234, VERDICT: PASS',
    'account none, credit none, model none, cost_usd 1.50, NO VERDICT (dry run)',
  ];
  for (const line of unreadable) {
    const body = postedBody('VERDICT: PASS', line);
    assert.deepEqual(day(tally([botComment(body, '2026-11-20T10:00:00Z')])), [0, 0, 0], line);
    assert.deepEqual(totals(tally([botComment(body, '2026-11-20T10:00:00Z')])), [500, 500], line);
    assert.deepEqual(day(tally([botComment(body, '2026-11-23T10:00:00Z')])), [500, 500, 500], line);
  }
});

test('only a boolean true account is selectable', () => {
  for (const enabled of ['false', 0, null]) {
    const rows = classifyAccounts([account({ enabled })]);
    assert.equal(rows[0].skip, 'disabled', String(enabled));
    assert.equal(pick({ table: table([account({ enabled })]) }).ok, false, String(enabled));
  }
  const omitted = account();
  delete omitted.enabled;
  assert.equal(classifyAccounts([omitted])[0].skip, 'disabled');
  assert.equal(pick({ table: table([omitted]) }).ok, false);
  const off = account({ enabled: false, credits: [] });
  const offRow = classifyAccounts([off])[0];
  assert.equal(offRow.problem, null);
  assert.equal(offRow.skip, 'disabled');
  const cursor = account({
    provider: 'cursor',
    enabled: false,
    credits: [],
    daily_cap_usd: 0,
    total_cap_usd: 0,
  });
  assert.equal(classifyAccounts([cursor])[0].skip, 'not wired yet');
});

test('account shape, caps, credit order, and ledger days stay pinned', () => {
  const row = (overrides) => classifyAccounts([account(overrides)])[0];
  assert.equal(row({ label: 'no' }).problem, 'bad label');
  assert.equal(row({ priority: -1 }).problem, 'bad number');
  assert.equal(row({ credits: {} }).problem, 'bad number');
  assert.equal(row({ credits: [null] }).problem, 'bad number');
  assert.equal(row({ credits: [{ name: 1, allowed_usd: 1, use_until: UNTIL }] }).problem, 'bad number');
  assert.equal(row({ credits: [credit(UNTIL, -1)] }).problem, 'bad number');
  assert.equal(row({ federation_rule_id: 1 }).problem, 'bad number');
  assert.equal(row({ credits: [credit('tomorrow')] }).problem, 'bad date');
  assert.equal(row({ credits: [] }).problem, 'empty credits');
  const base = {
    version: 1,
    accounts: [],
    ledger_since: '2026-11-23T00:00:00Z',
    daily_cap_usd_all: 45,
  };
  assert.equal(loadTable({ ...base, version: 2 }).reason, 'unreadable');
  assert.equal(loadTable({ ...base, ledger_since: 'nope' }).reason, 'unreadable');
  assert.equal(loadTable({ ...base, daily_cap_usd_all: '45' }).reason, 'unreadable');

  const wideDaily = account({ daily_cap_usd: 100, total_cap_usd: 10 });
  assert.equal(pick({
    table: table([wideDaily], 100),
    tally: tally({ total: 350 }),
  }).ok, true);
  assert.equal(pick({
    table: table([wideDaily], 100),
    tally: tally({ total: 351 }),
  }).reason, 'budget');

  const soon = account({
    credits: [
      credit('2026-12-20T00:00:00Z', 480, 'Later'),
      credit('2026-11-30T00:00:00Z', 480, 'Soon'),
    ],
  });
  assert.equal(pick({ table: table([soon]) }).credit, 'Soon');

  const lastRoom = account({
    daily_cap_usd: 100,
    total_cap_usd: 100,
    credits: [
      credit(UNTIL, 5, 'Tight'),
      credit('2026-12-20T00:00:00Z', 480, 'Room'),
    ],
  });
  assert.equal(pick({ table: table([lastRoom], 100) }).credit, 'Room');

  const rows = classifyAccounts([account()]);
  const line = 'account BH1, credit API credit (Team), model claude-opus-5-5, cost_usd 1.50, VERDICT: PASS';
  const before = tallyLedger({
    comments: [botComment(postedBody('VERDICT: PASS', line), '2026-11-22T12:00:00Z')],
    rows,
    ledgerSince: '2026-11-23T00:00:00Z',
    now: NOW,
  });
  assert.equal(before.globalDaily, 0);
  assert.equal(before.accounts.get('BH1').total, 0);

  const three = tallyLedger({
    comments: [botComment(
      postedBody(
        'VERDICT: PASS',
        'account BH1, credit API credit (Team), model claude-opus-5-5, cost_usd 1.234, VERDICT: PASS',
      ),
      '2026-11-23T01:00:00Z',
    )],
    rows,
    ledgerSince: '2026-11-23T00:00:00Z',
    now: NOW,
  });
  assert.equal(three.globalDaily, 500);

  const noneCost = tallyLedger({
    comments: [botComment(
      postedBody(
        'VERDICT: PASS',
        'account none, credit none, model none, cost_usd 1.50, NO VERDICT (dry run)',
      ),
      '2026-11-23T01:00:00Z',
    )],
    rows,
    ledgerSince: '2026-11-23T00:00:00Z',
    now: NOW,
  });
  assert.equal(noneCost.globalDaily, 500);

  const yesterday = tallyLedger({
    comments: [botComment(postedBody('VERDICT: PASS', line), '2026-11-22T12:00:00Z')],
    rows,
    ledgerSince: '2026-11-01T00:00:00Z',
    now: NOW,
  });
  assert.equal(yesterday.accounts.get('BH1').total, 150);
  assert.equal(yesterday.globalDaily, 0);

  assert.equal(classifyAccounts([account({ enabled: false })])[0].skip, 'disabled');
  assert.equal(pick({ table: table([account({ enabled: false })]) }).ok, false);
});
