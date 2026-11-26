// Test support, not part of a run. A small GitHub for the tests of the runner
// and of the post job: two snapshots of a repository, the trees and blobs they
// make, and the answers the API would give for one pull request. The shapes
// are the ones scripts/ci-reviewer/pr-data.test.mjs was built to, read from
// the real API on 24 Nov 2026.

import crypto from 'node:crypto';

export const REPO = 'o/r';
export const PR = 7;

const sha1 = (text) => crypto.createHash('sha1').update(text).digest('hex');

function blobSha(bytes) {
  return crypto.createHash('sha1').update(`blob ${bytes.length}`).update(Buffer.from([0])).update(bytes).digest('hex');
}

function entry(value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8');
  return { mode: '100644', type: 'blob', bytes };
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

export function json(body, status = 200, headers = {}) {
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

/**
 * spec.base and spec.head map a path to its content. spec.files is the file
 * list of the comparison of the two commits: { filename, status, additions,
 * deletions, patch, previous_filename }. spec.byNumber is the list the API
 * would give for the pull request's number, when it is another one: the diff
 * against another base. spec.pull overrides fields of the pull request, and
 * spec.intercept(route, address) may answer a request itself.
 */
export function fixture(spec) {
  const store = { trees: new Map(), blobs: new Map() };
  const snapshot = (files) => new Map(Object.entries(files ?? {}).map(([name, value]) => [name, entry(value)]));
  const baseFiles = snapshot(spec.base);
  const headFiles = snapshot(spec.head);
  const mergeBase = sha1(`commit:base:${buildTree(store, baseFiles)}`);
  const head = sha1(`commit:head:${buildTree(store, headFiles)}`);
  // What `base.sha` says: an older commit of the base branch.
  const staleBase = sha1('commit:stale');
  store.trees.set(mergeBase, store.trees.get(buildTree(store, baseFiles)));
  store.trees.set(head, store.trees.get(buildTree(store, headFiles)));
  const shaAt = (files, name) => {
    const item = files.get(name);
    return item ? blobSha(item.bytes) : sha1(`missing:${name}`);
  };
  const listOf = (files) => (files ?? []).map((file) => {
    const additions = file.additions ?? 0;
    const deletions = file.deletions ?? 0;
    return {
      sha: shaAt(file.status === 'removed' ? baseFiles : headFiles, file.filename),
      filename: file.filename,
      status: file.status,
      additions,
      deletions,
      changes: additions + deletions,
      ...(typeof file.patch === 'string' ? { patch: file.patch } : {}),
      ...(file.previous_filename !== undefined ? { previous_filename: file.previous_filename } : {}),
    };
  });
  const listing = listOf(spec.files);
  const byNumber = spec.byNumber ? listOf(spec.byNumber) : listing;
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
    const route = address.pathname.startsWith(prefix) ? address.pathname.slice(prefix.length) : address.pathname;
    calls.push({ url: String(url), route, query: address.search, options });
    const forced = await spec.intercept?.(route, address, options);
    if (forced) return forced;
    if (address.origin !== 'https://api.github.com' || !address.pathname.startsWith(prefix)) {
      return json({ message: 'Not Found' }, 404);
    }
    if (route === `pulls/${PR}`) return json(pull);
    if (route === `pulls/${PR}/files`) {
      const size = Number(address.searchParams.get('per_page'));
      const page = Number(address.searchParams.get('page'));
      return json(byNumber.slice((page - 1) * size, page * size));
    }
    if (route === `compare/${pull.base.sha}...${pull.head.sha}`) {
      // The file list of a comparison is on its first page only.
      const files = address.searchParams.get('page') === '1' ? { files: listing } : {};
      return json({ status: 'diverged', commits: [], merge_base_commit: { sha: mergeBase }, ...files });
    }
    if (route.startsWith('git/trees/')) {
      const sha = route.slice('git/trees/'.length);
      const entries = store.trees.get(sha);
      if (!entries) return json({ message: 'Not Found' }, 404);
      return json({ sha, tree: entries, truncated: false });
    }
    if (route.startsWith('git/blobs/')) {
      const sha = route.slice('git/blobs/'.length);
      const bytes = store.blobs.get(sha);
      if (!bytes) return json({ message: 'Not Found' }, 404);
      return json({ sha, size: bytes.length, content: wrapped(bytes), encoding: 'base64' });
    }
    return json({ message: 'Not Found' }, 404);
  };
  const routes = () => calls.map((call) => call.route.replace(/[0-9a-f]{40}/g, 'SHA'));
  return { fetch, calls, routes, head, mergeBase, store, pull };
}

const lines = (...parts) => parts.join('\n');

export const GUIDE_BASE = lines('alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', '');
export const GUIDE_HEAD = GUIDE_BASE.replace('delta', 'DELTA');
export const GUIDE_HUNK = lines(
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
/** The diff text pr-data.mjs hands over for the guide fixture. */
export const GUIDE_TEXT = lines('diff --git a/docs/guide.md b/docs/guide.md', '--- a/docs/guide.md', '+++ b/docs/guide.md', GUIDE_HUNK, '');

/** One modified file, docs/guide.md, with one changed line. `extra` goes to the fixture. */
export function guide(extra = {}) {
  return fixture({
    base: { 'docs/guide.md': GUIDE_BASE, 'README.md': 'readme\n' },
    head: { 'docs/guide.md': GUIDE_HEAD, 'README.md': 'readme\n' },
    files: [{ filename: 'docs/guide.md', status: 'modified', additions: 1, deletions: 1, patch: GUIDE_HUNK }],
    ...extra,
  });
}
