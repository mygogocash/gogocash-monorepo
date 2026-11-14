import { readFileSync } from 'node:fs';

import {
  TRANSACTION_INVENTORY_JSON_PATH,
  TRANSACTION_INVENTORY_MARKDOWN_PATH,
  renderTransactionInventoryMarkdown,
  scanTransactionSites,
  serializeTransactionInventory,
} from './transaction-inventory';

/**
 * Drift guard (#6347): the committed list of transaction sites is what the
 * code says today.
 *
 * The Neon move (plan on #2137) puts a data-access layer under the API, and
 * every transaction has to cross it. `docs/migration/tx-sites.json` is the one
 * list of them. A transaction added without a row would be missed when its
 * module moves behind the layer, so this spec re-runs the scan and compares.
 *
 * When it fails: run `npm run audit:transaction-inventory -w gogocash-api`
 * and commit both files.
 */
describe('transaction inventory', () => {
  const inventory = scanTransactionSites();

  it('the committed JSON is what the scan finds today', () => {
    expect(readFileSync(TRANSACTION_INVENTORY_JSON_PATH, 'utf8')).toBe(
      serializeTransactionInventory(inventory),
    );
  });

  it('the committed table is built from that JSON', () => {
    expect(readFileSync(TRANSACTION_INVENTORY_MARKDOWN_PATH, 'utf8')).toBe(
      renderTransactionInventoryMarkdown(inventory),
    );
  });

  // A scan that silently found nothing would agree with an empty file. These
  // pin one known site of each form, so a broken scan cannot pass.
  it('finds a plain withTransaction site', () => {
    expect(
      inventory.sites.some(
        (s) =>
          s.file === 'point/referral-programme.service.ts' &&
          s.via === 'withTransaction' &&
          s.enclosing === 'ReferralProgrammeService.writeWithAudit',
      ),
    ).toBe(true);
  });

  it('finds a store transaction and a runInTransaction site', () => {
    expect(
      inventory.sites.filter(
        (s) =>
          s.file === 'admin/referrals/referral-attribution-repair.ts' &&
          s.via === 'store.transaction',
      ),
    ).toHaveLength(2);
    expect(
      inventory.sites.some(
        (s) =>
          s.file === 'brand/brand-countries-backfill.ts' &&
          s.via === 'runInTransaction',
      ),
    ).toBe(true);
  });

  it('finds the withdraw wrapper and its callers', () => {
    expect(
      inventory.wrappers.some(
        (w) =>
          w.name === 'runSerializedWithdraw' &&
          w.file === 'withdraw/withdraw.service.ts',
      ),
    ).toBe(true);
    expect(
      inventory.sites.filter(
        (s) => s.kind === 'wrapper-caller' && s.via === 'runSerializedWithdraw',
      ).length,
    ).toBeGreaterThan(0);
  });

  // A public wrapper is called through another service's field, in another
  // file. The first version of this scan missed all of these.
  it('finds callers that reach a wrapper through another object', () => {
    const callers = inventory.sites.filter(
      (s) => s.kind === 'wrapper-caller' && s.via === 'withIntegrityMutation',
    );
    expect(callers.length).toBeGreaterThanOrEqual(30);
    expect(callers.some((s) => s.file === 'brand/brand.service.ts')).toBe(true);
    expect(
      inventory.sites.some(
        (s) =>
          s.via === 'withTaskConfigEditFence' &&
          s.file === 'point/point.service.ts',
      ),
    ).toBe(true);
  });

  // The transaction call sits in an arrow on a property named `enforced`.
  // The wrapper is the function around it, and its callers must be found.
  it('names a wrapper after its own declaration, not an inner arrow', () => {
    const names = inventory.wrappers.map((w) => w.name);
    expect(names).toContain('runInOneUnit');
    expect(names).not.toContain('enforced');
    expect(
      inventory.sites.filter((s) => s.via === 'runInOneUnit').length,
    ).toBeGreaterThanOrEqual(3);
  });

  it('finds a wrapper that hands its work on without calling it', () => {
    expect(
      inventory.wrappers.some(
        (w) =>
          w.name === 'transactionWithRetry' &&
          w.file === 'brand/brand-linkage-rollout.ts',
      ),
    ).toBe(true);
  });

  // `create` is a wrapper on the role service and a method on every model.
  // Only the calls that pass work taking a session may count.
  it('does not take a model call for a call to a wrapper of the same name', () => {
    const viaCreate = inventory.sites.filter(
      (s) => s.kind === 'wrapper-caller' && s.via === 'create',
    );
    expect(viaCreate.map((s) => s.file)).toEqual(['admin/admin.controller.ts']);
  });

  it('carries no line number, so moved code does not make the list stale', () => {
    for (const site of inventory.sites) {
      expect(site).not.toHaveProperty('line');
      expect(site.ordinal).toBeGreaterThanOrEqual(1);
    }
  });

  it('the counts add up and each has a definition', () => {
    const { counts, sites, definitions } = inventory;
    expect(counts.opening + counts.wrapper + counts['wrapper-caller']).toBe(
      sites.length,
    );
    expect(counts.unresolved).toBe(sites.filter((s) => s.unresolved).length);
    for (const key of ['opening', 'wrapper', 'wrapper-caller', 'unresolved']) {
      expect(definitions[key as keyof typeof definitions]).toMatch(/\S/);
    }
  });

  it('every unresolved site names where the session goes', () => {
    expect(
      inventory.sites
        .filter((s) => s.unresolved && s.sessionPassedTo.length === 0)
        .map((s) => `${s.file} ${s.enclosing} ${s.via}`),
    ).toEqual([]);
  });
});
