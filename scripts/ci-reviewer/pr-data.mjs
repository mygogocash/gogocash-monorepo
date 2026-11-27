/**
 * The pull request as data. Nothing here reads a checkout. The file list, the
 * trees and the blobs come from the GitHub API, by SHA. The diff text the
 * model is handed is the API's own patch, or a diff rebuilt from two blobs in
 * a folder that holds nothing from the pull request but those two contents.
 * Every failure, limit and mismatch ends in one NO VERDICT line, before any
 * spend.
 *
 * Only two things are asked by pull request number: the head, which must be
 * the dispatch input, and the numbers of the pull request, which the list
 * must add up to. Everything that reaches the model is asked by commit SHA.
 */

import { isUtf8 } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** At most this many changed files. */
const FILE_CAP = 100;
/** At most this many bytes in one fetched blob: 5 MB. */
const BLOB_CAP = 5 * 1024 * 1024;
/**
 * At most this many bytes of diff text for one file, as handed to the model:
 * 200 KB. The diff text is the hunks, from the API's patch or rebuilt from the
 * blobs. The header lines this file writes above them are not counted.
 */
const FILE_DIFF_CAP = 200 * 1024;
/** At most this many bytes of diff text in all: 400 KB. */
const TOTAL_DIFF_CAP = 400 * 1024;
/**
 * At most this many tree reads for one pull request. A pull request under the
 * file cap needs a few dozen. A path a thousand folders deep must not spend
 * the token's hourly request limit.
 */
const TREE_READ_CAP = 400;

const API = 'https://api.github.com';
const REQUEST_TIMEOUT_MS = 30000;
const RESPONSE_CAP = 32 * 1024 * 1024;
const DIFF_TIMEOUT_MS = 60000;
const DIFF_OUTPUT_CAP = 32 * 1024 * 1024;

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const PULL = /^[1-9][0-9]{0,9}$/;
const SHA = /^[0-9a-f]{40}$/;
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
/** The blob with no bytes. The side of a diff that has no file is written under this name. */
const EMPTY_BLOB = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391';

const NUL = String.fromCharCode(0);
/** What a decoder writes in place of bytes it could not read. */
const REPLACEMENT = String.fromCodePoint(0xfffd);

/** Tree entry modes, as the API writes them. Any other mode is not reviewed. */
const FILE_MODES = new Set(['100644', '100755']);
const LINK_MODES = new Set(['120000', '160000']);
const TREE_MODE = '040000';

/**
 * The arguments of the one git command this module runs. `--no-index` reads
 * two files and no repository. `--text` gives a text diff whatever an
 * attributes file says. The others stop an external diff program, a text
 * conversion filter and colour codes, and pin three lines of context.
 */
const DIFF_ARGS = [
  '--no-pager',
  'diff',
  '--no-index',
  '--text',
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--unified=3',
  '--',
];

class Decline extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

/** Every reason is a fixed word of this file. No text from a pull request is ever in one. */
function decline(reason) {
  throw new Decline(reason);
}

function refusal(reason) {
  return { ok: false, reason, line: `NO VERDICT (${reason})` };
}

function own(object, name) {
  if (!object || typeof object !== 'object') return undefined;
  const desc = Object.getOwnPropertyDescriptor(object, name);
  if (!desc || !Object.prototype.hasOwnProperty.call(desc, 'value')) return undefined;
  return desc.value;
}

function isCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

/** One path segment: no slash, no backslash, no control character, not "." or "..". */
function validName(name) {
  if (typeof name !== 'string' || name.length === 0 || name === '.' || name === '..') return false;
  for (let index = 0; index < name.length; index += 1) {
    const code = name.charCodeAt(index);
    if (code < 0x20 || code === 0x7f || code === 0x2f || code === 0x5c) return false;
  }
  return name.isWellFormed();
}

function validPath(value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  return value.split('/').every((segment) => validName(segment));
}

/** A path for a header line. Printable ASCII is written as it is; anything else is quoted and escaped. */
function shown(value) {
  let plain = true;
  let out = '';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0x22 || code === 0x5c) {
      plain = false;
      out += `${String.fromCharCode(0x5c)}${value[index]}`;
    } else if (code < 0x20 || code > 0x7e) {
      plain = false;
      out += `${String.fromCharCode(0x5c)}u${code.toString(16).padStart(4, '0')}`;
    } else {
      out += value[index];
    }
  }
  return plain ? value : `"${out}"`;
}

/**
 * The added and removed lines of a patch, or null when the patch is not whole.
 * Each hunk must hold exactly the lines its header counts: a patch cut short,
 * or one with a line that is not part of a hunk, is not whole.
 */
function countPatch(text) {
  let additions = 0;
  let deletions = 0;
  if (text === '') return { additions, deletions };
  const lines = text.split('\n');
  let index = 0;
  while (index < lines.length) {
    const head = HUNK.exec(lines[index]);
    if (!head) return null;
    let oldLeft = head[2] === undefined ? 1 : Number(head[2]);
    let newLeft = head[4] === undefined ? 1 : Number(head[4]);
    index += 1;
    while (oldLeft > 0 || newLeft > 0) {
      const line = lines[index];
      if (line === undefined) return null;
      const mark = line[0];
      if (mark === ' ') {
        oldLeft -= 1;
        newLeft -= 1;
      } else if (mark === '-') {
        oldLeft -= 1;
        deletions += 1;
      } else if (mark === '+') {
        newLeft -= 1;
        additions += 1;
      } else if (mark !== '\\') {
        return null;
      }
      if (oldLeft < 0 || newLeft < 0) return null;
      index += 1;
    }
    // "\ No newline at end of file" may follow the last line of a hunk.
    while (index < lines.length && lines[index].startsWith('\\')) index += 1;
  }
  return { additions, deletions };
}

/** True when text may be a lossy copy of bytes: a NUL, a replacement character or half a surrogate pair. */
function lossy(text) {
  return !text.isWellFormed() || text.includes(REPLACEMENT) || text.includes(NUL);
}

/**
 * An API patch is used only when it is present and consistent: whole hunks,
 * the line counts the API gives for the file, and no sign of bytes that were
 * not text. Anything else is rebuilt from the two blobs.
 */
function usablePatch(file) {
  if (typeof file.patch !== 'string' || file.patch.length === 0 || lossy(file.patch)) return false;
  const counted = countPatch(file.patch);
  return counted !== null && counted.additions === file.additions && counted.deletions === file.deletions;
}

function gitBlobSha(bytes) {
  return crypto
    .createHash('sha1')
    .update(`blob ${bytes.length}`)
    .update(Buffer.from([0]))
    .update(bytes)
    .digest('hex');
}

async function readJson(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > RESPONSE_CAP) decline('error: github');
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
}

function rateLimited(response) {
  if (response.status === 429) return true;
  if (response.status !== 403) return false;
  const headers = response.headers;
  if (!headers || typeof headers.get !== 'function') return false;
  return headers.get('x-ratelimit-remaining') === '0' || headers.get('retry-after') !== null;
}

/**
 * The API reader. It makes GET requests only, with a read-only token, and
 * returns checked values. Anything it cannot check ends the read.
 */
export function createReader({ repo, token, fetch: fetchImpl = globalThis.fetch, api = API }) {
  // A dot segment would be folded away in the address and name another route.
  if (typeof repo !== 'string' || !REPO.test(repo) || !validPath(repo)) decline('bad input');
  if (typeof token !== 'string' || token.length === 0) decline('bad input');

  async function get(route) {
    let response;
    try {
      response = await fetchImpl(`${api}/repos/${repo}/${route}`, {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'User-Agent': 'ci-reviewer',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        // A redirect could carry the token to another address.
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      decline('error: github');
    }
    if (!response || response.status !== 200) {
      const limited = Boolean(response) && rateLimited(response);
      try {
        await response?.body?.cancel?.();
      } catch {
        /* discard */
      }
      decline(limited ? 'error: github rate limit' : 'error: github');
    }
    try {
      return await readJson(response);
    } catch (error) {
      if (error instanceof Decline) throw error;
      return decline('error: github');
    }
  }

  async function pull(number) {
    const body = await get(`pulls/${number}`);
    const head = own(own(body, 'head'), 'sha');
    const base = own(own(body, 'base'), 'sha');
    const baseRef = own(own(body, 'base'), 'ref');
    const state = own(body, 'state');
    const title = own(body, 'title');
    const text = own(body, 'body');
    const additions = own(body, 'additions');
    const deletions = own(body, 'deletions');
    const changedFiles = own(body, 'changed_files');
    if (
      typeof head !== 'string' || !SHA.test(head) ||
      typeof base !== 'string' || !SHA.test(base) ||
      typeof baseRef !== 'string' || typeof state !== 'string' ||
      !isCount(additions) || !isCount(deletions) || !isCount(changedFiles)
    ) {
      decline('error: github');
    }
    return {
      head,
      base,
      baseRef,
      state,
      title: typeof title === 'string' ? title : '',
      body: typeof text === 'string' ? text : '',
      additions,
      deletions,
      changedFiles,
    };
  }

  /**
   * The comparison of two commits, both named by SHA: the commit the diff
   * starts from, and the file list of that diff with its patches.
   *
   * - Nothing in this answer follows a setting of the pull request. A file
   *   list asked by pull request number does: it is the diff against
   *   whatever base branch the pull request has at that moment, so a base
   *   that is switched while the list is read gives another diff.
   * - The `base.sha` of a pull request is not the commit the diff starts
   *   from once the base branch has moved. That commit is in this answer, and
   *   the trees are walked from it: the list and the trees share one base.
   * - The file list is on the first page of a comparison only. It holds up
   *   to 300 files, three times the file cap.
   */
  async function comparison(base, head) {
    const body = await get(`compare/${base}...${head}?per_page=1&page=1`);
    const mergeBase = own(own(body, 'merge_base_commit'), 'sha');
    const listed = own(body, 'files');
    if (typeof mergeBase !== 'string' || !SHA.test(mergeBase) || !Array.isArray(listed)) decline('error: github');
    const files = [];
    for (const item of listed) {
      const filename = own(item, 'filename');
      const previous = own(item, 'previous_filename');
      const status = own(item, 'status');
      const sha = own(item, 'sha');
      const patch = own(item, 'patch');
      const additions = own(item, 'additions');
      const deletions = own(item, 'deletions');
      const changes = own(item, 'changes');
      if (
        typeof filename !== 'string' || typeof status !== 'string' ||
        typeof sha !== 'string' || !SHA.test(sha) ||
        !isCount(additions) || !isCount(deletions) || !isCount(changes) ||
        (patch !== undefined && typeof patch !== 'string') ||
        (previous !== undefined && typeof previous !== 'string')
      ) {
        decline('error: github');
      }
      files.push({ filename, previous, status, sha, patch, additions, deletions, changes });
    }
    return { mergeBase, files };
  }

  /** One tree, not recursive, by the SHA of a tree or of a commit. Name to entry. */
  async function tree(sha) {
    const body = await get(`git/trees/${sha}`);
    const entries = own(body, 'tree');
    if (own(body, 'sha') !== sha || own(body, 'truncated') !== false || !Array.isArray(entries)) {
      decline('error: github');
    }
    const byName = new Map();
    for (const item of entries) {
      const name = own(item, 'path');
      const mode = own(item, 'mode');
      const type = own(item, 'type');
      const entrySha = own(item, 'sha');
      const size = own(item, 'size');
      if (
        typeof name !== 'string' || byName.has(name) ||
        typeof mode !== 'string' || typeof type !== 'string' ||
        typeof entrySha !== 'string' || !SHA.test(entrySha) ||
        (type === 'tree') !== (mode === TREE_MODE) ||
        (size !== undefined && !isCount(size))
      ) {
        decline('error: github');
      }
      byName.set(name, { mode, type, sha: entrySha, size });
    }
    return byName;
  }

  /** The bytes of one blob. They are checked against the blob's own SHA, so they are the bytes asked for. */
  async function blob(sha) {
    if (typeof sha !== 'string' || !SHA.test(sha)) decline('error: github');
    const body = await get(`git/blobs/${sha}`);
    const size = own(body, 'size');
    const content = own(body, 'content');
    if (own(body, 'sha') !== sha || own(body, 'encoding') !== 'base64' || !isCount(size) || typeof content !== 'string') {
      decline('error: github');
    }
    if (size > BLOB_CAP) decline('incomplete: blob size');
    const bytes = Buffer.from(content, 'base64');
    if (bytes.length !== size || gitBlobSha(bytes) !== sha) decline('inconsistent: blob');
    return bytes;
  }

  return { pull, comparison, tree, blob };
}

/**
 * Every path that differs between two commits, with its entry on each side.
 * The two trees are walked together, and a folder is read only when its SHA
 * differs. The result does not depend on the file list: a path the list
 * leaves out is found here.
 */
async function changedEntries(reader, baseCommit, headCommit) {
  const changed = new Map();
  let reads = 0;
  const read = async (sha) => {
    if (sha === null) return new Map();
    reads += 1;
    if (reads > TREE_READ_CAP) decline('incomplete: tree reads');
    return reader.tree(sha);
  };
  const stack = [{ prefix: '', base: baseCommit, head: headCommit }];
  while (stack.length > 0) {
    const { prefix, base, head } = stack.pop();
    const left = await read(base);
    const right = await read(head);
    for (const name of new Set([...left.keys(), ...right.keys()])) {
      const before = left.get(name);
      const after = right.get(name);
      const beforeTree = before?.type === 'tree';
      const afterTree = after?.type === 'tree';
      if (beforeTree && afterTree && before.sha === after.sha) continue;
      const baseLeaf = before && !beforeTree ? before : null;
      const headLeaf = after && !afterTree ? after : null;
      if (baseLeaf && headLeaf && baseLeaf.sha === headLeaf.sha && baseLeaf.mode === headLeaf.mode) continue;
      // Only a name on the way to a difference is judged: a sibling the pull request left alone is not.
      if (!validName(name)) decline('incomplete: path');
      const full = `${prefix}${name}`;
      if (beforeTree || afterTree) {
        stack.push({
          prefix: `${full}/`,
          base: beforeTree ? before.sha : null,
          head: afterTree ? after.sha : null,
        });
      }
      if (!baseLeaf && !headLeaf) continue;
      changed.set(full, { base: baseLeaf, head: headLeaf });
    }
  }
  return changed;
}

/** Symlinks and submodules are not reviewed: a link target shown as text is a path the model cannot check. */
function refuseLinks(changed) {
  for (const { base, head } of changed.values()) {
    for (const leaf of [base, head]) {
      if (leaf === null) continue;
      if (LINK_MODES.has(leaf.mode)) decline('incomplete: link or submodule');
      if (!FILE_MODES.has(leaf.mode) || leaf.type !== 'blob') decline('incomplete: file mode');
    }
  }
}

/**
 * The file list, checked against the trees. Every listed file must be a path
 * that differs, with the blob the list names, and every path that differs
 * must be listed. A renamed file is two paths: where it was and where it is.
 */
function reconcile(listed, changed) {
  const claimed = new Set();
  const claim = (name) => {
    if (!validPath(name)) decline('incomplete: path');
    const entry = changed.get(name);
    if (!entry || claimed.has(name)) decline('inconsistent: file list');
    claimed.add(name);
    return entry;
  };
  const files = [];
  for (const item of listed) {
    const entry = claim(item.filename);
    const file = {
      path: item.filename,
      previousPath: null,
      status: item.status,
      additions: item.additions,
      deletions: item.deletions,
      base: entry.base,
      head: entry.head,
      patch: item.patch,
    };
    let consistent;
    if (item.status === 'added') {
      consistent = !entry.base && entry.head?.sha === item.sha;
    } else if (item.status === 'removed') {
      consistent = !entry.head && entry.base?.sha === item.sha;
    } else if (item.status === 'modified') {
      consistent = Boolean(entry.base) && entry.head?.sha === item.sha;
    } else if (item.status === 'renamed') {
      if (item.previous === undefined || item.previous === item.filename) decline('inconsistent: file list');
      // The old content is where the file was, and it is no longer there. The
      // new path has no base of its own. An old path that is gone from the
      // head was at the base: every changed path is on one side at least.
      const old = claim(item.previous);
      consistent = !entry.base && entry.head?.sha === item.sha && !old.head;
      file.previousPath = item.previous;
      file.base = old.base;
    } else {
      decline('incomplete: file status');
    }
    if (!consistent || item.changes !== item.additions + item.deletions) decline('inconsistent: file list');
    files.push(file);
  }
  if (claimed.size !== changed.size) decline('inconsistent: file list');
  return files;
}

/** True when a folder, or any folder above it, holds a `.git` entry. */
export function isInsideRepository(dir) {
  for (let at = dir; ; at = path.dirname(at)) {
    try {
      fs.lstatSync(path.join(at, '.git'));
      return true;
    } catch {
      /* no repository starts here */
    }
    if (path.dirname(at) === at) return false;
  }
}

function removeQuiet(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* the read still ends in its own line */
  }
}

/** A new empty folder, outside any repository. The two contents of one diff are its only files. */
function makeSandbox(base) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(base, 'ci-reviewer-diff-')));
  if (isInsideRepository(dir)) {
    removeQuiet(dir);
    decline('error: sandbox');
  }
  return dir;
}

/**
 * The environment of the git command, built from nothing. No variable of the
 * job reaches it but PATH: no GIT_* setting, no token, no XDG folder. HOME is
 * the sandbox, so no attributes or config file of a user exists, and the
 * system and global files are switched off by name.
 */
function sandboxEnv(dir, parent) {
  const pathValue = own(parent, 'PATH');
  return {
    PATH: typeof pathValue === 'string' && pathValue.length > 0 ? pathValue : '/usr/bin:/bin',
    HOME: dir,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ATTR_NOSYSTEM: '1',
    LC_ALL: 'C',
  };
}

function defaultSpawn(spec) {
  const run = spawnSync(spec.command, spec.args, {
    cwd: spec.cwd,
    env: spec.env,
    timeout: spec.timeout,
    maxBuffer: spec.maxBuffer,
    shell: false,
  });
  return { status: run.status, signal: run.signal, error: run.error, stdout: run.stdout, stderr: run.stderr };
}

function asBytes(value) {
  if (Buffer.isBuffer(value)) return value;
  return Buffer.from(typeof value === 'string' ? value : '', 'utf8');
}

/** The hunks of a diff between two files of the sandbox. Exit 1 means "they differ"; it also means a file is missing. */
function diffInSandbox(sandbox, baseName, headName) {
  const run = sandbox.spawn({
    command: 'git',
    args: [...DIFF_ARGS, baseName, headName],
    cwd: sandbox.dir,
    env: sandbox.env,
    timeout: DIFF_TIMEOUT_MS,
    maxBuffer: DIFF_OUTPUT_CAP,
  });
  const stdout = asBytes(run?.stdout);
  if (!run || run.error || run.signal || asBytes(run.stderr).length > 0) decline('error: diff');
  if (run.status === 0 && stdout.length === 0) return '';
  if (run.status !== 1 || !isUtf8(stdout)) decline('error: diff');
  const text = stdout.toString('utf8');
  const start = text.indexOf('\n@@ ');
  if (!text.startsWith('diff --git ') || start === -1) decline('error: diff');
  return text.slice(start + 1).replace(/\n$/, '');
}

/**
 * The diff of one file, rebuilt from its two blobs. Each content is written
 * under its blob SHA, a name this file chooses: no path of the pull request
 * reaches the disk. A blob over the size cap, or one that is not text, ends
 * the read.
 */
async function rebuild(file, reader, sandbox) {
  // The size in the tree is enough to refuse: neither blob is fetched when one is over the cap.
  for (const leaf of [file.base, file.head]) {
    if (leaf !== null && leaf.size !== undefined && leaf.size > BLOB_CAP) decline('incomplete: blob size');
  }
  const sides = [];
  for (const leaf of [file.base, file.head]) {
    if (leaf === null) {
      sides.push({ name: EMPTY_BLOB, bytes: Buffer.alloc(0) });
      continue;
    }
    const bytes = await reader.blob(leaf.sha);
    if (leaf.size !== undefined && bytes.length !== leaf.size) decline('inconsistent: blob');
    if (bytes.includes(0) || !isUtf8(bytes)) decline('incomplete: binary');
    sides.push({ name: leaf.sha, bytes });
  }
  for (const side of sides) fs.writeFileSync(path.join(sandbox.dir, side.name), side.bytes, { mode: 0o600 });
  try {
    return diffInSandbox(sandbox, sides[0].name, sides[1].name);
  } finally {
    for (const side of sides) fs.rmSync(path.join(sandbox.dir, side.name), { force: true });
  }
}

/** The header lines this file writes for one file. The hunks follow them. */
function header(file, hasHunks) {
  const from = file.previousPath ?? file.path;
  const lines = [`diff --git ${shown(`a/${from}`)} ${shown(`b/${file.path}`)}`];
  if (!file.base) lines.push(`new file mode ${file.head.mode}`);
  else if (!file.head) lines.push(`deleted file mode ${file.base.mode}`);
  else if (file.base.mode !== file.head.mode) lines.push(`old mode ${file.base.mode}`, `new mode ${file.head.mode}`);
  if (file.previousPath) lines.push(`rename from ${shown(from)}`, `rename to ${shown(file.path)}`);
  if (hasHunks) {
    lines.push(`--- ${file.base ? shown(`a/${from}`) : '/dev/null'}`);
    lines.push(`+++ ${file.head ? shown(`b/${file.path}`) : '/dev/null'}`);
  }
  return lines;
}

/** The sections of a diff text, one per file. A section starts at a "diff --git " line. */
function sectionsOf(text) {
  if (text === '') return [];
  if (!text.startsWith('diff --git ') || !text.endsWith('\n')) return null;
  const sections = [];
  for (const line of text.slice(0, -1).split('\n')) {
    if (line.startsWith('diff --git ')) sections.push([]);
    sections[sections.length - 1].push(line);
  }
  return sections;
}

/**
 * The count check. The added and removed lines of the text handed to the
 * model must equal the API's numbers for each file and for the pull request.
 * It reads the text itself, so it is run on the text as handed over: before
 * the model call, and again before a verdict is accepted. The lines above the
 * hunks of each file must be the header this file writes, so a text that was
 * cut, or that holds a line of no file, fails here too.
 */
export function checkCounts(data, text = data?.diffText) {
  const failed = refusal('incomplete: counts');
  try {
    if (!data || !Array.isArray(data.files) || typeof text !== 'string') return failed;
    const sections = sectionsOf(text);
    if (sections === null || sections.length !== data.files.length) return failed;
    if (data.changedFiles !== data.files.length) return failed;
    let additions = 0;
    let deletions = 0;
    for (const [index, lines] of sections.entries()) {
      const file = data.files[index];
      const first = lines.findIndex((line) => line.startsWith('@@ '));
      const start = first === -1 ? lines.length : first;
      const counted = countPatch(lines.slice(start).join('\n'));
      if (counted === null || counted.additions !== file.additions || counted.deletions !== file.deletions) {
        return failed;
      }
      if (lines.slice(0, start).join('\n') !== header(file, first !== -1).join('\n')) return failed;
      additions += counted.additions;
      deletions += counted.deletions;
    }
    if (additions !== data.additions || deletions !== data.deletions) return failed;
    return { ok: true };
  } catch {
    return failed;
  }
}

/**
 * Read one pull request at one head. On success: the checked file list, every
 * path a classifier must see, and the diff text for the model. On anything
 * else: one NO VERDICT line.
 */
export async function readPullRequest(input, deps = {}) {
  let sandbox = null;
  try {
    const number = String(own(input, 'pr') ?? '');
    const head = own(input, 'head');
    if (!PULL.test(number) || typeof head !== 'string' || !SHA.test(head)) decline('bad input');
    const reader = createReader({ repo: own(input, 'repo'), token: own(input, 'token'), fetch: deps.fetch });

    const pull = await reader.pull(number);
    if (pull.head !== head) decline('head mismatch');
    if (pull.state !== 'open') decline('pull request not open');
    if (pull.changedFiles > FILE_CAP) decline('incomplete: file cap');

    // The file list and its patches: the comparison of the two commits, by
    // SHA. A list asked by the number of the pull request is never read.
    const compared = await reader.comparison(pull.base, head);
    const listed = compared.files;
    // More changed files than the API lists, or fewer: either way the list is not the pull request.
    if (listed.length !== pull.changedFiles) decline('incomplete: file list');
    let additions = 0;
    let deletions = 0;
    for (const item of listed) {
      additions += item.additions;
      deletions += item.deletions;
    }
    if (additions !== pull.additions || deletions !== pull.deletions) decline('inconsistent: totals');

    // The numbers above are the pull request's own, asked by its number. It is
    // read again: a pull request whose head, base or numbers moved while it
    // was read is not the one whose list was checked against them.
    const after = await reader.pull(number);
    if (after.head !== head) decline('head mismatch');
    if (after.state !== 'open') decline('pull request not open');
    if (
      after.base !== pull.base || after.baseRef !== pull.baseRef ||
      after.changedFiles !== pull.changedFiles ||
      after.additions !== pull.additions || after.deletions !== pull.deletions
    ) {
      decline('inconsistent: totals');
    }

    // The trees are walked from the commit the list itself starts from.
    const base = compared.mergeBase;
    const changed = await changedEntries(reader, base, head);
    refuseLinks(changed);
    const files = reconcile(listed, changed);

    let total = 0;
    for (const file of files) {
      let hunks;
      if (file.base && file.head && file.base.sha === file.head.sha) {
        // The same blob on both sides: a rename or a mode change with no line changed.
        hunks = '';
        file.source = 'none';
      } else if (usablePatch(file)) {
        hunks = file.patch;
        file.source = 'api';
      } else {
        sandbox ??= {
          dir: makeSandbox(deps.tmpdir ?? os.tmpdir()),
          spawn: deps.spawn ?? defaultSpawn,
        };
        sandbox.env ??= sandboxEnv(sandbox.dir, deps.env ?? process.env);
        hunks = await rebuild(file, reader, sandbox);
        if (countPatch(hunks) === null) decline('error: diff');
        file.source = 'blobs';
      }
      const lines = header(file, hunks !== '');
      if (hunks !== '') lines.push(hunks);
      file.text = `${lines.join('\n')}\n`;
      delete file.patch;
      const size = Buffer.byteLength(hunks, 'utf8');
      if (size > FILE_DIFF_CAP) decline('incomplete: file diff size');
      total += size;
      if (total > TOTAL_DIFF_CAP) decline('incomplete: diff size');
    }

    // Both names of a renamed file: a rename out of a locked path touches that path.
    const paths = [];
    for (const file of files) {
      paths.push(file.path);
      if (file.previousPath !== null) paths.push(file.previousPath);
    }
    const data = {
      pr: Number(number),
      head,
      base,
      baseRef: pull.baseRef,
      title: pull.title,
      body: pull.body,
      additions: pull.additions,
      deletions: pull.deletions,
      changedFiles: pull.changedFiles,
      files,
      paths,
      diffText: files.map((file) => file.text).join(''),
    };
    const counts = checkCounts(data);
    if (!counts.ok) return counts;
    return { ok: true, data };
  } catch (error) {
    return refusal(error instanceof Decline ? error.reason : 'error: pr data');
  } finally {
    if (sandbox?.dir) removeQuiet(sandbox.dir);
  }
}
