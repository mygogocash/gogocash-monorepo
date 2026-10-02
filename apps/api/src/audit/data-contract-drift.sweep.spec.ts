import { resolve } from 'node:path';

import {
  REGENERATE_COMMANDS,
  buildCodeContracts,
  checkFingerprints,
  diffPlan,
  planContracts,
  readCommittedContracts,
  readCommittedFingerprints,
  type BuildResult,
} from '../../scripts/data-contracts/build-contracts';
import {
  MONEY_FIELD_INVENTORY,
  type AssetScale,
} from '../../scripts/money-field-inventory';

/**
 * packages/db/contracts/code holds one code-derived contract per collection
 * (#3044). A schema, model registration or raw `.collection()` name that
 * changes without regenerating them would leave the migration's contracts,
 * DDL and transforms describing a codebase that no longer exists, so this
 * sweep rebuilds them from source and fails on any difference.
 */
const REPO_ROOT = resolve(__dirname, '../../../..');

describe('data-contract drift sweep (#3044)', () => {
  let built: BuildResult;

  beforeAll(() => {
    built = buildCodeContracts(REPO_ROOT);
  });

  it('builds with no orphan schema, collection conflict, unlisted dynamic site or undeclared money path', () => {
    expect(built.findings).toEqual([]);
  });

  it('matches the committed contracts, so every schema or raw-name change carries a version bump', () => {
    const plan = planContracts(
      built.contracts,
      readCommittedFingerprints(REPO_ROOT),
    );
    const stale = diffPlan(REPO_ROOT, plan);
    if (stale.length > 0) {
      throw new Error(
        `Data contracts are stale (${stale.join(', ')}). Run ${REGENERATE_COMMANDS} and commit the result; changed contracts get the next contract_version.`,
      );
    }
    expect({
      added: plan.added,
      bumped: plan.bumped,
      removed: plan.removed,
    }).toEqual({ added: [], bumped: [], removed: [] });
  });

  it('carries every money-field-inventory scale on the committed contract path, and no other money', () => {
    // Recomputed from the inventory directly rather than through the
    // generator's join, so a broken join cannot be bumped to green.
    const segmentsOf = (field: string) =>
      field
        .split('.')
        .map((part) =>
          part === '$[]' ? '*' : part.replace(/~/g, '~0').replace(/\//g, '~1'),
        );
    const expected = (scale: AssetScale) => {
      switch (scale.kind) {
        case 'fixed':
        case 'points':
          return { scale: scale.decimals, scale_kind: 'fixed' };
        case 'by-field':
          return {
            scale: Math.max(...Object.values(scale.scales)),
            scale_kind: 'per-currency',
            currency_field: scale.currencyField.replace(/\$\[\]/g, '*'),
          };
        case 'onchain-base-units':
          return { scale: 0, scale_kind: 'on-chain' };
      }
    };
    const contracts = readCommittedContracts(REPO_ROOT);
    const named = new Set<string>();
    const problems: string[] = [];
    for (const entry of MONEY_FIELD_INVENTORY) {
      const subject = `${entry.collection}.${entry.field}`;
      const contract = contracts.get(entry.collection);
      if (contract === undefined) {
        problems.push(`${subject}: no committed contract`);
        continue;
      }
      if (contract.collection_disposition === 'unknown') continue;
      const key = JSON.stringify(segmentsOf(entry.field));
      named.add(`${entry.collection} ${key}`);
      const path = contract.paths.find(
        (candidate) => JSON.stringify(candidate.segments) === key,
      );
      if (path === undefined) problems.push(`${subject}: no contract path`);
      else if (
        JSON.stringify(path.money) !==
        JSON.stringify(expected(entry.assetScale))
      ) {
        problems.push(`${subject}: money ${JSON.stringify(path.money)}`);
      }
    }
    for (const [collection, contract] of contracts) {
      for (const path of contract.paths) {
        const key = `${collection} ${JSON.stringify(path.segments)}`;
        if (path.money !== null && !named.has(key)) {
          problems.push(`${key}: money the inventory does not name`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it('keeps every committed contract on its latest fingerprint, with versions 1, 2, 3 and no gaps', () => {
    const fingerprints = readCommittedFingerprints(REPO_ROOT);
    expect(fingerprints).not.toBeNull();
    expect(
      checkFingerprints(fingerprints!, readCommittedContracts(REPO_ROOT)),
    ).toEqual([]);
  });
});
