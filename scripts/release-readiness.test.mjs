import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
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
// Depot Checks, on .depot/check-run-apps.json; Depot Code Access, whose token
// every job holds; and an app with checks: write that is on no list.
const DEPOT_CHECKS = { id: 4964980, slug: 'depot-checks' };
const DEPOT_CODE_ACCESS = { id: 219785, slug: 'depot-code-access' };
const OTHER_APP = { id: 15368, slug: 'github-actions' };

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
  // The pages `gh api --paginate --slurp` returns; one page of `checks` by default.
  checkPages,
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
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'release-readiness-'));
  roots.push(root);
  const bin = join(root, 'bin');
  mkdirSync(bin);

  // A check run with no app named is one Depot Checks posted.
  const runs = checks.map((check) => ('app' in check ? check : { ...check, app: DEPOT_CHECKS }));
  writeFileSync(
    join(root, 'checks.json'),
    JSON.stringify(checkPages ?? [{ total_count: runs.length, check_runs: runs }]),
  );
  writeFileSync(join(root, 'pulls.json'), JSON.stringify(pulls));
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
  *"/check-runs?"*)
    [[ "$endpoint" == *"filter=all"* && "$*" == *"--paginate"* && "$*" == *"--slurp"* ]] || {
      echo "check evidence must read every run on every page" >&2
      exit 2
    }
    exec cat "${join(root, 'checks.json')}"
    ;;
  *"/commits/"*"/pulls?"*) exec cat "${join(root, 'pulls.json')}" ;;
  *"/pulls/"*"/reviews?"*)
    [[ "$*" == *"--paginate"* && "$*" == *"--slurp"* ]] || {
      echo "review provenance must fetch every page" >&2
      exit 2
    }
    exec cat "${join(root, 'reviews.json')}"
    ;;
  *"/collaborators/"*"/permission"*)
    login="\${endpoint##*/collaborators/}"
    login="\${login%/permission}"
    login="$(printf '%b' "\${login//%/\\x}")"
    node -e '
      const perms = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      const login = process.argv[2].toLowerCase();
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

function run(f, script = readinessScript) {
  const args = [script, '--commit', commit];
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

// 26 Nov 2026: a pull request job's token writes check runs as Depot Code
// Access (219785), so only the apps in .depot/check-run-apps.json count.
const gateFrom = (app, conclusion = 'success') => [
  { id: 1, name: 'CI / CI gate', status: 'completed', conclusion, app },
  { id: 2, name: 'DevSecOps / Release readiness · DevSecOps', status: 'completed', conclusion: 'success' },
];

test('release readiness counts a check run only from an accepted app; 219785, another app or none reads as missing', () => {
  const accepted = run(fixture({ checks: gateFrom({ id: 5732823, slug: 'depot-checks-5' }) }));
  assert.equal(accepted.status, 0, `${accepted.stdout}${accepted.stderr}`);
  assert.match(accepted.stdout, /RELEASE READY/);
  for (const [label, app, why] of [
    ['Depot Code Access', DEPOT_CODE_ACCESS, /only from app 219785, not on the accepted list \(219785 is Depot Code Access: a fallback or a forgery\)/],
    ['another app', OTHER_APP, /only from app 15368, not on the accepted list\)/],
    ['no app', null, /only from app none, not on the accepted list\)/],
  ]) {
    const result = run(fixture({ checks: gateFrom(app) }));
    const output = `${result.stdout}${result.stderr}`;
    assert.notEqual(result.status, 0, `${label}: ${output}`);
    assert.match(output, /BLOCKED required check: CI gate: missing \(/, label);
    assert.match(output, why, label);
    assert.doesNotMatch(output, /^RELEASE READY/m, label);
  }
  // Another app's run beside an accepted one is ignored: it cannot fail the gate, nor pass it.
  const ignored = run(fixture({ checks: [...gateFrom(DEPOT_CHECKS), { id: 3, name: 'CI / CI gate', status: 'completed', conclusion: 'failure', app: DEPOT_CODE_ACCESS }] }));
  assert.equal(ignored.status, 0, `${ignored.stdout}${ignored.stderr}`);
});

test('release readiness reads every run: an older accepted run that failed or never finished blocks, though a newer one passed', () => {
  for (const [status, conclusion, state] of [
    ['completed', 'failure', 'failure'],
    ['completed', 'cancelled', 'cancelled'],
    ['in_progress', null, 'in_progress'],
    ['queued', null, 'queued'],
  ]) {
    const result = run(
      fixture({
        checks: [
          { id: 10, name: 'CI gate', status, conclusion },
          { id: 11, name: 'CI gate', status: 'completed', conclusion: 'success' },
          { id: 12, name: 'Release readiness · DevSecOps', status: 'completed', conclusion: 'success' },
        ],
      }),
    );
    const output = `${result.stdout}${result.stderr}`;
    assert.notEqual(result.status, 0, `${state}: ${output}`);
    assert.match(output, new RegExp(`BLOCKED required check: CI gate: ${state}$`, 'm'), state);
  }
});

test('release readiness reads every page of check runs, and refuses a read that holds fewer runs than GitHub counted', () => {
  const [gate, devsecops] = gateFrom(DEPOT_CHECKS);
  const failed = { ...gate, id: 3, conclusion: 'failure' };
  const paged = run(fixture({ checkPages: [{ total_count: 3, check_runs: [gate, devsecops] }, { total_count: 3, check_runs: [failed] }] }));
  assert.notEqual(paged.status, 0, paged.stdout);
  assert.match(`${paged.stdout}${paged.stderr}`, /BLOCKED required check: CI gate: failure/, 'a failed run on page 2 counts');
  const short = run(fixture({ checkPages: [{ total_count: 3, check_runs: [gate, devsecops] }] }));
  assert.notEqual(short.status, 0, short.stdout);
  assert.match(short.stderr, /NOT RELEASE READY: GitHub check evidence held 2 of the 3 check runs it counted/);
  const noRuns = run(fixture({ checkPages: [{ message: 'Not Found' }] }));
  assert.notEqual(noRuns.status, 0, noRuns.stdout);
  assert.match(noRuns.stderr, /did not contain check_runs/);
});

test('release readiness refuses when its accepted app list is missing, empty, unreadable or names 219785, even for an admin author with 219785 runs that passed', () => {
  for (const [label, list] of [
    ['a missing list', null],
    ['an empty list', '{"acceptedCheckApps": []}'],
    ['a list that is not JSON', '{"acceptedCheckApps": [4964980,'],
    ['a list without its key', '{"apps": [4964980]}'],
    ['a list naming 219785', '{"acceptedCheckApps": [4964980, 219785]}'],
    ['a list of names, not ids', '{"acceptedCheckApps": ["depot-checks"]}'],
  ]) {
    // A copy of the script with the list beside it, as each checkout holds them.
    const tree = mkdtempSync(join(tmpdir(), 'release-readiness-list-'));
    roots.push(tree);
    for (const file of ['scripts/release-readiness.mjs', 'scripts/ci/check-run-apps.mjs', 'scripts/lib/scrub-git-env.mjs']) {
      mkdirSync(dirname(join(tree, file)), { recursive: true });
      copyFileSync(resolve(repoRoot, file), join(tree, file));
    }
    if (list !== null) {
      mkdirSync(join(tree, '.depot'));
      writeFileSync(join(tree, '.depot/check-run-apps.json'), list);
    }
    const f = fixture({
      checks: [
        { id: 1, name: 'CI / CI gate', status: 'completed', conclusion: 'success', app: DEPOT_CODE_ACCESS },
        { id: 2, name: 'DevSecOps / Release readiness · DevSecOps', status: 'completed', conclusion: 'success', app: DEPOT_CODE_ACCESS },
      ],
      reviews: [],
      permissions: { 'implementation-author': 'admin' },
    });
    const result = run(f, join(tree, 'scripts/release-readiness.mjs'));
    const output = `${result.stdout}${result.stderr}`;
    assert.notEqual(result.status, 0, `${label}: ${output}`);
    assert.match(result.stderr, /NOT RELEASE READY: the accepted check-run app list/, label);
    assert.doesNotMatch(output, /WAIVED|^RELEASE READY/m, `${label}: no waiver rescues an unusable list`);
  }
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
