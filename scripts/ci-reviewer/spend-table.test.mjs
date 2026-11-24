// Tests for scripts/ci-reviewer/spend-table.mjs (CI reviewer, step B).
//
// Expected cells are written out by hand from the rules in the module header, never
// recomputed with the module's own helpers. Amounts that must be told apart use
// distinct powers of two (1, 2, 4, 8), so a wrongly included row changes the sum.
// Fake key-shaped strings are built at run time so no scanner sees a literal one.
// Zero npm deps; no network, no clock (the clock is the `now` argument).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderSpendTable } from './spend-table.mjs';

const NOW = '2026-11-23T12:00:00Z';
const TODAY = '2026-11-23T01:00:00Z';

const credit = (name = 'API credit (Team)', allowedUsd = 480) => ({
  name,
  allowed_usd: allowedUsd,
  use_until: '2026-12-02T17:00:00Z',
});
const account = (label, overrides = {}) => ({
  label,
  provider: 'anthropic',
  enabled: true,
  priority: 1,
  secret_name: `ANTHROPIC_API_KEY_CI_REVIEW_${label}`,
  daily_cap_usd: 45,
  total_cap_usd: 480,
  credits: [credit()],
  ...overrides,
});
const makeTable = (overrides = {}) => ({
  version: 1,
  ledger_since: '2026-11-23T00:00:00Z',
  daily_cap_usd_all: 45,
  accounts: [account('BH1'), account('BH2')],
  ...overrides,
});
const row = (accountLabel, costUsd, at, creditName = 'API credit (Team)') => ({
  account: accountLabel,
  credit: creditName,
  costUsd,
  at,
});

// Split the Markdown into header, alignment row and body rows of trimmed cells.
function parse(markdown) {
  assert.equal(typeof markdown, 'string');
  const lines = markdown.split('\n');
  assert.equal(lines.at(-1), '', 'the table ends with a newline');
  const cells = (line) => {
    assert.ok(line.startsWith('| ') && line.endsWith(' |'), `not a table line: ${line}`);
    return line
      .slice(1, -1)
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim());
  };
  const body = lines.slice(0, -1).map(cells);
  for (const line of body) assert.equal(line.length, 6, `six cells expected in ${JSON.stringify(line)}`);
  return { header: body[0], align: body[1], rows: body.slice(2) };
}

const render = (table, ledger, statuses = {}, options) =>
  parse(renderSpendTable(table, ledger, NOW, statuses, options));

// ---------------------------------------------------------------------------
// Shape
// ---------------------------------------------------------------------------

test('a table with no spend: header, alignment, one row per account and credit, status as given', () => {
  const md = renderSpendTable(makeTable(), [], NOW, { BH1: 'used', BH2: 'skipped: no key' });
  const t = parse(md);
  assert.deepStrictEqual(t.header, [
    'Account',
    'Credit',
    'Spent today (UTC 2026-11-23)',
    'Spent in total since 2026-11-23T00:00:00Z',
    'Room left',
    'Status',
  ]);
  assert.deepStrictEqual(t.align, ['---', '---', '---:', '---:', '---:', '---']);
  assert.deepStrictEqual(t.rows, [
    ['BH1', 'API credit (Team)', '$0.00', '$0.00', '$45.00 (daily cap)', 'used'],
    ['BH2', 'API credit (Team)', '$0.00', '$0.00', '$45.00 (daily cap)', 'skipped: no key'],
  ]);
});

test('rows follow the table order, not priority or name; credits keep their order too', () => {
  const table = makeTable({
    accounts: [
      account('ZED', { priority: 9, credits: [credit('Z credit', 10), credit('A credit', 20)] }),
      account('ABE', { priority: 1 }),
    ],
  });
  const t = render(table, []);
  assert.deepStrictEqual(
    t.rows.map((r) => [r[0], r[1]]),
    [
      ['ZED', 'Z credit'],
      ['ZED', 'A credit'],
      ['ABE', 'API credit (Team)'],
    ],
  );
});

test('the committed accounts.json renders: one row per account and credit, none unreadable, no secret name', () => {
  const file = fileURLToPath(new URL('./accounts.json', import.meta.url));
  const table = JSON.parse(readFileSync(file, 'utf8'));
  const md = renderSpendTable(table, [], NOW, {});
  const t = parse(md);
  const expected = table.accounts.flatMap((a) =>
    a.credits.length === 0 ? [[a.label, '(none)']] : a.credits.map((c) => [a.label, c.name]),
  );
  assert.deepStrictEqual(
    t.rows.map((r) => [r[0], r[1]]),
    expected,
  );
  assert.equal(md.includes('unreadable'), false);
  for (const a of table.accounts) assert.equal(md.includes(a.secret_name), false);
});

// ---------------------------------------------------------------------------
// What is counted: accounts, days, ledger_since
// ---------------------------------------------------------------------------

test('two accounts that share a credit name keep their own spend', () => {
  const t = render(makeTable(), [row('BH1', 10, TODAY)]);
  assert.deepStrictEqual(t.rows[0].slice(2, 4), ['$10.00', '$10.00']);
  assert.deepStrictEqual(t.rows[1].slice(2, 4), ['$0.00', '$0.00']);
});

test('totals run across days: today counts only the UTC day, the total everything since ledger_since', () => {
  const table = makeTable({ ledger_since: '2026-11-20T00:00:00Z' });
  const ledger = [
    row('BH1', 1, '2026-11-20T10:00:00Z'),
    row('BH1', 2, '2026-11-21T10:00:00Z'),
    row('BH1', 4, '2026-11-22T23:59:59.999Z'),
    row('BH1', 8, '2026-11-23T00:00:00Z'),
    row('BH1', 16, '2026-11-23T11:00:00Z'),
  ];
  const t = render(table, ledger);
  assert.deepStrictEqual(t.rows[0], [
    'BH1',
    'API credit (Team)',
    '$24.00',
    '$31.00',
    '$21.00 (daily cap)',
    'unknown',
  ]);
  assert.deepStrictEqual(t.rows[1].slice(2, 5), ['$0.00', '$0.00', '$21.00 (all-accounts daily cap)']);
});

test('the UTC day boundary: yesterday 23:59:59.999 and tomorrow 00:00:00.000 are out, today 00:00:00.000 and 23:59:59.999 are in', () => {
  const table = makeTable({ ledger_since: '2026-11-01T00:00:00Z' });
  const ledger = [
    row('BH1', 1, '2026-11-22T23:59:59.999Z'),
    row('BH1', 2, '2026-11-23T00:00:00.000Z'),
    row('BH1', 4, '2026-11-23T23:59:59.999Z'),
    row('BH1', 8, '2026-11-24T00:00:00.000Z'),
  ];
  const t = render(table, ledger);
  assert.deepStrictEqual(t.rows[0].slice(2, 4), ['$6.00', '$15.00']);
});

test('ledger_since is inclusive and also bounds today: a row a millisecond earlier is not counted anywhere', () => {
  const table = makeTable({ ledger_since: '2026-11-23T06:00:00Z' });
  const ledger = [
    row('BH1', 1, '2026-11-23T05:59:59.999Z'),
    row('BH1', 2, '2026-11-23T06:00:00.000Z'),
    row('BH1', 4, '2026-11-23T11:00:00Z'),
  ];
  const t = render(table, ledger);
  assert.deepStrictEqual(t.rows[0].slice(2, 4), ['$6.00', '$6.00']);
});

test('an unreadable ledger_since counts every row and says so in the header', () => {
  // The second one fits the time pattern but is not a time (minute 60).
  for (const since of ['not a date', '2026-11-23T01:60:00Z']) {
    const t = render(makeTable({ ledger_since: since }), [row('BH1', 1, '2020-01-01T00:00:00Z')]);
    assert.equal(t.header[3], 'Spent in total since unreadable', since);
    assert.deepStrictEqual(t.rows[0].slice(2, 4), ['$0.00', '$1.00'], since);
  }
});

test('a ledger row that cost $0.00 is readable and adds nothing', () => {
  const t = render(makeTable(), [row('BH1', 0, TODAY)]);
  assert.deepStrictEqual(t.rows, [
    ['BH1', 'API credit (Team)', '$0.00', '$0.00', '$45.00 (daily cap)', 'unknown'],
    ['BH2', 'API credit (Team)', '$0.00', '$0.00', '$45.00 (daily cap)', 'unknown'],
  ]);
});

test('a row timestamp may be an ISO string or a Date; a bare number is unreadable, never guessed', () => {
  const ledger = [
    row('BH1', 1, TODAY),
    row('BH1', 2, new Date('2026-11-23T02:00:00Z')),
    row('BH1', 4, Date.parse('2026-11-23T03:00:00Z')),
  ];
  const t = render(makeTable(), ledger);
  // 1 + 2 count as given; the number row is unreadable and counts at $5.00 against everything.
  assert.deepStrictEqual(t.rows[0].slice(2, 4), ['$8.00', '$8.00']);
  assert.equal(t.rows.at(-1)[1], '1 unreadable row(s), each counted at $5.00');
});

test('epoch seconds are not silently read as 1970 and dropped as older than ledger_since', () => {
  const t = render(makeTable(), [row('BH1', 4, 1795000000)]);
  assert.deepStrictEqual(t.rows[0].slice(2, 4), ['$5.00', '$5.00']);
  assert.equal(t.rows.at(-1)[1], '1 unreadable row(s), each counted at $5.00');
});

test('a real leap day is a readable time', () => {
  const table = makeTable({ ledger_since: '2024-01-01T00:00:00Z' });
  const t = render(table, [row('BH1', 3, '2024-02-29T10:00:00Z')]);
  assert.deepStrictEqual(t.rows[0].slice(2, 4), ['$0.00', '$3.00']);
});

test('a row timestamp may carry a UTC offset and is placed by its UTC moment', () => {
  const ledger = [
    row('BH1', 8, '2026-11-23T08:00:00+07:00'), // 01:00Z today
    row('BH1', 1, '2026-11-23T00:30:00-01:00'), // 01:30Z today
    row('BH1', 4, '2026-11-23T03:00:00+07:00'), // 20:00Z yesterday, before ledger_since
  ];
  const t = render(makeTable(), ledger);
  assert.deepStrictEqual(t.rows[0].slice(2, 4), ['$9.00', '$9.00']);
});

test('the UTC day does not depend on the time zone of the machine', () => {
  const table = makeTable({ ledger_since: '2026-11-01T00:00:00Z' });
  // 20:00Z is already the 24th in Bangkok; 03:00Z is still the 22nd in Los Angeles.
  const ledger = [
    row('BH1', 1, '2026-11-22T20:00:00Z'),
    row('BH1', 2, '2026-11-23T03:00:00Z'),
    row('BH1', 4, '2026-11-23T20:00:00Z'),
    row('BH1', 8, '2026-11-24T03:00:00Z'),
  ];
  const moduleUrl = new URL('./spend-table.mjs', import.meta.url).href;
  const script = [
    `import { renderSpendTable } from ${JSON.stringify(moduleUrl)};`,
    'const [table, ledger, now] = JSON.parse(process.argv[1]);',
    'process.stdout.write(renderSpendTable(table, ledger, now, {}));',
  ].join('\n');
  const under = (tz) => {
    const env = { ...process.env, TZ: tz };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', script, JSON.stringify([table, ledger, NOW])],
      { env, encoding: 'utf8' },
    );
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  };
  const utc = under('UTC');
  assert.deepStrictEqual(parse(utc).rows[0].slice(2, 4), ['$6.00', '$15.00']);
  assert.equal(under('Asia/Bangkok'), utc);
  assert.equal(under('America/Los_Angeles'), utc);
});

// ---------------------------------------------------------------------------
// Arithmetic: integer money, conservative rounding
// ---------------------------------------------------------------------------

test('0.1 + 0.2 is exactly $0.30: no float drift in spend or room', () => {
  const t = render(makeTable(), [row('BH1', 0.1, TODAY), row('BH1', 0.2, TODAY)]);
  assert.deepStrictEqual(t.rows[0].slice(2, 5), ['$0.30', '$0.30', '$44.70 (daily cap)']);
});

test('1.1 + 2.2 is exactly $3.30, not $3.31', () => {
  const t = render(makeTable(), [row('BH1', 1.1, TODAY), row('BH1', 2.2, TODAY)]);
  assert.equal(t.rows[0][2], '$3.30');
});

// In floating point, cost * 1e6 lands just ABOVE a whole number for 4.03, 4.07, 8.05, 8.06, 8.13 and 8.22
// (checked over every 2-decimal value up to 200.00), so rounding up there would show a cent too much.
for (const cost of [0.07, 0.29, 4.35, 1.15, 8.2, 19.99, 100.01, 4.03, 4.07, 8.05, 8.06, 8.13, 8.22]) {
  test(`a single cost of ${cost} is shown as exactly $${cost.toFixed(2)}`, () => {
    const t = render(makeTable({ daily_cap_usd_all: 1000 }), [row('BH1', cost, TODAY)]);
    assert.equal(t.rows[0][2], `$${cost.toFixed(2)}`);
  });
}

test('sub-cent costs round spend up and room down: never less spent, never more room, than the truth', () => {
  const table = makeTable({
    daily_cap_usd_all: 1000,
    accounts: [account('BH1', { daily_cap_usd: 1000, total_cap_usd: 1000, credits: [credit('C', 10)] })],
  });
  const a = render(table, [row('BH1', 1.2345, TODAY, 'C'), row('BH1', 2.3456, TODAY, 'C')]);
  assert.deepStrictEqual(a.rows[0].slice(2, 5), ['$3.59', '$3.59', '$6.41 (credit)']);
  const b = render(
    makeTable({
      daily_cap_usd_all: 1000,
      accounts: [account('BH1', { daily_cap_usd: 1000, total_cap_usd: 1000, credits: [credit('C', 1)] })],
    }),
    [row('BH1', 0.001, TODAY, 'C')],
  );
  assert.deepStrictEqual(b.rows[0].slice(2, 5), ['$0.01', '$0.01', '$0.99 (credit)']);
});

test('a positive cost is never counted as zero, however small', () => {
  const t = render(makeTable({ daily_cap_usd_all: 1000 }), [row('BH1', 0.0000004, TODAY)]);
  assert.deepStrictEqual(t.rows[0].slice(2, 4), ['$0.01', '$0.01']);
});

// For these, limit * 1e6 lands just BELOW a whole number: a limit rounded down without
// allowing for float noise would lose a micro-dollar, and with it the last cent of room.
for (const limit of [2.01, 2.03, 2.05, 2.07, 2.09, 4.02, 4.06, 4.1, 4.14, 4.18, 8.03, 8.04, 8.11, 8.12]) {
  test(`a credit of ${limit} with nothing spent leaves exactly $${limit.toFixed(2)}`, () => {
    assert.equal(roomCell({ allowed: limit }), `$${limit.toFixed(2)} (credit)`);
  });
}

test('a limit is rounded down, never up: 9.9999996 of credit is $9.99 of room, not $10.00', () => {
  assert.equal(roomCell({ allowed: 9.9999996 }), '$9.99 (credit)');
});

test('room never goes below $0.00: one cent short, exactly at, and over the credit', () => {
  const table = makeTable({
    daily_cap_usd_all: 1000,
    accounts: [account('BH1', { daily_cap_usd: 1000, total_cap_usd: 1000, credits: [credit('C', 10)] })],
  });
  const cells = (cost) => render(table, [row('BH1', cost, TODAY, 'C')]).rows[0].slice(2, 5);
  assert.deepStrictEqual(cells(9.99), ['$9.99', '$9.99', '$0.01 (credit)']);
  assert.deepStrictEqual(cells(10), ['$10.00', '$10.00', '$0.00 (credit)']);
  assert.deepStrictEqual(cells(10.01), ['$10.01', '$10.01', '$0.00 (credit)']);
});

// ---------------------------------------------------------------------------
// Room left: each limit on its own, and ties
// ---------------------------------------------------------------------------

function roomCell({ allowed = 100, total = 100, daily = 100, all = 100 }, ledger = []) {
  const table = makeTable({
    daily_cap_usd_all: all,
    accounts: [
      account('BH1', { daily_cap_usd: daily, total_cap_usd: total, credits: [credit('C', allowed)] }),
    ],
  });
  return render(table, ledger).rows[0][4];
}

for (const [limits, expected] of [
  [{ allowed: 5 }, '$5.00 (credit)'],
  [{ total: 7 }, '$7.00 (total cap)'],
  [{ daily: 8 }, '$8.00 (daily cap)'],
  [{ all: 9 }, '$9.00 (all-accounts daily cap)'],
  [{ allowed: 100, total: 3 }, '$3.00 (total cap)'],
  [{ allowed: 10, total: 10, daily: 10, all: 10 }, '$10.00 (credit)'],
  [{ total: 10, daily: 10, all: 10 }, '$10.00 (total cap)'],
  [{ daily: 10, all: 10 }, '$10.00 (daily cap)'],
]) {
  test(`room left for ${JSON.stringify(limits)} is ${expected}`, () => {
    assert.equal(roomCell(limits), expected);
  });
}

for (const [limits, expected] of [
  [{ allowed: 12 }, '$2.00 (credit)'],
  [{ total: 12 }, '$2.00 (total cap)'],
  [{ daily: 12 }, '$2.00 (daily cap)'],
  [{ all: 12 }, '$2.00 (all-accounts daily cap)'],
]) {
  test(`two unreadable ledger rows ($10) count against each limit on its own: ${JSON.stringify(limits)}`, () => {
    assert.equal(roomCell(limits, [null, null]), expected);
  });
}

test('the credit and the total cap count spend on every day, not only today: $60 yesterday and $30 today', () => {
  const ledger = [row('BH1', 60, '2026-11-22T10:00:00Z', 'C'), row('BH1', 30, TODAY, 'C')];
  const common = { ledger_since: '2026-11-20T00:00:00Z', daily_cap_usd_all: 1000 };
  const totalBinds = makeTable({
    ...common,
    accounts: [account('BH1', { daily_cap_usd: 1000, total_cap_usd: 100, credits: [credit('C', 1000)] })],
  });
  assert.deepStrictEqual(render(totalBinds, ledger).rows[0].slice(2, 5), [
    '$30.00',
    '$90.00',
    '$10.00 (total cap)',
  ]);
  const creditBinds = makeTable({
    ...common,
    accounts: [account('BH1', { daily_cap_usd: 1000, total_cap_usd: 1000, credits: [credit('C', 100)] })],
  });
  assert.deepStrictEqual(render(creditBinds, ledger).rows[0].slice(2, 5), [
    '$30.00',
    '$90.00',
    '$10.00 (credit)',
  ]);
});

test('the daily caps count only today: $40 spent yesterday leaves today whole', () => {
  const table = makeTable({ ledger_since: '2026-11-20T00:00:00Z' });
  const t = render(table, [row('BH1', 40, '2026-11-22T10:00:00Z')]);
  assert.deepStrictEqual(t.rows[0].slice(2, 5), ['$0.00', '$40.00', '$45.00 (daily cap)']);
  assert.equal(t.rows[1][4], '$45.00 (daily cap)');
});

test('the all-accounts daily cap counts every account, including one that is not in the table', () => {
  const ledger = [
    row('BH1', 5, TODAY),
    row('BH2', 30, TODAY),
    row('GHOST', 5, TODAY, 'API credit (Team)'),
  ];
  const t = render(makeTable(), ledger);
  assert.equal(t.rows[0][4], '$5.00 (all-accounts daily cap)');
  assert.equal(t.rows[1][4], '$5.00 (all-accounts daily cap)');
});

test('account caps use the whole account, not only the credit on the row', () => {
  const table = makeTable({
    daily_cap_usd_all: 1000,
    accounts: [
      account('BH1', {
        daily_cap_usd: 200,
        total_cap_usd: 150,
        credits: [credit('C1', 100), credit('C2', 100)],
      }),
    ],
  });
  const t = render(table, [row('BH1', 60, TODAY, 'C1'), row('BH1', 60, TODAY, 'C2')]);
  assert.deepStrictEqual(t.rows[0].slice(1, 5), ['C1', '$60.00', '$60.00', '$30.00 (total cap)']);
  assert.deepStrictEqual(t.rows[1].slice(1, 5), ['C2', '$60.00', '$60.00', '$30.00 (total cap)']);
});

test('the daily cap also uses the whole account: 60 + 60 spent today against a daily cap of 100', () => {
  const table = makeTable({
    daily_cap_usd_all: 1000,
    accounts: [
      account('BH1', {
        daily_cap_usd: 100,
        total_cap_usd: 1000,
        credits: [credit('C1', 1000), credit('C2', 1000)],
      }),
    ],
  });
  const t = render(table, [row('BH1', 60, TODAY, 'C1'), row('BH1', 60, TODAY, 'C2')]);
  assert.equal(t.rows[0][4], '$0.00 (daily cap)');
  assert.equal(t.rows[1][4], '$0.00 (daily cap)');
});

test('an account with no credits keeps a (none) row whose room comes from its caps', () => {
  const table = makeTable({
    accounts: [account('CURSOR', { daily_cap_usd: 0, total_cap_usd: 0, credits: [] })],
  });
  const t = render(table, [], { CURSOR: 'skipped: not wired yet' });
  assert.deepStrictEqual(t.rows, [
    ['CURSOR', '(none)', '$0.00', '$0.00', '$0.00 (total cap)', 'skipped: not wired yet'],
  ]);
});

// ---------------------------------------------------------------------------
// Ledger rows that match no row, and rows that cannot be read
// ---------------------------------------------------------------------------

test('ledger rows for an unknown credit or account get their own row and still count against the caps', () => {
  const ledger = [
    row('BH1', 3, TODAY, 'Old credit'),
    row('GHOST', 4, TODAY),
  ];
  const t = render(makeTable(), ledger);
  assert.deepStrictEqual(t.rows, [
    ['BH1', 'API credit (Team)', '$0.00', '$0.00', '$38.00 (all-accounts daily cap)', 'unknown'],
    ['BH2', 'API credit (Team)', '$0.00', '$0.00', '$38.00 (all-accounts daily cap)', 'unknown'],
    ['(not in table)', '2 ledger row(s)', '$7.00', '$7.00', 'n/a', 'n/a'],
  ]);
});

test('an unmatched ledger row still counts against its own account caps, not only the all-accounts cap', () => {
  const t = render(makeTable({ daily_cap_usd_all: 1000 }), [row('BH1', 40, TODAY, 'Old credit')]);
  assert.equal(t.rows[0][4], '$5.00 (daily cap)');
  assert.equal(t.rows[1][4], '$45.00 (daily cap)');
});

test('the (not in table) row splits today from the total', () => {
  const table = makeTable({ ledger_since: '2026-11-20T00:00:00Z' });
  const t = render(table, [row('GHOST', 3, TODAY), row('GHOST', 4, '2026-11-22T10:00:00Z')]);
  assert.deepStrictEqual(t.rows.at(-1), ['(not in table)', '2 ledger row(s)', '$3.00', '$7.00', 'n/a', 'n/a']);
});

test('a credit that cannot be read never matches a ledger row whose credit is literally named "null"', () => {
  const table = makeTable({ accounts: [account('BH1', { credits: [{ allowed_usd: 5 }] })] });
  const t = render(table, [row('BH1', 2, TODAY, 'null')]);
  assert.deepStrictEqual(t.rows.at(-1), ['(not in table)', '1 ledger row(s)', '$2.00', '$2.00', 'n/a', 'n/a']);
});

test('rows of an account with no credits are listed as not in the table', () => {
  const table = makeTable({ accounts: [account('CURSOR', { credits: [] })] });
  const t = render(table, [row('CURSOR', 2, TODAY)]);
  assert.deepStrictEqual(t.rows.at(-1), ['(not in table)', '1 ledger row(s)', '$2.00', '$2.00', 'n/a', 'n/a']);
});

const GOOD = row('BH1', 1, TODAY);
const BAD_ROWS = [
  null,
  undefined,
  'text',
  42,
  {},
  { ...GOOD, account: '' },
  { ...GOOD, account: 7 },
  { ...GOOD, credit: '' },
  { ...GOOD, credit: null },
  { ...GOOD, costUsd: Number.NaN },
  { ...GOOD, costUsd: -1 },
  { ...GOOD, costUsd: '1' },
  { ...GOOD, costUsd: Number.POSITIVE_INFINITY },
  { ...GOOD, costUsd: 1e300 },
  { ...GOOD, at: 'not a date' },
  { ...GOOD, at: '2026-13-01T00:00:00Z' },
  { ...GOOD, at: undefined },
  { ...GOOD, at: Number.NaN },
  { ...GOOD, at: new Date('nope') },
  // Strings Date.parse would accept but that are not ISO 8601 times.
  { ...GOOD, at: 'Nov 23 2026 01:00 UTC' },
  { ...GOOD, at: '2026-11-23 01:00:00Z' },
  { ...GOOD, at: ' 2026-11-23T01:00:00Z' },
  { ...GOOD, at: '1795000000000' },
  // Date.parse moves these onto another day, or reads them in the machine's local time.
  { ...GOOD, at: '2026-11-31T01:00:00Z' },
  { ...GOOD, at: '2026-02-30T00:00:00Z' },
  { ...GOOD, at: '2026-02-29T00:00:00Z' },
  { ...GOOD, at: '2026-11-23T24:00:00Z' },
  { ...GOOD, at: '2026-11-23T01:00:00' },
  // A year below 100 is read as 19xx by Date.UTC, so it would be placed in 1926 and dropped as old.
  { ...GOOD, at: '0026-11-23T01:00:00Z' },
  // A bare number could be seconds or milliseconds.
  { ...GOOD, at: 1795000000 },
  { ...GOOD, at: 1795000000000 },
];

for (const [index, bad] of BAD_ROWS.entries()) {
  test(`unreadable ledger row #${index} is reported, never dropped`, () => {
    const t = render(makeTable(), [bad]);
    assert.deepStrictEqual(t.rows.at(-1), [
      '(ledger)',
      '1 unreadable row(s), each counted at $5.00',
      'unreadable',
      'unreadable',
      'n/a',
      'unreadable',
    ]);
  });
}

test('an unreadable ledger row counts at the largest per-review cap against every account and credit', () => {
  const t = render(makeTable(), [null, 'x']);
  assert.deepStrictEqual(t.rows.slice(0, 2), [
    ['BH1', 'API credit (Team)', '$10.00', '$10.00', '$35.00 (daily cap)', 'unknown'],
    ['BH2', 'API credit (Team)', '$10.00', '$10.00', '$35.00 (daily cap)', 'unknown'],
  ]);
  assert.equal(t.rows.at(-1)[1], '2 unreadable row(s), each counted at $5.00');
});

test('for the all-accounts cap an unreadable row counts once, not once per account', () => {
  const t = render(makeTable({ daily_cap_usd_all: 12 }), [null, null]);
  assert.equal(t.rows[0][4], '$2.00 (all-accounts daily cap)');
  assert.equal(t.rows[1][4], '$2.00 (all-accounts daily cap)');
});

test('the cost counted for an unreadable row can be set, and a bad setting falls back to $5.00', () => {
  const custom = render(makeTable(), [null], {}, { unreadableRowCostUsd: 1.5 });
  assert.equal(custom.rows[0][2], '$1.50');
  assert.equal(custom.rows.at(-1)[1], '1 unreadable row(s), each counted at $1.50');
  // Zero would switch the rule off, so it falls back like any other unusable value.
  for (const bad of [Number.NaN, -1, '3', null, Number.POSITIVE_INFINITY, 0]) {
    const t = render(makeTable(), [null], {}, { unreadableRowCostUsd: bad });
    assert.equal(t.rows[0][2], '$5.00', `fallback for ${String(bad)}`);
  }
});

for (const ledger of [null, undefined, 'rows', {}, 5]) {
  test(`a ledger that is not a list (${JSON.stringify(ledger) ?? 'undefined'}) shows every spend and room as unreadable`, () => {
    const t = render(makeTable(), ledger, { BH1: 'used' });
    assert.deepStrictEqual(t.rows[0], [
      'BH1',
      'API credit (Team)',
      'unreadable',
      'unreadable',
      'unreadable',
      'used',
    ]);
    assert.deepStrictEqual(t.rows.at(-1), [
      '(ledger)',
      'unreadable',
      'unreadable',
      'unreadable',
      'n/a',
      'unreadable',
    ]);
  });
}

// ---------------------------------------------------------------------------
// Table entries that cannot be read
// ---------------------------------------------------------------------------

const U = 'unreadable';

for (const table of [null, undefined, 'x', 5, {}, { accounts: 'x' }]) {
  test(`a table that is not readable (${JSON.stringify(table) ?? 'undefined'}) gives one unreadable row`, () => {
    const t = render(table, []);
    assert.deepStrictEqual(t.rows, [['(table)', U, U, U, U, U]]);
    assert.equal(t.header[3], 'Spent in total since unreadable');
  });
}

test('an account entry that is not an object, or has no label, is one unreadable row numbered from 1', () => {
  const noLabel = { ...account('X'), label: undefined };
  const t = render(makeTable({ accounts: [null, 'x', 5, noLabel, account('BH1')] }), []);
  assert.deepStrictEqual(
    t.rows.slice(0, 4),
    [1, 2, 3, 4].map((n) => [`(account #${n})`, U, U, U, U, U]),
  );
  assert.equal(t.rows[4][0], 'BH1');
});

test('credits that are not a list make one unreadable row for the account', () => {
  const t = render(makeTable({ accounts: [account('BH1', { credits: 'nope' })] }), [], { BH1: 'used' });
  assert.deepStrictEqual(t.rows, [['BH1', U, U, U, U, 'used']]);
});

test('an unreadable credit entry is a row of its own and does not hide the readable ones', () => {
  const table = makeTable({
    accounts: [account('BH1', { credits: [null, credit('ok', 10), { allowed_usd: 5 }] })],
  });
  const t = render(table, [], { BH1: 'used' });
  assert.equal(t.rows.length, 3);
  assert.deepStrictEqual(t.rows[0], ['BH1', U, U, U, U, 'used']);
  assert.deepStrictEqual(t.rows[1].slice(0, 2), ['BH1', 'ok']);
  assert.deepStrictEqual(t.rows[2], ['BH1', U, U, U, U, 'used']);
});

for (const [name, patch] of [
  ['allowed_usd as a string', { credits: [credit('C', '480')] }],
  ['allowed_usd negative', { credits: [credit('C', -1)] }],
  ['allowed_usd too large to hold exactly', { credits: [credit('C', 1e300)] }],
  ['allowed_usd missing', { credits: [{ name: 'C' }] }],
  ['daily_cap_usd missing', { daily_cap_usd: undefined }],
  ['daily_cap_usd NaN', { daily_cap_usd: Number.NaN }],
  ['total_cap_usd as a string', { total_cap_usd: '480' }],
  ['total_cap_usd negative', { total_cap_usd: -5 }],
]) {
  test(`${name}: spend is still shown, room left is unreadable`, () => {
    const patched = { credits: [credit('C', 480)], ...patch };
    const t = render(makeTable({ accounts: [account('BH1', patched)] }), [row('BH1', 1, TODAY, 'C')]);
    assert.equal(t.rows[0][2], '$1.00');
    assert.equal(t.rows[0][4], U);
  });
}

test('a missing daily_cap_usd_all makes every room unreadable', () => {
  const t = render(makeTable({ daily_cap_usd_all: undefined }), []);
  assert.deepStrictEqual(
    t.rows.map((r) => r[4]),
    [U, U],
  );
});

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

test('status comes from a plain object or a Map; a missing or non-text status is "unknown"', () => {
  const fromObject = render(makeTable(), [], { BH1: 'used', BH2: 7 });
  assert.deepStrictEqual(
    fromObject.rows.map((r) => r[5]),
    ['used', 'unknown'],
  );
  const fromMap = render(makeTable(), [], new Map([['BH1', 'skipped: disabled']]));
  assert.deepStrictEqual(
    fromMap.rows.map((r) => r[5]),
    ['skipped: disabled', 'unknown'],
  );
  for (const none of [undefined, null, 'x', 5]) {
    const t = render(makeTable(), [], none);
    assert.deepStrictEqual(
      t.rows.map((r) => r[5]),
      ['unknown', 'unknown'],
    );
  }
  const empty = render(makeTable(), [], { BH1: '' });
  assert.equal(empty.rows[0][5], 'unknown');
});

test('a status shows on every credit row of its account', () => {
  const table = makeTable({
    accounts: [account('BH1', { credits: [credit('C1', 10), credit('C2', 10)] })],
  });
  const t = render(table, [], { BH1: 'skipped: daily cap' });
  assert.deepStrictEqual(
    t.rows.map((r) => r[5]),
    ['skipped: daily cap', 'skipped: daily cap'],
  );
});

// ---------------------------------------------------------------------------
// The clock
// ---------------------------------------------------------------------------

test('now may be a Date, epoch milliseconds or an ISO string, and means the same moment', () => {
  const ledger = [row('BH1', 1, TODAY)];
  const iso = renderSpendTable(makeTable(), ledger, NOW, {});
  assert.equal(renderSpendTable(makeTable(), ledger, new Date(NOW), {}), iso);
  assert.equal(renderSpendTable(makeTable(), ledger, Date.parse(NOW), {}), iso);
});

test('a now that is not a moment is a caller bug and throws a TypeError', () => {
  const outOfRange = [1e20, 8.64e15 + 1, -8.64e15 - 1];
  const notRealTimes = ['2026-11-31T01:00:00Z', '2026-11-23T01:00:00', '2026-11-23T24:00:00Z'];
  for (const bad of [
    undefined,
    null,
    'yesterday',
    '2026-11-23',
    Number.NaN,
    new Date('nope'),
    {},
    ...outOfRange,
    ...notRealTimes,
  ]) {
    assert.throws(() => renderSpendTable(makeTable(), [], bad, {}), TypeError, String(bad));
  }
});

// ---------------------------------------------------------------------------
// What may appear in the output
// ---------------------------------------------------------------------------

// The random part of a real key holds letters, digits, hyphens and underscores. Each fake
// carries all of them, and `tail` is a run that must not survive masking: a mask that stops
// at the first hyphen or underscore would leave it behind.
const tailOf = (ch) => ch.repeat(8) + '-' + ch.repeat(8) + '_' + ch.repeat(8) + '9';
const FAKE_SECRETS = [
  { fake: 'sk-' + 'ant-' + 'api03-' + tailOf('x'), tail: 'x'.repeat(8) },
  { fake: 'gh' + 'p_' + tailOf('y'), tail: 'y'.repeat(8) },
  { fake: 'gh' + 's_' + tailOf('z'), tail: 'z'.repeat(8) },
  { fake: 'gh' + 'o_' + tailOf('w'), tail: 'w'.repeat(8) },
  { fake: 'gh' + 'u_' + tailOf('t'), tail: 't'.repeat(8) },
  { fake: 'gh' + 'r_' + tailOf('s'), tail: 's'.repeat(8) },
  { fake: 'github' + '_pat_' + tailOf('v'), tail: 'v'.repeat(8) },
  { fake: '-----' + 'BEGIN PRIVATE KEY-----', tail: null },
];
const KEY_SHAPE = new RegExp(
  [
    'sk-' + 'ant-',
    'gh' + 'p_',
    'gh' + 's_',
    'gh' + 'o_',
    'gh' + 'u_',
    'gh' + 'r_',
    'github' + '_pat_',
    '-----' + 'BEGIN',
  ].join('|'),
);

for (const [index, { fake, tail }] of FAKE_SECRETS.entries()) {
  test(`a key-shaped string #${index} in a label, credit name or status is masked, tail included`, () => {
    const table = makeTable({
      accounts: [account(`L${fake}`, { credits: [credit(`C ${fake}`, 10)], secret_name: fake })],
    });
    const md = renderSpendTable(table, [], NOW, { [`L${fake}`]: `skipped: ${fake} and more` });
    assert.equal(KEY_SHAPE.test(md), false);
    assert.equal(md.includes('[redacted]'), true);
    assert.equal(md.includes(fake), false);
    if (tail !== null) assert.equal(md.includes(tail), false);
    assert.equal(md.includes(' and more'), true, 'the text after the token is kept');
  });
}

test('secret_name values are never printed, but a secret NAME in a status survives as text', () => {
  const md = renderSpendTable(makeTable(), [], NOW, {
    BH1: 'skipped: no key (ANTHROPIC_API_KEY_CI_REVIEW_BH1)',
  });
  const t = parse(md);
  assert.equal(t.rows[0][5], 'skipped: no key (ANTHROPIC_API_KEY_CI_REVIEW_BH1)');
  assert.equal(md.split('ANTHROPIC_API_KEY_CI_REVIEW_BH2').length, 1);
});

test('cell text cannot break the table: pipes are escaped, line breaks collapse', () => {
  const table = makeTable({ accounts: [account('BH1', { credits: [credit('a|b\nc  d', 10)] })] });
  const t = render(table, []);
  assert.equal(t.rows[0][1], 'a\\|b c d');
  assert.equal(t.rows.length, 1);
});

test('a cell is cut at 120 characters with "..."; 120 characters stay whole', () => {
  const whole = render(makeTable(), [], { BH1: 'x'.repeat(120) });
  assert.equal(whole.rows[0][5], 'x'.repeat(120));
  const cut = render(makeTable(), [], { BH1: 'x'.repeat(121) });
  assert.equal(cut.rows[0][5], 'x'.repeat(117) + '...');
});
