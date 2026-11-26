import path from 'node:path';

import { checkCompareKitsCatalog } from '../../scripts/audit-spend-compare-readiness';

/*
 * The readiness script's Compare part. Its GoGoSpend checks went with the
 * GoGoSpend module (#6834 step 2), and this spec moved here from that folder.
 */
describe('audit-spend-compare-readiness', () => {
  const kitsCatalogPath = path.resolve(
    __dirname,
    '../../../../apps/app/src/screens/compare/kitCatalog.ts',
  );

  it('skips retired GoGoCompare kit catalog check', () => {
    const result = checkCompareKitsCatalog(kitsCatalogPath);
    expect(result.passed).toBe(true);
    expect(result.category).toBe('compare');
    expect(result.receipt).toMatch(/kit catalog check skipped|retired/i);
  });
});
