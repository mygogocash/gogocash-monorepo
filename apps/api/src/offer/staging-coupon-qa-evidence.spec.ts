import { spawnSync } from 'child_process';
import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

// The production QA runner is intentionally plain CommonJS so operators can
// execute it with Node without compiling the Nest application first.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const EVIDENCE_HELPER_SCRIPT = resolve(
  __dirname,
  '../../../../scripts/staging-coupon-qa-evidence.cjs',
);
const evidenceHelper = require(EVIDENCE_HELPER_SCRIPT);

const KEY = 'issue-339-test-evidence-key-32-bytes-minimum';
const REVISION = 'a'.repeat(40);

describe('issue #339 revision-bound QA evidence', () => {
  let sandbox: string;
  let qaScriptPath: string;
  let mongoHelperPath: string;
  let evidenceHelperPath: string;
  let paths: {
    qaScriptPath: string;
    mongoHelperPath: string;
    evidenceHelperPath: string;
  };

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), 'gogocash-issue339-evidence-'));
    qaScriptPath = join(sandbox, 'qa.sh');
    mongoHelperPath = join(sandbox, 'mongo.cjs');
    evidenceHelperPath = join(sandbox, 'evidence.cjs');
    writeFileSync(qaScriptPath, 'qa-script-v1');
    writeFileSync(mongoHelperPath, 'mongo-helper-v1');
    writeFileSync(evidenceHelperPath, 'evidence-helper-v1');
    paths = { qaScriptPath, mongoHelperPath, evidenceHelperPath };
  });

  afterEach(() => rmSync(sandbox, { force: true, recursive: true }));

  const build = (overrides: Record<string, unknown> = {}) =>
    evidenceHelper.buildEvidence({
      hmacKey: KEY,
      runId: '20260717T010203Z-339',
      deployedRevision: REVISION,
      localRevision: REVISION,
      ...paths,
      cleanup: { couponCount: 0, offerCount: 0 },
      completedAt: new Date('2026-07-17T01:02:03.000Z'),
      ...overrides,
    });

  const verify = (evidence: Record<string, unknown>, overrides = {}) =>
    evidenceHelper.verifyEvidence(evidence, {
      hmacKey: KEY,
      expectedRevision: REVISION,
      ...paths,
      now: new Date('2026-07-17T02:02:03.000Z'),
      ...overrides,
    });

  const resign = (evidence: Record<string, unknown>) => ({
    ...evidence,
    signature: evidenceHelper.signEvidence(evidence, KEY),
  });

  it('pins the single preview lane contract', () => {
    expect(evidenceHelper.EVIDENCE_SCHEMA).toBe(
      'gogocash.issue339.preview-evidence.v3',
    );
    expect(evidenceHelper.PREVIEW_API_URL).toBe(
      'https://api-preview.gogocash.co',
    );
    expect(evidenceHelper.QA_ENVIRONMENT).toBe('preview');
    expect(evidenceHelper.DEV_API_URL).toBeUndefined();
  });

  it('accepts a fresh signed preview result bound to the exact revision and helper hashes', () => {
    const evidence = build();

    expect(verify(evidence)).toBe(evidence);
    expect(evidence).toMatchObject({
      schema: 'gogocash.issue339.preview-evidence.v3',
      issue: 339,
      qaEnvironment: 'preview',
      apiUrl: 'https://api-preview.gogocash.co',
      environmentIdentity: 'preview',
      deployedRevision: REVISION,
      localRevision: REVISION,
      publicContractVerified: true,
      cleanup: { verified: true, couponCount: 0, offerCount: 0 },
    });
  });

  it.each([
    ['tampered API URL', (evidence: any) => ({ ...evidence, apiUrl: 'x' })],
    [
      'tampered environment',
      (evidence: any) => ({ ...evidence, qaEnvironment: 'staging' }),
    ],
    [
      'tampered revision',
      (evidence: any) => ({ ...evidence, deployedRevision: 'b'.repeat(40) }),
    ],
    [
      'fabricated signature',
      (evidence: any) => ({ ...evidence, signature: '0'.repeat(64) }),
    ],
  ])('rejects %s without a valid signature', (_label, mutate) => {
    expect(() => verify(mutate(build()))).toThrow('signature is invalid');
  });

  it('rejects stale signed evidence', () => {
    const evidence = build({
      completedAt: new Date('2026-07-16T18:00:00.000Z'),
    });

    expect(() => verify(evidence)).toThrow('evidence is stale');
  });

  it('rejects signature-valid evidence completed beyond the allowed future clock skew', () => {
    const evidence = build({
      completedAt: new Date('2026-07-17T02:08:04.000Z'),
    });

    expect(() => verify(evidence)).toThrow('invalid timing');
  });

  it.each([
    ['zero', '2026-07-17T01:02:03.000Z'],
    ['inverted', '2026-07-17T01:02:02.999Z'],
  ])('rejects a correctly signed %s evidence window', (_label, expiresAt) => {
    const evidence = resign({ ...build(), expiresAt });

    expect(() => verify(evidence)).toThrow('invalid timing');
  });

  it.each([
    // The retired production alias must be rejected even when the evidence
    // signature is valid, so a stale runner cannot re-bind proof to api-beta.
    ['API URL', { apiUrl: 'https://api-beta.gogocash.co' }],
    ['QA environment', { qaEnvironment: 'staging' }],
    ['environment identity', { environmentIdentity: 'staging' }],
    [
      'cleanup count',
      { cleanup: { verified: true, couponCount: 1, offerCount: 0 } },
    ],
    ['public contract', { publicContractVerified: false }],
  ])(
    'rejects signature-valid evidence with mismatched %s',
    (_label, change) => {
      const evidence = resign({ ...build(), ...change });

      expect(() => verify(evidence)).toThrow(
        'evidence does not match the current revision',
      );
    },
  );

  it.each([
    ['retired dev schema', { schema: 'gogocash.issue339.dev-evidence.v2' }],
    ['retired api-staging URL', { apiUrl: 'https://api-staging.gogocash.co' }],
    [
      'retired dev identity',
      { qaEnvironment: 'dev', environmentIdentity: 'dev' },
    ],
    [
      'retired staging identity',
      { qaEnvironment: 'staging', environmentIdentity: 'staging' },
    ],
  ])('rejects signature-valid evidence carrying the %s', (_label, change) => {
    const evidence = resign({ ...build(), ...change });

    expect(() => verify(evidence)).toThrow(
      'evidence does not match the current revision',
    );
  });

  it('rejects a different expected revision even when the evidence itself is authentic', () => {
    const evidence = build();

    expect(() =>
      verify(evidence, { expectedRevision: 'b'.repeat(40) }),
    ).toThrow('evidence does not match the current revision');
  });

  it('rejects evidence when any current QA helper hash has changed', () => {
    const evidence = build();
    writeFileSync(mongoHelperPath, 'mongo-helper-v2');

    expect(() => verify(evidence)).toThrow(
      'evidence does not match the current revision',
    );
  });

  it('requires exact cleanup absence before creating evidence', () => {
    expect(() => build({ cleanup: { couponCount: 0, offerCount: 1 } })).toThrow(
      'cleanup proof must show exact absence',
    );
  });

  it('accepts only an exact deployment proof for the requested environment and revision', () => {
    expect(
      evidenceHelper.parseDeploymentProof(
        {
          schema: 'gogocash.deployment-revision.v1',
          environment: 'preview',
          revision: REVISION,
        },
        { expectedEnvironment: 'preview', expectedRevision: REVISION },
      ),
    ).toEqual({
      schema: 'gogocash.deployment-revision.v1',
      environment: 'preview',
      revision: REVISION,
    });
  });

  it.each([
    ['stale revision', { revision: 'b'.repeat(40) }],
    ['wrong environment dev', { environment: 'dev' }],
    ['wrong environment staging', { environment: 'staging' }],
    ['wrong environment production', { environment: 'production' }],
    ['fabricated schema', { schema: 'fake-proof' }],
  ])('rejects deployment proof with %s', (_label, change) => {
    expect(() =>
      evidenceHelper.parseDeploymentProof(
        {
          schema: 'gogocash.deployment-revision.v1',
          environment: 'preview',
          revision: REVISION,
          ...change,
        },
        { expectedEnvironment: 'preview', expectedRevision: REVISION },
      ),
    ).toThrow('deployed revision proof does not match');
  });

  it.each(['dev', 'staging', 'production'])(
    'parseDeploymentProof refuses a non-preview expected environment %s even when the proof agrees',
    (environment) => {
      expect(() =>
        evidenceHelper.parseDeploymentProof(
          {
            schema: 'gogocash.deployment-revision.v1',
            environment,
            revision: REVISION,
          },
          { expectedEnvironment: environment, expectedRevision: REVISION },
        ),
      ).toThrow('deployed revision proof does not match');
    },
  );

  describe('CLI verify (pre-promotion receipt check)', () => {
    const runCli = (env: NodeJS.ProcessEnv) =>
      spawnSync(process.execPath, [EVIDENCE_HELPER_SCRIPT, 'verify'], {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          QA_EVIDENCE_HMAC_KEY: KEY,
          QA_SCRIPT_PATH: qaScriptPath,
          QA_MONGO_HELPER_PATH: mongoHelperPath,
          QA_EVIDENCE_HELPER_PATH: evidenceHelperPath,
          EXPECTED_REVISION: REVISION,
          ...env,
        },
      });

    const writeFreshEvidence = () => {
      const evidenceFile = join(sandbox, 'preview-evidence.json');
      evidenceHelper.writeEvidence(
        evidenceFile,
        build({ completedAt: new Date() }),
      );
      return evidenceFile;
    };

    it('writeEvidence > given a symlink at the receipt path > then replaces the link with a 0600 file and leaves its target untouched', () => {
      const target = join(sandbox, 'not-evidence.txt');
      writeFileSync(target, 'keep\n');
      const evidenceFile = join(sandbox, 'linked-preview-evidence.json');
      symlinkSync(target, evidenceFile);

      evidenceHelper.writeEvidence(
        evidenceFile,
        build({ completedAt: new Date() }),
      );

      expect(lstatSync(evidenceFile).isSymbolicLink()).toBe(false);
      expect(statSync(evidenceFile).mode & 0o777).toBe(0o600);
      expect(readFileSync(target, 'utf8')).toBe('keep\n');
      expect(JSON.parse(readFileSync(evidenceFile, 'utf8')).schema).toBe(
        'gogocash.issue339.preview-evidence.v3',
      );
    });

    it('verifies a fresh signed preview evidence file from PREVIEW_EVIDENCE_FILE', () => {
      const result = runCli({ PREVIEW_EVIDENCE_FILE: writeFreshEvidence() });

      expect(result.status).toBe(0);
      expect(`${result.stdout}${result.stderr}`).not.toContain(KEY);
    });

    it('ignores the retired DEV_EVIDENCE_FILE input', () => {
      const result = runCli({ DEV_EVIDENCE_FILE: writeFreshEvidence() });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('PREVIEW_EVIDENCE_FILE is missing');
      expect(`${result.stdout}${result.stderr}`).not.toContain(KEY);
    });

    it('fails closed for a preview evidence file bound to another revision', () => {
      const result = runCli({
        PREVIEW_EVIDENCE_FILE: writeFreshEvidence(),
        EXPECTED_REVISION: 'b'.repeat(40),
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        'evidence does not match the current revision, QA artifacts, or preview contract',
      );
      expect(`${result.stdout}${result.stderr}`).not.toContain(KEY);
    });
  });
});
