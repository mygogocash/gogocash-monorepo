import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { classifyPaths, evaluateFounderLock, loadConfig } from '../risk-tier.mjs';
import { checkCounts, createReader, readPullRequest } from './pr-data.mjs';

// The fixtures below are a small GitHub: two snapshots of a repository, the
// trees and blobs they make, and the file list the API would give. The shapes
// were read from the real API on 24 Nov 2026: a removed file's `sha` is the
// blob that was removed, a binary change and a rename with no line changed
// both come with no patch and zero counts, an omitted patch keeps its counts,
// a patch starts at its first hunk and has no final newline, and `base.sha`
// of a pull request is not the merge base once the base branch has moved.

const REPO = 'o/r';
const PR = 7;
const TOKEN = 'read-only-token-for-tests';
const MB = 1024 * 1024;
const KB = 1024;

const sha1 = (text) => crypto.createHash('sha1').update(text).digest('hex');
const blobSha = (bytes) =>
  crypto.createHash('sha1').update(`blob ${bytes.length}`).update(Buffer.from([0])).update(bytes).digest('hex');
const text = (...lines) => lines.join('\n');

function entry(value) {
  if (typeof value === 'string') return { mode: '100644', type: 'blob', bytes: Buffer.from(value, 'utf8') };
  if (Buffer.isBuffer(value)) return { mode: '100644', type: 'blob', bytes: value };
  if (value.link !== undefined) return { mode: '120000', type: 'blob', bytes: Buffer.from(value.link, 'utf8') };
  if (value.submodule !== undefined) return { mode: '160000', type: 'commit', sha: value.submodule };
  const bytes = Buffer.isBuffer(value.bytes) ? value.bytes : Buffer.from(value.text ?? '', 'utf8');
  return { mode: value.mode ?? '100644', type: value.type ?? 'blob', bytes };
}

function buildTree(store, files) {
  const folders = new Map();
  const entries = [];
  for (const [name, item] of files) {
    const slash = name.indexOf('/');
    if (slash !== -1) {
      const folder = name.slice(0, slash);
      if (!folders.has(folder)) folders.set(folder, new Map());
      folders.get(folder).set(name.slice(slash + 1), item);
    } else if (item.type === 'commit') {
      entries.push({ path: name, mode: item.mode, type: item.type, sha: item.sha });
    } else {
      const sha = blobSha(item.bytes);
      store.blobs.set(sha, item.bytes);
      entries.push({ path: name, mode: item.mode, type: item.type, sha, size: item.bytes.length });
    }
  }
  for (const [name, inner] of folders) {
    entries.push({ path: name, mode: '040000', type: 'tree', sha: buildTree(store, inner) });
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : 1));
  const sha = sha1(`tree:${JSON.stringify(entries)}`);
  store.trees.set(sha, entries);
  return sha;
}

function json(body, status = 200, headers = {}) {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(payload, { status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers } });
}

/** Base64 the way the API writes it: lines of 60 characters. */
function wrapped(bytes) {
  const flat = bytes.toString('base64');
  const parts = [];
  for (let at = 0; at < flat.length; at += 60) parts.push(flat.slice(at, at + 60));
  return `${parts.join('\n')}\n`;
}

function fixture(spec) {
  const store = { trees: new Map(), blobs: new Map() };
  const snapshot = (files) => new Map(Object.entries(files ?? {}).map(([name, value]) => [name, entry(value)]));
  const baseFiles = snapshot(spec.base);
  const headFiles = snapshot(spec.head);
  const mergeBase = sha1(`commit:base:${buildTree(store, baseFiles)}`);
  const head = sha1(`commit:head:${buildTree(store, headFiles)}`);
  // What `base.sha` says: an older commit of the base branch, with its own tree.
  const staleBase = sha1('commit:stale');
  store.trees.set(mergeBase, store.trees.get(buildTree(store, baseFiles)));
  store.trees.set(head, store.trees.get(buildTree(store, headFiles)));
  store.trees.set(staleBase, store.trees.get(buildTree(store, snapshot(spec.stale ?? { 'old.txt': 'old\n' }))));
  const shaAt = (files, name) => {
    const item = files.get(name);
    if (!item) return sha1(`missing:${name}`);
    return item.sha ?? blobSha(item.bytes);
  };
  const listing = (spec.files ?? []).map((file) => {
    const additions = file.additions ?? 0;
    const deletions = file.deletions ?? 0;
    return {
      sha: file.sha ?? shaAt(file.status === 'removed' ? baseFiles : headFiles, file.filename),
      filename: file.filename,
      status: file.status,
      additions,
      deletions,
      changes: file.changes ?? additions + deletions,
      blob_url: `https://github.com/${REPO}/blob/${head}/x`,
      raw_url: `https://github.com/${REPO}/raw/${head}/x`,
      contents_url: `https://api.github.com/repos/${REPO}/contents/x?ref=${head}`,
      ...(typeof file.patch === 'string' ? { patch: file.patch } : {}),
      ...(file.previous_filename !== undefined ? { previous_filename: file.previous_filename } : {}),
    };
  });
  const sum = (key) => listing.reduce((total, file) => total + file[key], 0);
  const pull = {
    number: PR,
    state: 'open',
    title: 'A title',
    body: 'A body',
    head: { sha: head, ref: 'feature' },
    base: { sha: staleBase, ref: 'main' },
    additions: sum('additions'),
    deletions: sum('deletions'),
    changed_files: listing.length,
    ...spec.pull,
  };
  const calls = [];
  const fetch = async (url, options) => {
    const address = new URL(url);
    const prefix = `/repos/${REPO}/`;
    assert.equal(address.origin, 'https://api.github.com');
    assert.equal(address.pathname.startsWith(prefix), true);
    const route = address.pathname.slice(prefix.length);
    calls.push({ url: String(url), route, query: address.search, options });
    const forced = await spec.intercept?.(route, address);
    if (forced) return forced;
    if (route === `pulls/${PR}`) return json(pull);
    if (route === `pulls/${PR}/files`) {
      const size = Number(address.searchParams.get('per_page'));
      const page = Number(address.searchParams.get('page'));
      return json(listing.slice((page - 1) * size, page * size));
    }
    if (route === `compare/${pull.base.sha}...${head}`) {
      // Page 1 carries the whole file list with its patches; only page 2 is small.
      if (address.search !== '?per_page=1&page=2') return json({ message: 'Unexpected page' }, 400);
      return json({ status: 'diverged', commits: [], merge_base_commit: { sha: mergeBase } });
    }
    if (route.startsWith('git/trees/')) {
      const sha = route.slice('git/trees/'.length);
      const entries = store.trees.get(sha);
      if (!entries) return json({ message: 'Not Found' }, 404);
      return json({ sha, url: `https://api.github.com/repos/${REPO}/git/trees/${sha}`, tree: entries, truncated: false });
    }
    if (route.startsWith('git/blobs/')) {
      const sha = route.slice('git/blobs/'.length);
      const bytes = store.blobs.get(sha);
      if (!bytes) return json({ message: 'Not Found' }, 404);
      return json({ sha, node_id: 'B_x', size: bytes.length, url: 'x', content: wrapped(bytes), encoding: 'base64' });
    }
    return json({ message: 'Not Found' }, 404);
  };
  const count = (start) => calls.filter((call) => call.route.startsWith(start)).length;
  return { fetch, calls, count, head, mergeBase, staleBase, store, pull, input: { repo: REPO, pr: PR, head, token: TOKEN } };
}

const read = (fx, deps = {}) => readPullRequest(fx.input, { fetch: fx.fetch, ...deps });

function refused(result, reason) {
  assert.deepEqual(result, { ok: false, reason, line: `NO VERDICT (${reason})` });
}

function realSpawn(spec) {
  const run = spawnSync(spec.command, spec.args, {
    cwd: spec.cwd,
    env: spec.env,
    timeout: spec.timeout,
    maxBuffer: spec.maxBuffer,
    shell: false,
  });
  return { status: run.status, signal: run.signal, error: run.error, stdout: run.stdout, stderr: run.stderr };
}

function scratch(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-prdata-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const GUIDE_BASE = text('alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', '');
const GUIDE_HEAD = GUIDE_BASE.replace('delta', 'DELTA');
const GUIDE_HUNK = text(
  '@@ -1,7 +1,7 @@',
  ' alpha',
  ' bravo',
  ' charlie',
  '-delta',
  '+DELTA',
  ' echo',
  ' foxtrot',
  ' golf',
);
const GUIDE_TEXT = text('diff --git a/docs/guide.md b/docs/guide.md', '--- a/docs/guide.md', '+++ b/docs/guide.md', GUIDE_HUNK, '');

/** The API leaves the patch of a large file out: no `patch` key at all. */
const NO_PATCH = null;

/** One modified file, with its patch unless NO_PATCH is given. */
function guide(extra = {}, patch = GUIDE_HUNK) {
  return fixture({
    base: { 'docs/guide.md': GUIDE_BASE, 'README.md': 'readme\n' },
    head: { 'docs/guide.md': GUIDE_HEAD, 'README.md': 'readme\n' },
    files: [{ filename: 'docs/guide.md', status: 'modified', additions: 1, deletions: 1, patch }],
    ...extra,
  });
}

const numbered = (count, change = () => null) =>
  Array.from({ length: count }, (_, index) => {
    const label = String(index + 1).padStart(2, '0');
    return change(index + 1) ?? `${label} text`;
  }).join('\n').concat('\n');

/** Many files, each with one changed line. */
function many(count, pull = {}) {
  const base = {};
  const head = {};
  const files = [];
  for (let index = 0; index < count; index += 1) {
    const name = `src/f${String(index).padStart(3, '0')}.txt`;
    base[name] = `old ${index}\n`;
    head[name] = `new ${index}\n`;
    files.push({
      filename: name,
      status: 'modified',
      additions: 1,
      deletions: 1,
      patch: text('@@ -1 +1 @@', `-old ${index}`, `+new ${index}`),
    });
  }
  return fixture({ base, head, files, pull });
}

test('an API patch that is present and consistent is handed over as it is', async () => {
  const fx = guide();
  const result = await read(fx);
  assert.equal(result.ok, true);
  const { data } = result;
  assert.equal(data.diffText, GUIDE_TEXT);
  assert.deepEqual(
    { pr: data.pr, head: data.head, base: data.base, baseRef: data.baseRef, title: data.title, body: data.body },
    { pr: 7, head: fx.head, base: fx.mergeBase, baseRef: 'main', title: 'A title', body: 'A body' },
  );
  assert.deepEqual(
    { additions: data.additions, deletions: data.deletions, changedFiles: data.changedFiles, paths: data.paths },
    { additions: 1, deletions: 1, changedFiles: 1, paths: ['docs/guide.md'] },
  );
  assert.equal(data.files.length, 1);
  const [file] = data.files;
  assert.deepEqual(
    { path: file.path, previousPath: file.previousPath, status: file.status, source: file.source, text: file.text },
    { path: 'docs/guide.md', previousPath: null, status: 'modified', source: 'api', text: GUIDE_TEXT },
  );
  assert.equal(file.head.sha, blobSha(Buffer.from(GUIDE_HEAD)));
  assert.equal(file.base.sha, blobSha(Buffer.from(GUIDE_BASE)));
  assert.equal('patch' in file, false);
  assert.equal(fx.count('git/blobs/'), 0);
});

test('the head of the pull request must equal the dispatch input', async () => {
  const fx = guide();
  refused(await readPullRequest({ ...fx.input, head: 'f'.repeat(40) }, { fetch: fx.fetch }), 'head mismatch');
  assert.deepEqual(fx.calls.map((call) => call.route), ['pulls/7']);
});

test('a pull request that is not open gets no review', async () => {
  for (const state of ['closed', 'OPEN', '']) {
    const fx = guide({ pull: { state } });
    refused(await read(fx), 'pull request not open');
    assert.deepEqual(fx.calls.map((call) => call.route), ['pulls/7']);
  }
});

test('the pull request is read again after the file list: a head that moved in between is refused', async () => {
  const moved = (change) => {
    let reads = 0;
    const fx = guide({
      intercept: (route) => {
        if (route !== 'pulls/7') return null;
        reads += 1;
        // The second read: what the API says after the file list was read.
        return reads === 2 ? json(change(fx.pull)) : null;
      },
    });
    return fx;
  };
  const pushed = moved((pull) => ({ ...pull, head: { ...pull.head, sha: 'e'.repeat(40) } }));
  refused(await read(pushed), 'head mismatch');
  assert.deepEqual(pushed.calls.map((call) => call.route), ['pulls/7', 'pulls/7/files', 'pulls/7']);

  refused(await read(moved((pull) => ({ ...pull, state: 'closed' }))), 'pull request not open');
  refused(await read(moved((pull) => ({ ...pull, changed_files: pull.changed_files + 1 }))), 'inconsistent: totals');
  refused(await read(moved((pull) => ({ ...pull, additions: pull.additions + 1 }))), 'inconsistent: totals');
  refused(await read(moved((pull) => ({ ...pull, deletions: pull.deletions + 1 }))), 'inconsistent: totals');
  refused(await read(moved((pull) => ({ ...pull, base: { ...pull.base, sha: 'd'.repeat(40) } }))), 'inconsistent: totals');
  assert.equal((await read(moved((pull) => pull))).ok, true);

  // Both reads come before any tree or blob is read.
  const fx = guide();
  assert.equal((await read(fx)).ok, true);
  assert.deepEqual(
    fx.calls.slice(0, 4).map((call) => call.route.replace(/[0-9a-f]{40}/g, 'SHA')),
    ['pulls/7', 'pulls/7/files', 'pulls/7', 'compare/SHA...SHA'],
  );
});

test('a pull request with no changed file is read as an empty diff', async () => {
  const fx = fixture({ base: { 'keep.txt': 'keep\n' }, head: { 'keep.txt': 'keep\n' }, files: [] });
  const result = await read(fx);
  assert.equal(result.ok, true);
  assert.deepEqual(
    { files: result.data.files, paths: result.data.paths, diffText: result.data.diffText, changedFiles: result.data.changedFiles },
    { files: [], paths: [], diffText: '', changedFiles: 0 },
  );
  assert.deepEqual(checkCounts(result.data), { ok: true });
});

test('a bad repository, number, head or token ends before any request', async () => {
  const fx = guide();
  const bad = [
    { repo: 'no-slash' },
    { repo: 'o/r/extra' },
    { pr: 0 },
    { pr: '7; rm' },
    { pr: '' },
    { head: fx.head.slice(1) },
    { head: fx.head.toUpperCase() },
    { token: '' },
    { token: undefined },
  ];
  for (const change of bad) refused(await readPullRequest({ ...fx.input, ...change }, { fetch: fx.fetch }), 'bad input');
  refused(await readPullRequest(null, { fetch: fx.fetch }), 'bad input');
  assert.equal(fx.calls.length, 0);
});

test('every request is a GET with the token in a header, and a redirect is refused', async () => {
  const fx = guide({}, NO_PATCH);
  assert.equal((await read(fx)).ok, true);
  const kinds = new Set();
  for (const call of fx.calls) {
    assert.equal(call.options.method, 'GET');
    assert.equal(call.options.redirect, 'error');
    assert.equal(call.options.headers.Authorization, `Bearer ${TOKEN}`);
    assert.equal(call.options.body, undefined);
    assert.equal(call.url.includes(TOKEN), false);
    assert.equal(call.options.signal instanceof AbortSignal, true);
    kinds.add(call.route.replace(/[0-9a-f]{40}/g, 'SHA'));
  }
  assert.deepEqual([...kinds].sort(), ['compare/SHA...SHA', 'git/blobs/SHA', 'git/trees/SHA', 'pulls/7', 'pulls/7/files']);
});

test('an API error, a rate limit and an answer that cannot be read each end in NO VERDICT', async () => {
  const cases = [
    ['error: github', (route) => (route === 'pulls/7' ? json({ message: 'Server Error' }, 500) : null)],
    ['error: github', (route) => (route === 'pulls/7' ? json({ message: 'Not Found' }, 404) : null)],
    ['error: github', (route) => (route === 'pulls/7/files' ? json({ message: 'Forbidden' }, 403) : null)],
    [
      'error: github rate limit',
      (route) => (route === 'pulls/7/files' ? json({ message: 'limit' }, 403, { 'x-ratelimit-remaining': '0' }) : null),
    ],
    [
      'error: github rate limit',
      (route) => (route.startsWith('git/trees/') ? json({ message: 'slow down' }, 403, { 'retry-after': '60' }) : null),
    ],
    ['error: github rate limit', (route) => (route.startsWith('compare/') ? json({ message: 'limit' }, 429) : null)],
    ['error: github', (route) => (route.startsWith('git/trees/') ? json('not json') : null)],
    ['error: github', (route) => (route.startsWith('git/trees/') ? json({ sha: 'x', tree: [], truncated: false }) : null)],
    ['error: github', (route) => (route.startsWith('compare/') ? json({ merge_base_commit: { sha: 'short' } }) : null)],
    ['error: github', (route) => (route === 'pulls/7/files' ? json({ not: 'a list' }) : null)],
    ['error: github', (route) => (route === 'pulls/7/files' ? json([{ filename: 'docs/guide.md', status: 'modified' }]) : null)],
    [
      'error: github',
      () => {
        throw new Error('socket hang up');
      },
    ],
  ];
  for (const [reason, intercept] of cases) refused(await read(guide({ intercept })), reason);

  // A pull request answer without its counts, and a tree the API cut short.
  const noCounts = guide();
  const pullOnly = async (url, options) => {
    const answer = await noCounts.fetch(url, options);
    if (!String(url).endsWith('/pulls/7')) return answer;
    const body = await answer.json();
    delete body.changed_files;
    return json(body);
  };
  refused(await readPullRequest(noCounts.input, { fetch: pullOnly }), 'error: github');
  const cut = guide();
  const truncated = async (url, options) => {
    const answer = await cut.fetch(url, options);
    if (!String(url).includes('/git/trees/')) return answer;
    return json({ ...(await answer.json()), truncated: true });
  };
  refused(await readPullRequest(cut.input, { fetch: truncated }), 'error: github');
});

test('a blob is the bytes its SHA names, and at most 5 MB', async () => {
  // Known answer: `printf 'hello\n' | git hash-object --stdin`.
  const hello = 'ce013625030ba8dba906f756967f9e9ca394464a';
  const served = new Map([[hello, { size: 6, content: wrapped(Buffer.from('hello\n')) }]]);
  const fetch = async (url) => {
    const sha = String(url).split('/').pop();
    const answer = served.get(sha);
    return answer ? json({ sha, encoding: 'base64', ...answer }) : json({ message: 'Not Found' }, 404);
  };
  const reader = createReader({ repo: REPO, token: TOKEN, fetch });
  assert.deepEqual(await reader.blob(hello), Buffer.from('hello\n'));

  const reasonOf = async (promise) => {
    try {
      await promise;
    } catch (error) {
      return error.reason;
    }
    return 'resolved';
  };
  served.set(hello, { size: 6, content: wrapped(Buffer.from('hellO\n')) });
  assert.equal(await reasonOf(reader.blob(hello)), 'inconsistent: blob');
  served.set(hello, { size: 7, content: wrapped(Buffer.from('hello\n')) });
  assert.equal(await reasonOf(reader.blob(hello)), 'inconsistent: blob');
  served.set(hello, { size: 5 * MB + 1, content: wrapped(Buffer.from('hello\n')) });
  assert.equal(await reasonOf(reader.blob(hello)), 'incomplete: blob size');
  assert.equal(await reasonOf(reader.blob('not-a-sha')), 'error: github');

  const big = Buffer.alloc(5 * MB, 'a');
  served.set(blobSha(big), { size: big.length, content: wrapped(big) });
  assert.equal((await reader.blob(blobSha(big))).length, 5 * MB);

  assert.throws(() => createReader({ repo: 'not a repo', token: TOKEN, fetch }), (error) => error.reason === 'bad input');
});

test('the diff starts from the merge base, not from the base.sha of the pull request', async () => {
  // The stale commit holds another version of the file: a diff from it would show a line the pull request did not change.
  const fx = guide({ stale: { 'docs/guide.md': GUIDE_BASE.replace('alpha', 'ALPHA'), 'README.md': 'readme\n' } });
  const result = await read(fx);
  assert.equal(result.ok, true);
  assert.equal(result.data.base, fx.mergeBase);
  assert.notEqual(fx.mergeBase, fx.staleBase);
  assert.equal(result.data.diffText, GUIDE_TEXT);
  assert.deepEqual(
    fx.calls.filter((call) => call.route.startsWith('compare/')).map((call) => `${call.route}${call.query}`),
    [`compare/${fx.staleBase}...${fx.head}?per_page=1&page=2`],
  );
  assert.equal(fx.calls.some((call) => call.route === `git/trees/${fx.staleBase}`), false);
});

test('omitted (large): a file with no patch is rebuilt from its two blobs', async () => {
  const fx = guide({}, NO_PATCH);
  const result = await read(fx);
  assert.equal(result.ok, true);
  assert.equal(result.data.files[0].source, 'blobs');
  assert.equal(result.data.diffText, GUIDE_TEXT);
  assert.equal(fx.count('git/blobs/'), 2);
});

test('binary: a NUL byte, or bytes that are not UTF-8, end in NO VERDICT (incomplete: binary)', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const latin = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
  const nulInText = Buffer.from([0x6f, 0x6e, 0x65, 0x0a, 0x74, 0x00, 0x77, 0x6f, 0x0a]);
  const shapes = [
    // A changed image: the API gives no patch and zero counts.
    { base: Buffer.from([0x89, 0x50, 0x00, 0x01]), head: png, additions: 0, deletions: 0 },
    { base: 'cafe\n', head: latin, additions: 1, deletions: 1 },
    { base: 'one\ntwo\n', head: nulInText, additions: 1, deletions: 1 },
    // The old side counts too: its lines would be handed over as removed.
    { base: latin, head: 'cafe\n', additions: 1, deletions: 1 },
  ];
  for (const shape of shapes) {
    const fx = fixture({
      base: { 'assets/item': shape.base },
      head: { 'assets/item': shape.head },
      files: [{ filename: 'assets/item', status: 'modified', additions: shape.additions, deletions: shape.deletions }],
    });
    refused(await read(fx), 'incomplete: binary');
  }

  // An empty patch with zero counts is no patch: the two blobs differ, so the bytes are read.
  const emptyPatch = fixture({
    base: { 'assets/item': Buffer.from([0x89, 0x50, 0x00, 0x01]) },
    head: { 'assets/item': png },
    files: [{ filename: 'assets/item', status: 'modified', additions: 0, deletions: 0, patch: '' }],
  });
  refused(await read(emptyPatch), 'incomplete: binary');
  assert.equal(emptyPatch.count('git/blobs/'), 1);
});

test('-diff or generated: an attributes file cannot hide a text file', async () => {
  // With a patch: the API reads no attributes, so the patch of a file marked -diff is whole.
  const marked = fixture({
    base: { 'docs/guide.md': GUIDE_BASE },
    head: { 'docs/guide.md': GUIDE_HEAD, '.gitattributes': '*.md -diff\n' },
    files: [
      { filename: '.gitattributes', status: 'added', additions: 1, patch: text('@@ -0,0 +1 @@', '+*.md -diff') },
      { filename: 'docs/guide.md', status: 'modified', additions: 1, deletions: 1, patch: GUIDE_HUNK },
    ],
  });
  const withPatch = await read(marked);
  assert.equal(withPatch.ok, true);
  assert.equal(withPatch.data.files[1].text, GUIDE_TEXT);

  // Without a patch: the diff is rebuilt, and an attributes file that does reach git still hides nothing.
  const fx = guide({}, NO_PATCH);
  let hidden = '';
  const spawn = (spec) => {
    fs.mkdirSync(path.join(spec.cwd, '.config', 'git'), { recursive: true });
    fs.writeFileSync(path.join(spec.cwd, '.config', 'git', 'attributes'), '* -diff\n');
    // Control: without --text this file does hide the lines.
    hidden = realSpawn({ ...spec, args: spec.args.filter((arg) => arg !== '--text') }).stdout.toString('utf8');
    return realSpawn(spec);
  };
  const rebuilt = await read(fx, { spawn });
  assert.match(hidden, /^Binary files .* differ$/m);
  assert.equal(hidden.includes('DELTA'), false);
  assert.equal(rebuilt.ok, true);
  assert.equal(rebuilt.data.diffText, GUIDE_TEXT);

  // If the API ever counted such a file as binary (no patch, zero lines), the rebuilt text
  // would not match its numbers: the read ends in NO VERDICT, never in a text with nothing in it.
  const countedAsBinary = fixture({
    base: { 'docs/guide.md': GUIDE_BASE },
    head: { 'docs/guide.md': GUIDE_HEAD },
    files: [{ filename: 'docs/guide.md', status: 'modified', additions: 0, deletions: 0 }],
  });
  refused(await read(countedAsBinary), 'incomplete: counts');
});

test('truncated: a patch that is cut short, or that lost a hunk, is not used', async () => {
  const cutShort = guide({}, GUIDE_HUNK.split('\n').slice(0, 6).join('\n'));
  const first = await read(cutShort);
  assert.equal(first.ok, true);
  assert.equal(first.data.files[0].source, 'blobs');
  assert.equal(first.data.diffText, GUIDE_TEXT);

  const base = numbered(20);
  const head = numbered(20, (line) => (line === 3 ? '03 TEXT' : line === 17 ? '17 TEXT' : null));
  const hunkOne = text('@@ -1,6 +1,6 @@', ' 01 text', ' 02 text', '-03 text', '+03 TEXT', ' 04 text', ' 05 text', ' 06 text');
  const hunkTwo = text('@@ -14,7 +14,7 @@', ' 14 text', ' 15 text', ' 16 text', '-17 text', '+17 TEXT', ' 18 text', ' 19 text', ' 20 text');
  const lostHunk = fixture({
    base: { 'data/list.txt': base },
    head: { 'data/list.txt': head },
    // The counts are of the whole change; the patch holds the first hunk only.
    files: [{ filename: 'data/list.txt', status: 'modified', additions: 2, deletions: 2, patch: hunkOne }],
  });
  const second = await read(lostHunk);
  assert.equal(second.ok, true);
  assert.equal(second.data.files[0].source, 'blobs');
  assert.equal(
    second.data.diffText,
    text('diff --git a/data/list.txt b/data/list.txt', '--- a/data/list.txt', '+++ b/data/list.txt', hunkOne, hunkTwo, ''),
  );

  // Text that is no hunk at all, a hunk with a line that carries no mark, and an empty patch.
  // The last two hold one added and one removed line, as the API counts: only the shape gives them away.
  const shapes = [
    'Binary files differ',
    text('@@ -1,7 +1,7 @@', ' alpha', 'bravo'),
    '',
    text('@@ -1,7 +1,7 @@', ' alpha', 'stray', ' bravo', ' charlie', '-delta', '+DELTA', ' echo', ' foxtrot', ' golf'),
    text('@@ -1,1 +1,2 @@', ' alpha', '-delta', '+DELTA'),
  ];
  for (const patch of shapes) {
    const odd = await read(guide({}, patch));
    assert.equal(odd.ok, true);
    assert.equal(odd.data.files[0].source, 'blobs');
    assert.equal(odd.data.diffText, GUIDE_TEXT);
  }
});

test('a patch with a no-newline mark is whole, and the rebuilt diff is the same text', async () => {
  const mark = '\\ No newline at end of file';
  const patch = text('@@ -1 +1,2 @@', '-last', mark, '+last', '+more', mark);
  const expected = text('diff --git a/tail.txt b/tail.txt', '--- a/tail.txt', '+++ b/tail.txt', patch, '');
  for (const [source, listed] of [['api', patch], ['blobs', NO_PATCH]]) {
    const fx = fixture({
      base: { 'tail.txt': 'last' },
      head: { 'tail.txt': 'last\nmore' },
      files: [{ filename: 'tail.txt', status: 'modified', additions: 2, deletions: 1, patch: listed }],
    });
    const result = await read(fx);
    assert.equal(result.ok, true);
    assert.equal(result.data.files[0].source, source);
    assert.equal(result.data.diffText, expected);
  }
});

test('a folder is read only when it differs', async () => {
  const same = { 'vendor/pkg/a.txt': 'a\n', 'docs/sub/b.txt': 'b\n' };
  const fx = fixture({
    base: { 'docs/guide.md': GUIDE_BASE, ...same },
    head: { 'docs/guide.md': GUIDE_HEAD, ...same },
    files: [{ filename: 'docs/guide.md', status: 'modified', additions: 1, deletions: 1, patch: GUIDE_HUNK }],
  });
  assert.equal((await read(fx)).ok, true);
  // The two roots and the two versions of docs/. Not vendor/, and not docs/sub/.
  assert.equal(fx.count('git/trees/'), 4);
  assert.deepEqual(
    fx.calls.filter((call) => call.route.startsWith('git/trees/')).slice(0, 2).map((call) => call.route),
    [`git/trees/${fx.mergeBase}`, `git/trees/${fx.head}`],
  );
});

test('an answer larger than 32 MB is not read to its end', async () => {
  const space = new Uint8Array(MB).fill(0x20);
  const chunks = 48;
  let sent = 0;
  const intercept = (route) => {
    if (route !== 'pulls/7/files') return null;
    // 48 MB of spaces and then a list: JSON that an unbounded reader would accept.
    const body = new ReadableStream({
      pull(controller) {
        if (sent < chunks) {
          sent += 1;
          controller.enqueue(space);
        } else {
          controller.enqueue(new TextEncoder().encode('[]'));
          controller.close();
        }
      },
    });
    return new Response(body, { status: 200 });
  };
  refused(await read(guide({ intercept })), 'error: github');
  assert.equal(sent > 32, true);
  assert.equal(sent < chunks, true);
});

test('over the file limit: 101 changed files end in NO VERDICT, 100 are read', async () => {
  const over = many(101);
  refused(await read(over), 'incomplete: file cap');
  assert.deepEqual(over.calls.map((call) => call.route), ['pulls/7']);

  const atCap = many(100);
  const result = await read(atCap);
  assert.equal(result.ok, true);
  assert.equal(result.data.files.length, 100);
  assert.equal(result.data.changedFiles, 100);
});

test('every page of the file list is read, and the list must be the whole pull request', async () => {
  // The API says 100 files and lists 101: the last one is on the second page.
  const longer = many(101, { changed_files: 100, additions: 100, deletions: 100 });
  refused(await read(longer), 'incomplete: file list');
  assert.deepEqual(
    longer.calls.filter((call) => call.route === 'pulls/7/files').map((call) => call.query),
    ['?per_page=100&page=1', '?per_page=100&page=2'],
  );

  // The API says 4 files and lists 3.
  const shorter = many(3, { changed_files: 4 });
  refused(await read(shorter), 'incomplete: file list');
});

test('renamed with changes: the old content is read from the old path', async () => {
  const fx = fixture({
    base: { 'old/name.md': GUIDE_BASE },
    head: { 'new/name.md': GUIDE_HEAD },
    files: [
      { filename: 'new/name.md', previous_filename: 'old/name.md', status: 'renamed', additions: 1, deletions: 1 },
    ],
  });
  const result = await read(fx);
  assert.equal(result.ok, true);
  assert.equal(
    result.data.diffText,
    text(
      'diff --git a/old/name.md b/new/name.md',
      'rename from old/name.md',
      'rename to new/name.md',
      '--- a/old/name.md',
      '+++ b/new/name.md',
      GUIDE_HUNK,
      '',
    ),
  );
  const [file] = result.data.files;
  assert.deepEqual([file.path, file.previousPath, file.source], ['new/name.md', 'old/name.md', 'blobs']);
  assert.equal(file.base.sha, blobSha(Buffer.from(GUIDE_BASE)));
});

test('deleted: a removed file with no patch is rebuilt as removed lines, and an added file as added lines', async () => {
  const fx = fixture({
    base: { 'docs/gone.md': 'one\ntwo\nthree\n', 'keep.txt': 'keep\n' },
    head: { 'docs/new.md': 'four\nfive\n', 'keep.txt': 'keep\n' },
    files: [
      { filename: 'docs/gone.md', status: 'removed', deletions: 3 },
      { filename: 'docs/new.md', status: 'added', additions: 2 },
    ],
  });
  const result = await read(fx);
  assert.equal(result.ok, true);
  assert.equal(
    result.data.diffText,
    text(
      'diff --git a/docs/gone.md b/docs/gone.md',
      'deleted file mode 100644',
      '--- a/docs/gone.md',
      '+++ /dev/null',
      '@@ -1,3 +0,0 @@',
      '-one',
      '-two',
      '-three',
      'diff --git a/docs/new.md b/docs/new.md',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/docs/new.md',
      '@@ -0,0 +1,2 @@',
      '+four',
      '+five',
      '',
    ),
  );
  assert.deepEqual(result.data.files.map((file) => file.source), ['blobs', 'blobs']);
});

test('a patch that may be a lossy copy sends the file to its blobs, where the bytes decide', async () => {
  const mark = String.fromCodePoint(0xfffd);
  const lossyPatch = text('@@ -1 +1 @@', '-cafe', `+caf${mark}`);
  // The blob holds a byte that is not UTF-8: the patch only looked like text.
  const latin = fixture({
    base: { 'menu.txt': 'cafe\n' },
    head: { 'menu.txt': Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]) },
    files: [{ filename: 'menu.txt', status: 'modified', additions: 1, deletions: 1, patch: lossyPatch }],
  });
  refused(await read(latin), 'incomplete: binary');

  // The blob really holds that character: it is text, and it is handed over.
  const real = fixture({
    base: { 'menu.txt': 'cafe\n' },
    head: { 'menu.txt': `caf${mark}\n` },
    files: [{ filename: 'menu.txt', status: 'modified', additions: 1, deletions: 1, patch: lossyPatch }],
  });
  const result = await read(real);
  assert.equal(result.ok, true);
  assert.equal(result.data.files[0].source, 'blobs');
  assert.equal(result.data.diffText, text('diff --git a/menu.txt b/menu.txt', '--- a/menu.txt', '+++ b/menu.txt', lossyPatch, ''));

  // A NUL in a patch, and half of a surrogate pair, are read the same way.
  for (const odd of [String.fromCharCode(0), String.fromCharCode(0xd800)]) {
    const fx = fixture({
      base: { 'menu.txt': 'cafe\n' },
      head: { 'menu.txt': 'cafes\n' },
      files: [
        { filename: 'menu.txt', status: 'modified', additions: 1, deletions: 1, patch: text('@@ -1 +1 @@', '-cafe', `+cafe${odd}`) },
      ],
    });
    const rebuilt = await read(fx);
    assert.equal(rebuilt.ok, true);
    assert.equal(rebuilt.data.files[0].source, 'blobs');
    assert.equal(rebuilt.data.files[0].text.endsWith(text('-cafe', '+cafes', '')), true);
  }
});

test('a rename or a mode change with no line changed needs no blob', async () => {
  const fx = fixture({
    base: { 'old/a.sh': 'echo a\n', 'run.sh': 'echo run\n' },
    head: { 'new/a.sh': 'echo a\n', 'run.sh': { text: 'echo run\n', mode: '100755' } },
    files: [
      { filename: 'new/a.sh', previous_filename: 'old/a.sh', status: 'renamed' },
      { filename: 'run.sh', status: 'modified' },
    ],
  });
  const result = await read(fx);
  assert.equal(result.ok, true);
  assert.equal(
    result.data.diffText,
    text(
      'diff --git a/old/a.sh b/new/a.sh',
      'rename from old/a.sh',
      'rename to new/a.sh',
      'diff --git a/run.sh b/run.sh',
      'old mode 100644',
      'new mode 100755',
      '',
    ),
  );
  assert.deepEqual(result.data.files.map((file) => file.source), ['none', 'none']);
  assert.equal(fx.count('git/blobs/'), 0);
});

test('the count check: the lines handed to the model must equal the numbers of the API', async () => {
  const fx = fixture({
    base: { 'docs/guide.md': GUIDE_BASE, 'docs/gone.md': 'one\ntwo\nthree\n' },
    head: { 'docs/guide.md': GUIDE_HEAD },
    files: [
      { filename: 'docs/gone.md', status: 'removed', deletions: 3, patch: text('@@ -1,3 +0,0 @@', '-one', '-two', '-three') },
      { filename: 'docs/guide.md', status: 'modified', additions: 1, deletions: 1, patch: GUIDE_HUNK },
    ],
  });
  const { data } = await read(fx);
  const failed = { ok: false, reason: 'incomplete: counts', line: 'NO VERDICT (incomplete: counts)' };
  assert.deepEqual(checkCounts(data), { ok: true });
  assert.deepEqual(checkCounts(data, data.diffText), { ok: true });

  // The text as handed over is what is counted: a cut, a lost line and a lost file all fail.
  const full = data.diffText;
  assert.deepEqual(checkCounts(data, full.slice(0, full.length - 6)), failed);
  assert.deepEqual(checkCounts(data, full.replace('+DELTA\n', '')), failed);
  assert.deepEqual(checkCounts(data, full.replace('-two\n', '')), failed);
  assert.deepEqual(checkCounts(data, full.slice(full.indexOf('diff --git a/docs/guide.md'))), failed);
  assert.deepEqual(checkCounts(data, `${full}${full}`), failed);
  assert.deepEqual(checkCounts(data, ''), failed);
  assert.deepEqual(checkCounts(data, full.replace('deleted file mode 100644\n', '')), failed);
  assert.deepEqual(checkCounts(data, full.replace('--- a/docs/guide.md\n', '--- a/docs/guide.md\nstray line\n')), failed);
  assert.deepEqual(checkCounts(data, 12), failed);
  assert.deepEqual(checkCounts(null), failed);

  // A line that only looks like a mark does not count twice: "--- x" removed is one removed line.
  const dashes = fixture({
    base: { 'notes.txt': '-- x\nkeep\n' },
    head: { 'notes.txt': '++ y\nkeep\n' },
    files: [{ filename: 'notes.txt', status: 'modified', additions: 1, deletions: 1, patch: text('@@ -1,2 +1,2 @@', '--- x', '+++ y', ' keep') }],
  });
  assert.deepEqual(checkCounts((await read(dashes)).data), { ok: true });

  // The API's numbers are the measure: one more or one less, for a file or for the pull request, fails.
  const changed = (edit) => {
    const copy = { ...data, files: data.files.map((file) => ({ ...file })) };
    edit(copy);
    return checkCounts(copy);
  };
  assert.deepEqual(changed((copy) => (copy.files[1].additions += 1)), failed);
  assert.deepEqual(changed((copy) => (copy.files[0].deletions -= 1)), failed);
  assert.deepEqual(changed((copy) => (copy.additions += 1)), failed);
  assert.deepEqual(changed((copy) => (copy.deletions -= 1)), failed);
  assert.deepEqual(changed((copy) => (copy.changedFiles += 1)), failed);
  assert.deepEqual(changed((copy) => copy.files.pop()), failed);
});

test('a pull request whose numbers do not match its text ends in NO VERDICT', async () => {
  // The API counts 2 added lines; the blobs hold 1. The patch is not used, and the rebuilt text fails the count check.
  const perFile = guide({ files: [{ filename: 'docs/guide.md', status: 'modified', additions: 2, deletions: 1, patch: GUIDE_HUNK }] });
  refused(await read(perFile), 'incomplete: counts');
  // The files add up to 1 and 1; the pull request says 5 and 1.
  refused(await read(guide({ pull: { additions: 5 } })), 'inconsistent: totals');
  refused(await read(guide({ pull: { deletions: 0 } })), 'inconsistent: totals');
  // A file whose `changes` is not the sum of its two counts.
  const badSum = guide({ files: [{ filename: 'docs/guide.md', status: 'modified', additions: 1, deletions: 1, changes: 3, patch: GUIDE_HUNK }] });
  refused(await read(badSum), 'inconsistent: file list');
});

test('the contents are written under their blob SHAs, never under a path of the pull request', async () => {
  const fx = fixture({
    base: { '.gitattributes': '* text\n', 'docs/-rf': 'one\n' },
    head: { '.gitattributes': '* -diff\n', 'docs/-rf': 'two\n' },
    files: [
      { filename: '.gitattributes', status: 'modified', additions: 1, deletions: 1 },
      { filename: 'docs/-rf', status: 'modified', additions: 1, deletions: 1 },
    ],
  });
  const seen = [];
  const spawn = (spec) => {
    seen.push({ args: spec.args, names: fs.readdirSync(spec.cwd).sort() });
    return realSpawn(spec);
  };
  const result = await read(fx, { spawn });
  assert.equal(result.ok, true);
  assert.equal(seen.length, 2);
  const shas = (a, b) => [blobSha(Buffer.from(a)), blobSha(Buffer.from(b))];
  assert.deepEqual(seen[0].names, shas('* text\n', '* -diff\n').sort());
  assert.deepEqual(seen[1].names, shas('one\n', 'two\n').sort());
  assert.deepEqual(seen[0].args.slice(-2), shas('* text\n', '* -diff\n'));
  assert.deepEqual(seen[1].args.slice(-2), shas('one\n', 'two\n'));
  for (const call of seen) for (const name of call.names) assert.match(name, /^[0-9a-f]{40}$/);
  assert.equal(result.data.files[1].text.endsWith(text('@@ -1 +1 @@', '-one', '+two', '')), true);
});

test('the sandbox is a new folder outside any repository, and it is removed', async (t) => {
  const outside = scratch(t);
  const fx = guide({}, NO_PATCH);
  const seen = [];
  const spawn = (spec) => {
    seen.push(spec.cwd);
    return realSpawn(spec);
  };
  assert.equal((await read(fx, { spawn, tmpdir: outside })).ok, true);
  assert.equal(seen.length, 1);
  assert.equal(path.dirname(seen[0]), outside);
  assert.match(path.basename(seen[0]), /^ci-reviewer-diff-/);
  assert.deepEqual(fs.readdirSync(outside), []);

  // A folder with a repository above it: no git command is started there.
  const repository = scratch(t);
  fs.mkdirSync(path.join(repository, '.git'));
  fs.mkdirSync(path.join(repository, 'deep', 'tmp'), { recursive: true });
  for (const inside of [repository, path.join(repository, 'deep', 'tmp')]) {
    const started = [];
    const never = (spec) => {
      started.push(spec);
      return realSpawn(spec);
    };
    refused(await read(guide({}, NO_PATCH), { spawn: never, tmpdir: inside }), 'error: sandbox');
    assert.equal(started.length, 0);
    assert.deepEqual(fs.readdirSync(inside).filter((name) => name.startsWith('ci-reviewer-diff-')), []);
  }

  // A `.git` file, as a linked worktree has, counts too. A refusal after the folder was made removes it.
  const worktree = scratch(t);
  fs.writeFileSync(path.join(worktree, '.git'), 'gitdir: elsewhere\n');
  refused(await read(guide({}, NO_PATCH), { tmpdir: worktree }), 'error: sandbox');
  const failing = scratch(t);
  refused(await read(guide({}, NO_PATCH), { tmpdir: failing, spawn: () => ({ status: 2, stdout: '', stderr: 'boom' }) }), 'error: diff');
  assert.deepEqual(fs.readdirSync(failing), []);
});

test('the git command gets an environment built from nothing, and fixed arguments', async (t) => {
  const dir = scratch(t);
  const marker = path.join(dir, 'external-diff-ran');
  const external = path.join(dir, 'external.sh');
  fs.writeFileSync(external, `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
  fs.mkdirSync(path.join(dir, 'xdg', 'git'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'xdg', 'git', 'attributes'), '* -diff\n');
  fs.mkdirSync(path.join(dir, 'home', '.config', 'git'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'home', '.config', 'git', 'attributes'), '* -diff\n');
  fs.writeFileSync(path.join(dir, 'home', '.gitconfig'), `[diff]\n\texternal = ${external}\n\tsuppressBlankEmpty = true\n`);
  // What a job could hold: settings of git, folders of a user, and tokens.
  const hostile = {
    PATH: process.env.PATH,
    HOME: path.join(dir, 'home'),
    XDG_CONFIG_HOME: path.join(dir, 'xdg'),
    GIT_DIFF_OPTS: '--unified=0',
    GIT_EXTERNAL_DIFF: external,
    GIT_DIR: path.join(dir, 'no-such-repository'),
    GIT_WORK_TREE: dir,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'diff.suppressBlankEmpty',
    GIT_CONFIG_VALUE_0: 'true',
    GITHUB_TOKEN: 'job-token-value',
    DEPOT_TOKEN: 'depot-token-value',
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token-value',
  };
  // A blank line of context shows a setting that leaks: git then writes it with no leading space.
  const base = 'one\n\ntwo\nthree\nfour\n';
  const fx = fixture({
    base: { 'notes.txt': base },
    head: { 'notes.txt': base.replace('three', 'THREE') },
    files: [{ filename: 'notes.txt', status: 'modified', additions: 1, deletions: 1 }],
  });
  const seen = [];
  const spawn = (spec) => {
    seen.push(spec);
    return realSpawn(spec);
  };
  const result = await read(fx, { spawn, env: hostile, tmpdir: dir });
  assert.equal(result.ok, true);
  assert.equal(
    result.data.diffText,
    text(
      'diff --git a/notes.txt b/notes.txt',
      '--- a/notes.txt',
      '+++ b/notes.txt',
      '@@ -1,5 +1,5 @@',
      ' one',
      ' ',
      ' two',
      '-three',
      '+THREE',
      ' four',
      '',
    ),
  );
  assert.equal(fs.existsSync(marker), false);
  assert.equal(seen.length, 1);
  const [spec] = seen;
  assert.deepEqual(spec.env, {
    PATH: process.env.PATH,
    HOME: spec.cwd,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ATTR_NOSYSTEM: '1',
    LC_ALL: 'C',
  });
  assert.equal(spec.command, 'git');
  assert.deepEqual(spec.args, [
    '--no-pager',
    'diff',
    '--no-index',
    '--text',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--unified=3',
    '--',
    blobSha(Buffer.from(base)),
    blobSha(Buffer.from(base.replace('three', 'THREE'))),
  ]);
  assert.equal(path.dirname(spec.cwd), dir);

  // A job with no PATH still finds git in the two system folders.
  const bare = [];
  const noPath = await read(guide({}, NO_PATCH), { env: {}, spawn: (s) => (bare.push(s), realSpawn(s)) });
  assert.equal(noPath.ok, true);
  assert.equal(bare[0].env.PATH, '/usr/bin:/bin');
});

test('exit 1 from git with no diff is an error, not a difference', async () => {
  const outcomes = [
    // What git prints when a file is missing: exit 1, nothing on stdout.
    { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from("error: Could not access 'x'\n") },
    { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) },
    { status: 0, stdout: Buffer.from('diff --git a/x b/y\n@@ -1 +1 @@\n-a\n+b\n'), stderr: Buffer.alloc(0) },
    { status: 1, stdout: Buffer.from('Binary files a/x and b/y differ\n'), stderr: Buffer.alloc(0) },
    { status: 1, stdout: Buffer.from('diff --git a/x b/y\nBinary files a/x and b/y differ\n'), stderr: Buffer.alloc(0) },
    { status: 1, stdout: Buffer.from('diff --git a/x b/y\n@@ -1 +1 @@\n-a\n+b\n'), stderr: Buffer.from('warning: something\n') },
    { status: 129, stdout: Buffer.alloc(0), stderr: Buffer.from('usage: git diff\n') },
    { status: null, signal: 'SIGTERM', stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) },
    { status: null, error: new Error('spawn git ENOENT'), stdout: null, stderr: null },
    { status: 1, stdout: Buffer.from([0x64, 0x69, 0x66, 0x66, 0xff, 0xfe]), stderr: Buffer.alloc(0) },
    // Hunks that do not hold the lines their header counts.
    { status: 1, stdout: Buffer.from('diff --git a/x b/y\n@@ -1,7 +1,7 @@\n-a\n+b\n'), stderr: Buffer.alloc(0) },
    null,
  ];
  for (const outcome of outcomes) refused(await read(guide({}, NO_PATCH), { spawn: () => outcome }), 'error: diff');
  // Exit 0 with no output is "no difference": the two blobs differ, so the counts then fail.
  const same = await read(guide({}, NO_PATCH), { spawn: () => ({ status: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }) });
  refused(same, 'incomplete: counts');
});

test('a symlink entry ends in NO VERDICT (incomplete: link or submodule)', async () => {
  const shapes = [
    // A link is added, a link is removed, a file becomes a link, a link changes its target.
    { base: {}, head: { 'docs/latest': { link: 'guide.md' } }, status: 'added' },
    { base: { 'docs/latest': { link: 'guide.md' } }, head: {}, status: 'removed' },
    { base: { 'docs/latest': 'text\n' }, head: { 'docs/latest': { link: '../../etc/passwd' } }, status: 'modified' },
    { base: { 'docs/latest': { link: 'a.md' } }, head: { 'docs/latest': { link: 'b.md' } }, status: 'modified' },
  ];
  for (const shape of shapes) {
    const fx = fixture({
      base: { 'keep.txt': 'keep\n', ...shape.base },
      head: { 'keep.txt': 'keep\n', ...shape.head },
      // The API shows a link as one line of text: its target.
      files: [{ filename: 'docs/latest', status: shape.status, additions: 1, patch: text('@@ -0,0 +1 @@', '+guide.md', '\\ No newline at end of file') }],
    });
    refused(await read(fx), 'incomplete: link or submodule');
    assert.equal(fx.count('git/blobs/'), 0);
  }
});

test('a submodule entry ends in NO VERDICT (incomplete: link or submodule)', async () => {
  const pointer = (seed) => ({ submodule: sha1(seed) });
  const shapes = [
    { base: {}, head: { 'vendor/lib': pointer('one') }, status: 'added' },
    { base: { 'vendor/lib': pointer('one') }, head: { 'vendor/lib': pointer('two') }, status: 'modified' },
    { base: { 'vendor/lib': pointer('one') }, head: {}, status: 'removed' },
  ];
  for (const shape of shapes) {
    const fx = fixture({
      base: { 'keep.txt': 'keep\n', ...shape.base },
      head: { 'keep.txt': 'keep\n', ...shape.head },
      files: [{ filename: 'vendor/lib', status: shape.status, additions: 1, patch: text('@@ -0,0 +1 @@', `+Subproject commit ${sha1('two')}`) }],
    });
    refused(await read(fx), 'incomplete: link or submodule');
    assert.equal(fx.count('git/blobs/'), 0);
  }
});

test('an entry with any other mode is not reviewed', async () => {
  const fx = fixture({
    base: { 'tool.sh': 'echo\n' },
    head: { 'tool.sh': { text: 'echo two\n', mode: '100664' } },
    files: [{ filename: 'tool.sh', status: 'modified', additions: 1, deletions: 1, patch: text('@@ -1 +1 @@', '-echo', '+echo two') }],
  });
  refused(await read(fx), 'incomplete: file mode');
});

test('renames: both names of a renamed file are paths a classifier sees', async () => {
  const fx = fixture({
    base: { 'scripts/ci-reviewer/notes.md': 'notes\n', 'docs/a.md': 'a\n' },
    head: { 'docs/moved.md': 'notes\n', 'docs/a.md': 'b\n' },
    files: [
      { filename: 'docs/a.md', status: 'modified', additions: 1, deletions: 1, patch: text('@@ -1 +1 @@', '-a', '+b') },
      { filename: 'docs/moved.md', previous_filename: 'scripts/ci-reviewer/notes.md', status: 'renamed' },
    ],
  });
  const result = await read(fx);
  assert.equal(result.ok, true);
  assert.deepEqual(result.data.paths, ['docs/a.md', 'docs/moved.md', 'scripts/ci-reviewer/notes.md']);

  // A rename out of a locked, higher-tier path counts as touching that path: main's own classifier says so.
  const config = loadConfig();
  const seen = classifyPaths(result.data.paths, config);
  assert.deepEqual([seen.tier, seen.founderLocked], ['high', true]);
  assert.deepEqual(evaluateFounderLock(result.data.paths, config).locked, ['scripts/ci-reviewer/notes.md']);
  // Control: the new names alone are a low, unlocked change.
  const newNames = result.data.files.map((file) => file.path);
  assert.deepEqual([classifyPaths(newNames, config).tier, classifyPaths(newNames, config).founderLocked], ['low', false]);
  assert.equal(evaluateFounderLock(newNames, config).blocked, false);
});

test('at most 5 MB per fetched blob', async () => {
  const line = Buffer.from('x\n');
  const atCap = Buffer.concat(Array.from({ length: (5 * MB) / line.length }, () => line));
  assert.equal(atCap.length, 5 * MB);
  const changedAtCap = Buffer.from(atCap);
  changedAtCap[changedAtCap.length - 2] = 0x79;

  const ok = fixture({
    base: { 'data/big.txt': atCap },
    head: { 'data/big.txt': changedAtCap },
    files: [{ filename: 'data/big.txt', status: 'modified', additions: 1, deletions: 1 }],
  });
  const result = await read(ok);
  assert.equal(result.ok, true);
  assert.equal(result.data.files[0].text.endsWith(text(' x', ' x', ' x', '-x', '+y', '')), true);
  assert.equal(ok.count('git/blobs/'), 2);

  // One byte more, on either side: the size in the tree is enough, and the blob is not fetched.
  const over = Buffer.concat([atCap, Buffer.from('z')]);
  for (const sides of [{ base: atCap, head: over }, { base: over, head: atCap }]) {
    const fx = fixture({
      base: { 'data/big.txt': sides.base },
      head: { 'data/big.txt': sides.head },
      files: [{ filename: 'data/big.txt', status: 'modified', additions: 1, deletions: 1 }],
    });
    refused(await read(fx), 'incomplete: blob size');
    assert.equal(fx.count(`git/blobs/${blobSha(over)}`), 0);
  }
});

/** An added file whose patch is exactly `target` bytes. */
function addedOfSize(name, target, count) {
  const top = `@@ -0,0 +1,${count} @@`;
  const filler = 'x'.repeat(99);
  const last = target - Buffer.byteLength(top) - (count - 1) * (filler.length + 2) - 2;
  assert.equal(last > 0, true);
  const lines = [...Array.from({ length: count - 1 }, () => filler), 'y'.repeat(last)];
  const patch = text(top, ...lines.map((line) => `+${line}`));
  assert.equal(Buffer.byteLength(patch), target);
  return { content: `${lines.join('\n')}\n`, file: { filename: name, status: 'added', additions: count, patch } };
}

test('at most 200 KB of diff text for one file', async () => {
  // The diff text is the patch: the header lines above it are not counted.
  for (const patch of ['api', 'blobs']) {
    const exact = addedOfSize('big/a.txt', 200 * KB, 2000);
    const more = addedOfSize('big/a.txt', 200 * KB + 1, 2000);
    const listed = (made) => (patch === 'api' ? made.file : { ...made.file, patch: NO_PATCH });
    const atCap = await read(fixture({ base: {}, head: { 'big/a.txt': exact.content }, files: [listed(exact)] }));
    assert.equal(atCap.ok, true);
    assert.equal(atCap.data.files[0].source, patch);
    assert.equal(atCap.data.files[0].text.endsWith(`${exact.file.patch}\n`), true);
    const over = await read(fixture({ base: {}, head: { 'big/a.txt': more.content }, files: [listed(more)] }));
    refused(over, 'incomplete: file diff size');
  }
});

test('at most 400 KB of diff text in all', async () => {
  const sizes = [136533, 136533, 136534];
  assert.equal(sizes.reduce((sum, size) => sum + size, 0), 400 * KB);
  const build = (extra) => {
    const head = {};
    const files = [];
    for (const [index, size] of sizes.entries()) {
      const name = `big/${'abc'[index]}.txt`;
      const made = addedOfSize(name, size + (index === 2 ? extra : 0), 1300);
      head[name] = made.content;
      files.push(made.file);
    }
    return { fx: fixture({ base: {}, head, files }), bytes: files.reduce((sum, file) => sum + Buffer.byteLength(file.patch), 0) };
  };
  const atCap = build(0);
  assert.equal(atCap.bytes, 400 * KB);
  assert.equal((await read(atCap.fx)).ok, true);
  const over = build(1);
  assert.equal(over.bytes, 400 * KB + 1);
  refused(await read(over.fx), 'incomplete: diff size');
});

test('a path with a control character, a backslash or a dot segment is not reviewed', async () => {
  const backslash = String.fromCharCode(0x5c);
  const odd = [
    `docs/a${String.fromCharCode(10)}b.md`,
    `docs/a${String.fromCharCode(27)}[2Kb.md`,
    `docs/a${String.fromCharCode(0x7f)}b.md`,
    `docs${backslash}a.md`,
    'docs/../a.md',
    'docs/./a.md',
  ];
  for (const name of odd) {
    const fx = fixture({
      base: { 'keep.txt': 'keep\n' },
      head: { 'keep.txt': 'keep\n', [name]: 'new\n' },
      files: [{ filename: name, status: 'added', additions: 1, patch: text('@@ -0,0 +1 @@', '+new') }],
    });
    refused(await read(fx), 'incomplete: path');
  }
  // A name of the file list that is no path of the tree: it is judged before it is looked up.
  const absolute = guide({ files: [{ filename: '/docs/guide.md', status: 'modified', additions: 1, deletions: 1, patch: GUIDE_HUNK }] });
  refused(await read(absolute), 'incomplete: path');

  // A file with such a name that the pull request does not touch is no reason to refuse.
  const sibling = `docs/odd${backslash}name.md`;
  const fx = fixture({
    base: { 'docs/guide.md': GUIDE_BASE, [sibling]: 'same\n' },
    head: { 'docs/guide.md': GUIDE_HEAD, [sibling]: 'same\n' },
    files: [{ filename: 'docs/guide.md', status: 'modified', additions: 1, deletions: 1, patch: GUIDE_HUNK }],
  });
  assert.equal((await read(fx)).ok, true);
});

test('a path with a quote or a letter outside ASCII is quoted and escaped in the header', async () => {
  const name = `docs/na${String.fromCodePoint(0xef)}ve "x".md`;
  const fx = fixture({
    base: {},
    head: { [name]: 'new\n' },
    files: [{ filename: name, status: 'added', additions: 1, patch: text('@@ -0,0 +1 @@', '+new') }],
  });
  const result = await read(fx);
  assert.equal(result.ok, true);
  const slash = String.fromCharCode(0x5c);
  const quoted = (prefix) => `"${prefix}docs/na${slash}u00efve ${slash}"x${slash}".md"`;
  assert.equal(
    result.data.diffText,
    text(`diff --git ${quoted('a/')} ${quoted('b/')}`, 'new file mode 100644', '--- /dev/null', `+++ ${quoted('b/')}`, '@@ -0,0 +1 @@', '+new', ''),
  );
  assert.deepEqual(result.data.paths, [name]);
  assert.deepEqual(checkCounts(result.data), { ok: true });
});

test('a changed path the file list leaves out ends in NO VERDICT (inconsistent: file list)', async () => {
  // Three paths differ between the two trees. The API lists two, and its counts agree with its list.
  const hiddenFile = fixture({
    base: { 'docs/guide.md': GUIDE_BASE, 'src/pay.ts': 'charge(1)\n' },
    head: { 'docs/guide.md': GUIDE_HEAD, 'src/pay.ts': 'charge(100)\n', 'src/new.ts': 'x\n' },
    files: [
      { filename: 'docs/guide.md', status: 'modified', additions: 1, deletions: 1, patch: GUIDE_HUNK },
      { filename: 'src/new.ts', status: 'added', additions: 1, patch: text('@@ -0,0 +1 @@', '+x') },
    ],
  });
  refused(await read(hiddenFile), 'inconsistent: file list');

  // A listed file that does not differ, and one listed twice.
  const extra = guide({
    files: [
      { filename: 'README.md', status: 'modified' },
      { filename: 'docs/guide.md', status: 'modified', additions: 1, deletions: 1, patch: GUIDE_HUNK },
    ],
  });
  refused(await read(extra), 'inconsistent: file list');
  const twice = guide({
    files: [
      { filename: 'docs/guide.md', status: 'modified', additions: 1, deletions: 1, patch: GUIDE_HUNK },
      { filename: 'docs/guide.md', status: 'modified' },
    ],
    pull: { changed_files: 2 },
  });
  refused(await read(twice), 'inconsistent: file list');
});

test('a listed file must be the blob, and have the status, that the two trees show', async () => {
  const wrongBlob = guide({
    files: [{ filename: 'docs/guide.md', status: 'modified', additions: 1, deletions: 1, patch: GUIDE_HUNK, sha: sha1('another head') }],
  });
  refused(await read(wrongBlob), 'inconsistent: file list');

  for (const status of ['added', 'removed']) {
    const wrongStatus = guide({ files: [{ filename: 'docs/guide.md', status, additions: 1, deletions: 1, patch: GUIDE_HUNK }] });
    refused(await read(wrongStatus), 'inconsistent: file list');
  }

  const renamed = (file) =>
    fixture({
      base: { 'old/name.md': GUIDE_BASE },
      head: { 'new/name.md': GUIDE_HEAD },
      files: [{ filename: 'new/name.md', status: 'renamed', additions: 1, deletions: 1, patch: GUIDE_HUNK, ...file }],
    });
  // A rename with no old name, with its own name, or from a path that was never there.
  refused(await read(renamed({})), 'inconsistent: file list');
  refused(await read(renamed({ previous_filename: 'new/name.md' })), 'inconsistent: file list');
  refused(await read(renamed({ previous_filename: 'old/other.md' })), 'inconsistent: file list');
  assert.equal((await read(renamed({ previous_filename: 'old/name.md' }))).ok, true);

  for (const status of ['copied', 'changed', 'unchanged', 'MODIFIED']) {
    const unknown = guide({ files: [{ filename: 'docs/guide.md', status, additions: 1, deletions: 1, patch: GUIDE_HUNK }] });
    refused(await read(unknown), 'incomplete: file status');
  }
});

test('at most 400 tree reads for one pull request', async () => {
  const deep = (levels) => `${Array.from({ length: levels }, (_, index) => `d${index}`).join('/')}/leaf.txt`;
  const build = (levels) =>
    fixture({
      base: { [deep(levels)]: 'old\n' },
      head: { [deep(levels)]: 'new\n' },
      files: [{ filename: deep(levels), status: 'modified', additions: 1, deletions: 1, patch: text('@@ -1 +1 @@', '-old', '+new') }],
    });
  // Each level is one tree on each side, and the two roots are two more.
  const atCap = build(199);
  assert.equal((await read(atCap)).ok, true);
  assert.equal(atCap.count('git/trees/'), 400);

  const over = build(200);
  refused(await read(over), 'incomplete: tree reads');
  assert.equal(over.count('git/trees/'), 400);
});
