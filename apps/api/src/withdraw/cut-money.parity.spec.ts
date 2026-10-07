import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Nest uses a CJS-local cutMoney2; `@gogocash/money` holds the finance-signed
 * twin for the Postgres money package. The bodies must stay identical.
 */
describe('cutMoney2 parity with @gogocash/money (#3106)', () => {
  it('keeps the Nest helper body identical to packages/money', () => {
    const nest = readFileSync(join(__dirname, 'cut-money.ts'), 'utf8');
    const pkg = readFileSync(
      join(
        __dirname,
        '../../../../packages/money/src/cut-money.ts',
      ),
      'utf8',
    );
    const nestBody = nest.match(
      /export function cutMoney2\(value: number\): number \{[\s\S]*?\n\}/,
    )?.[0];
    const pkgBody = pkg.match(
      /export function cutMoney2\(value: number\): number \{[\s\S]*?\n\}/,
    )?.[0];
    expect(nestBody).toBeDefined();
    expect(pkgBody).toBeDefined();
    expect(nestBody).toBe(pkgBody);
  });
});
