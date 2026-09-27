import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createGoGoPassBillingLedgerOptions } from './gogopass-billing-ledger.options';

describe('createGoGoPassBillingLedgerOptions', () => {
  it('defaults both the ledger and reconciliation to off', () => {
    expect(createGoGoPassBillingLedgerOptions({})).toEqual({
      ledgerMode: 'off',
      reconciliationEnabled: false,
    });
  });

  it.each(['true', 'TRUE', ' 1 ', 'yes', 'shadow'])(
    'turns the ledger on in shadow mode for %p',
    (value) => {
      expect(
        createGoGoPassBillingLedgerOptions({
          GOGOPASS_BILLING_LEDGER_ENABLED: value,
        }).ledgerMode,
      ).toBe('shadow');
    },
  );

  it.each(['false', '0', 'on', 'enforce', 'ture', ''])(
    'keeps the ledger off for %p',
    (value) => {
      expect(
        createGoGoPassBillingLedgerOptions({
          GOGOPASS_BILLING_LEDGER_ENABLED: value,
        }).ledgerMode,
      ).toBe('off');
    },
  );

  it('enables reconciliation only for an exact truthy spelling', () => {
    expect(
      createGoGoPassBillingLedgerOptions({
        GOGOPASS_RECONCILIATION_ENABLED: 'true',
      }).reconciliationEnabled,
    ).toBe(true);
    expect(
      createGoGoPassBillingLedgerOptions({
        GOGOPASS_RECONCILIATION_ENABLED: 'shadow',
      }).reconciliationEnabled,
    ).toBe(false);
  });

  it('documents both flags in .env.example with values that resolve to off', () => {
    const envExample = readFileSync(
      resolve(__dirname, '../../.env.example'),
      'utf8',
    );
    const documented = Object.fromEntries(
      [
        ...envExample.matchAll(
          /^(GOGOPASS_(?:BILLING_LEDGER|RECONCILIATION)_ENABLED)=(.*)$/gm,
        ),
      ].map((match) => [match[1], match[2]]),
    );

    expect(Object.keys(documented).sort()).toEqual([
      'GOGOPASS_BILLING_LEDGER_ENABLED',
      'GOGOPASS_RECONCILIATION_ENABLED',
    ]);
    expect(createGoGoPassBillingLedgerOptions(documented)).toEqual({
      ledgerMode: 'off',
      reconciliationEnabled: false,
    });
  });
});
