import { resolve } from 'node:path';

import {
  BUMP_COMMAND,
  buildCodeContracts,
  checkFingerprints,
  diffPlan,
  planContracts,
  readCommittedContracts,
  readCommittedFingerprints,
  type BuildResult,
} from '../../scripts/data-contracts/build-contracts';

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
        `Data contracts are stale (${stale.join(', ')}). Run ${BUMP_COMMAND} and commit the result; changed contracts get the next contract_version.`,
      );
    }
    expect({
      added: plan.added,
      bumped: plan.bumped,
      removed: plan.removed,
    }).toEqual({ added: [], bumped: [], removed: [] });
  });

  it('keeps every committed contract on its latest fingerprint, with versions 1, 2, 3 and no gaps', () => {
    const fingerprints = readCommittedFingerprints(REPO_ROOT);
    expect(fingerprints).not.toBeNull();
    expect(
      checkFingerprints(fingerprints!, readCommittedContracts(REPO_ROOT)),
    ).toEqual([]);
  });
});
