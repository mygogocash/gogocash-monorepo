#!/usr/bin/env node
/**
 * Vendor the public GoGoCash Solana payout SDK into packages/solana-cashback
 * (#2984, plan step A0; contract v0 sections 1 and 11).
 *
 * The API must run the exact bytes the public program repo tests, so this
 * script copies them from a local checkout of mygogocash/gogocash-public and
 * records every file hash in packages/solana-cashback/VENDORED.json. It never
 * touches the network and never reads the checkout's working tree: every byte
 * comes from the git object store at the pinned commit, and every object on
 * the way (tag, commit, trees, blobs) is re-hashed here and must match the id
 * that names it. git does not re-hash objects on read, so a loose object
 * rewritten in place, or a `git replace` / info/grafts substitution, would
 * otherwise put unsigned bytes behind a verified tag. Replace refs and grafts
 * are refused outright and git runs with --no-replace-objects.
 *
 * Usage
 *   Signed tag (the only trusted mode, after founder gate G0a):
 *     node apps/api/scripts/vendor-solana-cashback-program.mjs --from <public checkout> --tag <tag>
 *   Commit pin (pre-G0a only; records the commit, verifies no signature):
 *     node apps/api/scripts/vendor-solana-cashback-program.mjs --from <public checkout> --commit <full sha>
 *   Drift check (CI runs the first form; it needs no checkout):
 *     node apps/api/scripts/vendor-solana-cashback-program.mjs --check
 *     node apps/api/scripts/vendor-solana-cashback-program.mjs --check --from <public checkout> [--tag <tag> | --commit <sha>]
 *
 * Options
 *   --root <dir>          Monorepo root to operate on (default: this checkout).
 *                         The package directory, VENDORED.json and
 *                         allowed_signers are all read relative to it; the
 *                         spec uses it with temp directories.
 *   --allow-commit-pin    --check only. Accept a pre-G0a commit pin. Without
 *                         it --check refuses one, because contract v0 section 1
 *                         lets a version into the monorepo only through
 *                         `git verify-tag`; CI runs the plain form, so a commit
 *                         pin cannot merge. Pre-push and local work pass it.
 *
 * What is copied (each only when present at the pinned commit)
 *   src/**                 the SDK source, including src/generated/**
 *   idl/*.json             the program IDLs
 *   release/manifest.json  program ids per cluster
 *   test/fixtures/*.json   the contract fixtures (v0.1)
 * The script owns those four directories inside the package: a write replaces
 * them wholesale, and --check fails on any file there that VENDORED.json does
 * not list. Every path component is checked before anything is written (no
 * "", ".", "..", ".git", separators or control characters, no symlinked
 * directory on the way), so a crafted tree cannot write outside the package.
 *
 * Tag verification (fail closed)
 *   --tag requires packages/solana-cashback/allowed_signers, the committed SSH
 *   allowed-signers file (founder-provided after G0a). If it is missing or lists
 *   no key, --tag refuses. The tag must be annotated, name itself (no replay of
 *   a signed tag object under another ref), point at a commit, carry exactly one
 *   SSH signature block, and pass `git verify-tag` with only that file trusted.
 *   A tag-pinned VENDORED.json records the tag object and the sha256 of that
 *   allowed_signers file; the plain --check requires both and fails when the
 *   committed allowed_signers no longer hashes to the recorded value.
 *
 * Exit codes: 0 ok, 1 refused / drift / verification failure, 2 usage error.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { devNull } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE_REPO = 'mygogocash/gogocash-public';
const PACKAGE_DIR = 'packages/solana-cashback';
const MANIFEST_FILE = 'VENDORED.json';
const ALLOWED_SIGNERS_FILE = 'allowed_signers';
const ALLOWED_SIGNERS_PATH = `${PACKAGE_DIR}/${ALLOWED_SIGNERS_FILE}`;
/** Directories inside the package that only this script writes. */
const OWNED_DIRS = ['src', 'idl', 'release', 'test/fixtures'];
const COMMIT_SIGNATURE = 'none: pre-G0a commit pin, not a signed tag';
const TAG_SIGNATURE = `ssh: git verify-tag against ${ALLOWED_SIGNERS_PATH}`;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** Hex length of an object id per repository object format. */
const OID_HEX_LENGTH = { sha1: 40, sha256: 64 };
const MANIFEST_KEYS = new Set(['repo', 'ref', 'commit', 'tagObject', 'signature', 'allowedSignersSha256', 'files']);
const SHA256 = /^[0-9a-f]{64}$/;
const TAG_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const SSH_KEY_TYPES =
  /(?:^|\s)(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com)\s+[A-Za-z0-9+/]+={0,3}(?:\s|$)/;
const PREFIX = 'vendor-solana-cashback:';

/** "commit <sha>" or "tag <name> (commit <sha>)". */
function describeRef(ref, commit) {
  return ref.kind === 'commit' ? `commit ${commit}` : `tag ${ref.name} (commit ${commit})`;
}

const USAGE = `usage:
  node apps/api/scripts/vendor-solana-cashback-program.mjs --from <public checkout> (--tag <tag> | --commit <sha>)
  node apps/api/scripts/vendor-solana-cashback-program.mjs --check [--allow-commit-pin] [--from <public checkout> [--tag <tag> | --commit <sha>]]
options: --root <monorepo root> (default: this checkout)`;

class Refusal extends Error {}
class UsageError extends Error {}

/** True for a source path this script vendors. */
function isVendoredPath(path) {
  return (
    /^src\/.+/.test(path) ||
    /^idl\/[^/]+\.json$/.test(path) ||
    path === 'release/manifest.json' ||
    /^test\/fixtures\/[^/]+\.json$/.test(path)
  );
}

/** True for a source directory that can hold a vendored path (the walk prunes the rest). */
function mayHoldVendored(dir) {
  return dir === 'src' || dir.startsWith('src/') || ['idl', 'release', 'test', 'test/fixtures'].includes(dir);
}

/**
 * Why a single path component is unsafe to write, or null. Git's own fsck
 * rejects most of these, but a checkout does not run fsck on what it holds.
 */
function unsafeComponent(name) {
  if (name === '' || name === '.' || name === '..') return 'an empty, "." or ".." component';
  if (name.includes('/') || name.includes('\\')) return 'a path separator';
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(name)) return 'a control character';
  if (name.toLowerCase() === '.git') return 'a ".git" component';
  return null;
}

/** A vendored path whose every component is safe to join under the package. */
function isSafeVendoredPath(path) {
  return isVendoredPath(path) && path.split('/').every((part) => unsafeComponent(part) === null);
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function parseArgs(argv) {
  const options = { check: false, allowCommitPin: false, from: null, tag: null, commit: null, root: null };
  const valued = { '--from': 'from', '--tag': 'tag', '--commit': 'commit', '--root': 'root' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') {
      options.check = true;
    } else if (arg === '--allow-commit-pin') {
      options.allowCommitPin = true;
    } else if (arg in valued) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('-')) {
        throw new UsageError(`${arg} needs a value`);
      }
      if (options[valued[arg]] !== null) throw new UsageError(`${arg} given twice`);
      options[valued[arg]] = value;
      i += 1;
    } else {
      throw new UsageError(`unknown argument ${JSON.stringify(arg)}`);
    }
  }
  if (options.tag !== null && options.commit !== null) {
    throw new UsageError('give either --tag or --commit, not both');
  }
  if (options.allowCommitPin && !options.check) {
    throw new UsageError('--allow-commit-pin only applies to --check');
  }
  if ((options.tag !== null || options.commit !== null) && options.from === null) {
    throw new UsageError('--tag and --commit need --from <public checkout>');
  }
  if (!options.check && (options.from === null || (options.tag === null && options.commit === null))) {
    throw new UsageError('vendoring needs --from <public checkout> and --tag <tag> or --commit <sha>');
  }
  if (options.commit !== null && !SHA.test(options.commit)) {
    throw new UsageError('--commit needs the full lowercase commit sha (no abbreviations, no ref names)');
  }
  if (options.tag !== null && (!TAG_NAME.test(options.tag) || options.tag.includes('..') || options.tag.endsWith('.lock'))) {
    throw new UsageError(`--tag ${JSON.stringify(options.tag)} is not a plain tag name`);
  }
  return options;
}

// ---------------------------------------------------------------------------
// git, isolated: no inherited GIT_* state, no user or system config, no
// replace objects, and no transport at all, so a partial clone cannot lazily
// fetch a missing object.
// ---------------------------------------------------------------------------

function gitEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('GIT_')) env[key] = value;
  }
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = devNull;
  env.GIT_NO_LAZY_FETCH = '1';
  env.GIT_NO_REPLACE_OBJECTS = '1';
  env.GIT_TERMINAL_PROMPT = '0';
  return env;
}

const GIT_BASE = ['--no-replace-objects', '-c', 'protocol.allow=never', '-c', 'core.fsmonitor=false'];

function runGit(from, args, input) {
  return spawnSync('git', ['-C', from, ...GIT_BASE, ...args], {
    env: gitEnv(),
    encoding: 'buffer',
    maxBuffer: 256 * 1024 * 1024,
    // encoding: 'buffer' would also be applied to a string input, so pass bytes.
    ...(input === undefined ? {} : { input: Buffer.from(input, 'utf8') }),
  });
}

function git(from, args, what) {
  const result = runGit(from, args);
  if (result.error) throw new Refusal(`${what}: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = result.stderr.toString('utf8').trim().split('\n')[0];
    throw new Refusal(`${what}${detail ? ` (${detail})` : ''}`);
  }
  return result.stdout;
}

function gitText(from, args, what) {
  return git(from, args, what).toString('utf8').trim();
}

// ---------------------------------------------------------------------------
// Object store, verified: every object is re-hashed against its id
// ---------------------------------------------------------------------------

/** Refuses a checkout that can substitute objects behind an id. */
function assertPlainObjectStore(from) {
  const replaced = gitText(from, ['for-each-ref', '--format=%(refname)', 'refs/replace/'], `cannot list replace refs in ${from}`);
  if (replaced !== '') {
    throw new Refusal(
      `${from} has replace refs (${replaced.split('\n').join(', ')}). A replace ref swaps the bytes behind a signed ` +
        'commit id, so this checkout is refused. Use a fresh clone, or delete them with `git replace -d`.',
    );
  }
  const grafts = resolve(from, gitText(from, ['rev-parse', '--git-path', 'info/grafts'], `cannot locate info/grafts in ${from}`));
  if (existsSync(grafts)) {
    throw new Refusal(`${from} has an info/grafts file (${grafts}), which rewrites commit history; this checkout is refused.`);
  }
}

function objectFormat(from) {
  const format = gitText(from, ['rev-parse', '--show-object-format'], `cannot read the object format of ${from}`);
  if (!Object.hasOwn(OID_HEX_LENGTH, format)) throw new Refusal(`${from} uses unsupported object format ${format}`);
  return format;
}

function isOid(format, value) {
  return typeof value === 'string' && value.length === OID_HEX_LENGTH[format] && /^[0-9a-f]+$/.test(value);
}

/**
 * Reads raw objects with one `git cat-file --batch` and re-hashes each one:
 * sha("<type> <size>\0" + bytes) must equal the id it was asked for.
 * Returns Map<oid, {type, bytes}>; a missing or mismatched object refuses.
 */
function readObjects(from, format, oids) {
  const unique = [...new Set(oids)];
  for (const oid of unique) {
    if (!isOid(format, oid)) throw new Refusal(`${oid} is not a full ${format} object id`);
  }
  const objects = new Map();
  if (unique.length === 0) return objects;
  const result = runGit(from, ['cat-file', '--batch'], `${unique.join('\n')}\n`);
  if (result.error || result.status !== 0) {
    const detail = result.error?.message ?? result.stderr.toString('utf8').trim().split('\n')[0];
    throw new Refusal(`git cat-file --batch failed in ${from} (${detail})`);
  }
  const out = result.stdout;
  let position = 0;
  for (const oid of unique) {
    const newline = out.indexOf(0x0a, position);
    const header = newline === -1 ? '' : out.subarray(position, newline).toString('utf8');
    const match = /^([0-9a-f]+) (blob|tree|commit|tag) (\d+)$/.exec(header);
    if (!match || match[1] !== oid) {
      throw new Refusal(`object ${oid} is not in ${from}${header ? ` (${header})` : ''}`);
    }
    const size = Number(match[3]);
    const start = newline + 1;
    const end = start + size;
    if (end >= out.length || out[end] !== 0x0a) throw new Refusal(`git cat-file returned a truncated object ${oid}`);
    const bytes = Buffer.from(out.subarray(start, end));
    const actual = createHash(format).update(`${match[2]} ${size}\0`).update(bytes).digest('hex');
    if (actual !== oid) {
      throw new Refusal(
        `object ${oid} in ${from} hashes to ${actual}: its bytes were changed in the object store, so the checkout is refused.`,
      );
    }
    objects.set(oid, { type: match[2], bytes });
    position = end + 1;
  }
  return objects;
}

function readObject(from, format, oid, type, what) {
  const object = readObjects(from, format, [oid]).get(oid);
  if (object.type !== type) throw new Refusal(`${what} ${oid} is a ${object.type}, not a ${type}`);
  return object.bytes;
}

/** Parses a raw tree object into [{mode, name, oid}], refusing duplicates and non-UTF-8 names. */
function parseTree(bytes, format, where) {
  const oidBytes = OID_HEX_LENGTH[format] / 2;
  const entries = [];
  const seen = new Set();
  let position = 0;
  while (position < bytes.length) {
    const space = bytes.indexOf(0x20, position);
    const nul = space === -1 ? -1 : bytes.indexOf(0x00, space + 1);
    if (space === -1 || nul === -1 || nul + 1 + oidBytes > bytes.length) {
      throw new Refusal(`tree ${where} is malformed`);
    }
    const mode = bytes.subarray(position, space).toString('latin1');
    const rawName = bytes.subarray(space + 1, nul);
    const name = rawName.toString('utf8');
    if (!Buffer.from(name, 'utf8').equals(rawName)) throw new Refusal(`tree ${where} has an entry name that is not UTF-8`);
    if (seen.has(name)) throw new Refusal(`tree ${where} lists ${JSON.stringify(name)} twice`);
    seen.add(name);
    entries.push({ mode, name, oid: bytes.subarray(nul + 1, nul + 1 + oidBytes).toString('hex') });
    position = nul + 1 + oidBytes;
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Trust root
// ---------------------------------------------------------------------------

/** Loads the committed allowed_signers file, or refuses (fail closed). */
function loadAllowedSigners(root) {
  const path = join(root, ALLOWED_SIGNERS_PATH);
  if (!existsSync(path)) {
    throw new Refusal(
      `a signed tag needs ${ALLOWED_SIGNERS_PATH}, the committed SSH allowed_signers file (founder gate G0a). ` +
        'It does not exist, so no tag can be trusted. Before G0a, vendor with --commit (pre-G0a pin).',
    );
  }
  if (!lstatSync(path).isFile()) {
    throw new Refusal(`${ALLOWED_SIGNERS_PATH} is not a regular file (a symlink or directory), so no tag can be trusted.`);
  }
  const bytes = readFileSync(path);
  const entries = bytes
    .toString('utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
  if (entries.length === 0) {
    throw new Refusal(`${ALLOWED_SIGNERS_PATH} lists no signer, so no tag can be trusted.`);
  }
  for (const entry of entries) {
    if (!SSH_KEY_TYPES.test(entry)) {
      throw new Refusal(`${ALLOWED_SIGNERS_PATH} has a line that is not "<principal> [options] <ssh key type> <base64 key>".`);
    }
  }
  return { path, sha256: sha256(bytes) };
}

function parseTagObject(raw) {
  const end = raw.indexOf('\n\n');
  const head = end === -1 ? raw : raw.slice(0, end);
  const headers = Object.create(null);
  for (const line of head.split('\n')) {
    const space = line.indexOf(' ');
    if (space > 0 && !Object.hasOwn(headers, line.slice(0, space))) {
      headers[line.slice(0, space)] = line.slice(space + 1);
    }
  }
  return headers;
}

/** Verifies an annotated, SSH-signed tag against allowed_signers only. */
function verifyTag(from, format, tag, signers) {
  const ref = `refs/tags/${tag}`;
  gitText(from, ['check-ref-format', ref], `${tag} is not a valid tag name`);
  const tagObject = gitText(from, ['rev-parse', '--verify', '--quiet', ref], `tag ${tag} is not in ${from}`);
  const object = readObjects(from, format, [tagObject]).get(tagObject);
  if (object.type !== 'tag') {
    throw new Refusal(`${tag} is a lightweight tag; only an annotated, SSH-signed tag can be trusted.`);
  }
  const raw = object.bytes.toString('utf8').trim();
  const headers = parseTagObject(raw);
  if (headers.tag !== tag) {
    throw new Refusal(
      `${ref} points at a tag object named ${JSON.stringify(headers.tag ?? '')}; a signed tag replayed under another name is refused.`,
    );
  }
  if (headers.type !== 'commit' || !isOid(format, headers.object)) {
    throw new Refusal(`${tag} does not tag a commit.`);
  }
  const armors = raw.match(/^-----BEGIN [A-Z0-9 ]+-----$/gm) ?? [];
  if (
    armors.length !== 1 ||
    armors[0] !== '-----BEGIN SSH SIGNATURE-----' ||
    !raw.endsWith('-----END SSH SIGNATURE-----')
  ) {
    throw new Refusal(
      `${tag} does not carry exactly one SSH signature (found ${armors.length ? armors.join(', ') : 'none'}); ` +
        'only SSH signatures checked against allowed_signers are accepted.',
    );
  }
  const verify = runGit(from, [
    '-c',
    'gpg.format=ssh',
    '-c',
    'gpg.ssh.program=ssh-keygen',
    '-c',
    `gpg.ssh.allowedSignersFile=${signers.path}`,
    '-c',
    'gpg.minTrustLevel=fully',
    'verify-tag',
    tagObject,
  ]);
  const output = `${verify.stdout.toString('utf8')}${verify.stderr.toString('utf8')}`;
  if (verify.error || verify.status !== 0 || !/^Good "git" signature for \S.* with \S+ key \S+/m.test(output)) {
    const lines = output.split('\n').map((line) => line.trim()).filter(Boolean);
    const detail = lines.length > 0 ? lines.join(' / ') : (verify.error?.message ?? `exit ${verify.status}`);
    throw new Refusal(`git verify-tag refused ${tag} against ${ALLOWED_SIGNERS_PATH} (${detail}).`);
  }
  const commit = gitText(from, ['rev-parse', '--verify', `${tagObject}^{commit}`], `cannot peel ${tag}`);
  if (commit !== headers.object) throw new Refusal(`${tag} does not tag a commit directly.`);
  return { commit, tagObject };
}

/** Resolves a ref in the checkout to a commit, verifying the tag when it is one. */
function resolveSource(from, ref, root) {
  if (!existsSync(from) || !statSync(from).isDirectory()) {
    throw new Refusal(`--from ${from} is not a directory`);
  }
  gitText(from, ['rev-parse', '--git-dir'], `--from ${from} is not a git checkout`);
  assertPlainObjectStore(from);
  const format = objectFormat(from);
  if (ref.kind === 'commit') {
    if (!isOid(format, ref.name)) throw new Refusal(`commit ${ref.name} is not in ${from} (it is not a ${format} id)`);
    readObject(from, format, ref.name, 'commit', 'commit');
    return { format, commit: ref.name, signature: COMMIT_SIGNATURE };
  }
  const signers = loadAllowedSigners(root);
  const { commit, tagObject } = verifyTag(from, format, ref.name, signers);
  return { format, commit, tagObject, signature: TAG_SIGNATURE, allowedSignersSha256: signers.sha256 };
}

/**
 * Reads every vendored path at the commit straight from the object store,
 * walking commit -> tree -> blobs itself so that each object is re-hashed and
 * each path component is checked before it can name a file on disk.
 */
function collectSourceFiles(from, format, commit) {
  const commitText = readObject(from, format, commit, 'commit', 'commit').toString('utf8');
  const treeLine = /^tree ([0-9a-f]+)\n/.exec(commitText);
  if (!treeLine || !isOid(format, treeLine[1])) throw new Refusal(`commit ${commit} has no tree header`);

  const blobs = new Map();
  const folded = new Map();
  let level = [{ path: '', oid: treeLine[1] }];
  while (level.length > 0) {
    const trees = readObjects(from, format, level.map((dir) => dir.oid));
    const next = [];
    for (const dir of level) {
      const tree = trees.get(dir.oid);
      if (tree.type !== 'tree') throw new Refusal(`${dir.path || 'the root'} at ${commit} is a ${tree.type}, not a tree`);
      for (const entry of parseTree(tree.bytes, format, dir.path || `${commit}^{tree}`)) {
        const path = dir.path === '' ? entry.name : `${dir.path}/${entry.name}`;
        const isTree = entry.mode === '40000';
        if (isTree ? !mayHoldVendored(path) : !isVendoredPath(path)) continue;
        const unsafe = unsafeComponent(entry.name);
        if (unsafe !== null) {
          throw new Refusal(`${JSON.stringify(path)} at ${commit} has ${unsafe}; refusing to vendor from this tree.`);
        }
        if (isTree) {
          next.push({ path, oid: entry.oid });
          continue;
        }
        if (entry.mode !== '100644' && entry.mode !== '100755') {
          throw new Refusal(`${path} at ${commit} is not a regular file (mode ${entry.mode}); refusing to vendor it.`);
        }
        // Two paths that one filesystem folds together would overwrite each other.
        const key = path.normalize('NFC').toLowerCase();
        if (folded.has(key)) throw new Refusal(`${path} and ${folded.get(key)} at ${commit} collide on a case-insensitive filesystem.`);
        folded.set(key, path);
        blobs.set(path, entry.oid);
      }
    }
    level = next;
  }

  const objects = readObjects(from, format, [...blobs.values()]);
  const files = new Map();
  for (const [path, oid] of blobs) {
    const object = objects.get(oid);
    if (object.type !== 'blob') throw new Refusal(`${path} at ${commit} is a ${object.type}, not a blob`);
    files.set(path, object.bytes);
  }
  if (!files.has('src/index.ts')) {
    throw new Refusal(`${commit} has no src/index.ts; is --from a checkout of ${SOURCE_REPO}?`);
  }
  return new Map([...files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

// ---------------------------------------------------------------------------
// Manifest and package directory
// ---------------------------------------------------------------------------

function manifestBytes(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function buildManifest(ref, source, files) {
  const hashes = {};
  for (const [path, bytes] of files) hashes[path] = sha256(bytes);
  return {
    repo: SOURCE_REPO,
    ref: { kind: ref.kind, name: ref.name },
    commit: source.commit,
    ...(source.tagObject ? { tagObject: source.tagObject } : {}),
    signature: source.signature,
    ...(source.allowedSignersSha256 ? { allowedSignersSha256: source.allowedSignersSha256 } : {}),
    files: hashes,
  };
}

function readManifest(packageDir) {
  const path = join(packageDir, MANIFEST_FILE);
  if (!existsSync(path)) throw new Refusal(`${PACKAGE_DIR}/${MANIFEST_FILE} is missing; vendor first.`);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Refusal(`${PACKAGE_DIR}/${MANIFEST_FILE} is not valid JSON (${error.message}).`);
  }
  const problems = [];
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Refusal(`${PACKAGE_DIR}/${MANIFEST_FILE} is malformed: it is not a JSON object.`);
  }
  for (const key of Object.keys(manifest)) {
    if (!MANIFEST_KEYS.has(key)) problems.push(`unknown key ${JSON.stringify(key)}`);
  }
  if (manifest.repo !== SOURCE_REPO) problems.push(`repo must be ${SOURCE_REPO}`);
  const kind = manifest.ref?.kind;
  if (!['tag', 'commit'].includes(kind) || typeof manifest.ref?.name !== 'string' || Object.keys(manifest.ref).length !== 2) {
    problems.push('ref must be exactly {kind: "tag" | "commit", name}');
  }
  if (!SHA.test(manifest.commit ?? '')) problems.push('commit must be a full sha');
  if (kind === 'commit') {
    if (manifest.ref.name !== manifest.commit) problems.push('a commit ref must name the recorded commit');
    if (manifest.signature !== COMMIT_SIGNATURE) problems.push(`a commit pin must record signature ${JSON.stringify(COMMIT_SIGNATURE)}`);
    if ('tagObject' in manifest || 'allowedSignersSha256' in manifest) {
      problems.push('a commit pin must not carry tagObject or allowedSignersSha256');
    }
  }
  if (kind === 'tag') {
    const name = manifest.ref.name;
    if (typeof name !== 'string' || !TAG_NAME.test(name) || name.includes('..') || name.endsWith('.lock')) {
      problems.push('a tag ref must name a plain tag');
    }
    if (!SHA.test(manifest.tagObject ?? '')) problems.push('a tag pin must record tagObject, the verified tag object id');
    if (!SHA256.test(manifest.allowedSignersSha256 ?? '')) {
      problems.push(`a tag pin must record allowedSignersSha256, the sha256 of the ${ALLOWED_SIGNERS_PATH} it was verified against`);
    }
    if (manifest.signature !== TAG_SIGNATURE) problems.push(`a tag pin must record signature ${JSON.stringify(TAG_SIGNATURE)}`);
  }
  const files = manifest.files;
  if (files === null || typeof files !== 'object' || Array.isArray(files) || !Object.hasOwn(files, 'src/index.ts')) {
    problems.push('files must map vendored paths to sha256 and include src/index.ts');
  } else {
    for (const [path, hash] of Object.entries(files)) {
      if (!isSafeVendoredPath(path)) problems.push(`${path} is not a vendored path`);
      if (!SHA256.test(hash)) problems.push(`${path} has no sha256`);
    }
  }
  if (problems.length > 0) {
    throw new Refusal(`${PACKAGE_DIR}/${MANIFEST_FILE} is malformed: ${problems.join('; ')}.`);
  }
  return manifest;
}

/**
 * Refuses when any existing step from the package down to an owned directory
 * is not a plain directory: a symlinked `test` or `src` would let a write or
 * the wholesale replace reach outside the package, and would let --check read
 * bytes from elsewhere.
 */
function assertOwnedDirsArePlain(packageDir) {
  for (const owned of OWNED_DIRS) {
    let current = packageDir;
    for (const segment of owned.split('/')) {
      current = join(current, segment);
      let stat;
      try {
        stat = lstatSync(current);
      } catch (error) {
        if (error.code === 'ENOENT') break;
        throw error;
      }
      if (!stat.isDirectory()) {
        const kind = stat.isSymbolicLink() ? 'a symlink' : 'not a directory';
        throw new Refusal(`${PACKAGE_DIR}/${relative(packageDir, current).split(sep).join('/')} is ${kind}; refusing to read or write through it.`);
      }
    }
  }
}

/** Every file currently inside the owned directories, as package-relative posix paths. */
function listOwnedFiles(packageDir) {
  const found = [];
  for (const owned of OWNED_DIRS) {
    const dir = join(packageDir, owned);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      found.push(relative(packageDir, join(entry.parentPath, entry.name)).split(sep).join('/'));
    }
  }
  return found.sort();
}

function compareVendored(packageDir, manifest) {
  const problems = [];
  for (const [path, hash] of Object.entries(manifest.files)) {
    const file = join(packageDir, path);
    let stat = null;
    try {
      stat = lstatSync(file);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (stat === null) {
      problems.push(`${path}: listed in ${MANIFEST_FILE} but missing from ${PACKAGE_DIR}`);
    } else if (!stat.isFile()) {
      problems.push(`${path}: not a regular file in ${PACKAGE_DIR} (${stat.isSymbolicLink() ? 'a symlink' : 'not a file'})`);
    } else if (sha256(readFileSync(file)) !== hash) {
      problems.push(`${path}: vendored bytes differ from ${MANIFEST_FILE}`);
    }
  }
  for (const path of listOwnedFiles(packageDir)) {
    if (!Object.hasOwn(manifest.files, path)) {
      problems.push(`${path}: in ${PACKAGE_DIR} but not listed in ${MANIFEST_FILE}`);
    }
  }
  return problems;
}

/** A tag pin is only as good as the trust root it was verified against. */
function compareTrustRoot(root, manifest) {
  let signers;
  try {
    signers = loadAllowedSigners(root);
  } catch (error) {
    if (error instanceof Refusal) return [error.message];
    throw error;
  }
  if (signers.sha256 !== manifest.allowedSignersSha256) {
    return [
      `${ALLOWED_SIGNERS_PATH} hashes to ${signers.sha256}, but ${MANIFEST_FILE} was verified against ` +
        `${manifest.allowedSignersSha256}. A changed trust root must re-verify the tag: re-vendor with --tag.`,
    ];
  }
  return [];
}

function compareSource(packageDir, manifest, ref, source, files) {
  const problems = [];
  if (ref.kind === 'tag' && manifest.tagObject !== source.tagObject) {
    problems.push(`${MANIFEST_FILE} records tag object ${manifest.tagObject}, but tag ${ref.name} is now ${source.tagObject}`);
  }
  if (manifest.ref.kind !== ref.kind || manifest.ref.name !== ref.name) {
    problems.push(
      `${MANIFEST_FILE} records ${manifest.ref.kind} ${manifest.ref.name} (commit ${manifest.commit}), ` +
        `but the check asked for ${ref.kind} ${ref.name} (commit ${source.commit})`,
    );
  }
  if (manifest.commit !== source.commit) {
    problems.push(`${MANIFEST_FILE} records commit ${manifest.commit}, but ${ref.kind} ${ref.name} is commit ${source.commit}`);
  }
  for (const [path, bytes] of files) {
    if (!Object.hasOwn(manifest.files, path)) {
      problems.push(`${path}: in the source at ${source.commit} but not listed in ${MANIFEST_FILE}`);
      continue;
    }
    if (manifest.files[path] !== sha256(bytes)) {
      problems.push(`${path}: ${MANIFEST_FILE} hash differs from the source at ${source.commit}`);
    }
    const file = join(packageDir, path);
    if (existsSync(file) && !readFileSync(file).equals(bytes)) {
      problems.push(`${path}: vendored bytes differ from the source at ${source.commit}`);
    }
  }
  for (const path of Object.keys(manifest.files)) {
    if (!files.has(path)) problems.push(`${path}: listed in ${MANIFEST_FILE} but absent from the source at ${source.commit}`);
  }
  return problems;
}

/** Throws unless `target` stays inside the owned directory its path names. */
function assertContained(packageDir, path, target) {
  const owned = OWNED_DIRS.find((dir) => path.startsWith(`${dir}/`));
  const ownedDir = owned === undefined ? null : resolve(packageDir, owned);
  if (ownedDir === null || !isSafeVendoredPath(path) || !resolve(target).startsWith(`${ownedDir}${sep}`)) {
    throw new Refusal(`${path} would be written outside ${PACKAGE_DIR}; refusing.`);
  }
  // The same test on real paths, so no symlink on the way can redirect it.
  const realOwned = realpathSync(ownedDir);
  const realParent = realpathSync(dirname(target));
  const inside = realParent === realOwned || realParent.startsWith(`${realOwned}${sep}`);
  if (!inside || !realOwned.startsWith(`${realpathSync(packageDir)}${sep}`)) {
    throw new Refusal(`${path} resolves outside ${PACKAGE_DIR} (${realParent}); refusing.`);
  }
}

function writeVendored(packageDir, manifest, files) {
  for (const path of files.keys()) {
    if (!isSafeVendoredPath(path)) throw new Refusal(`${path} is not a vendored path; refusing to write anything.`);
  }
  assertOwnedDirsArePlain(packageDir);
  for (const owned of OWNED_DIRS) rmSync(join(packageDir, owned), { recursive: true, force: true });
  const testDir = join(packageDir, 'test');
  if (existsSync(testDir) && readdirSync(testDir).length === 0) rmSync(testDir, { recursive: true });
  for (const [path, bytes] of files) {
    const target = join(packageDir, path);
    mkdirSync(dirname(target), { recursive: true });
    assertContained(packageDir, path, target);
    writeFileSync(target, bytes, { mode: 0o644, flag: 'wx' });
  }
  writeFileSync(join(packageDir, MANIFEST_FILE), manifestBytes(manifest));
}

// ---------------------------------------------------------------------------

function main(argv) {
  const options = parseArgs(argv);
  const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  const root = resolve(options.root ?? scriptRoot);
  const packageDir = join(root, PACKAGE_DIR);
  if (!existsSync(join(packageDir, 'package.json'))) {
    throw new Refusal(`${packageDir} has no package.json; is --root the monorepo root?`);
  }
  const from = options.from === null ? null : resolve(options.from);
  const requested =
    options.tag !== null
      ? { kind: 'tag', name: options.tag }
      : options.commit !== null
        ? { kind: 'commit', name: options.commit }
        : null;

  if (options.check) {
    const manifest = readManifest(packageDir);
    assertOwnedDirsArePlain(packageDir);
    const problems = compareVendored(packageDir, manifest);
    if (manifest.ref.kind === 'tag') {
      problems.push(...compareTrustRoot(root, manifest));
    } else if (!options.allowCommitPin) {
      problems.push(
        `${MANIFEST_FILE} is a pre-G0a commit pin (commit ${manifest.commit}, no signature verified). ` +
          'Contract v0 section 1 admits a version only through git verify-tag, so the plain --check refuses it: ' +
          're-vendor with --tag once the signed tag and allowed_signers exist. ' +
          'For local pre-G0a work only, pass --allow-commit-pin.',
      );
    }
    if (from !== null) {
      const ref = requested ?? { kind: manifest.ref.kind, name: manifest.ref.name };
      const source = resolveSource(from, ref, root);
      problems.push(
        ...compareSource(packageDir, manifest, ref, source, collectSourceFiles(from, source.format, source.commit)),
      );
    }
    if (problems.length > 0) {
      throw new Refusal(`check failed for ${PACKAGE_DIR}:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    }
    const against = from === null ? MANIFEST_FILE : `${MANIFEST_FILE} and ${from}`;
    process.stdout.write(
      `${PREFIX} OK: ${Object.keys(manifest.files).length} files match ${against} ` +
        `(${describeRef(manifest.ref, manifest.commit)}).\n`,
    );
    if (manifest.ref.kind === 'commit') {
      process.stdout.write(
        `${PREFIX} note: pre-G0a commit pin accepted by --allow-commit-pin; no signed tag has been verified, ` +
          'and the plain --check in CI refuses it.\n',
      );
    }
    return;
  }

  // Everything that can refuse runs before the first write.
  const source = resolveSource(from, requested, root);
  const files = collectSourceFiles(from, source.format, source.commit);
  const manifest = buildManifest(requested, source, files);
  writeVendored(packageDir, manifest, files);
  const problems = compareVendored(packageDir, manifest);
  if (problems.length > 0) throw new Refusal(`wrote ${PACKAGE_DIR} but it does not match:\n  - ${problems.join('\n  - ')}`);

  process.stdout.write(
    `${PREFIX} vendored ${files.size} file${files.size === 1 ? '' : 's'} from ${SOURCE_REPO} ${describeRef(requested, source.commit)} ` +
      `into ${PACKAGE_DIR}.\n`,
  );
  if (requested.kind === 'commit') {
    process.stdout.write(
      `${PREFIX} PRE-G0a commit pin: no signature was verified. Re-vendor with --tag once ${ALLOWED_SIGNERS_PATH} ` +
        'and the signed tag exist.\n',
    );
  } else {
    process.stdout.write(`${PREFIX} tag signature verified against ${ALLOWED_SIGNERS_PATH}.\n`);
  }
  process.stdout.write(`${PREFIX} review the vendored diff before committing.\n`);
}

/** Real paths on both sides: a symlinked path (macOS /tmp, a linked checkout) must still run main, never exit 0 silently. */
function isInvokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

const invokedDirectly = isInvokedDirectly();
if (invokedDirectly) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${PREFIX} ${error.message}\n${USAGE}\n`);
      process.exit(2);
    }
    if (error instanceof Refusal) {
      process.stderr.write(`${PREFIX} ${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}
