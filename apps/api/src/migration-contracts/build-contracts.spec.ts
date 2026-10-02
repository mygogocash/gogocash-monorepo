import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  checkFingerprints,
  contractFile,
  diffPlan,
  fingerprintOf,
  planContracts,
  type CodeContract,
  type ContractPlan,
} from '../../scripts/data-contracts/build-contracts';

function contract(
  collection: string,
  fields: string[] = ['email'],
): CodeContract {
  return {
    contract_version: 1,
    transform_version: 0,
    relation: 'v1',
    namespace: { db: null, collection },
    source: 'code',
    code_refs: [
      {
        file: `apps/api/src/${collection}/${collection}.schema.ts`,
        symbol: 'S',
        kind: 'createForClass',
      },
    ],
    options: {
      timestamps: true,
      autoIndex: true,
      versionKey: '__v',
      strict: true,
      collection_resolution: 'pluralized',
    },
    paths: ['_id', ...fields].map((field) => ({
      segments: [field],
      declared_types: [field === '_id' ? 'objectId' : 'string'],
      observed_types: null,
      presence: null,
      disposition: 'migrate' as const,
      null_meaning_post_flip: 'undecided' as const,
      fidelity: 'none' as const,
      type_tag: false,
      money: null,
      constraints: [],
      source: 'code' as const,
    })),
    indexes: [],
    collection_disposition: 'migrate',
  };
}

function writePlan(root: string, plan: ContractPlan): void {
  for (const [file, content] of plan.files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
}

describe('data-contract versions (#3044)', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'data-contracts-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('fingerprints content, not versions', () => {
    const base = contract('users');
    expect(fingerprintOf({ ...base, contract_version: 7 })).toBe(
      fingerprintOf(base),
    );
    expect(fingerprintOf(contract('users', ['email', 'phone']))).not.toBe(
      fingerprintOf(base),
    );
  });

  it('starts a new collection at version 1 and keeps an unchanged one', () => {
    const first = planContracts([contract('users')], null);
    expect(first.added).toEqual(['users']);
    expect(first.fingerprints.collections.users!.contract_version).toBe(1);
    const again = planContracts([contract('users')], first.fingerprints);
    expect(again.added).toEqual([]);
    expect(again.bumped).toEqual([]);
    expect(again.fingerprints).toEqual(first.fingerprints);
  });

  it('fails the drift check when a prop is added without a bump, and passes after --bump', () => {
    const committed = planContracts([contract('users')], null);
    writePlan(root, committed);
    const changed = [contract('users', ['email', 'phone'])];
    const plan = planContracts(changed, committed.fingerprints);
    expect(plan.bumped).toEqual(['users']);
    expect(plan.fingerprints.collections.users!.contract_version).toBe(2);
    expect(diffPlan(root, plan)).toEqual([
      'packages/db/contracts/code-fingerprints.json',
      contractFile('users'),
    ]);
    writePlan(root, plan);
    expect(diffPlan(root, planContracts(changed, plan.fingerprints))).toEqual(
      [],
    );
  });

  it('fails the drift check for a new raw collection name and a removed collection', () => {
    const committed = planContracts([contract('users')], null);
    writePlan(root, committed);
    const added = planContracts(
      [contract('users'), contract('rate_limit_hits', [])],
      committed.fingerprints,
    );
    expect(added.added).toEqual(['rate_limit_hits']);
    expect(diffPlan(root, added)).toContain(contractFile('rate_limit_hits'));
    const removed = planContracts([], committed.fingerprints);
    expect(removed.removed).toEqual(['users']);
    expect(diffPlan(root, removed)).toContain(contractFile('users'));
  });

  it('rejects version gaps and hand-edited contracts', () => {
    const plan = planContracts([contract('users')], null);
    const committed = new Map([['users', contract('users')]]);
    expect(checkFingerprints(plan.fingerprints, committed)).toEqual([]);

    const gap = structuredClone(plan.fingerprints);
    gap.collections.users!.history[0]!.contract_version = 2;
    gap.collections.users!.contract_version = 2;
    expect(checkFingerprints(gap, committed).map((f) => f.code)).toEqual([
      'VERSION_NOT_SEQUENTIAL',
    ]);

    const edited = new Map([['users', contract('users', ['email', 'phone'])]]);
    expect(
      checkFingerprints(plan.fingerprints, edited).map((f) => f.code),
    ).toEqual(['CONTRACT_HAND_EDITED']);
  });
});
