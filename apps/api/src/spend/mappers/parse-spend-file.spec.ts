import { readFileSync } from 'node:fs';
import path from 'node:path';

import { SPEND_MAX_UPLOAD_BYTES } from '@gogocash/contracts';

import { parseSpendFile } from './parse-spend-file';

const FIXTURES = path.resolve(__dirname, '../fixtures');

describe('parseSpendFile', () => {
  it('maps the official MeowJot sample (Buddhist dates, signed baht)', () => {
    const buf = readFileSync(path.join(FIXTURES, 'meowjot-export-sample.csv'));
    const result = parseSpendFile(buf, 'Export_sample.csv');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.mapper).toBe('meowjot');
    expect(result.rows[0]).toMatchObject({
      occurred_on: '2025-12-01',
      type: 'expense',
      amount_minor: 29000,
      category: 'อาหาร',
      merchant: 'บริษัท สบาย สบาย จำกัด',
    });
    expect(result.rows.find((row) => row.type === 'income')?.amount_minor).toBe(
      200000,
    );
    const expensePlusIncome = 29000 + 23000 + 2000 + 100000 + 200000 + 35000;
    expect(result.file_sum_minor).toBe(expensePlusIncome);
    expect(result.parsed_sum_minor).toBe(expensePlusIncome);
  });

  it('maps a Spendee CSV and excludes transfers from the pie sum', () => {
    const buf = readFileSync(path.join(FIXTURES, 'spendee-th-sample.csv'));
    const result = parseSpendFile(buf, 'spendee.csv');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.mapper).toBe('spendee');
    expect(result.rows).toHaveLength(3);
    expect(result.rows[2].type).toBe('transfer');
    expect(result.file_sum_minor).toBe(12050 + 100000);
    expect(result.parsed_sum_minor).toBe(12050 + 100000);
  });

  it('rejects an unknown header set', () => {
    const buf = Buffer.from('foo,bar\n1,2\n', 'utf8');
    expect(parseSpendFile(buf)).toEqual({
      ok: false,
      error_code: 'UNKNOWN_MAPPER',
    });
  });

  it('rejects a file larger than the Mongo job payload cap', () => {
    const buf = Buffer.alloc(SPEND_MAX_UPLOAD_BYTES + 1, 97);
    expect(parseSpendFile(buf)).toEqual({
      ok: false,
      error_code: 'TOO_LARGE',
    });
  });

  it('rejects a Buddhist date that cannot be calendared', () => {
    const csv =
      'วันที่,ประเภท,หมวดหมู่,จำนวน\n32/13/2568,รายจ่าย,อาหาร,-10\n';
    expect(parseSpendFile(Buffer.from(csv, 'utf8'))).toEqual({
      ok: false,
      error_code: 'BAD_DATE',
    });
  });
});
