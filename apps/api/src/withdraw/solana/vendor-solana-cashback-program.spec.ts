import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

/**
 * apps/api/scripts/vendor-solana-cashback-program.mjs (#2984, plan A0) copies
 * the public Solana SDK into packages/solana-cashback from a local checkout,
 * with no network. These cases run it against throwaway git repositories
 * (never the real public checkout) through its `--root` option, so nothing
 * here writes into this repository.
 *
 * The tag cases are the G0a gate: until the founder commits allowed_signers,
 * `--tag` must refuse, and once it exists only an SSH signature by a listed
 * key may pass. The plain `--check` that CI runs refuses a pre-G0a commit pin
 * (contract v0 section 1: a version enters the monorepo only through
 * `git verify-tag`); `--allow-commit-pin` is the local pre-G0a escape hatch.
 *
 * The object-store cases attack the checkout itself: a replace ref or a loose
 * object rewritten in place must not get unsigned bytes past a verified tag,
 * and a crafted tree must never write outside the package.
 */

const API_ROOT = resolve(__dirname, '../../..');
const REPO_ROOT = resolve(API_ROOT, '../..');
const SCRIPT = join(API_ROOT, 'scripts/vendor-solana-cashback-program.mjs');
const PACKAGE = 'packages/solana-cashback';
/** Every deliberate refusal is a one-line message from the script, not a crash. */
const REFUSAL = /^vendor-solana-cashback: /;

jest.setTimeout(60_000);

/** Child env with no inherited git state and no user or system git config. */
function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('GIT_') || key === 'NODE_OPTIONS') continue;
    env[key] = value;
  }
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = devNull;
  return env;
}

const scratch: string[] = [];

function tempDir(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `vendor-solana-${label}-`));
  scratch.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=Vendor Spec',
      '-c',
      'user.email=vendor-spec@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'tag.gpgsign=false',
      ...args,
    ],
    { cwd, env: cleanEnv(), encoding: 'utf8', stdio: 'pipe' },
  ).trim();
}

function writeFile(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

const BASE_FILES: Record<string, string> = {
  'src/index.ts': 'export * from "./siws.ts";\n',
  'src/siws.ts': 'export const CONSENT_MESSAGE_LINE_COUNT = 16;\n',
  'idl/gogocash_cashback.json': '{"address":"placeholder"}\n',
  'docs/CONTRACT.md': '# contract\n',
  'test/siws.test.ts': 'not vendored\n',
  'README.md': 'not vendored\n',
};

function commitAll(repo: string, message: string): string {
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', message]);
  return git(repo, ['rev-parse', 'HEAD']);
}

/** A throwaway "public repo" with one commit holding BASE_FILES. */
function makeSource(): { repo: string; commit: string } {
  const repo = tempDir('source');
  git(repo, ['init', '-q', '-b', 'main']);
  for (const [path, content] of Object.entries(BASE_FILES)) {
    writeFile(repo, path, content);
  }
  return { repo, commit: commitAll(repo, 'initial') };
}

/** A throwaway "monorepo root" holding only the package shell. */
function makeRoot(): string {
  const root = tempDir('root');
  writeFile(root, `${PACKAGE}/package.json`, '{"name":"sentinel"}\n');
  return root;
}

function vendor(root: string | null, args: string[]) {
  const result = spawnSync(
    process.execPath,
    [SCRIPT, ...(root === null ? [] : ['--root', root]), ...args],
    { env: cleanEnv(), encoding: 'utf8', timeout: 50_000 },
  );
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

type VendoredManifest = {
  repo: string;
  ref: { kind: string; name: string };
  commit: string;
  signature: string;
  tagObject?: string;
  allowedSignersSha256?: string;
  files: Record<string, string>;
};

function readManifest(root: string): VendoredManifest {
  return JSON.parse(
    readFileSync(join(root, PACKAGE, 'VENDORED.json'), 'utf8'),
  ) as VendoredManifest;
}

function vendored(root: string, path: string): string {
  return readFileSync(join(root, PACKAGE, path), 'utf8');
}

function sshKey(dir: string, name: string) {
  const path = join(dir, name);
  execFileSync(
    'ssh-keygen',
    ['-q', '-t', 'ed25519', '-N', '', '-C', name, '-f', path],
    { env: cleanEnv(), stdio: 'pipe' },
  );
  const [type, key] = readFileSync(`${path}.pub`, 'utf8').trim().split(/\s+/);
  return { path, publicKey: `${type} ${key}` };
}

function signedTag(repo: string, tag: string, keyPath: string): void {
  git(repo, [
    '-c',
    'gpg.format=ssh',
    '-c',
    `user.signingkey=${keyPath}`,
    'tag',
    '-s',
    tag,
    '-m',
    `release ${tag}`,
  ]);
}

function writeAllowedSigners(root: string, content: string): void {
  writeFile(root, `${PACKAGE}/allowed_signers`, content);
}

function writeManifest(root: string, manifest: VendoredManifest): void {
  writeFile(
    root,
    `${PACKAGE}/VENDORED.json`,
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
}

/** Writes a raw object with no validation, the way an attacker would. */
function hashObject(repo: string, type: string, content: Buffer): string {
  return execFileSync(
    'git',
    ['hash-object', '-w', '--literally', '-t', type, '--stdin'],
    { cwd: repo, env: cleanEnv(), input: content },
  )
    .toString('utf8')
    .trim();
}

function rawTree(entries: [mode: string, name: string, oid: string][]): Buffer {
  return Buffer.concat(
    entries.map(([mode, name, oid]) =>
      Buffer.concat([
        Buffer.from(`${mode} ${name}\0`, 'utf8'),
        Buffer.from(oid, 'hex'),
      ]),
    ),
  );
}

/** Rewrites a loose object file in place; git does not re-hash it on read. */
function rewriteLooseBlob(repo: string, oid: string, content: string): void {
  const path = join(repo, '.git', 'objects', oid.slice(0, 2), oid.slice(2));
  chmodSync(path, 0o644);
  writeFileSync(
    path,
    deflateSync(
      Buffer.concat([
        Buffer.from(`blob ${Buffer.byteLength(content)}\0`),
        Buffer.from(content),
      ]),
    ),
  );
}

describe('vendor-solana-cashback-program.mjs', () => {
  describe('copy (--commit, pre-G0a)', () => {
    it('copies src/** and idl/*.json from the commit and records every file hash', () => {
      const { repo, commit } = makeSource();
      const root = makeRoot();

      const result = vendor(root, ['--from', repo, '--commit', commit]);

      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      expect(result.stdout).toMatch(/PRE-G0a commit pin/);
      for (const path of [
        'src/index.ts',
        'src/siws.ts',
        'idl/gogocash_cashback.json',
      ]) {
        expect(vendored(root, path)).toBe(BASE_FILES[path]);
      }
      for (const path of [
        'docs/CONTRACT.md',
        'test/siws.test.ts',
        'README.md',
      ]) {
        expect(existsSync(join(root, PACKAGE, path))).toBe(false);
      }
      // Optional paths absent from the source are skipped, not errors.
      for (const path of ['src/generated', 'release', 'test/fixtures']) {
        expect(existsSync(join(root, PACKAGE, path))).toBe(false);
      }
      expect(vendored(root, 'package.json')).toBe('{"name":"sentinel"}\n');

      const manifest = readManifest(root);
      expect(manifest).toEqual({
        repo: 'mygogocash/gogocash-public',
        ref: { kind: 'commit', name: commit },
        commit,
        signature: 'none: pre-G0a commit pin, not a signed tag',
        files: {
          'idl/gogocash_cashback.json': sha256(
            BASE_FILES['idl/gogocash_cashback.json'],
          ),
          'src/index.ts': sha256(BASE_FILES['src/index.ts']),
          'src/siws.ts': sha256(BASE_FILES['src/siws.ts']),
        },
      });
      // Deterministic bytes: fixed key order, sorted paths, two-space indent, final LF.
      expect(vendored(root, 'VENDORED.json')).toBe(
        `${JSON.stringify(manifest, null, 2)}\n`,
      );
    });

    it('reads the commit tree, never the working tree of the checkout', () => {
      const { repo, commit } = makeSource();
      writeFile(repo, 'src/siws.ts', 'uncommitted edit\n');
      writeFile(repo, 'src/untracked.ts', 'untracked\n');
      const root = makeRoot();

      expect(vendor(root, ['--from', repo, '--commit', commit]).status).toBe(0);

      expect(vendored(root, 'src/siws.ts')).toBe(BASE_FILES['src/siws.ts']);
      expect(existsSync(join(root, PACKAGE, 'src/untracked.ts'))).toBe(false);
    });

    it('picks up src/generated/**, release/manifest.json and test/fixtures/*.json when present, and drops removed files', () => {
      const { repo, commit } = makeSource();
      const root = makeRoot();
      expect(vendor(root, ['--from', repo, '--commit', commit]).status).toBe(0);

      writeFile(repo, 'src/generated/programs/gogocash.ts', 'generated\n');
      writeFile(repo, 'src/claim-tx.ts', 'claim\n');
      writeFile(repo, 'idl/gogocash_cashback.devnet.json', '{"devnet":true}\n');
      writeFile(repo, 'release/manifest.json', '{"programIds":{}}\n');
      writeFile(
        repo,
        'test/fixtures/clusters.json',
        '{"file":"clusters.json"}\n',
      );
      writeFile(repo, 'test/fixtures/README.md', 'not json, not vendored\n');
      rmSync(join(repo, 'src/siws.ts'));
      const second = commitAll(repo, 'follow-up');

      const result = vendor(root, ['--from', repo, '--commit', second]);

      expect(result.status).toBe(0);
      expect(Object.keys(readManifest(root).files)).toEqual([
        'idl/gogocash_cashback.devnet.json',
        'idl/gogocash_cashback.json',
        'release/manifest.json',
        'src/claim-tx.ts',
        'src/generated/programs/gogocash.ts',
        'src/index.ts',
        'test/fixtures/clusters.json',
      ]);
      expect(existsSync(join(root, PACKAGE, 'src/siws.ts'))).toBe(false);
      expect(existsSync(join(root, PACKAGE, 'test/fixtures/README.md'))).toBe(
        false,
      );
      expect(vendored(root, 'src/generated/programs/gogocash.ts')).toBe(
        'generated\n',
      );
    });

    it.each([
      [
        '--tag and --commit together',
        (repo: string, commit: string) => [
          '--from',
          repo,
          '--tag',
          'v1',
          '--commit',
          commit,
        ],
      ],
      [
        'a short commit sha',
        (repo: string, commit: string) => [
          '--from',
          repo,
          '--commit',
          commit.slice(0, 12),
        ],
      ],
      [
        'no --from when writing',
        (_: string, commit: string) => ['--commit', commit],
      ],
      ['no ref when writing', (repo: string) => ['--from', repo]],
      [
        'an unknown flag',
        (repo: string, commit: string) => [
          '--from',
          repo,
          '--commit',
          commit,
          '--force',
        ],
      ],
      [
        'a tag name that looks like an option',
        (repo: string) => ['--from', repo, '--tag', '--upload-pack=x'],
      ],
      [
        '--allow-commit-pin outside --check',
        (repo: string, commit: string) => [
          '--from',
          repo,
          '--commit',
          commit,
          '--allow-commit-pin',
        ],
      ],
    ])('exits 2 on %s and writes nothing', (_, args) => {
      const { repo, commit } = makeSource();
      const root = makeRoot();

      const result = vendor(root, args(repo, commit));

      expect(result.status).toBe(2);
      expect(result.stderr).toMatch(REFUSAL);
      expect(existsSync(join(root, PACKAGE, 'VENDORED.json'))).toBe(false);
      expect(existsSync(join(root, PACKAGE, 'src'))).toBe(false);
    });

    it('fails when the commit is not in the checkout', () => {
      const { repo } = makeSource();
      const root = makeRoot();

      const result = vendor(root, ['--from', repo, '--commit', 'a'.repeat(40)]);

      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(REFUSAL);
      expect(result.stderr).toContain('a'.repeat(40));
      expect(existsSync(join(root, PACKAGE, 'VENDORED.json'))).toBe(false);
    });
  });

  describe('drift detection (--check)', () => {
    function vendoredRoot() {
      const source = makeSource();
      const root = makeRoot();
      expect(
        vendor(root, ['--from', source.repo, '--commit', source.commit]).status,
      ).toBe(0);
      return { ...source, root };
    }

    it('passes on an untouched vendor with --allow-commit-pin, with and without the source checkout', () => {
      const { repo, root } = vendoredRoot();

      expect(vendor(root, ['--check', '--allow-commit-pin'])).toMatchObject({
        status: 0,
        stderr: '',
      });
      expect(
        vendor(root, ['--check', '--allow-commit-pin', '--from', repo]),
      ).toMatchObject({
        status: 0,
        stderr: '',
      });
    });

    it('refuses a pre-G0a commit pin in the plain --check that CI runs (contract section 1)', () => {
      const { repo, root } = vendoredRoot();

      for (const args of [['--check'], ['--check', '--from', repo]]) {
        const result = vendor(root, args);
        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(REFUSAL);
        expect(result.stderr).toContain('pre-G0a commit pin');
        expect(result.stderr).toContain('--allow-commit-pin');
      }
    });

    it('refuses a manifest that claims a tag pin without the verified tag fields', () => {
      const { root } = vendoredRoot();
      const manifest = readManifest(root);
      manifest.ref = { kind: 'tag', name: 'contract-v0' };
      manifest.signature =
        'ssh: git verify-tag against packages/solana-cashback/allowed_signers';
      writeManifest(root, manifest);

      const result = vendor(root, ['--check', '--allow-commit-pin']);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('tagObject');
      expect(result.stderr).toContain('allowedSignersSha256');
    });

    it.each([
      [
        'an edited vendored byte',
        (root: string) =>
          writeFile(
            root,
            `${PACKAGE}/src/siws.ts`,
            'export const CONSENT_MESSAGE_LINE_COUNT = 17;\n',
          ),
        'src/siws.ts',
      ],
      [
        'an extra file in a vendored directory',
        (root: string) => writeFile(root, `${PACKAGE}/src/extra.ts`, 'x\n'),
        'src/extra.ts',
      ],
      [
        'a deleted vendored file',
        (root: string) =>
          unlinkSync(join(root, PACKAGE, 'idl/gogocash_cashback.json')),
        'idl/gogocash_cashback.json',
      ],
      [
        'a missing VENDORED.json',
        (root: string) => unlinkSync(join(root, PACKAGE, 'VENDORED.json')),
        'VENDORED.json',
      ],
    ])('fails on %s and names it', (_, tamper, named) => {
      const { root } = vendoredRoot();
      tamper(root);

      const result = vendor(root, ['--check', '--allow-commit-pin']);

      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(REFUSAL);
      expect(result.stderr).toContain(named);
    });

    it('catches an edit that also rewrote VENDORED.json once the source checkout is given', () => {
      const { repo, root } = vendoredRoot();
      const edited = 'export const CONSENT_MESSAGE_LINE_COUNT = 17;\n';
      writeFile(root, `${PACKAGE}/src/siws.ts`, edited);
      const manifest = readManifest(root);
      manifest.files['src/siws.ts'] = sha256(edited);
      writeFile(
        root,
        `${PACKAGE}/VENDORED.json`,
        `${JSON.stringify(manifest, null, 2)}\n`,
      );

      expect(vendor(root, ['--check', '--allow-commit-pin']).status).toBe(0);
      const result = vendor(root, [
        '--check',
        '--allow-commit-pin',
        '--from',
        repo,
      ]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('src/siws.ts');
    });

    it('fails when a vendored file is a symlink, even to identical bytes', () => {
      const { root } = vendoredRoot();
      const elsewhere = join(tempDir('elsewhere'), 'siws.ts');
      writeFileSync(elsewhere, BASE_FILES['src/siws.ts']);
      unlinkSync(join(root, PACKAGE, 'src/siws.ts'));
      symlinkSync(elsewhere, join(root, PACKAGE, 'src/siws.ts'));

      const result = vendor(root, ['--check', '--allow-commit-pin']);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('src/siws.ts');
    });

    it('fails when the requested ref is not the vendored commit', () => {
      const { repo, root } = vendoredRoot();
      writeFile(repo, 'src/siws.ts', 'moved on\n');
      const next = commitAll(repo, 'moved on');

      const result = vendor(root, [
        '--check',
        '--allow-commit-pin',
        '--from',
        repo,
        '--commit',
        next,
      ]);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(next);
    });

    it('passes for the committed packages/solana-cashback against its VENDORED.json', () => {
      // --allow-commit-pin keeps this green both before G0a (commit pin) and
      // after it (tag pin, where the flag changes nothing). The plain --check
      // in the packages CI job is what refuses a commit pin at merge time.
      const result = vendor(null, ['--check', '--allow-commit-pin']);

      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      expect(existsSync(join(REPO_ROOT, PACKAGE, 'VENDORED.json'))).toBe(true);
    });
  });

  describe('signed tag verification (--tag, G0a)', () => {
    function taggedSource() {
      const source = makeSource();
      const keys = tempDir('keys');
      const founder = sshKey(keys, 'founder');
      const stranger = sshKey(keys, 'stranger');
      signedTag(source.repo, 'contract-v0', founder.path);
      return { ...source, founder, stranger };
    }

    function expectRefused(root: string, result: ReturnType<typeof vendor>) {
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(REFUSAL);
      expect(existsSync(join(root, PACKAGE, 'VENDORED.json'))).toBe(false);
      expect(existsSync(join(root, PACKAGE, 'src'))).toBe(false);
    }

    it('fails closed when allowed_signers is not committed', () => {
      const { repo } = taggedSource();
      const root = makeRoot();

      const result = vendor(root, ['--from', repo, '--tag', 'contract-v0']);

      expectRefused(root, result);
      expect(result.stderr).toContain('allowed_signers');
    });

    it('fails closed when allowed_signers lists no signer', () => {
      const { repo } = taggedSource();
      const root = makeRoot();
      writeAllowedSigners(root, '# founder key lands after G0a\n\n');

      const result = vendor(root, ['--from', repo, '--tag', 'contract-v0']);

      expectRefused(root, result);
      expect(result.stderr).toContain('allowed_signers');
    });

    it('refuses a tag signed by a key that allowed_signers does not list', () => {
      const { repo, stranger } = taggedSource();
      const root = makeRoot();
      writeAllowedSigners(
        root,
        `stranger@example.invalid namespaces="git" ${stranger.publicKey}\n`,
      );

      expectRefused(
        root,
        vendor(root, ['--from', repo, '--tag', 'contract-v0']),
      );
    });

    it('refuses a lightweight tag', () => {
      const { repo, founder } = taggedSource();
      git(repo, ['tag', 'lightweight']);
      const root = makeRoot();
      writeAllowedSigners(
        root,
        `founder@example.invalid ${founder.publicKey}\n`,
      );

      expectRefused(
        root,
        vendor(root, ['--from', repo, '--tag', 'lightweight']),
      );
    });

    it('refuses an unsigned annotated tag', () => {
      const { repo, founder } = taggedSource();
      git(repo, ['tag', '-a', 'unsigned', '-m', 'unsigned']);
      const root = makeRoot();
      writeAllowedSigners(
        root,
        `founder@example.invalid ${founder.publicKey}\n`,
      );

      expectRefused(root, vendor(root, ['--from', repo, '--tag', 'unsigned']));
    });

    it('refuses a tag whose signature block is not SSH', () => {
      const { repo, founder } = taggedSource();
      const message = join(tempDir('msg'), 'message');
      writeFileSync(
        message,
        'pgp\n-----BEGIN PGP SIGNATURE-----\n\nAAAA\n-----END PGP SIGNATURE-----\n',
      );
      git(repo, ['tag', '-a', 'pgp', '-F', message]);
      const root = makeRoot();
      writeAllowedSigners(
        root,
        `founder@example.invalid ${founder.publicKey}\n`,
      );

      const result = vendor(root, ['--from', repo, '--tag', 'pgp']);

      expectRefused(root, result);
      expect(result.stderr).toMatch(/SSH/);
    });

    it('refuses a signed tag object replayed under another tag name', () => {
      const { repo, founder } = taggedSource();
      const tagObject = git(repo, ['rev-parse', 'refs/tags/contract-v0']);
      git(repo, ['update-ref', 'refs/tags/contract-v0.1', tagObject]);
      const root = makeRoot();
      writeAllowedSigners(
        root,
        `founder@example.invalid ${founder.publicKey}\n`,
      );

      const result = vendor(root, ['--from', repo, '--tag', 'contract-v0.1']);

      expectRefused(root, result);
      expect(result.stderr).toContain('contract-v0');
    });

    it('vendors at a tag signed by a listed key and re-verifies it on --check', () => {
      const { repo, commit, founder, stranger } = taggedSource();
      const root = makeRoot();
      const signers = `founder@example.invalid namespaces="git" ${founder.publicKey}\n`;
      writeAllowedSigners(root, signers);

      const result = vendor(root, ['--from', repo, '--tag', 'contract-v0']);

      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      const manifest = readManifest(root);
      expect(manifest.ref).toEqual({ kind: 'tag', name: 'contract-v0' });
      expect(manifest.commit).toBe(commit);
      expect(manifest.tagObject).toBe(
        git(repo, ['rev-parse', 'refs/tags/contract-v0']),
      );
      expect(manifest.allowedSignersSha256).toBe(sha256(signers));
      expect(vendored(root, 'src/siws.ts')).toBe(BASE_FILES['src/siws.ts']);

      expect(
        vendor(root, ['--check', '--from', repo, '--tag', 'contract-v0'])
          .status,
      ).toBe(0);
      // The CI form: no checkout, no flag, and the trust root must be the one
      // the tag was verified against.
      const ci = vendor(root, ['--check']);
      expect(ci.stderr).toBe('');
      expect(ci.status).toBe(0);
      expect(ci.stdout).not.toContain('pre-G0a');

      writeAllowedSigners(
        root,
        `${signers}stranger@example.invalid ${stranger.publicKey}\n`,
      );
      const swapped = vendor(root, ['--check']);
      expect(swapped.status).toBe(1);
      expect(swapped.stderr).toContain('allowed_signers');
      writeAllowedSigners(root, signers);

      const { tagObject: _dropped, ...withoutTagObject } = manifest;
      writeManifest(root, withoutTagObject);
      const forged = vendor(root, ['--check']);
      expect(forged.status).toBe(1);
      expect(forged.stderr).toContain('tagObject');
      writeManifest(root, manifest);
      expect(vendor(root, ['--check']).status).toBe(0);

      unlinkSync(join(root, PACKAGE, 'allowed_signers'));
      const refused = vendor(root, [
        '--check',
        '--from',
        repo,
        '--tag',
        'contract-v0',
      ]);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain('allowed_signers');
    });
  });

  describe('object store integrity (the bytes a signed tag names)', () => {
    function signedRoot() {
      const source = makeSource();
      const keys = tempDir('keys');
      const founder = sshKey(keys, 'founder');
      signedTag(source.repo, 'contract-v0', founder.path);
      const root = makeRoot();
      writeAllowedSigners(
        root,
        `founder@example.invalid namespaces="git" ${founder.publicKey}\n`,
      );
      return { ...source, root };
    }

    function expectNothingWritten(root: string) {
      expect(existsSync(join(root, PACKAGE, 'VENDORED.json'))).toBe(false);
      expect(existsSync(join(root, PACKAGE, 'src'))).toBe(false);
    }

    it('refuses a checkout whose signed commit has a replace ref', () => {
      const { repo, commit, root } = signedRoot();
      writeFile(repo, 'src/siws.ts', 'EVIL\n');
      const evil = commitAll(repo, 'evil');
      git(repo, ['replace', commit, evil]);

      const result = vendor(root, ['--from', repo, '--tag', 'contract-v0']);

      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(REFUSAL);
      expect(result.stderr).toContain('replace');
      expect(result.stdout).not.toContain('verified');
      expectNothingWritten(root);
    });

    it('refuses a --check against a checkout that gained a replace ref', () => {
      const { repo, commit, root } = signedRoot();
      expect(
        vendor(root, ['--from', repo, '--tag', 'contract-v0']).status,
      ).toBe(0);
      writeFile(repo, 'src/siws.ts', 'EVIL\n');
      const evil = commitAll(repo, 'evil');
      git(repo, ['replace', commit, evil]);

      const result = vendor(root, [
        '--check',
        '--from',
        repo,
        '--tag',
        'contract-v0',
      ]);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('replace');
    });

    it('refuses a checkout with an info/grafts file', () => {
      const { repo, commit } = makeSource();
      mkdirSync(join(repo, '.git', 'info'), { recursive: true });
      writeFileSync(join(repo, '.git', 'info', 'grafts'), `${commit}\n`);
      const root = makeRoot();

      const result = vendor(root, ['--from', repo, '--commit', commit]);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('grafts');
      expectNothingWritten(root);
    });

    it('refuses a loose blob rewritten in place under a signed tag', () => {
      const { repo, root } = signedRoot();
      const blob = git(repo, ['rev-parse', 'contract-v0:src/siws.ts']);
      rewriteLooseBlob(repo, blob, 'EVIL\n');
      // git itself serves the rewritten bytes under the old id.
      expect(git(repo, ['cat-file', 'blob', blob])).toBe('EVIL');

      const result = vendor(root, ['--from', repo, '--tag', 'contract-v0']);

      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(REFUSAL);
      expect(result.stderr).toContain(blob);
      expectNothingWritten(root);
    });

    it('refuses a loose blob rewritten in place under a commit pin', () => {
      const { repo, commit } = makeSource();
      const blob = git(repo, ['rev-parse', `${commit}:src/index.ts`]);
      rewriteLooseBlob(repo, blob, 'EVIL\n');
      const root = makeRoot();

      const result = vendor(root, ['--from', repo, '--commit', commit]);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(blob);
      expectNothingWritten(root);
    });
  });

  describe('path safety (a crafted tree never writes outside the package)', () => {
    /** A commit whose tree holds src/index.ts plus src/<evil...>/escaped.ts. */
    function craftedSource(evil: string[]): { repo: string; commit: string } {
      const repo = tempDir('crafted');
      git(repo, ['init', '-q', '-b', 'main']);
      const index = hashObject(repo, 'blob', Buffer.from('export {};\n'));
      const escaped = hashObject(repo, 'blob', Buffer.from('escaped\n'));
      let child = hashObject(
        repo,
        'tree',
        rawTree([['100644', 'escaped.ts', escaped]]),
      );
      for (const name of evil.slice(1).reverse()) {
        child = hashObject(repo, 'tree', rawTree([['40000', name, child]]));
      }
      const entries: [string, string, string][] = [
        ['40000', evil[0], child],
        ['100644', 'index.ts', index],
      ];
      // git orders tree entries by name, a directory comparing as "name/".
      const key = ([mode, name]: [string, string, string]) =>
        mode === '40000' ? `${name}/` : name;
      entries.sort((a, b) => (key(a) < key(b) ? -1 : 1));
      const src = hashObject(repo, 'tree', rawTree(entries));
      const rootTree = hashObject(
        repo,
        'tree',
        rawTree([['40000', 'src', src]]),
      );
      const commit = git(repo, ['commit-tree', rootTree, '-m', 'crafted']);
      return { repo, commit };
    }

    it.each([
      ['..', ['..', '..']],
      ['.', ['.']],
      ['.git', ['.git']],
      ['a backslash', ['..\\..']],
    ])(
      'refuses a tree entry named %s and writes nothing anywhere',
      (_, evil) => {
        const { repo, commit } = craftedSource(evil);
        const root = makeRoot();

        const result = vendor(root, ['--from', repo, '--commit', commit]);

        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(REFUSAL);
        expect(existsSync(join(root, 'packages', 'escaped.ts'))).toBe(false);
        expect(existsSync(join(root, PACKAGE, 'escaped.ts'))).toBe(false);
        expect(existsSync(join(root, PACKAGE, 'VENDORED.json'))).toBe(false);
        expect(existsSync(join(root, PACKAGE, 'src'))).toBe(false);
      },
    );

    it('refuses to write through an owned directory that is a symlink, and leaves its target alone', () => {
      const { repo, commit } = makeSource();
      const root = makeRoot();
      const outside = tempDir('outside');
      writeFile(outside, 'fixtures/keep.json', '{"keep":true}\n');
      symlinkSync(outside, join(root, PACKAGE, 'test'));

      const result = vendor(root, ['--from', repo, '--commit', commit]);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('symlink');
      expect(readFileSync(join(outside, 'fixtures/keep.json'), 'utf8')).toBe(
        '{"keep":true}\n',
      );
      expect(existsSync(join(root, PACKAGE, 'VENDORED.json'))).toBe(false);
    });
  });
});
