import { ADMIN_V2_CONVERSION_EXPORT_COLUMNS } from '@gogocash/contracts';

import {
  CONVERSION_EXPORT_PROJECTION,
  renderConversionCsv,
  type ConversionExportRow,
} from './conversion-export';

/*
 * #4364 (BE-23): the conversion list CSV, cell by cell. The header is the
 * contract's column list; money is cut to 2 decimals, never rounded; a paid
 * row reads as approved; the member's User ID loses the `user_id:` prefix the
 * stored `aff_sub1` carries; every cell goes through the shared `csvCell`.
 */

const BOM = '﻿';
const HEADER = ADMIN_V2_CONVERSION_EXPORT_COLUMNS.join(',');

const ROW: ConversionExportRow = {
  conversion_id: 600101,
  datetime_conversion: new Date('2026-10-27T08:15:00.000Z'),
  offer_name: 'Shopee TH',
  offer_id: 5005,
  merchant_id: 103851,
  market: 'TH',
  aff_sub1: 'user_id:665f0c0ffee0000000000001',
  adv_sub1: '250927ABCD1234',
  adv_sub2: '',
  adv_sub3: undefined,
  adv_sub4: null,
  currency: 'THB',
  sale_amount: 1290.5,
  payout: 64.529999,
  payoutNew: 51.6199,
  conversion_status: 'approved',
};

/** The data lines of a file, without the byte-order mark and the header. */
function lines(csv: string): string[] {
  expect(csv.startsWith(BOM)).toBe(true);
  expect(csv.endsWith('\n')).toBe(true);
  const [header, ...rest] = csv.slice(BOM.length, -1).split('\n');
  expect(header).toBe(HEADER);
  return rest;
}

/** One cell of the first data line, by its contract column name. */
function cell(row: ConversionExportRow, column: string): string {
  const [line] = lines(renderConversionCsv([row]));
  return line.split(',')[
    ADMIN_V2_CONVERSION_EXPORT_COLUMNS.indexOf(column as never)
  ];
}

describe('renderConversionCsv (#4364)', () => {
  it('writes the byte-order mark, the contract header and a trailing newline, even with no rows', () => {
    expect(renderConversionCsv([])).toBe(`${BOM}${HEADER}\n`);
  });

  it('writes one line per row, in the contract column order', () => {
    expect(lines(renderConversionCsv([ROW]))).toEqual([
      '600101,2026-10-27T08:15:00.000Z,Shopee TH,5005,103851,TH,665f0c0ffee0000000000001,250927ABCD1234,,,,THB,1290.50,64.52,51.61,approved',
    ]);
  });

  it('keeps the order it is given (the service reads newest first)', () => {
    const older = { ...ROW, conversion_id: 1 };
    const newer = { ...ROW, conversion_id: 2 };
    const ids = lines(renderConversionCsv([newer, older])).map(
      (line) => line.split(',')[0],
    );
    expect(ids).toEqual(['2', '1']);
  });

  it.each([
    [24.958, '24.95'],
    [97.87000000000012, '97.87'],
    [6.37, '6.37'],
    [0.1 + 0.2, '0.30'],
    [1290.5, '1290.50'],
    [-3.256, '-3.25'],
    [0, '0.00'],
    ['12.349', '12.34'],
  ])('cuts the amount %p to %p, never rounding', (amount, text) => {
    for (const [field, column] of [
      ['sale_amount', 'sale_amount'],
      ['payout', 'commission'],
      ['payoutNew', 'member_cashback'],
    ] as const) {
      expect(cell({ ...ROW, [field]: amount }, column)).toBe(text);
    }
  });

  it.each([undefined, null, '', 'n/a', Number.NaN, Number.POSITIVE_INFINITY])(
    'leaves an amount it cannot read (%p) blank instead of inventing 0.00',
    (amount) => {
      expect(cell({ ...ROW, payoutNew: amount }, 'member_cashback')).toBe('');
    },
  );

  it.each([
    ['paid', 'approved'],
    ['  PAID ', 'approved'],
    ['Approved', 'approved'],
    ['pending', 'pending'],
    ['rejected', 'rejected'],
    [undefined, ''],
  ])('writes the stored status %p as %p', (stored, written) => {
    expect(cell({ ...ROW, conversion_status: stored }, 'status')).toBe(written);
  });

  it.each([
    ['user_id:665f0c0ffee0000000000001', '665f0c0ffee0000000000001'],
    [' user_id:665f0c0ffee0000000000002 ', '665f0c0ffee0000000000002'],
    ['665f0c0ffee0000000000003', '665f0c0ffee0000000000003'],
    ['user_id:guest', 'guest'],
    [undefined, ''],
    [{ not: 'text' }, ''],
  ])('writes the member User ID of %p as %p', (stored, written) => {
    expect(cell({ ...ROW, aff_sub1: stored }, 'member_user_id')).toBe(written);
  });

  it.each([
    [new Date('2026-10-27T08:15:00.000Z'), '2026-10-27T08:15:00.000Z'],
    ['2026-10-27T15:15:00+07:00', '2026-10-27T08:15:00.000Z'],
    [new Date('not a date'), ''],
    ['not a date', ''],
    [undefined, ''],
  ])('writes the conversion time %p as UTC ISO 8601 %p', (stored, written) => {
    expect(cell({ ...ROW, datetime_conversion: stored }, 'converted_at')).toBe(
      written,
    );
  });

  it('guards a would-be formula and quotes a comma or a quote, through csvCell', () => {
    const [line] = lines(
      renderConversionCsv([
        {
          ...ROW,
          offer_name: '=HYPERLINK("http://x")',
          adv_sub1: 'Agoda, Thailand',
          adv_sub2: '@SUM(1)',
        },
      ]),
    );
    expect(line).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(line).toContain('"Agoda, Thailand"');
    expect(line).toContain(`'@SUM(1)`);
  });

  it('has no name, email or phone column, and never writes a field the row carries beyond the columns', () => {
    expect(HEADER).not.toMatch(/name|email|phone/i);
    const csv = renderConversionCsv([
      {
        ...ROW,
        email: 'ann@example.com',
        phoneNumber: '0812345678',
        firstName: 'Ann',
      } as ConversionExportRow,
    ]);
    expect(csv).not.toMatch(/ann@example\.com|0812345678|Ann\b/);
  });

  it('reads only the fields the columns need from the database, and no contact detail', () => {
    expect(Object.keys(CONVERSION_EXPORT_PROJECTION).sort()).toEqual(
      [
        '_id',
        'conversion_id',
        'datetime_conversion',
        'offer_name',
        'offer_id',
        'merchant_id',
        'market',
        'aff_sub1',
        'adv_sub1',
        'adv_sub2',
        'adv_sub3',
        'adv_sub4',
        'currency',
        'sale_amount',
        'payout',
        'payoutNew',
        'conversion_status',
      ].sort(),
    );
    expect(CONVERSION_EXPORT_PROJECTION._id).toBe(0);
  });
});
