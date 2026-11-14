import { readFileSync } from 'node:fs';

import {
  OUTBOUND_CALLS_MARKDOWN_PATH,
  OUTBOUND_CALL_TABLE,
  OUTBOUND_KINDS,
  REPEAT_GUARD_OPENINGS,
  renderOutboundCallsMarkdown,
  scanOutboundCalls,
} from './outbound-call-inventory';

/**
 * Drift guard (#6345): every outbound call of the API has a row that says
 * what makes a repeat safe.
 *
 * A call to another system cannot be rolled back. At the database switch
 * (plan on #2137) work in flight can be picked up twice, so the freeze plan
 * reads this table to know which calls are safe to repeat. A new call with no
 * row would be a call nobody has asked that question about.
 *
 * When it fails: update the row in `outbound-call-inventory.ts` (the count,
 * and the guard if the call is new), then run
 * `npm run audit:outbound-calls -w gogocash-api`.
 */
describe('outbound call inventory', () => {
  const found = scanOutboundCalls();

  it('every file that makes an outbound call has a row', () => {
    expect(
      Object.keys(found).filter((file) => !OUTBOUND_CALL_TABLE[file]),
    ).toEqual([]);
  });

  it('no row is left for a file that makes no outbound call any more', () => {
    expect(
      Object.keys(OUTBOUND_CALL_TABLE).filter((file) => !found[file]),
    ).toEqual([]);
  });

  it('each row counts the calls the file makes today', () => {
    for (const [file, row] of Object.entries(OUTBOUND_CALL_TABLE)) {
      expect({ file, hits: found[file] }).toEqual({ file, hits: row.hits });
    }
  });

  // A scan that silently found nothing would agree with an empty table.
  it('finds the on-chain record of a withdrawal', () => {
    expect(found['withdraw/withdraw.service.ts']?.chain).toBeGreaterThan(0);
    expect(OUTBOUND_CALL_TABLE['withdraw/withdraw.service.ts']).toMatchObject({
      kind: 'chain write',
      inTransaction: false,
    });
    expect(
      OUTBOUND_CALL_TABLE['withdraw/withdraw.service.ts'].repeatGuard,
    ).toMatch(/^claimed first:/);
  });

  it('every row has a kind, and a repeat guard or "no key"', () => {
    for (const [file, row] of Object.entries(OUTBOUND_CALL_TABLE)) {
      expect({ file, kind: OUTBOUND_KINDS.includes(row.kind) }).toEqual({
        file,
        kind: true,
      });
      expect({
        file,
        guard: REPEAT_GUARD_OPENINGS.some((o) => row.repeatGuard.startsWith(o)),
      }).toEqual({ file, guard: true });
      expect(row.calls).toMatch(/\S/);
    }
  });

  it('a row that moves or records money never says "no key"', () => {
    const moneyKinds = ['chain write', 'payment provider'];
    const unguarded = Object.entries(OUTBOUND_CALL_TABLE)
      .filter(
        ([, row]) =>
          moneyKinds.includes(row.kind) &&
          row.repeatGuard.startsWith('no key:'),
      )
      .map(([file]) => file);
    // Stripe checkout and portal sessions: a repeat makes a second session,
    // and no money moves until the member pays. Listed, not hidden.
    expect(unguarded).toEqual([
      'customer-billing/stripe-customer-billing.provider.ts',
    ]);
  });

  it('the committed document is built from the table', () => {
    expect(readFileSync(OUTBOUND_CALLS_MARKDOWN_PATH, 'utf8')).toBe(
      renderOutboundCallsMarkdown(),
    );
  });

  it('the document lists calls inside a transaction separately', () => {
    expect(renderOutboundCallsMarkdown()).toContain(
      '## Calls made inside a database transaction',
    );
  });
});
