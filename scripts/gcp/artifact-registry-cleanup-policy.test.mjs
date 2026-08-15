import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import {
  POINTER_TAG_SOURCES,
  POLICY_PATH,
  extractPublishedImageTags,
  findPointerTagGaps,
  findProtectedVersionsAtRisk,
  findRollbackFloorGaps,
  projectDeletionSet,
  readPublishedPointerTags,
  validateCleanupPolicy,
} from './artifact-registry-cleanup-policy.mjs';

/**
 * Issue #1708. The policy in `artifact-registry-cleanup-policy.json` has sat in
 * dry-run since the GCP cost work because nobody could produce the two proofs
 * closure requires: the projected deletion set, and evidence that every
 * rollback artifact is excluded from it.
 *
 * Those proofs never appeared because `--dry-run` does not print them. It
 * writes `BatchDeleteVersions` with `validateOnly: true` into Cloud Audit Logs
 * roughly a day later. The candidate list has to be COMPUTED from a version
 * inventory and then reconciled against that log, which is what
 * `projectDeletionSet` and `findProtectedVersionsAtRisk` do offline, before
 * anything is armed.
 */

const day = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-08-15T00:00:00Z').getTime();
const ago = (days) => new Date(NOW - days * day).toISOString();

const version = (pkg, digest, ageDays, tags = []) => ({
  createTime: ago(ageDays),
  name: `projects/gogocash-staging/locations/asia-southeast1/repositories/gogocash/packages/${pkg}/versions/sha256:${digest}`,
  relatedTags: tags.map((tag) => ({
    name: `projects/gogocash-staging/locations/asia-southeast1/repositories/gogocash/packages/${pkg}/tags/${tag}`,
  })),
});

const committedPolicy = () => JSON.parse(readFileSync(POLICY_PATH, 'utf8'));

describe('validateCleanupPolicy', () => {
  it('given the committed policy file > then it matches the documented Artifact Registry contract', () => {
    const result = validateCleanupPolicy(committedPolicy());

    assert.deepEqual(result.errors, []);
    assert.equal(result.ok, true);
  });

  it('given an uppercase tagState > then it is rejected', () => {
    // Google documents `tagged`/`untagged`/`any` in lowercase. Other casing is
    // rejected at apply time — i.e. after an approval has already been spent.
    const result = validateCleanupPolicy([
      {
        action: { type: 'Delete' },
        condition: { olderThan: '7d', tagState: 'ANY' },
        name: 'x',
      },
    ]);

    assert.equal(result.ok, false);
    assert.match(result.errors.join('\n'), /tagState/);
  });

  it('given tagPrefixes on a rule whose tagState is not tagged > then it is rejected', () => {
    // Documented constraint: "tagState must be set to TAGGED to use tag
    // prefixes." A keep rule that silently fails this protects nothing.
    const result = validateCleanupPolicy([
      {
        action: { type: 'Keep' },
        condition: { tagPrefixes: ['latest'], tagState: 'any' },
        name: 'keep-pointers',
      },
    ]);

    assert.equal(result.ok, false);
    assert.match(result.errors.join('\n'), /tagPrefixes/);
  });

  it('given a rule carrying both condition and mostRecentVersions > then it is rejected', () => {
    const result = validateCleanupPolicy([
      {
        action: { type: 'Keep' },
        condition: { tagState: 'any' },
        mostRecentVersions: { keepCount: 10 },
        name: 'both',
      },
    ]);

    assert.equal(result.ok, false);
    assert.match(result.errors.join('\n'), /mostRecentVersions/);
  });

  it('given duplicate rule names > then it is rejected', () => {
    const result = validateCleanupPolicy([
      {
        action: { type: 'Keep' },
        mostRecentVersions: { keepCount: 10 },
        name: 'dupe',
      },
      {
        action: { type: 'Delete' },
        condition: { olderThan: '7d', tagState: 'any' },
        name: 'dupe',
      },
    ]);

    assert.equal(result.ok, false);
    assert.match(result.errors.join('\n'), /dupe/);
  });

  it('given a Delete rule with no age bound > then it is rejected', () => {
    // A Delete rule without `olderThan` is eligible the instant an artifact is
    // pushed, leaving the keep rules as the only thing between a build and its
    // own deletion.
    const result = validateCleanupPolicy([
      {
        action: { type: 'Delete' },
        condition: { tagState: 'untagged' },
        name: 'unbounded',
      },
    ]);

    assert.equal(result.ok, false);
    assert.match(result.errors.join('\n'), /olderThan/);
  });

  it('given a malformed duration > then it is rejected', () => {
    const result = validateCleanupPolicy([
      {
        action: { type: 'Delete' },
        condition: { olderThan: '7 days', tagState: 'any' },
        name: 'x',
      },
    ]);

    assert.equal(result.ok, false);
    assert.match(result.errors.join('\n'), /olderThan/);
  });
});

describe('findRollbackFloorGaps', () => {
  it('given the committed policy > then a repository-wide version floor exists', () => {
    assert.deepEqual(findRollbackFloorGaps(committedPolicy()).errors, []);
  });

  it('given a Delete rule with no mostRecentVersions keep rule > then it reports a missing floor', () => {
    const result = findRollbackFloorGaps([
      {
        action: { type: 'Delete' },
        condition: { olderThan: '7d', tagState: 'any' },
        name: 'delete-old',
      },
    ]);

    assert.equal(result.ok, false);
    assert.match(result.errors.join('\n'), /floor/i);
  });

  it('given a version floor scoped to some packages only > then it reports the unfloored remainder', () => {
    // `packageNamePrefixes` narrows a keep rule to matching packages. Any
    // package outside the prefix list keeps nothing but its pointer tags, so a
    // quiet service loses every rollback target the moment it passes 7 days.
    const result = findRollbackFloorGaps([
      {
        action: { type: 'Keep' },
        mostRecentVersions: { keepCount: 10, packageNamePrefixes: ['gogocash-api'] },
        name: 'keep-recent-api-only',
      },
      {
        action: { type: 'Delete' },
        condition: { olderThan: '7d', tagState: 'any' },
        name: 'delete-old',
      },
    ]);

    assert.equal(result.ok, false);
    assert.match(result.errors.join('\n'), /packageNamePrefixes/);
  });
});

describe('extractPublishedImageTags', () => {
  it('given a Cloud Build config > then it returns literal tags and ignores substituted ones', () => {
    const yaml = [
      '      - ${_REGION}-docker.pkg.dev/$PROJECT_ID/${_ARTIFACT_REPO}/gogocash-api-staging:$COMMIT_SHA',
      '      - ${_REGION}-docker.pkg.dev/$PROJECT_ID/${_ARTIFACT_REPO}/gogocash-api-staging:staging-candidate',
    ].join('\n');

    assert.deepEqual(extractPublishedImageTags(yaml), [
      { package: 'gogocash-api-staging', tag: 'staging-candidate' },
    ]);
  });

  it('given a config with no registry references at all > then it throws rather than reporting none', () => {
    // A silent empty result would make the pointer-tag guard below pass
    // vacuously the day someone restructures these files.
    assert.throws(() => extractPublishedImageTags('steps: []\n'), /docker\.pkg\.dev/);
  });
});

describe('findPointerTagGaps', () => {
  it('given the committed policy and the real Cloud Build configs > then every moving pointer tag is kept', () => {
    // The coupling this guards: rename `staging-candidate` in
    // `cloudbuild/build-staging.yaml` and the keep rule goes inert. Nothing
    // else in the repository would notice, and the policy would begin eating
    // the pointer the rollback lane resolves.
    const published = readPublishedPointerTags();
    assert.ok(published.length > 0, 'expected at least one published pointer tag');

    assert.deepEqual(
      findPointerTagGaps({ published, rules: committedPolicy() }).unprotected,
      [],
    );
  });

  it('given a published pointer tag no keep rule covers > then it is reported', () => {
    const result = findPointerTagGaps({
      published: [{ package: 'gogocash-admin', tag: 'release-candidate' }],
      rules: committedPolicy(),
    });

    assert.equal(result.ok, false);
    assert.match(result.unprotected.join('\n'), /release-candidate/);
  });

  it('given a keep rule prefix that covers the tag > then it is treated as protected', () => {
    // `tagPrefixes` is prefix-matched, not exact-matched.
    const result = findPointerTagGaps({
      published: [{ package: 'gogocash-admin', tag: 'staging-candidate-2' }],
      rules: committedPolicy(),
    });

    assert.equal(result.ok, true);
  });
});

describe('projectDeletionSet', () => {
  const rules = committedPolicy();

  it('given a version newer than the retention window > then it is kept', () => {
    const versions = [version('gogocash-api-staging', 'aaa', 2)];

    assert.deepEqual(projectDeletionSet({ now: NOW, rules, versions }).deleted, []);
  });

  it('given an old untagged version beyond the version floor > then it is a deletion candidate', () => {
    const versions = [
      ...Array.from({ length: 10 }, (_, index) =>
        version('gogocash-api-staging', `new${index}`, index + 1),
      ),
      version('gogocash-api-staging', 'stale', 60),
    ];

    const result = projectDeletionSet({ now: NOW, rules, versions });

    assert.deepEqual(
      result.deleted.map((entry) => entry.digest),
      ['sha256:stale'],
    );
  });

  it('given an old version still carrying a pointer tag > then the keep rule overrides the delete rule', () => {
    const versions = [
      ...Array.from({ length: 10 }, (_, index) =>
        version('gogocash-api-staging', `new${index}`, index + 1),
      ),
      version('gogocash-api-staging', 'pinned', 400, ['staging-candidate']),
    ];

    assert.deepEqual(projectDeletionSet({ now: NOW, rules, versions }).deleted, []);
  });

  it('given the version floor > then it counts per package, not across the repository', () => {
    // Ten recent API builds must not consume the admin package's floor.
    const versions = [
      ...Array.from({ length: 10 }, (_, index) =>
        version('gogocash-api-staging', `api${index}`, index + 1),
      ),
      version('gogocash-admin', 'admin-old', 90),
    ];

    assert.deepEqual(projectDeletionSet({ now: NOW, rules, versions }).deleted, []);
  });

  it('given more old versions than the floor > then only the surplus is deleted', () => {
    const versions = Array.from({ length: 14 }, (_, index) =>
      version('gogocash-api-staging', `v${index}`, 30 + index),
    );

    const result = projectDeletionSet({ now: NOW, rules, versions });

    assert.deepEqual(
      result.deleted.map((entry) => entry.digest),
      ['sha256:v10', 'sha256:v11', 'sha256:v12', 'sha256:v13'],
    );
  });

  it('given an inventory whose entries carry no tag field at all > then it throws', () => {
    // `gcloud artifacts versions list --format=json` always emits
    // `relatedTags`. If it stops, every version would read as untagged and the
    // projection would understate what survives — a dangerous direction to be
    // wrong in.
    assert.throws(
      () =>
        projectDeletionSet({
          now: NOW,
          rules,
          versions: [
            {
              createTime: ago(60),
              name: 'projects/p/locations/l/repositories/r/packages/a/versions/sha256:x',
            },
          ],
        }),
      /relatedTags/,
    );
  });
});

describe('findProtectedVersionsAtRisk', () => {
  const rules = committedPolicy();

  it('given a serving digest that the policy would delete > then it is reported as at risk', () => {
    // The exact accident this issue exists to prevent. Cloud Run revisions pin
    // a resolved digest and the exact-SHA deploy gate resolves a $COMMIT_SHA
    // tag. Neither carries `staging-candidate`, so a busy week can push the
    // serving image past the ten-version floor while it is still serving.
    const versions = [
      ...Array.from({ length: 10 }, (_, index) =>
        version('gogocash-api-staging', `new${index}`, index + 1),
      ),
      version('gogocash-api-staging', 'serving', 20),
    ];

    const result = findProtectedVersionsAtRisk({
      now: NOW,
      protectedDigests: ['sha256:serving'],
      rules,
      versions,
    });

    assert.equal(result.ok, false);
    assert.deepEqual(
      result.atRisk.map((entry) => entry.digest),
      ['sha256:serving'],
    );
  });

  it('given a full image reference rather than a bare digest > then it is still matched', () => {
    const versions = [
      ...Array.from({ length: 10 }, (_, index) =>
        version('gogocash-api-staging', `new${index}`, index + 1),
      ),
      version('gogocash-api-staging', 'serving', 20),
    ];

    const result = findProtectedVersionsAtRisk({
      now: NOW,
      protectedDigests: [
        'asia-southeast1-docker.pkg.dev/gogocash-staging/gogocash/gogocash-api-staging@sha256:serving',
      ],
      rules,
      versions,
    });

    assert.equal(result.ok, false);
    assert.deepEqual(
      result.atRisk.map((entry) => entry.digest),
      ['sha256:serving'],
    );
  });

  it('given no protected digests supplied > then it throws rather than reporting all clear', () => {
    // "We could not read Cloud Run" must never render as "nothing is at risk".
    assert.throws(
      () =>
        findProtectedVersionsAtRisk({
          now: NOW,
          protectedDigests: [],
          rules,
          versions: [],
        }),
      /protectedDigests/,
    );
  });

  it('given every serving digest kept by the policy > then it reports no risk', () => {
    const versions = [
      version('gogocash-api-staging', 'serving', 400, ['staging-candidate']),
      version('gogocash-api-staging', 'stale', 400),
    ];

    const result = findProtectedVersionsAtRisk({
      now: NOW,
      protectedDigests: ['sha256:serving'],
      rules,
      versions,
    });

    assert.equal(result.ok, true);
    assert.deepEqual(result.atRisk, []);
  });
});

describe('committed configuration', () => {
  it('given the documented sources of pointer tags > then each file still exists', () => {
    for (const source of POINTER_TAG_SOURCES) {
      assert.doesNotThrow(
        () => readFileSync(source, 'utf8'),
        `${source} is listed as a pointer-tag source but is missing`,
      );
    }
  });
});
