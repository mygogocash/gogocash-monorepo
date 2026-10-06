// The install closure (#3022): which packages `npm ci --omit=dev --workspace
// <name> ...` installs, computed from package-lock.json alone, and the check
// that node_modules holds exactly that set.
//
// WHY. The census and rehearsal workflows install a few workspaces into
// privileged jobs. A hand-written allowlist drifts from npm: packages that a
// selected workspace reaches only through its devDependencies are not marked
// dev:true in the lockfile when another workspace uses them at runtime, so
// --omit=dev keeps them. This module models npm's own selection instead, so
// the expected set follows the lockfile and the runner's platform.
//
// THE MODEL (npm 11 arborist, validated against its Diff for six platform and
// selection combinations, both peer modes, and against measured installs).
// Rule 5 follows arborist internals that can change between npm versions, so
// both workflows switch to the repository's packageManager npm (12.0.1)
// before the install; a review re-ran both selections offline with npm
// 12.0.1 and got the same sets.
//  1. Only lockfileVersion 3 is read.
//  2. Tops are the root ('') and every location without a node_modules/
//     segment (workspace folders). A location's parent is the text before its
//     last /node_modules/; node_modules/<name> and every top resolve up to ''.
//  3. A name resolves by walking up from the dependent and taking the first
//     <location>/node_modules/<name> that exists. A link entry stands for its
//     `resolved` target.
//  4. Edges, later types overriding earlier ones for the same name: peer
//     dependencies unless legacy-peer-deps is set (peerOptional when the meta
//     says optional), then dependencies, then optionalDependencies, then
//     devDependencies for tops only. Unresolved names have no edge.
//  5. Every optional:true entry that fails the platform check is inert, with
//     the dependencies only it holds up (arborist's optionalSet and
//     gatherDepSet over the whole lockfile graph).
//  6. The filter set is everything reachable from the selected workspaces
//     over all edges, through dev and inert nodes too.
//  7. Installed: filter-set locations under node_modules/ whose own entry and
//     every node_modules ancestor are in the set, not dev:true and not inert.
//     Engines are ignored; a package npm skipped for its engines would show
//     as missing, which fails closed.
//
// The platform check follows npm-install-checks: os and cpu lists support
// `!name` negation and a lone 'any'; a libc list needs a detected libc.
//
// THE DENY-LIST matches a package by its folder name and by its real name.
// npm installs an alias (`"ts": "npm:typescript@7"`) under the alias folder
// and records the real package in the entry's `name`, in package-lock.json
// and in node_modules/.package-lock.json alike, so both are carried and
// either one being denied fails the check.
//
// Errors are InstallClosureError with a fixed code; messages name a code, a
// fixed configuration key, a line number or a fixed path, never text from a
// file or argv.

import { readFileSync } from "node:fs";

/** Packages that must never be installed in the privileged jobs. */
export const DENIED_PACKAGES = Object.freeze([
  "@electric-sql/pglite",
  "typescript",
  "vitest",
  "vite",
  "jest",
  "ts-node",
  "tsx",
]);

export class InstallClosureError extends Error {
  constructor(code, detail) {
    super(`${code}: ${detail}`);
    this.name = "InstallClosureError";
    this.code = code;
  }
}

const NM = "node_modules/";
const ALLOWED_NPMRC_KEYS = new Set(["legacy-peer-deps", "min-release-age"]);

function byKey(entries) {
  return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The npm settings this check depends on, from the repository's .npmrc text
 * (null when there is none). Only keys known not to change the installed set
 * beyond legacy-peer-deps are accepted; anything else is refused with its line
 * number, so a new setting cannot silently change npm's selection.
 */
export function readNpmConfig(npmrcText) {
  let legacyPeerDeps = false;
  if (npmrcText === null || npmrcText === undefined) return { legacyPeerDeps };
  const lines = String(npmrcText).split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("[")) throw new InstallClosureError("NPMRC_UNSUPPORTED", ".npmrc has a section header");
    const equals = line.indexOf("=");
    const key = (equals === -1 ? line : line.slice(0, equals)).trim();
    if (!ALLOWED_NPMRC_KEYS.has(key)) {
      // Only the line number is reported, never text from the file: a line
      // with no '=' is a key, so a token pasted alone on a line would be
      // echoed if the key were named, and a registry-scoped key
      // (//host/:_authToken) carries a host or credentials in the key itself.
      throw new InstallClosureError("NPMRC_UNSUPPORTED", `.npmrc line ${index + 1} has an unsupported key`);
    }
    // ini semantics: a bare key means true, and an unquoted value ends at an
    // inline comment.
    const value = equals === -1 ? "true" : line.slice(equals + 1).split(/[;#]/)[0].trim();
    if (key === "legacy-peer-deps") {
      if (value !== "true" && value !== "false") {
        throw new InstallClosureError("NPMRC_UNSUPPORTED", ".npmrc key legacy-peer-deps needs true or false");
      }
      legacyPeerDeps = value === "true";
    }
  }
  return { legacyPeerDeps };
}

/**
 * This process's platform as npm-install-checks sees it. Off linux libc is
 * undefined. On linux /usr/bin/ldd decides ('musl', 'glibc', or null for any
 * other content); if it cannot be read, the process report decides.
 */
export function currentPlatform() {
  const os = process.platform;
  const cpu = process.arch;
  if (os !== "linux") return { os, cpu, libc: undefined };
  let libc;
  try {
    const ldd = readFileSync("/usr/bin/ldd", "utf8");
    if (ldd.includes("musl")) libc = "musl";
    else if (ldd.includes("GNU C Library")) libc = "glibc";
    else libc = null;
  } catch {
    libc = null;
    const report = process.report.getReport();
    if (report?.header?.glibcVersionRuntime) libc = "glibc";
    else if (
      Array.isArray(report?.sharedObjects) &&
      report.sharedObjects.some((file) => file.includes("libc.musl-") || file.includes("ld-musl-"))
    ) {
      libc = "musl";
    }
  }
  return { os, cpu, libc };
}

/** npm-install-checks checkList: no negated match, and a match unless every entry is negated. */
function checkList(value, list) {
  const entries = typeof list === "string" ? [list] : list;
  if (entries.length === 1 && entries[0] === "any") return true;
  let negated = 0;
  let match = false;
  for (const entry of entries) {
    if (entry.startsWith("!")) {
      negated += 1;
      if (value === entry.slice(1)) return false;
    } else if (value === entry) {
      match = true;
    }
  }
  return match || negated === entries.length;
}

function platformOk(entry, platform) {
  if (entry.os && !checkList(platform.os, entry.os)) return false;
  if (entry.cpu && !checkList(platform.cpu, entry.cpu)) return false;
  if (entry.libc && !(platform.libc && checkList(platform.libc, entry.libc))) return false;
  return true;
}

/** The location a location resolves up to; null above the root. */
function parentOf(location) {
  if (location === "") return null;
  const index = location.lastIndexOf(`/${NM}`);
  return index === -1 ? "" : location.slice(0, index);
}

/** Whether a location has a node_modules path segment. */
function underNodeModules(location) {
  return location.startsWith(NM) || location.includes(`/${NM}`);
}

function isTop(location) {
  return !underNodeModules(location);
}

/**
 * The packages and workspace links that `npm ci --omit=dev --workspace ...`
 * installs for `workspaces` on `platform`, each map sorted by location.
 */
export function computeInstallClosure(lock, { workspaces, platform, legacyPeerDeps }) {
  if (!isObject(lock) || lock.lockfileVersion !== 3 || !isObject(lock.packages)) {
    throw new InstallClosureError("LOCKFILE_VERSION", "package-lock.json must be lockfileVersion 3 with packages");
  }
  if (!Array.isArray(workspaces) || workspaces.length === 0) {
    throw new InstallClosureError("NO_WORKSPACE", "at least one workspace is required");
  }
  const packages = lock.packages;
  const entryAt = (location) => (Object.hasOwn(packages, location) ? packages[location] : undefined);

  /** { to, link } for a name seen from a location, or null. */
  const resolveFrom = (from, name) => {
    for (let current = from; current !== null; current = parentOf(current)) {
      const candidate = current === "" ? `${NM}${name}` : `${current}/${NM}${name}`;
      const entry = entryAt(candidate);
      if (entry === undefined) continue;
      return entry.link ? { to: entry.resolved, link: candidate } : { to: candidate, link: null };
    }
    return null;
  };

  // Every edge in the lockfile graph: inert marking looks at dependents
  // outside the selection too.
  const edgesOut = new Map();
  const edgesIn = new Map();
  for (const [location, entry] of Object.entries(packages)) {
    if (!isObject(entry) || entry.link) continue;
    const types = new Map();
    if (!legacyPeerDeps) {
      for (const name of Object.keys(entry.peerDependencies ?? {})) {
        types.set(name, entry.peerDependenciesMeta?.[name]?.optional ? "peerOptional" : "peer");
      }
    }
    for (const name of Object.keys(entry.dependencies ?? {})) types.set(name, "prod");
    for (const name of Object.keys(entry.optionalDependencies ?? {})) types.set(name, "optional");
    if (isTop(location)) for (const name of Object.keys(entry.devDependencies ?? {})) types.set(name, "dev");
    const out = [];
    for (const [name, type] of types) {
      const target = resolveFrom(location, name);
      if (target === null || target.to === undefined) continue;
      const edge = { from: location, to: target.to, link: target.link, type };
      out.push(edge);
      if (!edgesIn.has(edge.to)) edgesIn.set(edge.to, []);
      edgesIn.get(edge.to).push(edge);
    }
    edgesOut.set(location, out);
  }

  const inert = new Set();
  for (const [location, entry] of Object.entries(packages)) {
    if (!isObject(entry) || entry.link || entry.optional !== true || inert.has(location)) continue;
    if (platformOk(entry, platform)) continue;
    // optionalSet: walk up through non-optional dependents to the boundary.
    const set = new Set([location]);
    for (const node of set) {
      for (const edge of edgesIn.get(node) ?? []) {
        if (edge.type !== "optional" && edge.type !== "peerOptional") set.add(edge.from);
      }
    }
    // gatherDepSet: everything below, minus anything held up from outside.
    const passes = (edge) => !set.has(edge.to) && !inert.has(edge.from);
    const deps = new Set(set);
    for (const node of deps) for (const edge of edgesOut.get(node) ?? []) if (passes(edge)) deps.add(edge.to);
    let changed = true;
    while (changed && deps.size > 0) {
      changed = false;
      for (const dep of deps) {
        if ((edgesIn.get(dep) ?? []).some((edge) => !deps.has(edge.from) && passes(edge))) {
          deps.delete(dep);
          changed = true;
        }
      }
    }
    for (const dep of deps) inert.add(dep);
  }

  const filter = new Set();
  const stack = [];
  workspaces.forEach((name, index) => {
    const link = typeof name === "string" && name !== "" ? `${NM}${name}` : null;
    const entry = link === null ? undefined : entryAt(link);
    const target = entry?.link ? entry.resolved : undefined;
    if (typeof target !== "string" || !isTop(target) || !isObject(entryAt(target))) {
      throw new InstallClosureError(
        "UNKNOWN_WORKSPACE",
        `workspace ${index + 1} is not a workspace link in package-lock.json`,
      );
    }
    filter.add(link);
    stack.push(target);
  });
  while (stack.length > 0) {
    const location = stack.pop();
    if (filter.has(location)) continue;
    filter.add(location);
    for (const edge of edgesOut.get(location) ?? []) {
      if (edge.link !== null) filter.add(edge.link);
      stack.push(edge.to);
    }
  }

  const kept = (location) => {
    for (let current = location; current !== null && underNodeModules(current); current = parentOf(current)) {
      const entry = entryAt(current);
      if (!filter.has(current) || !isObject(entry) || entry.dev === true || inert.has(current)) return false;
    }
    return true;
  };
  const installed = [];
  const names = [];
  const links = [];
  for (const location of filter) {
    if (!underNodeModules(location) || !kept(location)) continue;
    const entry = entryAt(location);
    if (entry.link) {
      links.push([location, entry.resolved]);
    } else {
      installed.push([location, entry.version ?? null]);
      names.push([location, realName(location, entry)]);
    }
  }
  return { packages: byKey(installed), names: byKey(names), links: byKey(links) };
}

/**
 * What npm recorded in node_modules/.package-lock.json: packages under
 * node_modules/ with their real names, links (workspace folder entries are
 * ignored) and the locations that declare install scripts.
 */
export function readInstalled(hiddenLock) {
  if (!isObject(hiddenLock) || !isObject(hiddenLock.packages)) {
    throw new InstallClosureError("BAD_HIDDEN_LOCKFILE", "node_modules/.package-lock.json has no packages map");
  }
  const packages = [];
  const names = [];
  const links = [];
  const installScripts = [];
  for (const [location, entry] of Object.entries(hiddenLock.packages)) {
    if (!underNodeModules(location)) continue;
    if (!isObject(entry) || (entry.name !== undefined && typeof entry.name !== "string")) {
      throw new InstallClosureError("BAD_HIDDEN_LOCKFILE", "node_modules/.package-lock.json has a malformed entry");
    }
    if (entry.link === true) {
      if (typeof entry.resolved !== "string") {
        throw new InstallClosureError("BAD_HIDDEN_LOCKFILE", "node_modules/.package-lock.json has a link without a target");
      }
      links.push([location, entry.resolved]);
      continue;
    }
    if (typeof entry.version !== "string") {
      throw new InstallClosureError("BAD_HIDDEN_LOCKFILE", "node_modules/.package-lock.json has an entry without a version");
    }
    packages.push([location, entry.version]);
    names.push([location, realName(location, entry)]);
    if (entry.hasInstallScript) installScripts.push(location);
  }
  return {
    packages: byKey(packages),
    names: byKey(names),
    links: byKey(links),
    installScripts: installScripts.sort(),
  };
}

/** The folder name of a location: the text after its last node_modules/. */
function packageName(location) {
  return location.slice(location.lastIndexOf(NM) + NM.length);
}

/** The package a lockfile entry holds: its recorded name for an alias, else its folder name. */
function realName(location, entry) {
  return typeof entry.name === "string" && entry.name !== "" ? entry.name : packageName(location);
}

/**
 * The differences between the expected closure and what npm installed. A
 * path is denied when its folder name, or the real name either side records
 * for it (an npm alias), is on DENIED_PACKAGES.
 */
export function compareClosure(expected, installed) {
  const want = expected.packages ?? {};
  const have = installed.packages ?? {};
  const extra = Object.keys(have).filter((path) => !Object.hasOwn(want, path)).sort();
  const missing = Object.keys(want).filter((path) => !Object.hasOwn(have, path)).sort();
  const drift = Object.keys(want)
    .filter((path) => Object.hasOwn(have, path) && have[path] !== want[path])
    .sort()
    .map((path) => ({ path, expected: want[path], actual: have[path] }));

  const deniedNames = new Set(DENIED_PACKAGES);
  const everyPath = new Set([
    ...Object.keys(want),
    ...Object.keys(have),
    ...Object.keys(expected.links ?? {}),
    ...Object.keys(installed.links ?? {}),
  ]);
  const namesOf = (path) => [packageName(path), expected.names?.[path], installed.names?.[path]];
  const denied = [...everyPath].filter((path) => namesOf(path).some((name) => deniedNames.has(name))).sort();

  const wantLinks = expected.links ?? {};
  const haveLinks = installed.links ?? {};
  const linkMismatch = [...new Set([...Object.keys(wantLinks), ...Object.keys(haveLinks)])]
    .filter(
      (path) => !Object.hasOwn(wantLinks, path) || !Object.hasOwn(haveLinks, path) || wantLinks[path] !== haveLinks[path],
    )
    .sort();

  const installScripts = [...(installed.installScripts ?? [])].sort();
  const ok =
    extra.length === 0 &&
    missing.length === 0 &&
    drift.length === 0 &&
    denied.length === 0 &&
    installScripts.length === 0 &&
    linkMismatch.length === 0;
  return { ok, extra, missing, drift, denied, installScripts, linkMismatch };
}
