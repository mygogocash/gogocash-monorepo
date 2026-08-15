#!/usr/bin/env node
/**
 * Guard and offline simulator for the Artifact Registry cleanup policy.
 *
 * WHY THIS EXISTS (2026-08-15, issue #1708). The policy in
 * `artifact-registry-cleanup-policy.json` has been parked in dry-run since the
 * GCP cost work. Closure needs two proofs — the projected deletion set, and
 * evidence that every rollback artifact is excluded from it — and neither has
 * ever been produced, across two attempts.
 *
 * The reason is a property of the provider, not of the operators: `--dry-run`
 * does NOT print a candidate list. It emits `BatchDeleteVersions` with
 * `validateOnly: true` into Cloud Audit Logs roughly a day later. "Read the
 * dry-run output" is not a step that exists. The candidate set has to be
 * computed from a version inventory and then reconciled against that log.
 *
 * The failure this closes is specific. Cloud Run revisions pin a resolved
 * digest, and `scripts/deployment/gcp-image-proof.mjs` deploys an exact
 * `$COMMIT_SHA` tag. Neither of those carries `staging-candidate` or `latest`,
 * so the only thing protecting a serving image is the ten-version floor. A busy
 * week pushes the serving digest past position ten while it is still serving,
 * and the delete rule then removes the image the running revision resolves —
 * the rollback lane fails at the moment it is needed, not when the policy is
 * armed.
 *
 * Two halves, and the split matters:
 *
 *   1. Repository guards (`validateCleanupPolicy`, `findRollbackFloorGaps`,
 *      `findPointerTagGaps`) run in CI with no credentials. They keep the
 *      committed policy schema-valid and keep it coupled to the tags Cloud
 *      Build actually publishes.
 *   2. The simulator (`projectDeletionSet`, `findProtectedVersionsAtRisk`)
 *      turns an operator's read-only inventory into the evidence #1708 asks
 *      for, before anything is armed.
 *
 * This file NEVER mutates a registry. It has no write path at all.
 *
 * Usage (both inputs required; fail-closed):
 *   AR_VERSIONS_JSON=/tmp/versions.json \
 *   AR_PROTECTED_DIGESTS=/tmp/serving-digests.txt \
 *   node scripts/gcp/artifact-registry-cleanup-policy.mjs
 *
 * Produce the inputs with these read-only commands:
 *   gcloud artifacts versions list \
 *     --project=gogocash-staging --location=asia-southeast1 \
 *     --repository=gogocash --package=PACKAGE \
 *     --format=json > /tmp/versions.json
 *
 *   gcloud run revisions list --project=gogocash-staging \
 *     --region=asia-southeast1 \
 *     --format='value(status.imageDigest)' > /tmp/serving-digests.txt
 *
 * Schema verified against Google's cleanup-policy reference on 2026-08-15:
 * `tagState` is lowercase, the age field is `olderThan`, `tagPrefixes` is legal
 * only when `tagState` is `tagged`, and a Keep rule overrides a matching Delete
 * rule.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');

export const POLICY_PATH = path.join(here, 'artifact-registry-cleanup-policy.json');

/**
 * Every Cloud Build config that publishes an image tag. The pointer-tag guard
 * reads these, so a new build config that mints a new moving tag must be added
 * here — otherwise its tag is unprotected and nothing says so.
 */
export const POINTER_TAG_SOURCES = Object.freeze([
  path.join(repoRoot, 'cloudbuild', 'build-staging.yaml'),
  path.join(repoRoot, 'apps', 'api', 'cloudbuild.yaml'),
]);

const TAG_STATES = Object.freeze(['tagged', 'untagged', 'any']);
const ACTION_TYPES = Object.freeze(['Keep', 'Delete']);
const PREFIX_FIELDS = Object.freeze([
  'tagPrefixes',
  'versionNamePrefixes',
  'packageNamePrefixes',
]);
const DURATION_FIELDS = Object.freeze(['olderThan', 'newerThan']);
const DURATION_PATTERN = /^\d+[smhd]$/;
const DURATION_UNIT_MS = Object.freeze({
  d: 24 * 60 * 60 * 1000,
  h: 60 * 60 * 1000,
  m: 60 * 1000,
  s: 1000,
});

const isNonEmptyString = (value) =>
  typeof value === 'string' && value.trim() !== '';

const isStringArray = (value) =>
  Array.isArray(value) && value.length > 0 && value.every(isNonEmptyString);

/** Duration strings are `\d+[smhd]`, e.g. `7d`. Anything else is a typo. */
function parseDuration(value) {
  if (!isNonEmptyString(value) || !DURATION_PATTERN.test(value)) return null;
  const amount = Number.parseInt(value.slice(0, -1), 10);
  return amount * DURATION_UNIT_MS[value.slice(-1)];
}

/**
 * Validate the policy against the documented contract. gcloud only rejects a
 * malformed policy at apply time, which is after an approval has been spent and
 * a maintenance window opened — the wrong place to discover a casing mistake.
 */
export function validateCleanupPolicy(rules) {
  const errors = [];

  if (!Array.isArray(rules) || rules.length === 0) {
    return { errors: ['policy must be a non-empty array of rules'], ok: false };
  }

  const seen = new Set();

  for (const [index, rule] of rules.entries()) {
    const label = isNonEmptyString(rule?.name) ? rule.name : `rule[${index}]`;
    const fail = (message) => errors.push(`${label}: ${message}`);

    if (!isNonEmptyString(rule?.name)) {
      fail('name must be a non-empty string');
    } else if (seen.has(rule.name)) {
      fail(`duplicate rule name "${rule.name}"`);
    } else {
      seen.add(rule.name);
    }

    const action = rule?.action?.type;
    if (!ACTION_TYPES.includes(action)) {
      fail(`action.type must be one of ${ACTION_TYPES.join(', ')}`);
    }

    const hasCondition = rule?.condition !== undefined;
    const hasMostRecent = rule?.mostRecentVersions !== undefined;

    if (hasCondition && hasMostRecent) {
      fail('must not set both condition and mostRecentVersions');
    }
    if (!hasCondition && !hasMostRecent) {
      fail('must set exactly one of condition or mostRecentVersions');
    }
    if (hasMostRecent && action === 'Delete') {
      fail('mostRecentVersions is only valid on a Keep rule');
    }

    if (hasMostRecent) {
      const { keepCount, packageNamePrefixes } = rule.mostRecentVersions ?? {};
      if (!Number.isInteger(keepCount) || keepCount < 1) {
        fail('mostRecentVersions.keepCount must be a positive integer');
      }
      if (
        packageNamePrefixes !== undefined &&
        !isStringArray(packageNamePrefixes)
      ) {
        fail(
          'mostRecentVersions.packageNamePrefixes must be a non-empty string array',
        );
      }
    }

    if (!hasCondition) continue;

    const condition = rule.condition ?? {};
    const tagState = condition.tagState ?? 'any';

    if (!TAG_STATES.includes(tagState)) {
      fail(
        `condition.tagState must be one of ${TAG_STATES.join(', ')} (lowercase), got "${condition.tagState}"`,
      );
    }

    for (const field of PREFIX_FIELDS) {
      if (condition[field] !== undefined && !isStringArray(condition[field])) {
        fail(`condition.${field} must be a non-empty string array`);
      }
    }

    if (condition.tagPrefixes !== undefined && tagState !== 'tagged') {
      fail(
        `condition.tagPrefixes requires tagState "tagged", got "${tagState}" — the prefixes would be ignored`,
      );
    }

    for (const field of DURATION_FIELDS) {
      if (
        condition[field] !== undefined &&
        parseDuration(condition[field]) === null
      ) {
        fail(
          `condition.${field} must be a duration like "7d", got "${condition[field]}"`,
        );
      }
    }

    if (action === 'Delete' && condition.olderThan === undefined) {
      fail(
        'a Delete rule must set condition.olderThan — without an age bound a version is eligible the moment it is pushed',
      );
    }
  }

  return { errors, ok: errors.length === 0 };
}

const keepRules = (rules) =>
  rules.filter((rule) => rule?.action?.type === 'Keep');
const deleteRules = (rules) =>
  rules.filter((rule) => rule?.action?.type === 'Delete');

/**
 * A Delete rule needs a repository-wide version floor behind it. Pointer tags
 * only ever mark the newest build, so without an unscoped `mostRecentVersions`
 * keep rule the rollback depth of every package is exactly one.
 */
export function findRollbackFloorGaps(rules) {
  const errors = [];

  if (!Array.isArray(rules)) {
    return { errors: ['policy must be an array of rules'], ok: false };
  }
  if (deleteRules(rules).length === 0) {
    return { errors: [], ok: true };
  }

  const floors = keepRules(rules).filter(
    (rule) => rule?.mostRecentVersions !== undefined,
  );

  if (floors.length === 0) {
    errors.push(
      'a Delete rule exists with no mostRecentVersions keep rule: every package would have a rollback floor of one version (its pointer tag) once past the age bound',
    );
  } else if (
    floors.every(
      (rule) => rule.mostRecentVersions?.packageNamePrefixes !== undefined,
    )
  ) {
    const scoped = floors
      .flatMap((rule) => rule.mostRecentVersions.packageNamePrefixes)
      .join(', ');
    errors.push(
      `every version floor is narrowed by packageNamePrefixes (${scoped}): packages outside those prefixes keep no rollback versions at all`,
    );
  }

  return { errors, ok: errors.length === 0 };
}

const IMAGE_REFERENCE = /docker\.pkg\.dev\/(\S+?):([^\s'",]+)/g;

/**
 * Pull literal image tags out of a Cloud Build config.
 *
 * Substituted tags (`$COMMIT_SHA`) are skipped deliberately: they are immutable
 * per-build identifiers, not moving pointers, and the ten-version floor is what
 * protects them. Only literal tags are pointers a keep rule can name.
 */
export function extractPublishedImageTags(yamlText) {
  const text = String(yamlText ?? '');

  if (!text.includes('docker.pkg.dev')) {
    // Loud, not lenient: an empty result here would make the pointer-tag guard
    // pass vacuously the day these configs are restructured.
    throw new Error(
      'no docker.pkg.dev image reference found — refusing to report zero published tags from a config that should publish some',
    );
  }

  const found = new Map();

  for (const match of text.matchAll(IMAGE_REFERENCE)) {
    const [, imagePath, tag] = match;
    if (tag.includes('$')) continue;
    const pkg = imagePath.split('/').pop();
    found.set(`${pkg}:${tag}`, { package: pkg, tag });
  }

  return [...found.values()];
}

/** Literal pointer tags published by every Cloud Build config in the repo. */
export function readPublishedPointerTags(sources = POINTER_TAG_SOURCES) {
  const found = new Map();

  for (const source of sources) {
    for (const entry of extractPublishedImageTags(readFileSync(source, 'utf8'))) {
      found.set(`${entry.package}:${entry.tag}`, entry);
    }
  }

  return [...found.values()];
}

const keepTagPrefixes = (rules) =>
  keepRules(rules)
    .filter((rule) => rule?.condition?.tagState === 'tagged')
    .flatMap((rule) => rule.condition.tagPrefixes ?? []);

/**
 * Every moving pointer tag Cloud Build publishes must be covered by a keep
 * rule. This is the coupling that silently rots: rename `staging-candidate` in
 * `cloudbuild/build-staging.yaml` and the keep rule matches nothing, with no
 * other signal anywhere in the repository.
 */
export function findPointerTagGaps({ published, rules }) {
  const prefixes = keepTagPrefixes(rules ?? []);

  const unprotected = (published ?? [])
    .filter((entry) => !prefixes.some((prefix) => entry.tag.startsWith(prefix)))
    .map((entry) => `${entry.package}:${entry.tag}`);

  return { keepPrefixes: prefixes, ok: unprotected.length === 0, unprotected };
}

const VERSION_NAME = /\/packages\/([^/]+)\/versions\/(.+)$/;

function normalizeVersion(entry, index) {
  const name = String(entry?.name ?? '');
  const parsed = VERSION_NAME.exec(name);
  if (!parsed) {
    throw new Error(
      `versions[${index}].name is not a package/version resource name: "${name}"`,
    );
  }

  if (entry?.relatedTags === undefined && entry?.tags === undefined) {
    // `gcloud artifacts versions list --format=json` always emits
    // `relatedTags`. Treating a missing field as "untagged" would understate
    // what the keep rules protect — wrong in the dangerous direction.
    throw new Error(
      `versions[${index}] has neither relatedTags nor tags — refusing to read an unknown tag state as untagged`,
    );
  }

  const tags = Array.isArray(entry.relatedTags)
    ? entry.relatedTags.map((tag) =>
        String(tag?.name ?? '').split('/tags/').pop(),
      )
    : entry.tags.map(String);

  const createdAt = Date.parse(entry?.createTime ?? '');
  if (Number.isNaN(createdAt)) {
    throw new Error(
      `versions[${index}].createTime is not a parseable timestamp: "${entry?.createTime}"`,
    );
  }

  return {
    createTime: entry.createTime,
    createdAt,
    digest: parsed[2],
    package: parsed[1],
    tags: tags.filter((tag) => tag !== ''),
  };
}

const matchesPrefix = (values, prefixes) =>
  prefixes === undefined ||
  values.some((value) => prefixes.some((prefix) => value.startsWith(prefix)));

function matchesCondition(condition, version, now) {
  const tagState = condition.tagState ?? 'any';
  const tagged = version.tags.length > 0;

  if (tagState === 'tagged' && !tagged) return false;
  if (tagState === 'untagged' && tagged) return false;

  if (!matchesPrefix(version.tags, condition.tagPrefixes)) return false;
  if (!matchesPrefix([version.package], condition.packageNamePrefixes)) {
    return false;
  }
  if (!matchesPrefix([version.digest], condition.versionNamePrefixes)) {
    return false;
  }

  const age = now - version.createdAt;

  if (
    condition.olderThan !== undefined &&
    !(age >= parseDuration(condition.olderThan))
  ) {
    return false;
  }
  if (
    condition.newerThan !== undefined &&
    !(age <= parseDuration(condition.newerThan))
  ) {
    return false;
  }

  return true;
}

/**
 * Compute the versions the policy would delete. This is the "projected
 * deletion set" #1708 asks for and that `--dry-run` does not print.
 *
 * Keep beats Delete, per the documented precedence.
 */
export function projectDeletionSet({ now = Date.now(), rules, versions }) {
  const validation = validateCleanupPolicy(rules);
  if (!validation.ok) {
    throw new Error(
      `refusing to project a deletion set from an invalid policy:\n  ${validation.errors.join('\n  ')}`,
    );
  }

  const normalized = (versions ?? []).map(normalizeVersion);
  const keptBy = new Map();

  // Floor rules first: `keepCount` is per package, so a busy package must not
  // consume a quiet one's rollback depth.
  for (const rule of keepRules(rules).filter((r) => r.mostRecentVersions)) {
    const { keepCount, packageNamePrefixes } = rule.mostRecentVersions;
    const byPackage = new Map();

    for (const version of normalized) {
      if (!matchesPrefix([version.package], packageNamePrefixes)) continue;
      const bucket = byPackage.get(version.package) ?? [];
      bucket.push(version);
      byPackage.set(version.package, bucket);
    }

    for (const bucket of byPackage.values()) {
      const newest = [...bucket]
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, keepCount);
      for (const version of newest) keptBy.set(version, rule.name);
    }
  }

  for (const rule of keepRules(rules).filter((r) => r.condition)) {
    for (const version of normalized) {
      if (matchesCondition(rule.condition, version, now)) {
        keptBy.set(version, keptBy.get(version) ?? rule.name);
      }
    }
  }

  const deleted = [];
  const kept = [];

  for (const version of normalized) {
    const matched = deleteRules(rules).find((rule) =>
      matchesCondition(rule.condition ?? {}, version, now),
    );
    const entry = {
      ageDays: Math.floor((now - version.createdAt) / DURATION_UNIT_MS.d),
      createTime: version.createTime,
      digest: version.digest,
      package: version.package,
      tags: version.tags,
    };

    if (matched && !keptBy.has(version)) {
      deleted.push({ ...entry, matchedRule: matched.name });
    } else {
      kept.push({ ...entry, keptBy: keptBy.get(version) ?? null });
    }
  }

  return { deleted, kept, ok: true };
}

const DIGEST = /(sha256:[A-Za-z0-9]+)/;

function normalizeDigest(reference, index) {
  const match = DIGEST.exec(String(reference ?? ''));
  if (!match) {
    throw new Error(
      `protectedDigests[${index}] contains no sha256 digest: "${reference}"`,
    );
  }
  return match[1];
}

/**
 * The rollback proof. Cross-references the projected deletion set against the
 * digests something is actually serving or holding for rollback.
 *
 * An empty `protectedDigests` throws rather than reporting all clear: "we could
 * not read Cloud Run" must never render as "nothing is at risk", which is the
 * exact shape of green that would let this policy be armed unproven.
 */
export function findProtectedVersionsAtRisk({
  now = Date.now(),
  protectedDigests,
  rules,
  versions,
}) {
  if (!Array.isArray(protectedDigests) || protectedDigests.length === 0) {
    throw new Error(
      'protectedDigests is required and must be non-empty — an unknown rollback set cannot be proven safe',
    );
  }

  const wanted = new Set(protectedDigests.map(normalizeDigest));
  const { deleted, kept } = projectDeletionSet({ now, rules, versions });
  const atRisk = deleted.filter((entry) => wanted.has(entry.digest));

  const covered = new Set([...deleted, ...kept].map((entry) => entry.digest));
  const absent = [...wanted].filter((digest) => !covered.has(digest));

  return { absent, atRisk, deleted, ok: atRisk.length === 0 };
}

const INPUT_HELP = `
Both inputs are required. Produce them with read-only commands:

  gcloud artifacts versions list \\
    --project=gogocash-staging --location=asia-southeast1 \\
    --repository=gogocash --package=PACKAGE \\
    --format=json > /tmp/versions.json

  gcloud run revisions list --project=gogocash-staging \\
    --region=asia-southeast1 \\
    --format='value(status.imageDigest)' > /tmp/serving-digests.txt
`;

function report(label, lines) {
  console.log(`\n${label}`);
  if (lines.length === 0) {
    console.log('  (none)');
    return;
  }
  for (const line of lines) console.log(`  ${line}`);
}

async function main() {
  const versionsPath = process.env.AR_VERSIONS_JSON ?? '';
  const digestsPath = process.env.AR_PROTECTED_DIGESTS ?? '';
  const policyPath = process.env.AR_POLICY ?? POLICY_PATH;

  const rules = JSON.parse(readFileSync(policyPath, 'utf8'));
  const validation = validateCleanupPolicy(rules);
  const floor = findRollbackFloorGaps(rules);
  const pointers = findPointerTagGaps({
    published: readPublishedPointerTags(),
    rules,
  });

  report('Policy schema', validation.ok ? ['OK'] : validation.errors);
  report('Rollback floor', floor.ok ? ['OK'] : floor.errors);
  report(
    'Pointer tags',
    pointers.ok
      ? [`OK — kept by prefixes: ${pointers.keepPrefixes.join(', ')}`]
      : pointers.unprotected.map((tag) => `UNPROTECTED ${tag}`),
  );

  if (!validation.ok || !floor.ok || !pointers.ok) {
    process.exitCode = 1;
    return;
  }

  if (!versionsPath || !digestsPath) {
    console.log(
      `\nRepository guards passed. Deletion projection skipped — no inventory supplied.${INPUT_HELP}`,
    );
    return;
  }

  const inventory = JSON.parse(readFileSync(versionsPath, 'utf8'));
  const protectedDigests = readFileSync(digestsPath, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

  const result = findProtectedVersionsAtRisk({
    protectedDigests,
    rules,
    versions: Array.isArray(inventory) ? inventory : inventory.versions,
  });

  report(
    `Projected deletion set (${result.deleted.length})`,
    result.deleted.map(
      (entry) =>
        `${entry.package} ${entry.digest} age=${entry.ageDays}d tags=[${entry.tags.join(',')}] via ${entry.matchedRule}`,
    ),
  );

  report(
    `Protected digests absent from this inventory (${result.absent.length})`,
    result.absent,
  );

  if (result.ok) {
    console.log(
      `\n[artifact-registry-cleanup-policy] OK — none of the ${protectedDigests.length} protected digests appear in the projected deletion set.`,
    );
    if (result.absent.length > 0) {
      console.log(
        'Note: the absent digests were not in the inventory, so this run proved nothing about them. Widen the inventory before treating this as the rollback proof.',
      );
    }
    return;
  }

  report(
    `AT RISK (${result.atRisk.length}) — the policy would delete a digest something is serving`,
    result.atRisk.map(
      (entry) => `${entry.package} ${entry.digest} age=${entry.ageDays}d`,
    ),
  );
  console.error(
    '\n[artifact-registry-cleanup-policy] Do not arm this policy. Keep it in dry-run.',
  );
  process.exitCode = 1;
}

const isDirectRun =
  process.argv[1] &&
  process.argv[1].endsWith('artifact-registry-cleanup-policy.mjs');
if (isDirectRun) {
  main().catch((error) => {
    console.error(`[artifact-registry-cleanup-policy] ${error.message}`);
    process.exitCode = 1;
  });
}
