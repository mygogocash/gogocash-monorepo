import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const script = resolve(
  process.cwd(),
  '../../scripts/staging-policy-lifecycle-qa.sh',
);

const PREVIEW_API_URL = 'https://api-preview.gogocash.co';

describe('hosted policy after-Put failure QA harness', () => {
  let sandbox: string;
  let fakeBin: string;
  let networkLog: string;

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), 'policy-failure-qa-'));
    fakeBin = join(sandbox, 'bin');
    networkLog = join(sandbox, 'network.log');
    mkdirSync(fakeBin);
    // Any curl call is recorded, so a refusal can prove it made no request.
    writeFileSync(
      join(fakeBin, 'curl'),
      `#!/usr/bin/env bash
printf '%s\n' "$*" >>"$NETWORK_LOG"
exit 99
`,
      { mode: 0o700 },
    );
  });

  afterEach(() => rmSync(sandbox, { force: true, recursive: true }));

  // A minimal environment, so an operator's exported ENVIRONMENT or API_URL
  // can never leak into a refusal test.
  const execute = (extraEnv: NodeJS.ProcessEnv = {}) =>
    spawnSync('bash', [script], {
      encoding: 'utf8',
      env: {
        PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
        NETWORK_LOG: networkLog,
        EXECUTE: '1',
        ...extraEnv,
      },
    });

  it('is inert by default and refuses an incompletely gated execution', () => {
    const evidence = join(sandbox, 'evidence.json');
    const dryRun = spawnSync('bash', [script], {
      encoding: 'utf8',
      env: { ...process.env, EXECUTE: '0', FAILURE_EVIDENCE_FILE: evidence },
    });
    expect(dryRun.status).toBe(0);
    expect(dryRun.stdout).toContain('NO NETWORK; NO WRITES');
    expect(existsSync(evidence)).toBe(false);

    const unset = execute();
    expect(unset.status).toBe(64);
    expect(unset.stderr).toContain('ENVIRONMENT must be preview');
    expect(existsSync(networkLog)).toBe(false);
  });

  it('refuses an unknown environment with the generic preview-only message', () => {
    const result = execute({
      ENVIRONMENT: 'production',
      API_URL: 'https://api.gogocash.co',
    });
    expect(result.status).toBe(64);
    expect(result.stderr).toContain('ENVIRONMENT must be preview');
    expect(existsSync(networkLog)).toBe(false);
  });

  it.each(['dev', 'staging'])(
    'refuses the retired %s environment with an actionable message before any network work',
    (retired) => {
      const result = execute({
        ENVIRONMENT: retired,
        API_URL: 'https://api-staging.gogocash.co',
      });
      expect(result.status).toBe(64);
      expect(result.stderr).toContain(
        `REFUSED: ENVIRONMENT=${retired} is retired: Railway has no dev or staging lane; use ENVIRONMENT=preview with API_URL=${PREVIEW_API_URL}`,
      );
      expect(existsSync(networkLog)).toBe(false);
    },
  );

  it('pins preview to the exact preview API URL', () => {
    for (const apiUrl of [
      'https://api-staging.gogocash.co',
      'https://api.gogocash.co',
      `${PREVIEW_API_URL}/`,
      'https://api-beta.gogocash.co',
    ]) {
      const result = execute({ ENVIRONMENT: 'preview', API_URL: apiUrl });
      expect(result.status).toBe(64);
      expect(result.stderr).toContain(
        `API_URL must exactly equal ${PREVIEW_API_URL}`,
      );
    }
    expect(existsSync(networkLog)).toBe(false);
  });

  it('refuses a marker owned by a retired environment', () => {
    for (const marker of [
      'policy-qa-staging-owner1',
      'policy-qa-dev-owner1',
      'policy-qa-production-owner1',
    ]) {
      const result = execute({
        ENVIRONMENT: 'preview',
        API_URL: PREVIEW_API_URL,
        CANDIDATE_SHA: 'a'.repeat(40),
        FAILURE_MARKER: marker,
      });
      expect(result.status).toBe(64);
      expect(result.stderr).toContain(
        'FAILURE_MARKER is not owned by the declared environment',
      );
    }
    expect(existsSync(networkLog)).toBe(false);
  });

  it('names only the preview API and no retired host', () => {
    const source = readFileSync(script, 'utf8');
    expect(source).toContain(`EXPECTED_API_URL='${PREVIEW_API_URL}'`);
    expect(source).not.toContain('api-staging.gogocash.co');
    expect(source).not.toContain('ENVIRONMENT must be dev or staging');
  });

  it('arms the exact one-shot endpoint, submits multipart after arming, and always disarms', () => {
    const source = readFileSync(script, 'utf8');
    for (const token of [
      'POLICY_QA_FAILURE_INJECTION_SECRET',
      'POLICY_QA_FAILURE_CONFIRM',
      'after-media-put-before-db-commit',
      'ttl_seconds',
      'one_shot',
      'x-policy-qa-failure-confirmation',
      '/policy/qa/failure-injection',
      '/policy/aggregate',
      'default_banner',
      'disarm_failure_injection',
      'trap cleanup EXIT INT TERM',
    ]) {
      expect(source).toContain(token);
    }
    const arm = source.indexOf('request_failure_control POST');
    const aggregate = source.indexOf('"$API_URL/policy/aggregate"');
    const disarm = source.indexOf('request_failure_control DELETE');
    expect(arm).toBeGreaterThan(-1);
    expect(aggregate).toBeGreaterThan(arm);
    expect(disarm).toBeGreaterThan(-1);
  });

  it('requires exact failed-command, zero-owner, compensated-media, and zero-debt proof before signed evidence', () => {
    const source = readFileSync(script, 'utf8');
    for (const token of [
      'policy_lifecycle_commands',
      'policy_media_cleanup',
      'policy_media_asset_registry',
      "command.status !== 'failed'",
      'categories.countDocuments',
      'policies.countDocuments',
      "cleanup.status !== 'deleted'",
      "registry.state !== 'deleted'",
      'unresolved cleanup debt',
      "'404' | '410'",
      'phase:"after-put-failure"',
      'createHmac',
    ]) {
      expect(source).toContain(token);
    }
    expect(source.indexOf('audit_failure_command')).toBeLessThan(
      source.indexOf('write_signed_evidence'),
    );
    expect(source.indexOf('assert_media_absent')).toBeLessThan(
      source.indexOf('write_signed_evidence'),
    );
  });

  it('keeps production, URL, SHA, role token, marker, and operator confirmation gates fail closed', () => {
    const source = readFileSync(script, 'utf8');
    for (const token of [
      PREVIEW_API_URL,
      'legacy production alias (*-beta) is forbidden',
      'production API is forbidden',
      'CANDIDATE_SHA must be an exact lowercase 40-character Git SHA',
      'ADMIN_JWT with support-or-higher access is required',
      'FAILURE_MARKER is not owned by the declared environment',
      'POLICY_QA_FAILURE_CONFIRM does not bind',
      '/offer/deployment-proof',
    ]) {
      expect(source).toContain(token);
    }
  });

  it('parses as shell', () => {
    const result = spawnSync('bash', ['-n', script], { encoding: 'utf8' });
    expect(result.status).toBe(0);
  });
});
