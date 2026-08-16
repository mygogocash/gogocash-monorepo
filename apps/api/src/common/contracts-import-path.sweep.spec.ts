import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, resolve } from 'path';

/**
 * Source-pin sweep: shipped code must import `packages/*` by PACKAGE SPECIFIER,
 * never by a deep relative path.
 *
 * A relative import like `../../../../../packages/contracts/src/index` resolves
 * fine under jest and under `tsc --noEmit`, so the whole suite stays green — but
 * swc emits it verbatim into `dist/`, where that path does not exist in the
 * runtime image. If the offending module sits on the `app.module` import chain
 * (DTOs, modules, services all do), the process dies at boot with
 * MODULE_NOT_FOUND and the API never serves a request.
 *
 * That is exactly what happened: `withdraw/dto/payout.validators.ts` shipped
 * with a relative import, every gate passed, and the container crash-looped.
 *
 * Spec files are exempt: they never ship, and the existing
 * `*.contract-parity.spec.ts` files deliberately reach into the source tree.
 */
const SRC = resolve(__dirname, '..');
const RELATIVE_PACKAGES_IMPORT =
  /from\s+['"](?:\.\.\/)+packages\/[^'"]+['"]|require\(\s*['"](?:\.\.\/)+packages\/[^'"]+['"]\s*\)/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return walk(full);
    return [full];
  });
}

const shippedSources = walk(SRC)
  .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
  .map((file) => ({
    rel: relative(SRC, file).replaceAll('\\', '/'),
    src: readFileSync(file, 'utf8'),
  }));

describe('shipped code imports packages/* by specifier, not relative path', () => {
  it('finds the source tree (sweep sanity)', () => {
    expect(shippedSources.length).toBeGreaterThan(100);
  });

  it('no shipped module reaches into packages/ with a relative path', () => {
    const offenders = shippedSources
      .filter(({ src }) => RELATIVE_PACKAGES_IMPORT.test(src))
      .map(({ rel }) => rel);

    expect(offenders).toEqual([]);
  });

  it('detects the exact shape that crashed the worker', () => {
    // Guard the guard: if the regex stops matching, the sweep above passes
    // vacuously forever.
    expect(
      RELATIVE_PACKAGES_IMPORT.test(
        `import { x } from '../../../../../packages/contracts/src/index';`,
      ),
    ).toBe(true);
    expect(
      RELATIVE_PACKAGES_IMPORT.test(
        `const x = require('../../packages/contracts/src/index')`,
      ),
    ).toBe(true);
    // The correct form must NOT be flagged.
    expect(
      RELATIVE_PACKAGES_IMPORT.test(`import { x } from '@gogocash/contracts';`),
    ).toBe(false);
  });
});
