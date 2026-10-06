import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readinessScript = resolve(repoRoot, 'scripts/release-readiness.mjs');
const commit = 'a'.repeat(40);
const roots = [];

function fixture({
  checks = [
    { id: 1, name: 'CI gate', status: 'completed', conclusion: 'success' },
    {
      id: 2,
      name: 'Release readiness · DevSecOps',
      status: 'completed',
      conclusion: 'success',
    },
  ],
  ghExit = 0,
  pullRequest = 42,
  pullHeadSha = 'c'.repeat(40),
  authorId = 'implementation-author',
  reviewerId = 'independent-reviewer',
  /** @type {Record<string, string>} login -> GitHub permission */
  permissions = {
    'implementation-author': 'write',
    'independent-reviewer': 'admin',
  },
  pulls = [
    {
      number: pullRequest,
      state: 'closed',
      merged_at: '2026-07-28T00:00:00.000Z',
      merge_commit_sha: commit,
      user: { login: authorId },
      head: { sha: pullHeadSha },
      html_url: `https://github.com/mygogocash/gogocash-monorepo/pull/${pullRequest}`,
    },
  ],
  reviews = [
    {
      id: 1,
      state: 'APPROVED',
      submitted_at: '2026-07-28T00:10:00.000Z',
      user: { login: reviewerId },
      commit_id: pullHeadSha,
      html_url:
        'https://github.com/mygogocash/gogocash-monorepo/pull/42#pullrequestreview-1',
    },
  ],
  /** @type {Record<string, object> | undefined} PR number -> full pull payload */
  pullDetails,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'release-readiness-'));
  roots.push(root);
  const bin = join(root, 'bin');
  mkdirSync(bin);

  writeFileSync(
    join(root, 'checks.json'),
    JSON.stringify({ total_count: checks.length, check_runs: checks }),
  );
  writeFileSync(join(root, 'pulls.json'), JSON.stringify(pulls));
  writeFileSync(
    join(root, 'pull-details.json'),
    JSON.stringify(pullDetails ?? {}),
  );
  writeFileSync(join(root, 'reviews.json'), JSON.stringify(reviews));
  writeFileSync(join(root, 'permissions.json'), JSON.stringify(permissions));
  writeFileSync(
    join(bin, 'gh'),
    `#!/usr/bin/env bash
set -euo pipefail
if [[ ${ghExit} -ne 0 ]]; then
  echo "simulated GitHub outage" >&2
  exit ${ghExit}
fi
endpoint="\${@: -1}"
case "$endpoint" in
  *"/check-runs?"*) exec cat "${join(root, 'checks.json')}" ;;
  *"/commits/"*"/pulls?"*) exec cat "${join(root, 'pulls.json')}" ;;
  *"/pulls/"*"/reviews?"*)
    [[ "$*" == *"--paginate"* && "$*" == *"--slurp"* ]] || {
      echo "review provenance must fetch every page" >&2
      exit 2
    }
    exec cat "${join(root, 'reviews.json')}"
    ;;
  *"/pulls/"*)
    number="\${endpoint##*/pulls/}"
    number="\${number%%\\?*}"
    node -e '
      const details = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      const number = process.argv[2];
      if (!Object.hasOwn(details, number)) {
        console.error("unexpected pull details fetch for #" + number);
        process.exit(2);
      }
      process.stdout.write(JSON.stringify(details[number]));
    ' "${join(root, 'pull-details.json')}" "$number"
    ;;
  *"/collaborators/"*"/permission"*)
    login="\${endpoint##*/collaborators/}"
    login="\${login%/permission}"
    node -e '
      const perms = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      const login = decodeURIComponent(process.argv[2]).toLowerCase();
      const key = Object.keys(perms).find((k) => k.toLowerCase() === login);
      if (!key) {
        console.error("404 permission for " + process.argv[2]);
        process.exit(1);
      }
      process.stdout.write(JSON.stringify({ permission: perms[key], user: { login: key } }));
    ' "${join(root, 'permissions.json')}" "$login"
    ;;
  *)
    echo "unexpected endpoint: $endpoint" >&2
    exit 2
    ;;
esac
`,
  );
  chmodSync(join(bin, 'gh'), 0o755);

  return {
    root,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      PROMOTE_GITHUB_REPOSITORY: 'mygogocash/gogocash-monorepo',
    },
  };
}

function run(f, extraArgs = []) {
  const args = [readinessScript, '--commit', commit, ...extraArgs];
  return spawnSync(process.execPath, args, {
    cwd: f.root,
    encoding: 'utf8',
    env: f.env,
  });
}

test.after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test('release readiness passes exact-SHA checks and a final-head admin approval', () => {
  const result = run(fixture());

  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /CI gate[\s\S]*success/);
  assert.match(result.stdout, /Release readiness · DevSecOps[\s\S]*success/);
  assert.match(
    result.stdout,
    /trusted review: PR #42, implementation-author -> independent-reviewer/,
  );
  assert.match(result.stdout, /RELEASE READY/);
});

test('release readiness blocks a failed included check and names it', () => {
  const result = run(
    fixture({
      checks: [
        { id: 1, name: 'CI gate', status: 'completed', conclusion: 'failure' },
        {
          id: 2,
          name: 'Release readiness · DevSecOps',
          status: 'completed',
          conclusion: 'success',
        },
      ],
    }),
  );
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0, output);
  assert.match(output, /CI gate/);
  assert.match(output, /failure/);
  assert.doesNotMatch(output, /^RELEASE READY/m);
});

test('release readiness > given failed CI/DevSecOps and admin author > then waives checks', () => {
  const result = run(
    fixture({
      checks: [
        { id: 1, name: 'CI gate', status: 'completed', conclusion: 'failure' },
        {
          id: 2,
          name: 'Release readiness · DevSecOps',
          status: 'queued',
          conclusion: null,
        },
      ],
      reviews: [],
      permissions: {
        'implementation-author': 'admin',
      },
    }),
  );
  const output = `${result.stdout}${result.stderr}`;

  assert.equal(result.status, 0, output);
  assert.match(output, /WAIVED required check: CI gate: failure \(admin-author\)/);
  assert.match(
    output,
    /WAIVED required check: Release readiness · DevSecOps: queued \(admin-author\)/,
  );
  assert.match(output, /RELEASE READY/);
});

test('release readiness accepts Depot/GitHub workflow-prefixed check names', () => {
  const result = run(
    fixture({
      checks: [
        {
          id: 1,
          name: 'CI / CI gate',
          status: 'completed',
          conclusion: 'success',
        },
        {
          id: 2,
          name: 'DevSecOps / Release readiness · DevSecOps',
          status: 'completed',
          conclusion: 'success',
        },
      ],
    }),
  );

  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /CI gate[\s\S]*success/);
  assert.match(result.stdout, /Release readiness · DevSecOps[\s\S]*success/);
  assert.match(result.stdout, /RELEASE READY/);
});

test('release readiness evaluates the newest rerun when check names repeat', () => {
  const result = run(
    fixture({
      checks: [
        { id: 10, name: 'CI gate', status: 'completed', conclusion: 'success' },
        { id: 11, name: 'CI gate', status: 'completed', conclusion: 'failure' },
        {
          id: 12,
          name: 'Release readiness · DevSecOps',
          status: 'completed',
          conclusion: 'success',
        },
      ],
    }),
  );
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0, output);
  assert.match(output, /CI gate[\s\S]*failure/);
});

test('release readiness > given non-admin author self-approve > then blocks', () => {
  const result = run(
    fixture({
      reviews: [
        {
          id: 1,
          state: 'APPROVED',
          submitted_at: '2026-07-28T00:10:00.000Z',
          user: { login: 'implementation-author' },
          commit_id: 'c'.repeat(40),
        },
      ],
    }),
  );
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0, output);
  assert.match(output, /no current admin approval/i);
});

test('release readiness > given admin author and no reviews > then admin-author attestation passes', () => {
  const result = run(
    fixture({
      reviews: [],
      permissions: {
        'implementation-author': 'admin',
      },
    }),
  );

  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(
    result.stdout,
    /trusted review: PR #42, implementation-author -> implementation-author \(admin-author\)/,
  );
  assert.match(result.stdout, /RELEASE READY/);
});

test('release readiness > given non-admin reviewer approve > then blocks', () => {
  const result = run(
    fixture({
      permissions: {
        'implementation-author': 'write',
        'independent-reviewer': 'write',
      },
    }),
  );
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0, output);
  assert.match(output, /no current admin approval/i);
});

test('release readiness fails closed when GitHub check evidence cannot be resolved', () => {
  const result = run(fixture({ ghExit: 1 }));
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0, output);
  assert.match(output, /GitHub check evidence/i);
  assert.match(output, /simulated GitHub outage/);
});

test('release readiness rejects a caller-supplied evidence repository', () => {
  const f = fixture();
  f.env.PROMOTE_GITHUB_REPOSITORY = 'attacker/copied-commit';
  const result = run(f);
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0, output);
  assert.match(output, /must be mygogocash\/gogocash-monorepo/);
});

test('a newer changes-requested review supersedes an older approval', () => {
  const result = run(
    fixture({
      reviews: [
        {
          id: 1,
          state: 'APPROVED',
          submitted_at: '2026-07-28T00:10:00.000Z',
          user: { login: 'independent-reviewer' },
          commit_id: 'c'.repeat(40),
        },
        {
          id: 2,
          state: 'CHANGES_REQUESTED',
          submitted_at: '2026-07-28T00:20:00.000Z',
          user: { login: 'independent-reviewer' },
          commit_id: 'c'.repeat(40),
        },
      ],
    }),
  );
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0, output);
  assert.match(output, /no current admin approval/i);
});

test('a newer comment-only review preserves an existing approval', () => {
  const result = run(
    fixture({
      reviews: [
        {
          id: 1,
          state: 'APPROVED',
          submitted_at: '2026-07-28T00:10:00.000Z',
          user: { login: 'independent-reviewer' },
          commit_id: 'c'.repeat(40),
        },
        {
          id: 2,
          state: 'COMMENTED',
          submitted_at: '2026-07-28T00:20:00.000Z',
          user: { login: 'independent-reviewer' },
          commit_id: 'c'.repeat(40),
        },
      ],
    }),
  );

  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /trusted review: PR #42, implementation-author -> independent-reviewer/);
});

test('a dismissed review revokes an older approval', () => {
  const result = run(
    fixture({
      reviews: [
        {
          id: 1,
          state: 'APPROVED',
          submitted_at: '2026-07-28T00:10:00.000Z',
          user: { login: 'independent-reviewer' },
          commit_id: 'c'.repeat(40),
        },
        {
          id: 2,
          state: 'DISMISSED',
          submitted_at: '2026-07-28T00:20:00.000Z',
          user: { login: 'independent-reviewer' },
          commit_id: 'c'.repeat(40),
        },
      ],
    }),
  );
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0, output);
  assert.match(output, /no current admin approval/i);
});

test('review provenance includes later GitHub API pages', () => {
  const result = run(
    fixture({
      reviews: [
        [
          {
            id: 1,
            state: 'APPROVED',
            submitted_at: '2026-07-28T00:10:00.000Z',
            user: { login: 'independent-reviewer' },
            commit_id: 'c'.repeat(40),
          },
        ],
        [
          {
            id: 101,
            state: 'CHANGES_REQUESTED',
            submitted_at: '2026-07-28T00:20:00.000Z',
            user: { login: 'independent-reviewer' },
            commit_id: 'c'.repeat(40),
          },
        ],
      ],
    }),
  );
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0, output);
  assert.match(output, /no current admin approval/i);
});

test('release readiness rejects an approval from an older PR head', () => {
  const result = run(
    fixture({
      reviews: [
        {
          id: 1,
          state: 'APPROVED',
          submitted_at: '2026-07-28T00:10:00.000Z',
          user: { login: 'independent-reviewer' },
          commit_id: 'b'.repeat(40),
        },
      ],
    }),
  );
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0, output);
  assert.match(output, /no current admin approval/i);
});

test('release readiness requires an associated PR to own the exact merge commit', () => {
  const result = run(
    fixture({
      pulls: [
        {
          number: 42,
          state: 'closed',
          merged_at: '2026-07-28T00:00:00.000Z',
          merge_commit_sha: 'b'.repeat(40),
          user: { login: 'implementation-author' },
          head: { sha: 'c'.repeat(40) },
        },
      ],
    }),
  );
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0, output);
  assert.match(output, /expected one merged PR/);
});

test('release readiness > given dependabot author merged by admin > then admin-merged-dependabot passes', () => {
  const result = run(
    fixture({
      authorId: 'dependabot[bot]',
      reviews: [],
      permissions: {
        'founder-admin': 'admin',
      },
      pulls: [
        {
          number: 42,
          state: 'closed',
          merged_at: '2026-07-28T00:00:00.000Z',
          merge_commit_sha: commit,
          user: { login: 'dependabot[bot]' },
          merged_by: { login: 'founder-admin' },
          head: { sha: 'c'.repeat(40) },
          html_url: 'https://github.com/mygogocash/gogocash-monorepo/pull/42',
        },
      ],
    }),
    ['--strict'],
  );

  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(
    result.stdout,
    /trusted review: PR #42, dependabot\[bot\] -> founder-admin \(admin-merged-dependabot\)/,
  );
  assert.match(result.stdout, /RELEASE READY/);
});

test('release readiness > given dependabot list payload without merger > then fetches PR for merged_by', () => {
  const result = run(
    fixture({
      reviews: [],
      permissions: {
        'founder-admin': 'maintain',
      },
      pulls: [
        {
          number: 42,
          state: 'closed',
          merged_at: '2026-07-28T00:00:00.000Z',
          merge_commit_sha: commit,
          user: { login: 'dependabot[bot]' },
          head: { sha: 'c'.repeat(40) },
          html_url: 'https://github.com/mygogocash/gogocash-monorepo/pull/42',
        },
      ],
      pullDetails: {
        42: {
          number: 42,
          state: 'closed',
          merged_at: '2026-07-28T00:00:00.000Z',
          merge_commit_sha: commit,
          user: { login: 'dependabot[bot]' },
          merged_by: { login: 'founder-admin' },
          head: { sha: 'c'.repeat(40) },
          html_url: 'https://github.com/mygogocash/gogocash-monorepo/pull/42',
        },
      },
    }),
    ['--strict'],
  );

  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(
    result.stdout,
    /trusted review: PR #42, dependabot\[bot\] -> founder-admin \(admin-merged-dependabot\)/,
  );
});

test('release readiness > given dependabot author merged by non-admin > then blocks', () => {
  const result = run(
    fixture({
      reviews: [],
      permissions: {
        'dependabot[bot]': 'read',
        'contributor': 'write',
      },
      pulls: [
        {
          number: 42,
          state: 'closed',
          merged_at: '2026-07-28T00:00:00.000Z',
          merge_commit_sha: commit,
          user: { login: 'dependabot[bot]' },
          merged_by: { login: 'contributor' },
          head: { sha: 'c'.repeat(40) },
          html_url: 'https://github.com/mygogocash/gogocash-monorepo/pull/42',
        },
      ],
    }),
    ['--strict'],
  );
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0, output);
  assert.match(output, /no current admin approval/i);
  assert.doesNotMatch(output, /admin-merged-dependabot/);
  assert.doesNotMatch(output, /^RELEASE READY/m);
});

test('release readiness > given non-dependabot bot author with admin merger > then blocks', () => {
  const result = run(
    fixture({
      reviews: [],
      permissions: {
        'github-actions[bot]': 'read',
        'founder-admin': 'admin',
      },
      pulls: [
        {
          number: 42,
          state: 'closed',
          merged_at: '2026-07-28T00:00:00.000Z',
          merge_commit_sha: commit,
          user: { login: 'github-actions[bot]' },
          merged_by: { login: 'founder-admin' },
          head: { sha: 'c'.repeat(40) },
          html_url: 'https://github.com/mygogocash/gogocash-monorepo/pull/42',
        },
      ],
    }),
    ['--strict'],
  );
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0, output);
  assert.match(output, /no current admin approval/i);
  assert.doesNotMatch(output, /admin-merged-dependabot/);
  assert.doesNotMatch(output, /^RELEASE READY/m);
});

test('release readiness > given dependabot merger with unresolvable permission > then fails closed', () => {
  const result = run(
    fixture({
      reviews: [],
      permissions: {
        'dependabot[bot]': 'read',
      },
      pulls: [
        {
          number: 42,
          state: 'closed',
          merged_at: '2026-07-28T00:00:00.000Z',
          merge_commit_sha: commit,
          user: { login: 'dependabot[bot]' },
          merged_by: { login: 'ghost-admin' },
          head: { sha: 'c'.repeat(40) },
          html_url: 'https://github.com/mygogocash/gogocash-monorepo/pull/42',
        },
      ],
    }),
    ['--strict'],
  );
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0, output);
  assert.match(output, /collaborator permission/i);
  assert.doesNotMatch(output, /^RELEASE READY/m);
});

test('release readiness > given queued required checks under --strict > then exits retryable', () => {
  const result = run(
    fixture({
      checks: [
        { id: 1, name: 'CI gate', status: 'queued', conclusion: null },
        {
          id: 2,
          name: 'Release readiness · DevSecOps',
          status: 'completed',
          conclusion: 'success',
        },
      ],
    }),
    ['--strict'],
  );
  const output = `${result.stdout}${result.stderr}`;

  assert.equal(result.status, 2, output);
  assert.match(output, /CI gate[\s\S]*queued/);
  assert.doesNotMatch(output, /^RELEASE READY/m);
});

test('release readiness > given cancelled required check > then exits terminal', () => {
  const result = run(
    fixture({
      checks: [
        { id: 1, name: 'CI gate', status: 'completed', conclusion: 'cancelled' },
        {
          id: 2,
          name: 'Release readiness · DevSecOps',
          status: 'completed',
          conclusion: 'success',
        },
      ],
    }),
    ['--strict'],
  );
  const output = `${result.stdout}${result.stderr}`;

  assert.equal(result.status, 1, output);
  assert.notEqual(result.status, 2, output);
  assert.match(output, /cancelled/);
});

test('release readiness > given failed required check > then exits terminal', () => {
  const result = run(
    fixture({
      checks: [
        { id: 1, name: 'CI gate', status: 'completed', conclusion: 'failure' },
        {
          id: 2,
          name: 'Release readiness · DevSecOps',
          status: 'completed',
          conclusion: 'success',
        },
      ],
    }),
    ['--strict'],
  );
  const output = `${result.stdout}${result.stderr}`;

  assert.equal(result.status, 1, output);
  assert.notEqual(result.status, 2, output);
});

test('release readiness > given missing admin approval under --strict > then exits terminal', () => {
  const result = run(
    fixture({
      reviews: [],
      permissions: {
        'implementation-author': 'write',
      },
    }),
    ['--strict'],
  );
  const output = `${result.stdout}${result.stderr}`;

  assert.equal(result.status, 1, output);
  assert.notEqual(result.status, 2, output);
  assert.match(output, /no current admin approval/i);
});


