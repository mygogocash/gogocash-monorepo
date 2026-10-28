import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mapListCheckToWalletTxRows } from '../../../app/src/api/walletTransactions';
import { selectAwaitingPayoutCorrections } from '../../../app/src/withdraw/payoutDetailCorrection';
import { MEMBER_WITHDRAW_FIELDS, toMemberListCheck } from './member-withdraw';
import {
  STAFF_ONLY_WITHDRAW_FIELDS,
  storedListCheck,
} from 'src/test-support/stored-withdraw';

/*
 * The member withdraw allowlist is a cross-app contract. The customer app
 * reads withdraw rows as untyped records in three places, so a field the app
 * reads but the allowlist drops would not fail loudly: the wallet would show
 * a blank bank line, the correction panel an empty note, the support picker no
 * date. Asserted against the app source on both sides for that reason, and
 * the two pure app mappers are run on the payload before and after projection.
 */

// apps/api/src/withdraw -> repo root
const repoRoot = resolve(__dirname, '../../../..');

function appSource(path: string): string {
  return readFileSync(resolve(repoRoot, path), 'utf8');
}

const walletTransactionsSource = appSource(
  'apps/app/src/api/walletTransactions.ts',
);
const payoutCorrectionSource = appSource(
  'apps/app/src/withdraw/payoutDetailCorrection.ts',
);
const supportPickerSource = appSource(
  'apps/app/src/screens/v2/activity/support/supportContextOptions.ts',
);

/** Source of one top-level function, from its signature to its closing brace. */
function functionBody(source: string, signature: string): string {
  const start = source.indexOf(signature);
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf('\n}\n', start);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

/** Every `<variable>.<field>` read in a body. */
function fieldsRead(body: string, variable: string): string[] {
  const pattern = new RegExp(`\\b${variable}\\.([A-Za-z_]+)`, 'g');
  return [...new Set([...body.matchAll(pattern)].map((match) => match[1]))];
}

/** Field names declared on `export type <name> = { ... }`. */
function typeFields(source: string, name: string): string[] {
  const start = source.indexOf(`export type ${name} = {`);
  expect(start).toBeGreaterThan(-1);
  const body = source.slice(start, source.indexOf('\n};', start));
  return [...body.matchAll(/^\s+([A-Za-z_]+)\??:/gm)].map((match) => match[1]);
}

/** The withdraw fields the wallet feed reads (`mapWithdraw` + its helper). */
function walletFeedFields(): string[] {
  return [
    ...fieldsRead(
      functionBody(walletTransactionsSource, 'function mapWithdraw('),
      'w',
    ),
    ...fieldsRead(
      functionBody(walletTransactionsSource, 'function withdrawDestination('),
      'w',
    ),
  ];
}

function correctionPanelFields(): string[] {
  return fieldsRead(
    functionBody(
      payoutCorrectionSource,
      'export function selectAwaitingPayoutCorrections(',
    ),
    'row',
  );
}

function supportPickerFields(): string[] {
  return fieldsRead(
    functionBody(
      supportPickerSource,
      'export function parseWithdrawalOptions(',
    ),
    'row',
  );
}

/** A payload as the app receives it: through JSON, as on the wire. */
function overTheWire<T>(value: T): unknown {
  return JSON.parse(JSON.stringify(value));
}

describe('member withdraw > customer app contract', () => {
  const allowed: readonly string[] = MEMBER_WITHDRAW_FIELDS;

  it('keeps every withdraw field the wallet feed reads', () => {
    const fields = walletFeedFields();

    expect(fields).toEqual(
      expect.arrayContaining(['amount_net', 'status', 'account_number']),
    );
    for (const field of fields) expect(allowed).toContain(field);
  });

  it('keeps every withdraw field the bank-details correction panel reads', () => {
    const fields = correctionPanelFields();

    expect(fields).toEqual(
      expect.arrayContaining([
        'payout_correction_fields',
        'payout_correction_note',
        'payout_correction_expires_at',
      ]),
    );
    for (const field of fields) expect(allowed).toContain(field);
  });

  it('keeps every withdraw field the support chat picker reads', () => {
    const fields = supportPickerFields();

    expect(fields).toEqual(expect.arrayContaining(['_id', 'status']));
    for (const field of fields) expect(allowed).toContain(field);
  });

  it('keeps no withdraw field that no app reader uses', () => {
    const read = new Set([
      ...walletFeedFields(),
      ...correctionPanelFields(),
      ...supportPickerFields(),
    ]);

    expect([...read].sort()).toEqual([...allowed].sort());
  });

  it('never lists an admin-only or internal withdraw field', () => {
    for (const field of STAFF_ONLY_WITHDRAW_FIELDS) {
      expect(allowed).not.toContain(field);
    }
  });

  it('passes through every list-check key the app type ListCheckResponse declares', () => {
    const declared = typeFields(walletTransactionsSource, 'ListCheckResponse');
    const full = storedListCheck();
    const member = toMemberListCheck(full) as Record<string, unknown>;

    expect(declared).toEqual(
      expect.arrayContaining([
        'withdrawList',
        'allConversions',
        'totalsByStatusAndCurrency',
        'withdrawSumThbApproved',
      ]),
    );
    for (const key of declared) {
      if (key === 'withdrawList') continue;
      expect(member[key]).toBe(full[key as keyof typeof full]);
    }
  });
});

describe('member withdraw > the app shows identical numbers after projection', () => {
  const full = storedListCheck();
  const before = overTheWire(full);
  const after = overTheWire(toMemberListCheck(full));

  it('wallet feed rows: same rows, amounts, currencies, statuses and dates', () => {
    const rowsBefore = mapListCheckToWalletTxRows(before);
    const rowsAfter = mapListCheckToWalletTxRows(after);

    expect(rowsBefore.filter((row) => row.kind === 'withdraw')).toHaveLength(3);
    expect(rowsAfter).toEqual(rowsBefore);
    expect(
      rowsAfter
        .filter((row) => row.kind === 'withdraw')
        .map((row) => [row.amount, row.currency, row.status]),
    ).toEqual([
      ['-1,230.25', 'THB', 'pending'],
      ['-12.25', 'USDT', 'success'],
      ['-499.99', 'THB', 'pending'],
    ]);
  });

  it('bank-details correction panel: same row, amount and admin note', () => {
    const correctionsBefore = selectAwaitingPayoutCorrections(before);
    const correctionsAfter = selectAwaitingPayoutCorrections(after);

    expect(correctionsBefore).toHaveLength(1);
    expect(correctionsAfter).toEqual(correctionsBefore);
    expect(correctionsAfter[0]).toMatchObject({
      amountNet: 1230.25,
      note: 'The account number does not match the name on the account.',
      fields: ['account_number'],
    });
  });

  it('bank-details correction panel: the deadline survives the projection (#3473)', () => {
    const [correction] = selectAwaitingPayoutCorrections(after);

    expect(correction.expiresAt).toBe('2026-10-18T17:00:00.000Z');
  });

  it('wallet summary totals: identical figures', () => {
    const summaryKeys = [
      'totalsByStatusAndCurrency',
      'withdrawSumThbApproved',
      'withdrawSumThbPending',
      'withdrawSumUsdApproved',
      'withdrawSumUsdPending',
      'withdrawSumByCurrency',
      // The figures that make the wallet add up reach the member unchanged.
      'withdrawFeeSumThbApproved',
      'withdrawSumThbInProgress',
      'walletAdjustmentSumThb',
    ];
    const beforeRecord = before as Record<string, unknown>;
    const afterRecord = after as Record<string, unknown>;
    for (const key of summaryKeys) {
      expect(afterRecord[key]).toEqual(beforeRecord[key]);
    }
  });
});
