import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isGoGoPassTrialReminderEnabled } from 'src/notification/gogopass-trial-reminder.policy';
import { createGoGoPassAdmissionOptions } from './gogopass-admission';
import { resolveGoGoPassTrialBenefitPolicy } from './gogopass-benefits';
import { createGoGoPassBillingLedgerOptions } from './gogopass-billing-ledger.options';
import { goGoPassTrialPayoutFingerprint } from './gogopass-trial-benefit.policy';

/**
 * Every GoGoPass subscribe-launch API flag is documented where an operator
 * looks (apps/api/.env.example and docs/railway-env-matrix.md), and the value
 * the template carries resolves, through the real parser, to the fail-closed
 * default: no admission change, sales closed, limited trial benefits, no
 * reminders, no ledger, no reconciliation, no review sandbox accounts, and no
 * payout-account fingerprint key (so no trial waiver can be claimed).
 */
const API_ROOT = resolve(__dirname, '../..');
const REPO_ROOT = resolve(API_ROOT, '../..');

const GOGOPASS_API_FLAGS = [
  'GOGOPASS_PUBLIC_ADMISSION_ENABLED',
  'GOGOPASS_SALES_OPEN',
  'GOGOPASS_TRIAL_BENEFIT_POLICY',
  'GOGOPASS_PAYOUT_FINGERPRINT_SECRET',
  'GOGOPASS_TRIAL_REMINDER_ENABLED',
  'REVENUECAT_REVIEW_SANDBOX_USER_IDS',
  'GOGOPASS_BILLING_LEDGER_ENABLED',
  'GOGOPASS_RECONCILIATION_ENABLED',
] as const;

type Documented = Record<(typeof GOGOPASS_API_FLAGS)[number], string>;

function documentedValues(text: string): Documented {
  const values: Partial<Documented> = {};
  for (const name of GOGOPASS_API_FLAGS) {
    const lines = [...text.matchAll(new RegExp(`^${name}=(.*)$`, 'gm'))];
    expect({ name, assignments: lines.length }).toEqual({
      name,
      assignments: 1,
    });
    values[name] = lines[0][1];
  }
  return values as Documented;
}

describe('GoGoPass API flag templates', () => {
  const envExample = readFileSync(join(API_ROOT, '.env.example'), 'utf8');

  it('apps/api/.env.example assigns each flag exactly once', () => {
    documentedValues(envExample);
  });

  it('each flag carries a comment that explains it', () => {
    const lines = envExample.split('\n');
    for (const name of GOGOPASS_API_FLAGS) {
      const at = lines.findIndex((line) => line.startsWith(`${name}=`));
      expect({ name, commented: lines[at - 1]?.startsWith('#') }).toEqual({
        name,
        commented: true,
      });
    }
  });

  it('the documented values resolve to the fail-closed defaults', () => {
    const env = documentedValues(envExample);

    expect(createGoGoPassAdmissionOptions(env)).toEqual({
      publicAdmissionEnabled: false,
      // Explicit false: closed in pilot and public mode alike.
      salesOpen: false,
    });
    expect(resolveGoGoPassTrialBenefitPolicy(env)).toBe('limited');
    expect(isGoGoPassTrialReminderEnabled(env)).toBe(false);
    expect(createGoGoPassBillingLedgerOptions(env)).toEqual({
      ledgerMode: 'off',
      reconciliationEnabled: false,
    });
    expect(env.REVENUECAT_REVIEW_SANDBOX_USER_IDS).toBe('');
    // A secret: the template never carries a value, and without one no
    // payout account can be fingerprinted, so no trial waiver is claimable.
    expect(env.GOGOPASS_PAYOUT_FINGERPRINT_SECRET).toBe('');
    expect(
      goGoPassTrialPayoutFingerprint({ accountNumber: '1234567890' }, env),
    ).toBeUndefined();
  });

  it('docs/railway-env-matrix.md documents every flag for the API service', () => {
    const matrix = readFileSync(
      join(REPO_ROOT, 'docs/railway-env-matrix.md'),
      'utf8',
    );
    for (const name of GOGOPASS_API_FLAGS) {
      expect({
        name,
        documented: new RegExp(`'${name}=[^']*' --service gogocash-api`).test(
          matrix,
        ),
      }).toEqual({ name, documented: true });
    }
  });

  it('the API templates name the refund review alert and the fingerprint key prerequisite', () => {
    const matrix = readFileSync(
      join(REPO_ROOT, 'docs/railway-env-matrix.md'),
      'utf8',
    );
    for (const text of [envExample, matrix]) {
      expect(text).toContain('ops.gogopass.refund_abuse_review');
      expect(text).toMatch(/REQUIRED before trial/);
    }
  });

  it('the kill-switch runbook names the new-sales switch and its rollback value', () => {
    const killSwitches = readFileSync(
      join(REPO_ROOT, 'knowledge/delivery/kill-switches.md'),
      'utf8',
    );
    expect(killSwitches).toContain('GOGOPASS_SALES_OPEN=false');
    for (const name of [
      'GOGOPASS_BILLING_LEDGER_ENABLED',
      'GOGOPASS_RECONCILIATION_ENABLED',
    ]) {
      expect({ name, listed: killSwitches.includes(`\`${name}`) }).toEqual({
        name,
        listed: true,
      });
    }
  });

  it('the launch runbook orders the ledger migration before the ledger flags and names both alerts', () => {
    const launch = readFileSync(
      join(REPO_ROOT, 'knowledge/delivery/gogopass-launch.md'),
      'utf8',
    );
    const migration = launch.indexOf(
      'npm run migrate:gogopass-billing-ledger -w gogocash-api',
    );
    expect(migration).toBeGreaterThan(-1);
    expect(
      launch.indexOf('GOGOPASS_BILLING_LEDGER_ENABLED=true'),
    ).toBeGreaterThan(migration);
    expect(launch).toContain('ops.gogopass.paid_not_member');
    expect(launch).toContain('ops.gogopass.member_not_paid');
    expect(launch).toContain('GOGOPASS_SALES_OPEN=false');
  });
});
