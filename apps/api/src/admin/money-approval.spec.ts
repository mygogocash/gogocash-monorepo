import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  ACCOUNTANT_ONLY_APPROVAL_ENV,
  isAccountantOnlyApproval,
} from './money-approval';

const API_ROOT = resolve(__dirname, '../..');
const REPO_ROOT = resolve(API_ROOT, '../..');

describe('WITHDRAW_APPROVAL_ACCOUNTANT_ONLY (#3113)', () => {
  it('turns on for the literal 1 only', () => {
    expect(
      isAccountantOnlyApproval({ [ACCOUNTANT_ONLY_APPROVAL_ENV]: '1' }),
    ).toBe(true);
    for (const value of [
      undefined,
      '',
      '0',
      'true',
      'TRUE',
      'on',
      ' 1',
      '1 ',
    ]) {
      expect({
        value,
        on: isAccountantOnlyApproval(
          value === undefined ? {} : { [ACCOUNTANT_ONLY_APPROVAL_ENV]: value },
        ),
      }).toEqual({ value, on: false });
    }
  });

  it('is documented blank (default off) in apps/api/.env.example', () => {
    const text = readFileSync(join(API_ROOT, '.env.example'), 'utf8');
    expect(text).toMatch(new RegExp(`^${ACCOUNTANT_ONLY_APPROVAL_ENV}=$`, 'm'));
  });

  it('is in the incident runbook operators open first', () => {
    const text = readFileSync(
      join(REPO_ROOT, 'knowledge/delivery/kill-switches.md'),
      'utf8',
    );
    expect(text).toContain(`\`${ACCOUNTANT_ONLY_APPROVAL_ENV}=1\``);
  });
});
