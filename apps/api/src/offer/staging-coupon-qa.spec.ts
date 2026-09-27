import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { spawnSync } from 'child_process';

const SCRIPT = resolve(__dirname, '../../../../scripts/staging-coupon-qa.sh');

describe('staging-coupon-qa safety guards', () => {
  let sandbox: string;
  let fakeBin: string;
  let curlMarker: string;
  let nodeMarker: string;

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), 'gogocash-issue339-script-'));
    fakeBin = join(sandbox, 'bin');
    curlMarker = join(sandbox, 'curl-called');
    nodeMarker = join(sandbox, 'node-called');
    mkdirSync(fakeBin);
    writeFileSync(
      join(fakeBin, 'curl'),
      '#!/usr/bin/env bash\nprintf called >"$CURL_MARKER"\nexit 99\n',
      { mode: 0o700 },
    );
    writeFileSync(
      join(fakeBin, 'node'),
      '#!/usr/bin/env bash\nprintf called >"$NODE_MARKER"\nexec "$REAL_NODE" "$@"\n',
      { mode: 0o700 },
    );
  });

  afterEach(() => rmSync(sandbox, { force: true, recursive: true }));

  const run = (extraEnv: NodeJS.ProcessEnv = {}) =>
    spawnSync('bash', [SCRIPT], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
        CURL_MARKER: curlMarker,
        NODE_MARKER: nodeMarker,
        REAL_NODE: process.execPath,
        EVIDENCE_DIR: join(sandbox, 'evidence'),
        ...extraEnv,
      },
    });

  const PREVIEW_API_URL = 'https://api-preview.gogocash.co';

  const expectNoNetworkOrNode = () => {
    expect(existsSync(curlMarker)).toBe(false);
    expect(existsSync(nodeMarker)).toBe(false);
  };

  it('defaults to preview planning with no network or writes', () => {
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('NO NETWORK / NO WRITES');
    expect(result.stdout).toContain(
      'https://api-preview.gogocash.co (preview)',
    );
    expect(result.stdout).toContain(
      'Apply signs preview evidence only after exact-ID cleanup proves absence.',
    );
    expect(result.stdout).not.toContain('DEV_EVIDENCE_FILE');
    expectNoNetworkOrNode();
    expect(existsSync(join(sandbox, 'evidence'))).toBe(false);
  });

  it('dry-run accepts the exact preview pair', () => {
    const result = run({ QA_ENV: 'preview', API_URL: PREVIEW_API_URL });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('NO NETWORK / NO WRITES');
    expect(result.stdout).toContain(`${PREVIEW_API_URL} (preview)`);
    expectNoNetworkOrNode();
    expect(existsSync(join(sandbox, 'evidence'))).toBe(false);
  });

  it.each([
    ['preview', 'https://api.gogocash.co'],
    ['preview', 'https://api-staging.gogocash.co'],
    // api-beta is a LEGACY PRODUCTION alias, not a lane: it fingerprints
    // identically to api.gogocash.co on /offer/deployment-proof, so it must be
    // refused even though its name reads like a non-prod host.
    ['preview', 'https://api-beta.gogocash.co'],
    ['preview', 'http://api-preview.gogocash.co'],
    ['preview', 'https://api-preview.gogocash.co/'],
  ])('refuses mismatched or unsafe target %s %s', (qaEnv, apiUrl) => {
    const result = run({ QA_ENV: qaEnv, API_URL: apiUrl });
    expect(result.status).toBe(6);
    expect(result.stderr).toMatch(
      /Production target is forbidden|API_URL is not permitted/,
    );
    expectNoNetworkOrNode();
  });

  it.each([
    ['dev', 'https://api.gogocash.co'],
    ['staging', 'https://api-beta.gogocash.co'],
  ])(
    'refuses a production target for retired QA_ENV %s before the retired-lane message',
    (qaEnv, apiUrl) => {
      const result = run({ QA_ENV: qaEnv, API_URL: apiUrl });
      expect(result.status).toBe(6);
      expect(result.stderr).toContain('Production target is forbidden');
      expect(result.stderr).not.toContain('is retired');
      expectNoNetworkOrNode();
    },
  );

  it.each([
    ['dev', 'https://api-staging.gogocash.co', 'apply'],
    ['staging', 'https://api-staging.gogocash.co', 'apply'],
    ['dev', PREVIEW_API_URL, 'apply'],
    ['staging', PREVIEW_API_URL, 'dry-run'],
  ])(
    'refuses retired QA_ENV %s (%s, %s) with preview guidance before any network',
    (qaEnv, apiUrl, mode) => {
      const result = run({
        QA_ENV: qaEnv,
        API_URL: apiUrl,
        MODE: mode,
        CONFIRM_NONPROD_WRITE: 'issue-339',
        MONGO_URI: 'secret-mongo-uri',
      });
      expect(result.status).toBe(6);
      expect(result.stderr).toContain(
        `[FAIL] QA_ENV=${qaEnv} is retired: Railway has no dev or staging lane. ` +
          'Use QA_ENV=preview with API_URL=https://api-preview.gogocash.co.',
      );
      expect(result.stdout).not.toContain('NO NETWORK / NO WRITES');
      expect(`${result.stdout}${result.stderr}`).not.toContain(
        'secret-mongo-uri',
      );
      expectNoNetworkOrNode();
      expect(existsSync(join(sandbox, 'evidence'))).toBe(false);
    },
  );

  it('requires exact apply confirmation before any network call', () => {
    const result = run({ MODE: 'apply', MONGO_URI: 'secret-mongo-uri' });
    expect(result.status).toBe(3);
    expect(result.stderr).toContain('CONFIRM_NONPROD_WRITE=issue-339:preview');
    expect(`${result.stdout}${result.stderr}`).not.toContain(
      'secret-mongo-uri',
    );
    expectNoNetworkOrNode();
  });

  it.each([
    'issue-339',
    'issue-339:dev',
    'issue-339:staging',
    'issue-339:production',
    'issue-339:preview ',
  ])(
    'binds apply confirmation to the preview lane (rejects %p)',
    (confirmation) => {
      const result = run({
        MODE: 'apply',
        QA_ENV: 'preview',
        API_URL: PREVIEW_API_URL,
        CONFIRM_NONPROD_WRITE: confirmation,
        MONGO_URI: 'secret-mongo-uri',
      });
      expect(result.status).toBe(3);
      expect(result.stderr).toContain(
        '[FAIL] Apply requires CONFIRM_NONPROD_WRITE=issue-339:preview.',
      );
      expect(`${result.stdout}${result.stderr}`).not.toContain(
        'secret-mongo-uri',
      );
      expectNoNetworkOrNode();
    },
  );

  it('accepts the preview confirmation and then requires MONGO_URI before any network', () => {
    const result = run({
      MODE: 'apply',
      QA_ENV: 'preview',
      API_URL: PREVIEW_API_URL,
      CONFIRM_NONPROD_WRITE: 'issue-339:preview',
      MONGO_URI: '',
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Missing required variable: MONGO_URI');
    expectNoNetworkOrNode();
  });

  it('has no dev->staging stage', () => {
    const source = readFileSync(SCRIPT, 'utf8');
    expect(source).toContain('preview-evidence.json');
    expect(source).toContain('https://api-preview.gogocash.co');
    expect(source).not.toContain('DEV_EVIDENCE_FILE');
    expect(source).not.toContain('dev-evidence.json');
    expect(source).not.toContain('api-staging.gogocash.co');
    expect(source).not.toContain('node "$EVIDENCE_HELPER" verify');
  });

  it('clears any previous preview receipt, refusing a symlinked path, before the sentinel check', () => {
    const source = readFileSync(SCRIPT, 'utf8');
    const refuse = source.indexOf('[[ -L "$PREVIEW_EVIDENCE_OUTPUT" ]]');
    const clear = source.indexOf('rm -f "$PREVIEW_EVIDENCE_OUTPUT"');
    const sentinel = source.indexOf('node "$MONGO_HELPER" sentinel');
    expect(refuse).toBeGreaterThan(-1);
    expect(clear).toBeGreaterThan(refuse);
    // A failed run must never leave an older receipt that looks current.
    expect(clear).toBeLessThan(sentinel);
    expect(source).toContain(
      'export QA_EVIDENCE_OUTPUT_FILE="$PREVIEW_EVIDENCE_OUTPUT"',
    );
  });

  it('requires the external DB sentinel before local state or fixture work', () => {
    const source = readFileSync(SCRIPT, 'utf8');
    expect(source).toContain('node "$MONGO_HELPER" sentinel');
    expect(source.indexOf('node "$MONGO_HELPER" sentinel')).toBeLessThan(
      source.indexOf('QA_STATE_FILE="$(mktemp'),
    );
    expect(source).toContain('node "$MONGO_HELPER" prepare');
    expect(source).toContain('node "$MONGO_HELPER" cleanup');
    expect(source).toContain('trap cleanup EXIT');
  });

  it('binds the preview run to the exact deployed revision and signs preview evidence after cleanup', () => {
    const source = readFileSync(SCRIPT, 'utf8');
    expect(source).toContain('git -C "$REPO_ROOT" rev-parse --verify HEAD');
    expect(source).toContain('git -C "$REPO_ROOT" diff --quiet HEAD');
    expect(source).toContain('"$API_URL/offer/deployment-proof"');
    expect(source).toContain('node "$EVIDENCE_HELPER" revision');
    expect(source).toContain('node "$EVIDENCE_HELPER" create');
    expect(source).toContain(
      'PREVIEW_EVIDENCE_OUTPUT="$EVIDENCE_DIR/preview-evidence.json"',
    );
    expect(source).not.toContain('dev-pass.txt');
    expect(source).not.toMatch(/grep[^\n]*PASS issue-339/);
    expect(source.indexOf('/offer/deployment-proof')).toBeLessThan(
      source.indexOf('node "$MONGO_HELPER" prepare'),
    );
    expect(source.indexOf('node "$EVIDENCE_HELPER" revision')).toBeLessThan(
      source.indexOf('node "$MONGO_HELPER" prepare'),
    );
    expect(source.indexOf('node "$MONGO_HELPER" cleanup')).toBeLessThan(
      source.indexOf('node "$EVIDENCE_HELPER" create'),
    );
    // Evidence is only signed after the public contract passed.
    expect(source).toContain(
      'if [[ "$PUBLIC_CONTRACT_VERIFIED" != "1" ]]; then',
    );
  });

  it('helper persists exact IDs before inserts and validates ownership before coupon-first cleanup', () => {
    const helper = readFileSync(
      resolve(__dirname, '../../../../scripts/staging-coupon-qa-mongo.cjs'),
      'utf8',
    );
    expect(helper).toContain('persistFixtureState(stateFile, state);');
    expect(
      helper.indexOf('persistFixtureState(stateFile, state);'),
    ).toBeLessThan(helper.indexOf('collection("offers").insertOne'));
    expect(helper).toContain('validateFixtureOwnership(db, parsed)');
    expect(helper.indexOf('validateFixtureOwnership(db, parsed)')).toBeLessThan(
      helper.indexOf('collection("coupons").deleteMany'),
    );
    expect(helper.indexOf('collection("coupons").deleteMany')).toBeLessThan(
      helper.indexOf('collection("offers").deleteOne'),
    );
    expect(helper).toContain('countDocuments({ _id: { $in: couponIds } })');
    expect(helper).toContain('countDocuments({ _id: offerId })');
    expect(helper).not.toMatch(
      /collection\(SENTINEL_COLLECTION\)\.(insert|update|replace)/,
    );
  });

  it('keeps MONGO_URI environment-only and never accepts a force production bypass', () => {
    const source = readFileSync(SCRIPT, 'utf8');
    const helper = readFileSync(
      resolve(__dirname, '../../../../scripts/staging-coupon-qa-mongo.cjs'),
      'utf8',
    );
    expect(helper).toContain('mongoUri: process.env.MONGO_URI');
    expect(source).toContain(
      'JSON.parse(readFileSync(process.env.QA_STATE_FILE, "utf8"))',
    );
    expect(source).not.toContain('require(process.env.QA_STATE_FILE)');
    expect(source).not.toMatch(/process\.argv[^\n]*MONGO_URI/);
    expect(source).not.toContain('FORCE_API_URL');
  });

  it('parses the shell and every embedded apply-path Node program', () => {
    const shellCheck = spawnSync('bash', ['-n', SCRIPT], { encoding: 'utf8' });
    expect(shellCheck.status).toBe(0);

    const source = readFileSync(SCRIPT, 'utf8');
    const nodePrograms = Array.from(
      source.matchAll(/node <<'NODE'\n([\s\S]*?)\nNODE/g),
      (match) => match[1],
    );
    expect(nodePrograms).toHaveLength(1);
    for (const program of nodePrograms) {
      const syntaxCheck = spawnSync(process.execPath, ['--check', '-'], {
        encoding: 'utf8',
        input: program,
      });
      expect(syntaxCheck.status).toBe(0);
    }
    const helperCheck = spawnSync(
      process.execPath,
      [
        '--check',
        resolve(__dirname, '../../../../scripts/staging-coupon-qa-mongo.cjs'),
      ],
      { encoding: 'utf8' },
    );
    expect(helperCheck.status).toBe(0);
    const evidenceHelperCheck = spawnSync(
      process.execPath,
      [
        '--check',
        resolve(
          __dirname,
          '../../../../scripts/staging-coupon-qa-evidence.cjs',
        ),
      ],
      { encoding: 'utf8' },
    );
    expect(evidenceHelperCheck.status).toBe(0);
  });
});
