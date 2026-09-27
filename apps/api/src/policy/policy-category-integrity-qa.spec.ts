import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const script = resolve(
  process.cwd(),
  '../../scripts/policy-category-integrity-qa.sh',
);
const failureQaScript = resolve(
  process.cwd(),
  '../../scripts/staging-policy-lifecycle-qa.sh',
);
const uiSpec = resolve(
  process.cwd(),
  '../../e2e/cross-system/policy-category-integrity-ui.spec.ts',
);
const rolloutDoc = resolve(
  process.cwd(),
  '../../docs/policy-category-integrity-rollout.md',
);

/**
 * process.env with every GIT_* variable removed.
 *
 * Git exports GIT_DIR (plus GIT_INDEX_FILE, GIT_WORK_TREE and friends) for the
 * duration of any hook, so this suite runs with them set whenever the
 * .githooks/pre-push gate invokes it. The fixtures below build a throwaway repo
 * under tmpdir and shell out to git with `cwd: repo` — but cwd does NOT override
 * an inherited GIT_DIR, so those commands silently target the outer repository.
 *
 * In a normal clone GIT_DIR is the relative string ".git", which happens to
 * resolve inside the temp repo, so the leak stays invisible. In a git worktree
 * it is an absolute path (.git/worktrees/<name>), so `git add .` fails with
 * "fatal: this operation must be run in a work tree" and the pre-push gate is
 * unpassable from every worktree.
 *
 * The leak is also destructive, not merely noisy: `git init` under a leaked
 * worktree GIT_DIR rewrites the real repository's shared config and flips
 * core.bare to true, which breaks the developer's actual checkout until it is
 * manually reset. Scrub the whole GIT_* namespace rather than a denylist of the
 * variables that happen to bite today.
 */
function gitSafeEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
}

/** Run git against a fixture repo, isolated from any inherited git context. */
function gitInRepo(repo: string, args: readonly string[]): string {
  return execFileSync('git', [...args], {
    cwd: repo,
    encoding: 'utf8',
    env: gitSafeEnv(),
  });
}

/** Commit every file in a fixture repo and return its exact HEAD SHA. */
function commitFixture(repo: string, message: string): string {
  gitInRepo(repo, ['init', '-q']);
  gitInRepo(repo, ['add', '.']);
  gitInRepo(repo, [
    '-c',
    'user.name=Policy QA',
    '-c',
    'user.email=policy-qa@example.invalid',
    'commit',
    '-qm',
    message,
  ]);
  return gitInRepo(repo, ['rev-parse', 'HEAD']).trim();
}

const PREVIEW_API_URL = 'https://api-preview.gogocash.co';
const PREVIEW_ADMIN_URL = 'https://admin-staging.gogocash.co';
const FIXTURE_MONGO_URI = 'mongodb://localhost:27017/gogocash-dev';
const fixtureFingerprint = createHash('sha256')
  .update('localhost:27017/gogocash-dev')
  .digest('hex')
  .slice(0, 16);

const deploymentProof = (environment: string, revision: string) =>
  JSON.stringify({
    schema: 'gogocash.deployment-revision.v1',
    environment,
    revision,
  });

describe('policy category integrity hosted QA gate', () => {
  let sandbox: string;
  let fakeBin: string;
  let networkLog: string;

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), 'policy-category-qa-'));
    fakeBin = join(sandbox, 'bin');
    networkLog = join(sandbox, 'network.log');
    mkdirSync(fakeBin);
    writeFileSync(
      join(fakeBin, 'curl'),
      `#!/usr/bin/env bash
printf '%s\n' "$*" >>"$NETWORK_LOG"
if [[ "$*" == *'/offer/deployment-proof'* ]]; then
  printf '%s\n' "\${DEPLOYMENT_PROOF_RESPONSE}"
  exit 0
fi
printf '{"unexpected":true}\n'
exit 99
`,
      { mode: 0o700 },
    );
  });

  afterEach(() => rmSync(sandbox, { force: true, recursive: true }));

  const run = (extraEnv: NodeJS.ProcessEnv = {}) =>
    spawnSync('bash', [script], {
      encoding: 'utf8',
      env: {
        PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
        NETWORK_LOG: networkLog,
        ...extraEnv,
      },
    });

  /**
   * A committed copy of the three tracked QA artifacts plus a reviewed removal
   * hook, so the category script passes its SHA, tracked-file and hook gates.
   */
  const buildCategoryFixture = () => {
    const repo = join(sandbox, 'repo');
    const copiedScript = join(repo, 'scripts/policy-category-integrity-qa.sh');
    const copiedFailureQaScript = join(
      repo,
      'scripts/staging-policy-lifecycle-qa.sh',
    );
    const copiedSpec = join(
      repo,
      'e2e/cross-system/policy-category-integrity-ui.spec.ts',
    );
    const removalHook = join(repo, 'scripts/policy-qa-remove-hook.sh');
    mkdirSync(join(repo, 'scripts'), { recursive: true });
    mkdirSync(join(repo, 'e2e/cross-system'), { recursive: true });
    copyFileSync(script, copiedScript);
    copyFileSync(failureQaScript, copiedFailureQaScript);
    copyFileSync(uiSpec, copiedSpec);
    writeFileSync(removalHook, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    chmodSync(copiedScript, 0o755);
    chmodSync(copiedFailureQaScript, 0o755);
    const candidateSha = commitFixture(repo, 'qa fixture');
    const backup = join(sandbox, 'backup-evidence.txt');
    writeFileSync(backup, `${candidateSha}\n${fixtureFingerprint}\nverified\n`);
    const removalHookHash = createHash('sha256')
      .update(readFileSync(removalHook))
      .digest('hex');
    return { copiedScript, candidateSha, backup, removalHookHash };
  };

  /** Every prepare-retire gate for `environment`, exactly as an operator sets it. */
  const gatedPrepareEnv = (input: {
    environment: string;
    marker: string;
    candidateSha: string;
    backup: string;
    removalHookHash: string;
    proof: string;
  }): NodeJS.ProcessEnv => {
    const { environment, marker, candidateSha, removalHookHash } = input;
    const fingerprint = fixtureFingerprint;
    return {
      // Scrubbed: the QA scripts run `git -C "$REPO_ROOT" …`, and an
      // inherited GIT_DIR overrides -C, redirecting them at the outer repo.
      ...gitSafeEnv(),
      PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
      NETWORK_LOG: networkLog,
      DEPLOYMENT_PROOF_RESPONSE: input.proof,
      EXECUTE: '1',
      PHASE: 'prepare-retire',
      ENVIRONMENT: environment,
      API_URL: PREVIEW_API_URL,
      ADMIN_URL: PREVIEW_ADMIN_URL,
      CANDIDATE_SHA: candidateSha,
      QA_OWNER: 'owner',
      QA_MARKER: marker,
      MONGO_URI: FIXTURE_MONGO_URI,
      MONGO_TARGET_FINGERPRINT: fingerprint,
      BACKUP_EVIDENCE_FILE: input.backup,
      WRITER_DRAIN_CONFIRM: `drained-old-writers:${environment}:${candidateSha}:${fingerprint}`,
      QA_EVIDENCE_HMAC_KEY: 'h'.repeat(32),
      ADMIN_JWT: 'redacted-test-token',
      ADMIN_UI_EMAIL: 'admin@example.invalid',
      ADMIN_UI_PASSWORD: 'redacted-test-password',
      INVOLVE_QA_OFFER_ID: '123456',
      INVOLVE_SYNC_CONFIRM: `sync-involve-qa:${environment}:${marker}:123456`,
      INVOLVE_REMOVE_HOOK: 'scripts/policy-qa-remove-hook.sh',
      INVOLVE_REMOVE_HOOK_SHA256: removalHookHash,
      INVOLVE_REMOVE_CONFIRM: `remove-involve-qa:${environment}:${candidateSha}:${marker}:123456:${removalHookHash}`,
      POLICY_QA_FAILURE_INJECTION_SECRET: 's'.repeat(32),
      POLICY_QA_FAILURE_CONFIRM: `run-policy-failure-injection:${environment}:${candidateSha}:${marker}-failure:${marker}-failure-after-put:${fingerprint}`,
      QA_CONFIRM: `run-policy-category-integrity-qa:${environment}:${candidateSha}:${marker}:${fingerprint}`,
    };
  };

  /** A committed copy of the lifecycle (after-Put failure) script alone. */
  const buildFailureRunnerFixture = () => {
    const repo = join(sandbox, 'failure-runner-repo');
    const copiedFailureQaScript = join(
      repo,
      'scripts/staging-policy-lifecycle-qa.sh',
    );
    mkdirSync(join(repo, 'scripts'), { recursive: true });
    copyFileSync(failureQaScript, copiedFailureQaScript);
    chmodSync(copiedFailureQaScript, 0o755);
    const candidateSha = commitFixture(repo, 'failure runner fixture');
    return { copiedFailureQaScript, candidateSha };
  };

  /** Every lifecycle gate for the preview lane, exactly as an operator sets it. */
  const gatedFailureEnv = (input: {
    marker: string;
    candidateSha: string;
    evidenceFile: string;
    proof: string;
  }): NodeJS.ProcessEnv => {
    const { marker, candidateSha } = input;
    const requestKey = `${marker}-after-put`;
    return {
      ...gitSafeEnv(),
      PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
      NETWORK_LOG: networkLog,
      DEPLOYMENT_PROOF_RESPONSE: input.proof,
      EXECUTE: '1',
      ENVIRONMENT: 'preview',
      API_URL: PREVIEW_API_URL,
      CANDIDATE_SHA: candidateSha,
      FAILURE_MARKER: marker,
      FAILURE_REQUEST_KEY: requestKey,
      POLICY_QA_FAILURE_INJECTION_SECRET: 's'.repeat(32),
      POLICY_QA_FAILURE_CONFIRM: `run-policy-failure-injection:preview:${candidateSha}:${marker}:${requestKey}:${fixtureFingerprint}`,
      MONGO_URI: FIXTURE_MONGO_URI,
      MONGO_TARGET_FINGERPRINT: fixtureFingerprint,
      ADMIN_JWT: 'redacted-test-token',
      QA_EVIDENCE_HMAC_KEY: 'h'.repeat(32),
      FAILURE_EVIDENCE_FILE: input.evidenceFile,
    };
  };

  // Regression guard. The fixtures below only worked by accident: in a normal
  // clone the inherited GIT_DIR is the relative ".git", which resolves inside
  // the temp repo. Under a git worktree it is absolute, so every fixture git
  // call retargeted the developer's real repository — failing the suite, and
  // rewriting that repository's shared config (core.bare) on `git init`.
  //
  // Asserted explicitly rather than left to ambient environment, because the
  // leak is invisible unless GIT_DIR happens to be set, and it is only set when
  // a git hook is driving the run.
  it('runs fixture git commands against the fixture repo even when GIT_DIR is exported', () => {
    const repo = join(sandbox, 'env-leak-repo');
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, 'file.txt'), 'contents\n');

    const poisonedGitDir = join(sandbox, 'poisoned-worktree-gitdir');
    const previousGitDir = process.env.GIT_DIR;
    process.env.GIT_DIR = poisonedGitDir;

    try {
      gitInRepo(repo, ['init', '-q']);
      gitInRepo(repo, ['add', '.']);
      gitInRepo(repo, [
        '-c',
        'user.name=Policy QA',
        '-c',
        'user.email=policy-qa@example.invalid',
        'commit',
        '-qm',
        'env leak guard',
      ]);

      // Landed in the fixture repo...
      expect(gitInRepo(repo, ['rev-parse', 'HEAD']).trim()).toMatch(
        /^[0-9a-f]{40}$/,
      );
      // ...and never touched the directory GIT_DIR pointed at.
      expect(existsSync(poisonedGitDir)).toBe(false);
    } finally {
      if (previousGitDir === undefined) {
        delete process.env.GIT_DIR;
      } else {
        process.env.GIT_DIR = previousGitDir;
      }
    }
  });

  it('strips the whole GIT_* namespace, not just GIT_DIR', () => {
    const previous = {
      GIT_DIR: process.env.GIT_DIR,
      GIT_WORK_TREE: process.env.GIT_WORK_TREE,
      GIT_INDEX_FILE: process.env.GIT_INDEX_FILE,
    };
    process.env.GIT_DIR = '/tmp/nope';
    process.env.GIT_WORK_TREE = '/tmp/nope';
    process.env.GIT_INDEX_FILE = '/tmp/nope';

    try {
      const scrubbed = gitSafeEnv();

      expect(Object.keys(scrubbed).filter((k) => k.startsWith('GIT_'))).toEqual(
        [],
      );
      // Everything else survives — PATH in particular, or git is unrunnable.
      expect(scrubbed.PATH).toBe(process.env.PATH);
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  });

  it('is a zero-network, zero-write planner by default', () => {
    const evidenceDir = join(sandbox, 'evidence');
    const result = run({ EVIDENCE_DIR: evidenceDir });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('NO NETWORK; NO WRITES');
    expect(result.stdout).toContain('prepare-retire');
    expect(result.stdout).toContain('purge');
    expect(existsSync(networkLog)).toBe(false);
    expect(existsSync(evidenceDir)).toBe(false);
  });

  it('refuses execution before network access when exact gates are absent', () => {
    const result = run({ EXECUTE: '1' });
    expect(result.status).toBe(64);
    expect(result.stderr).toContain('PHASE must be prepare-retire or purge');
    expect(existsSync(networkLog)).toBe(false);
  });

  it('binds the candidate SHA to Railway deployment proof before any mutation', () => {
    const source = readFileSync(script, 'utf8');
    expect(source).toContain('"$API_URL/offer/deployment-proof"');
    expect(source).toContain('gogocash.deployment-revision.v1');
    expect(source).toContain('DEPLOYED_REVISION');
    expect(source).toContain('DEPLOYED_ENVIRONMENT');
    expect(source.indexOf('/offer/deployment-proof')).toBeLessThan(
      source.indexOf('/policy/aggregate-capability'),
    );
    expect(source.indexOf('/offer/deployment-proof')).toBeLessThan(
      source.indexOf('/policy/aggregate"'),
    );
  });

  it.each(['dev', 'staging'])(
    'refuses the retired %s environment with an actionable message before network access',
    (retired) => {
      const result = run({
        EXECUTE: '1',
        PHASE: 'prepare-retire',
        ENVIRONMENT: retired,
        API_URL: 'https://api-staging.gogocash.co',
        ADMIN_URL: PREVIEW_ADMIN_URL,
      });
      expect(result.status).toBe(64);
      expect(result.stderr).toContain(
        `REFUSED: ENVIRONMENT=${retired} is retired: Railway has no dev or staging lane; use ENVIRONMENT=preview with API_URL=${PREVIEW_API_URL}`,
      );
      expect(existsSync(networkLog)).toBe(false);
    },
  );

  it('refuses an unknown environment with the generic preview-only message', () => {
    for (const environment of ['', 'production', 'Preview']) {
      const result = run({
        EXECUTE: '1',
        PHASE: 'purge',
        ENVIRONMENT: environment,
      });
      expect(result.status).toBe(64);
      expect(result.stderr).toContain('ENVIRONMENT must be preview');
    }
    expect(existsSync(networkLog)).toBe(false);
  });

  it('pins the preview API and Admin URL pair', () => {
    const wrongApi = run({
      EXECUTE: '1',
      PHASE: 'prepare-retire',
      ENVIRONMENT: 'preview',
      API_URL: 'https://api-staging.gogocash.co',
      ADMIN_URL: PREVIEW_ADMIN_URL,
    });
    expect(wrongApi.status).toBe(64);
    expect(wrongApi.stderr).toContain(
      `API_URL must exactly equal ${PREVIEW_API_URL}`,
    );

    const wrongAdmin = run({
      EXECUTE: '1',
      PHASE: 'prepare-retire',
      ENVIRONMENT: 'preview',
      API_URL: PREVIEW_API_URL,
      ADMIN_URL: 'https://admin-preview.gogocash.co',
    });
    expect(wrongAdmin.status).toBe(64);
    expect(wrongAdmin.stderr).toContain(
      `ADMIN_URL must exactly equal ${PREVIEW_ADMIN_URL}`,
    );
    expect(existsSync(networkLog)).toBe(false);
  });

  it('refuses a marker owned by a retired environment', () => {
    for (const marker of [
      'policy-qa-dev-x-owner',
      'policy-qa-staging-x-owner',
      'policy-qa-production-x-owner',
    ]) {
      const result = run({
        EXECUTE: '1',
        PHASE: 'prepare-retire',
        ENVIRONMENT: 'preview',
        API_URL: PREVIEW_API_URL,
        ADMIN_URL: PREVIEW_ADMIN_URL,
        CANDIDATE_SHA: 'a'.repeat(40),
        QA_OWNER: 'owner',
        QA_MARKER: marker,
      });
      expect(result.status).toBe(64);
      expect(result.stderr).toContain(
        'QA_MARKER is not owned by the declared environment and owner',
      );
    }
    expect(existsSync(networkLog)).toBe(false);
  });

  it('dynamically refuses a Railway revision mismatch before a hosted mutation', () => {
    const fixture = buildCategoryFixture();
    const marker = 'policy-qa-preview-revision-owner';
    const result = spawnSync('bash', [fixture.copiedScript], {
      encoding: 'utf8',
      env: gatedPrepareEnv({
        ...fixture,
        environment: 'preview',
        marker,
        proof: deploymentProof('preview', 'f'.repeat(40)),
      }),
    });
    expect(result.status).toBe(64);
    expect(result.stderr).toContain(
      'deployed revision does not match CANDIDATE_SHA',
    );
    const calls = readFileSync(networkLog, 'utf8');
    expect(calls).toContain(`${PREVIEW_API_URL}/offer/deployment-proof`);
    expect(calls).not.toContain('/policy/aggregate-capability');
    expect(calls).not.toContain('/policy/aggregate');
  });

  it('dynamically refuses a Railway environment mismatch before a hosted mutation', () => {
    const fixture = buildCategoryFixture();
    const marker = 'policy-qa-preview-environment-owner';
    for (const attested of ['staging', 'dev', 'production']) {
      rmSync(networkLog, { force: true });
      const result = spawnSync('bash', [fixture.copiedScript], {
        encoding: 'utf8',
        env: gatedPrepareEnv({
          ...fixture,
          environment: 'preview',
          marker,
          proof: deploymentProof(attested, fixture.candidateSha),
        }),
      });
      expect(result.status).toBe(64);
      expect(result.stderr).toContain(
        'deployed environment does not match ENVIRONMENT',
      );
      const calls = readFileSync(networkLog, 'utf8');
      expect(calls).toContain(`${PREVIEW_API_URL}/offer/deployment-proof`);
      expect(calls).not.toContain('/policy/aggregate-capability');
      expect(calls).not.toContain('/policy/qa/failure-injection');
    }
  });

  it('lifecycle refuses a staging-attested proof under ENVIRONMENT=preview before arming', () => {
    const fixture = buildFailureRunnerFixture();
    const evidenceFile = join(sandbox, 'failure-evidence.json');
    const result = spawnSync('bash', [fixture.copiedFailureQaScript], {
      encoding: 'utf8',
      env: gatedFailureEnv({
        marker: 'policy-qa-preview-proof-owner',
        candidateSha: fixture.candidateSha,
        evidenceFile,
        proof: deploymentProof('staging', fixture.candidateSha),
      }),
    });
    expect(result.status).toBe(64);
    expect(result.stderr).toContain(
      'deployed environment or revision does not match the requested target',
    );
    const calls = readFileSync(networkLog, 'utf8');
    expect(calls).toContain(`${PREVIEW_API_URL}/offer/deployment-proof`);
    expect(calls).not.toContain('/policy/qa/failure-injection');
    expect(existsSync(evidenceFile)).toBe(false);
  });

  it.each([
    [
      'redirects to Cloudflare Access',
      '302 https://gogocash.cloudflareaccess.com/cdn-cgi/access/login/admin-staging.gogocash.co',
      'Admin UI is behind Cloudflare Access',
    ],
    ['returns HTTP 503', '503 ', 'Admin sign-in page returned HTTP 503'],
  ])(
    'given the Admin sign-in page %s > then prepare-retire refuses before any hosted write',
    (_label, probeResponse, message) => {
      const fixture = buildCategoryFixture();
      const marker = 'policy-qa-preview-admin-probe-owner';
      writeFileSync(
        join(fakeBin, 'curl'),
        `#!/usr/bin/env bash
printf '%s\n' "$*" >>"$NETWORK_LOG"
if [[ "$*" == *'/offer/deployment-proof'* ]]; then
  printf '%s\n' "\${DEPLOYMENT_PROOF_RESPONSE}"
elif [[ "$*" == *'${PREVIEW_ADMIN_URL}/signin'* ]]; then
  printf '%s' "$ADMIN_PROBE_RESPONSE"
else
  printf '{"unexpected":true}\n599\n'
fi
`,
        { mode: 0o700 },
      );
      const result = spawnSync('bash', [fixture.copiedScript], {
        encoding: 'utf8',
        env: {
          ...gatedPrepareEnv({
            ...fixture,
            environment: 'preview',
            marker,
            proof: deploymentProof('preview', fixture.candidateSha),
          }),
          ADMIN_PROBE_RESPONSE: probeResponse,
        },
      });
      expect(result.status).toBe(64);
      expect(result.stderr).toContain(message);
      const calls = readFileSync(networkLog, 'utf8');
      expect(calls).toContain(`${PREVIEW_ADMIN_URL}/signin`);
      // Read-only calls only: no capability check, arm, or write followed.
      expect(calls).not.toContain('/policy/aggregate-capability');
      expect(calls).not.toMatch(/-X (POST|PUT|PATCH|DELETE)/);
    },
  );

  it('passes ENVIRONMENT=preview through to the lifecycle proof, which re-attests before arming', () => {
    const fixture = buildCategoryFixture();
    const marker = 'policy-qa-preview-passthrough-owner';
    // Capability passes; the arm is denied, so the lifecycle script fails at
    // arm and its exit trap must still disarm. No aggregate write may follow.
    writeFileSync(
      join(fakeBin, 'curl'),
      `#!/usr/bin/env bash
printf '%s\n' "$*" >>"$NETWORK_LOG"
if [[ "$*" == *'/offer/deployment-proof'* ]]; then
  printf '%s\n' "\${DEPLOYMENT_PROOF_RESPONSE}"
elif [[ "$*" == *'${PREVIEW_ADMIN_URL}/signin'* ]]; then
  printf '200 '
elif [[ "$*" == *'/policy/aggregate-capability'* ]]; then
  printf '{"supported":true,"topology":"replica-set"}\n200\n'
elif [[ "$*" == *'/policy/qa/failure-injection'* && "$*" == *'-X POST'* ]]; then
  printf '{"message":"Forbidden"}\n403\n'
elif [[ "$*" == *'/policy/qa/failure-injection'* && "$*" == *'-X DELETE'* ]]; then
  printf '{"environment":"%s","candidate_sha":"%s","marker":"%s","request_key":"%s","disarmed":false}\n200\n' \
    "$ENVIRONMENT" "$CANDIDATE_SHA" "$FAILURE_MARKER" "$FAILURE_REQUEST_KEY"
else
  printf '{"unexpected":true}\n599\n'
fi
`,
      { mode: 0o700 },
    );
    const result = spawnSync('bash', [fixture.copiedScript], {
      encoding: 'utf8',
      env: gatedPrepareEnv({
        ...fixture,
        environment: 'preview',
        marker,
        proof: deploymentProof('preview', fixture.candidateSha),
      }),
    });
    expect(result.status).toBe(64);
    // The lifecycle script accepted ENVIRONMENT=preview and reached the arm.
    expect(result.stderr).not.toContain('ENVIRONMENT must be preview');
    expect(result.stderr).not.toContain('is retired');
    expect(result.stderr).toContain('failure injection arm returned HTTP 403');
    expect(result.stderr).toContain('hosted after-Put failure proof failed');
    // Logged argv can span lines (curl -w carries a newline), so order the
    // calls by string offset rather than by line.
    const calls = readFileSync(networkLog, 'utf8');
    const proofUrl = `${PREVIEW_API_URL}/offer/deployment-proof`;
    const categoryProof = calls.indexOf(proofUrl);
    const capability = calls.indexOf('/policy/aggregate-capability');
    const lifecycleProof = calls.indexOf(proofUrl, capability);
    const arm = calls.indexOf('-X POST', lifecycleProof);
    const armUrl = calls.indexOf(
      `${PREVIEW_API_URL}/policy/qa/failure-injection`,
      arm,
    );
    const disarm = calls.indexOf('-X DELETE', armUrl);
    // The category script's own proof is the very first network call.
    expect(calls.split('\n')[0]).toContain(proofUrl);
    expect(capability).toBeGreaterThan(categoryProof);
    expect(lifecycleProof).toBeGreaterThan(capability);
    expect(arm).toBeGreaterThan(lifecycleProof);
    expect(armUrl).toBeGreaterThan(arm);
    expect(disarm).toBeGreaterThan(armUrl);
    expect(calls).not.toContain('-X PUT');
  });

  it('disarms from the exit trap when the arm request succeeded but its response is invalid', () => {
    const fixture = buildFailureRunnerFixture();
    const marker = 'policy-qa-preview-trap-owner';
    const evidenceFile = join(sandbox, 'failure-evidence.json');

    // The arm response deliberately reports "staging": a response for another
    // environment is the invalid-response trigger that must still disarm.
    writeFileSync(
      join(fakeBin, 'curl'),
      `#!/usr/bin/env bash
printf '%s\n' "$*" >>"$NETWORK_LOG"
if [[ "$*" == *'/offer/deployment-proof'* ]]; then
  printf '%s\n' "\${DEPLOYMENT_PROOF_RESPONSE}"
elif [[ "$*" == *'/policy/qa/failure-injection'* && "$*" == *'-X POST'* ]]; then
  printf '{"armed":true,"one_shot":true,"environment":"staging","candidate_sha":"%s","marker":"%s","request_key":"%s","failure_point":"after-media-put-before-db-commit"}\n201\n' \
    "$CANDIDATE_SHA" "$FAILURE_MARKER" "$FAILURE_REQUEST_KEY"
elif [[ "$*" == *'/policy/qa/failure-injection'* && "$*" == *'-X DELETE'* ]]; then
  printf '{"environment":"%s","candidate_sha":"%s","marker":"%s","request_key":"%s","disarmed":true}\n200\n' \
    "$ENVIRONMENT" "$CANDIDATE_SHA" "$FAILURE_MARKER" "$FAILURE_REQUEST_KEY"
else
  printf '{"unexpected":true}\n599\n'
fi
`,
      { mode: 0o700 },
    );

    const result = spawnSync('bash', [fixture.copiedFailureQaScript], {
      encoding: 'utf8',
      env: gatedFailureEnv({
        marker,
        candidateSha: fixture.candidateSha,
        evidenceFile,
        proof: deploymentProof('preview', fixture.candidateSha),
      }),
    });
    expect(result.status).toBe(64);
    expect(result.stderr).toContain(
      'failure injection arm response is invalid',
    );
    const calls = readFileSync(networkLog, 'utf8');
    const post = calls.indexOf('-X POST');
    const disarm = calls.indexOf('-X DELETE');
    expect(post).toBeGreaterThan(-1);
    expect(disarm).toBeGreaterThan(post);
    expect(calls).toContain(`${PREVIEW_API_URL}/policy/qa/failure-injection`);
    expect(existsSync(evidenceFile)).toBe(false);
  });

  it('defines fail-closed single-stage preview, target, backup, writer-drain, and signed evidence gates', () => {
    const source = readFileSync(script, 'utf8');
    for (const token of [
      'MONGO_TARGET_FINGERPRINT',
      'BACKUP_EVIDENCE_FILE',
      'WRITER_DRAIN_CONFIRM',
      'QA_EVIDENCE_HMAC_KEY',
      'PREPARE_EVIDENCE_FILE',
      'SUPERADMIN_JWT',
      `EXPECTED_API_URL='${PREVIEW_API_URL}'`,
      `EXPECTED_ADMIN_URL='${PREVIEW_ADMIN_URL}'`,
    ]) {
      expect(source).toContain(token);
    }
    expect(source).not.toContain('FORCE_API_URL');
    expect(source).not.toContain('api.gogocash.co/policy');
    // The dev -> staging gate has no second lane to gate.
    expect(source).not.toContain('DEV_EVIDENCE_FILE');
    expect(source).not.toContain('api-staging.gogocash.co');
    expect(source).not.toContain('ENVIRONMENT must be dev or staging');
    // With no cross-target evidence left, no verification may skip the
    // marker or Mongo target binding.
    const verifier = source.slice(
      source.indexOf('verify_evidence() {'),
      source.indexOf('if [[ "$PHASE" == \'purge\' ]]; then'),
    );
    expect(verifier).toContain(
      'if (!process.env.EXPECTED_TARGET || !process.env.EXPECTED_MARKER) process.exit(3);',
    );
    expect(verifier).not.toContain('(process.env.EXPECTED_TARGET &&');
    expect(verifier).not.toContain('(process.env.EXPECTED_MARKER &&');
    expect(source).not.toMatch(/verify_evidence "[^"]+" [a-z-]+ [^\n]*''/);
  });

  it('describes a single-stage preview run in the dry-run plan', () => {
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('ENVIRONMENT=preview');
    expect(result.stdout).toContain('dev and staging are retired');
    expect(result.stdout).not.toContain('dev-first');
    expect(result.stdout).not.toContain('two-stage');
    expect(result.stdout).not.toContain('dev/staging URLs');
    expect(existsSync(networkLog)).toBe(false);
  });

  it('covers the complete prepare-retire evidence contract', () => {
    const source = readFileSync(script, 'utf8');
    for (const token of [
      'default_banner',
      'aggregate replay',
      'POLICY_CATEGORY_REFERENCED',
      'offer_policy_category_id',
      'offer_categories_normalized',
      'unique_offers',
      'retained alias',
      'selector exclusion',
      'INVOLVE_QA_OFFER_ID',
      'INVOLVE_SYNC_CONFIRM',
      'categories_normalized',
      'cleanup_scheduled',
      'committedRequiredCommands',
      "reason: 'content-delete', status: 'deleted'",
      'hasExpectedAliases',
      'policy-category-integrity-ui.spec.ts',
    ]) {
      expect(source).toContain(token);
    }
    expect(source).toContain('assert_media_absent');
    expect(source).toContain("'404' | '410'");
    expect(source).not.toContain("if curl -fsS -H 'Cache-Control: no-cache'");
  });

  it('requires signed after-Put failure evidence before prepare evidence can pass', () => {
    const source = readFileSync(script, 'utf8');
    for (const token of [
      'scripts/staging-policy-lifecycle-qa.sh',
      'POLICY_QA_FAILURE_INJECTION_SECRET',
      'POLICY_QA_FAILURE_CONFIRM',
      'FAILURE_EVIDENCE_FILE',
      'after-put-failure',
      'failure_injection_evidence',
    ]) {
      expect(source).toContain(token);
    }
    expect(source.indexOf('"$FAILURE_QA_SCRIPT"')).toBeLessThan(
      source.indexOf(
        'schema:"gogocash.policy-category-qa.v2", phase:"prepare-retire"',
      ),
    );
  });

  it('accepts failure evidence only for the exact injected command error', () => {
    const source = readFileSync(failureQaScript, 'utf8');
    const auditSource = source.slice(
      source.indexOf('audit_failure_command()'),
      source.indexOf("AUDIT_RESULT=''"),
    );
    expect(auditSource).toContain(
      'Controlled policy QA failure after media upload and before database commit',
    );
    expect(auditSource.indexOf('command.last_error')).toBeLessThan(
      auditSource.indexOf('process.stdout.write(JSON.stringify({'),
    );
  });

  it('keeps purge separately authorized and verifies final absence except tombstones', () => {
    const source = readFileSync(script, 'utf8');
    expect(source).toContain('purge-policy-category-integrity-qa:');
    expect(source).toContain('purge_after');
    expect(source).toContain("category.lifecycle_status !== 'retired'");
    expect(source).toContain('row.tombstoned !== true');
    expect(source).toContain('marker-owned records remain after final cleanup');
    expect(source).toContain('reason: { $in:');
    expect(source).toContain('purge-checkpoint');
    expect(
      source.match(/write_atomic_evidence "\$EVIDENCE_FILE"/g),
    ).toHaveLength(2);
    expect(source).not.toContain('write_evidence "$EVIDENCE_FILE"');
  });

  it('checkpoints exact local Involve cleanup before category purge and resumes from verified absence', () => {
    const source = readFileSync(script, 'utf8');
    for (const token of [
      'involve-local-cleanup-checkpoint',
      'INVOLVE_CLEANUP_CHECKPOINT_FILE',
      'local_fixture_removed:true',
      'verify_involve_cleanup_checkpoint',
      'verify_involve_local_absent',
      'SIGNED_INVOLVE_LOCAL_OFFER_ID',
    ]) {
      expect(source).toContain(token);
    }
    const checkpointWrite = source.indexOf(
      'write_atomic_evidence "$INVOLVE_CLEANUP_CHECKPOINT_FILE"',
    );
    const purge = source.indexOf(
      'request_json POST "/policy/category/$CATEGORY_ID/purge"',
    );
    expect(checkpointWrite).toBeGreaterThan(-1);
    expect(checkpointWrite).toBeLessThan(purge);
    expect(source).toContain(
      'if verify_involve_local_absent "$SIGNED_INVOLVE_LOCAL_OFFER_ID"',
    );
    const exitCleanup = source.slice(
      source.indexOf('cleanup_local()'),
      source.indexOf('trap cleanup_local EXIT'),
    );
    expect(exitCleanup).toContain(
      `if [[ $code -ne 0 && "$PHASE" == 'prepare-retire' && "$RETIRED" != '1' && -n "$INVOLVE_LOCAL_OFFER_ID" ]]`,
    );
    expect(exitCleanup).not.toContain(
      'if [[ $code -ne 0 && -n "$INVOLVE_LOCAL_OFFER_ID" ]]',
    );
    const absenceVerifier = source.slice(
      source.indexOf('verify_involve_local_absent()'),
      source.indexOf('write_evidence()'),
    );
    expect(absenceVerifier).toContain(
      "source: 'involve', offer_id: Number(process.env.INVOLVE_QA_OFFER_ID)",
    );
    expect(absenceVerifier).not.toContain('categories: process.env.QA_MARKER');

    const checkpointWrites =
      source.match(/write_(?:atomic_)?evidence "\$[A-Z_]*CHECKPOINT_FILE"/g) ??
      [];
    expect(checkpointWrites).toEqual([
      'write_atomic_evidence "$INVOLVE_CLEANUP_CHECKPOINT_FILE"',
      'write_atomic_evidence "$PURGE_CHECKPOINT_FILE"',
    ]);
    const atomicWriter = source.slice(
      source.indexOf('write_atomic_evidence()'),
      source.indexOf('verify_involve_cleanup_checkpoint()'),
    );
    expect(atomicWriter).toContain('[[ ! -L "$file" ]]');
    expect(atomicWriter).toContain('chmod 600 "$temporary"');
    expect(atomicWriter.indexOf('write_evidence "$temporary"')).toBeLessThan(
      atomicWriter.indexOf('chmod 600 "$temporary"'),
    );
    expect(atomicWriter.indexOf('chmod 600 "$temporary"')).toBeLessThan(
      atomicWriter.indexOf('mv -f "$temporary" "$file"'),
    );
  });

  it('adds a real hosted Admin UI phase with no route mocks', () => {
    const source = readFileSync(uiSpec, 'utf8');
    expect(source).toContain('/api/backend/offer/deployment-proof');
    expect(source).toContain('/api/backend/policy/aggregate');
    expect(source).toContain('/api/backend/policy/category/');
    expect(source).toContain('/delete-content');
    expect(source).toContain('/retire');
    expect(source).toContain('postDataJSON()');
    expect(source).toContain('await deleteResponse.json()');
    expect(source).toContain('await retireResponse.json()');
    expect(source).toContain('test.setTimeout(180_000)');
    expect(
      source.match(/response\.request\(\)\.method\(\) === "PUT"/g),
    ).toHaveLength(2);
    expect(
      source.match(/response\.request\(\)\.method\(\) === "POST"/g),
    ).toHaveLength(2);
    expect(source).toContain('/brands?tab=policy');
    expect(source).toContain('Save changes');
    expect(source).toContain('Close');
    expect(source).toContain('Cancel terms changes');
    expect(source).toContain('Clear T&C');
    expect(source).toContain('Delete policy content?');
    expect(source).toContain('Retire category?');
    expect(source).not.toContain('POLICY_QA_API_URL');
    expect(source).not.toContain('${apiUrl}/policy');
    expect(source).not.toContain('page.route(');
    expect(source).not.toContain('route.fulfill');
    // Preview is the only accepted lane, pinned to its exact Admin origin.
    expect(source).toContain('expect(environment).toBe("preview")');
    expect(source).toContain(
      'expect(adminUrl).toBe("https://admin-staging.gogocash.co")',
    );
    expect(source).not.toContain('["dev", "staging"]');
    expect(source).not.toContain('environment === "dev"');
  });

  it('flags direct browser calls to the preview API host, not only the retired one', () => {
    const source = readFileSync(uiSpec, 'utf8');
    const detector = source.slice(
      source.indexOf('const directApiHosts'),
      source.indexOf('await page.goto(`${adminUrl}/signin`)'),
    );
    expect(detector).toContain('"api-preview.gogocash.co"');
    expect(detector).toContain('"api-staging.gogocash.co"');
    // A mis-built Admin bundle could inline a production API host instead.
    expect(detector).toContain('"api.gogocash.co"');
    expect(detector).toContain('"api-beta.gogocash.co"');
    expect(detector).toContain('directApiHosts.has(hostname)');
    expect(detector).toContain('directApiRequests.push(request.url())');
    // The detector is installed before sign-in and asserted empty at the end.
    expect(source.indexOf('page.on("request"')).toBeLessThan(
      source.indexOf('await page.goto(`${adminUrl}/signin`)'),
    );
    expect(source).toContain('expect(directApiRequests).toEqual([])');
  });

  it('requires signed immediate upstream removal and exact post-grace local cleanup', () => {
    const source = readFileSync(script, 'utf8');
    for (const token of [
      'INVOLVE_REMOVE_HOOK',
      'INVOLVE_REMOVE_HOOK_SHA256',
      'INVOLVE_REMOVE_CONFIRM',
      '! -L "$INVOLVE_REMOVE_HOOK_PATH"',
      'upstream-removal',
      'involve_local_offer_id',
      'disabled_local_fixture',
      'verify_involve_local_absent',
      'upstream_removal_evidence',
    ]) {
      expect(source).toContain(token);
    }
    expect(source.indexOf('"$INVOLVE_REMOVE_HOOK"')).toBeLessThan(
      source.indexOf(
        'schema:"gogocash.policy-category-qa.v2", phase:"prepare-retire"',
      ),
    );
    expect(source).not.toContain(
      "request_json DELETE \"/offer/$INVOLVE_LOCAL_OFFER_ID\"\n  [[ \"$RESPONSE_STATUS\" == '200' ]] || refuse 'local Involve marker offer cleanup failed'\n  INVOLVE_LOCAL_OFFER_ID=''",
    );
  });

  it('documents executable preview promotion, backup, drain, rollback, and delayed purge gates', () => {
    const rollout = readFileSync(rolloutDoc, 'utf8');
    for (const token of [
      'Wave 2B',
      'policy-category-integrity-qa.sh',
      'PHASE=prepare-retire',
      'PHASE=purge',
      'BACKUP_EVIDENCE_FILE',
      'WRITER_DRAIN_CONFIRM',
      'PREPARE_EVIDENCE_FILE',
      'deployment-proof',
      'Default banner',
      'controlled upstream Involve fixture',
      '30-day',
      'Rollback',
      'export ENVIRONMENT=preview',
      `export API_URL=${PREVIEW_API_URL}`,
      `export ADMIN_URL=${PREVIEW_ADMIN_URL}`,
      'policy-qa-preview-',
    ]) {
      expect(rollout).toContain(token);
    }
    expect(rollout).not.toContain('That future harness');
    for (const retired of [
      'export ENVIRONMENT=staging',
      'export ENVIRONMENT=dev',
      'export API_URL=https://api-staging.gogocash.co',
      'DEV_EVIDENCE_FILE',
      'Promote the same SHA to staging',
    ]) {
      expect(rollout).not.toContain(retired);
    }
  });

  it('documents the two unresolved preview blockers as fail-closed', () => {
    const rollout = readFileSync(rolloutDoc, 'utf8');
    const blockers = rollout.slice(rollout.indexOf('## Known blockers'));
    expect(blockers.length).toBeGreaterThan('## Known blockers'.length);
    // Purge is bound to the prepare SHA, but preview auto-promotes from main.
    expect(blockers).toContain('same-SHA');
    expect(blockers).toContain('purge');
    // The Playwright Admin phase cannot sign in through Cloudflare Access.
    expect(blockers).toContain('Cloudflare Access');
    expect(blockers).toContain('CLEANUP REQUIRED');
    expect(blockers).toContain('founder decision');
  });

  it('parses as shell and keeps the hosted UI spec type-safe at source level', () => {
    for (const shellScript of [script, failureQaScript]) {
      const shellCheck = spawnSync('bash', ['-n', shellScript], {
        encoding: 'utf8',
      });
      expect(shellCheck.status).toBe(0);
    }
    expect(readFileSync(uiSpec, 'utf8')).toContain('POLICY_QA_UI_EXECUTE');

    for (const shellScript of [script, failureQaScript]) {
      const source = readFileSync(shellScript, 'utf8');
      const nodePrograms = Array.from(
        source.matchAll(/node <<'NODE'[^\n]*\n([\s\S]*?)\nNODE/g),
        (match) => match[1],
      );
      expect(nodePrograms.length).toBeGreaterThanOrEqual(1);
      for (const program of nodePrograms) {
        const syntaxCheck = spawnSync(process.execPath, ['--check', '-'], {
          encoding: 'utf8',
          input: program,
        });
        expect({
          script: shellScript,
          status: syntaxCheck.status,
          stderr: syntaxCheck.stderr,
        }).toMatchObject({ status: 0, stderr: '' });
      }
    }
  });
});
