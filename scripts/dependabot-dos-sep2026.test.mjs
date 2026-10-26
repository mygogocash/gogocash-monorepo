// Dependabot Sep 2026 DoS batch — tracking contract, not a fix.
//
// WHY THIS EXISTS
//
// Four moderate Dependabot alerts are open whose patches cannot land today.
// Each was verified by hand on 2026-09-04 (see PR body for the evidence); this
// suite pins the current tree state and turns every unblock condition into a CI
// failure, so the bump happens mechanically instead of by rediscovery.
// Follows the scripts/image-size-reachability.test.mjs precedent.
//
//   #93 decode-uri-component DoS (GHSA-vcc3-ghjq-m6fr, CVE-2026-45822)
//       Tree: 0.2.2 via query-string 7.1.3 via expo-router 57.0.17.
//       Patch 0.5.0 is ESM-only ("type": "module", default-export only) while
//       query-string@7 does CJS `require()` and calls the result directly.
//       Verified: require() returns {__esModule, default} and the call throws
//       "not a function". A global override breaks expo-router URL parsing at
//       runtime. The safe fix needs query-string 9.5.x + expo-router support;
//       expo-router 57 and the 58 canaries still pin ^7.1.3. No override.
//       Resolved 2026-10-18: expo-router 58.0.17 (Expo SDK 58 stable) dropped
//       query-string, so neither it nor decode-uri-component is in the tree.
//
//   #95 qs array-limit bypass (GHSA-x5fp-wj9c-mxmx, CVE-2026-82562) and
//   #94 qs isBuffer DoS (GHSA-4mjr-xmp4-gh2g, CVE-2026-82417)
//       Tree: single deduped copy 6.15.3 (nested body-parser ~6.15.1 ranges
//       dedupe onto it). Patch 6.16.0 is CJS and compatible — the fix is one
//       `"qs": "6.16.0"` root override — but 6.16.0 was published
//       2026-08-29T23:50:15Z and `.npmrc min-release-age=7` refuses it
//       (verified: npm 12 ETARGET "No matching version found ... with a date
//       before 8/28/2026"). Do NOT weaken the hold to get under it. The
//       time-boxed test below goes red after QS_HOLD_EXPIRES_AT until the bump
//       lands. Reachability is low meanwhile: no direct qs/query-string
//       imports in app source, no `comma: true` (bypass needs it), no
//       `plainObjects`/`allowPrototypes` + parse->stringify round-trip
//       (isBuffer needs them); body-parser uses defaults.
//
//   #98 stream-json O(depth^2) DoS (GHSA-528h-pc64-c93x, CVE-2026-71429)
//       Was: 1.9.1 via firebase-tools ^1.7.3 (devDependency of apps/admin);
//       patch 3.5.0 is ESM-only and renames filters/Pick -> filters/pick.js.
//       Unblocked 2026-10-16: firebase-tools 15.33.0 declares
//       stream-json ^3.6.0 + stream-chain ^4.2.5 itself, so the patched 3.x
//       line lands through its own range. Still no global override.
//
// Zero-dependency `node:test` so Depot can run it before `npm ci`.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// qs 6.16.0 publish time + the seven-day `.npmrc min-release-age` hold.
const QS_HOLD_EXPIRES_AT = Date.parse("2026-09-05T23:50:15Z");

function read(rel) {
  return readFileSync(resolve(repoRoot, rel), "utf8");
}

function lockPackages() {
  return JSON.parse(read("package-lock.json")).packages ?? {};
}

function manifest() {
  return JSON.parse(read("package.json"));
}

function parseVersion(raw) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(raw ?? "");
  assert.ok(match, `unparseable version ${JSON.stringify(raw)}`);
  return match.slice(1, 4).map(Number);
}

function compareVersions(a, b) {
  const [aa, bb] = [parseVersion(a), parseVersion(b)];
  for (let i = 0; i < 3; i += 1) {
    if (aa[i] !== bb[i]) return aa[i] - bb[i];
  }
  return 0;
}

function copies(packages, name) {
  const suffix = `node_modules/${name}`;
  return Object.entries(packages)
    .filter(([path]) => path === suffix || path.endsWith(`/${suffix}`))
    .map(([path, meta]) => ({ path, version: meta.version }));
}

// npm hoisting is not a contract. This lockfile already nests 18 names with no
// root copy (recharts is the same shape as firebase-tools: sole declarer
// apps/admin, children hoisted), so indexing `packages["node_modules/<name>"]`
// reports a false "moved off" the day npm relocates a parent whose declared
// range never changed. Read every copy instead, and pin the range on all of them.
function declaredRanges(packages, name, dependency) {
  const found = copies(packages, name);
  assert.ok(found.length >= 1, `${name} must remain in the lockfile`);
  return found.map((copy) => ({
    path: copy.path,
    range: packages[copy.path]?.dependencies?.[dependency],
  }));
}

function versionsOf(packages, name) {
  return copies(packages, name).map((copy) => copy.version);
}

test("qs > single deduped copy tracks the release-age clock (Dependabot #94/#95)", () => {
  const packages = lockPackages();
  const found = copies(packages, "qs");
  assert.equal(found.length, 1, "qs must stay a single deduped copy");

  if (Date.now() <= QS_HOLD_EXPIRES_AT) {
    assert.equal(
      found[0].version,
      "6.15.3",
      "qs hold is still active — keep 6.15.3, do not weaken min-release-age",
    );
    assert.equal(
      Object.hasOwn(manifest().overrides ?? {}, "qs"),
      false,
      "no qs override while the hold refuses 6.16.0 (npm ETARGET)",
    );
  } else {
    const override = manifest().overrides?.qs;
    assert.ok(
      override !== undefined && compareVersions(override, "6.16.0") >= 0,
      `qs hold cleared 2026-09-05T23:50Z: the root qs override must exist and be >= 6.16.0 (GHSA-x5fp-wj9c-mxmx / GHSA-4mjr-xmp4-gh2g), found ${JSON.stringify(override)}`,
    );
    assert.ok(
      compareVersions(found[0].version, "6.16.0") >= 0,
      `qs hold cleared — lockfile still at ${found[0].version}, regenerate package-lock.json`,
    );
  }
});

// body-parser 2.4.0 declares qs ^6.16.1, so a root qs override below 6.16.1
// leaves that edge unsatisfied. This is a floor, not an exact pin, so a later
// qs release does not require editing this test.
test("qs > root override is >= 6.16.1, the floor body-parser 2.4.0 declares", () => {
  const override = manifest().overrides?.qs;
  assert.ok(
    override !== undefined && compareVersions(override, "6.16.1") >= 0,
    `root qs override must be >= 6.16.1 (body-parser 2.4.0 requires ^6.16.1), found ${JSON.stringify(override)}`,
  );
});

test("decode-uri-component > the vulnerable CJS chain is gone and needs no global override (Dependabot #93)", () => {
  const packages = lockPackages();
  // expo-router 58.0.17 no longer depends on query-string, which carried the
  // only decode-uri-component copy (0.2.2). A 0.2.x copy coming back means a
  // new parent pulled the vulnerable line in: re-derive the fix, never force 0.5.0.
  for (const version of versionsOf(packages, "decode-uri-component")) {
    assert.ok(
      compareVersions(version, "0.5.0") >= 0,
      `decode-uri-component ${version} is back below the patched 0.5.0 (GHSA-vcc3-ghjq-m6fr) — find the new parent`,
    );
  }
  for (const { path, range } of declaredRanges(
    packages,
    "expo-router",
    "query-string",
  )) {
    assert.equal(
      range,
      undefined,
      `expo-router at ${path} depends on query-string (${range}) again — re-check the decode-uri-component chain`,
    );
  }
  assert.equal(
    Object.hasOwn(manifest().overrides ?? {}, "decode-uri-component"),
    false,
    "no decode-uri-component override: 0.5.0 require()s to a namespace under query-string@7 and breaks expo-router URL parsing",
  );
});

test("stream-json > no global major override; firebase-tools is on the patched 3.x line (Dependabot #98)", () => {
  const packages = lockPackages();
  // Unblocked 2026-10-16: firebase-tools 15.33.0 itself moved to
  // stream-json ^3.6.0 + stream-chain ^4.2.5, so the tree now carries the
  // patched 3.x line through firebase-tools' own declared range — still
  // with no global override forcing it.
  for (const version of versionsOf(packages, "stream-json")) {
    assert.ok(
      compareVersions(version, "3.5.0") >= 0,
      `stream-json ${version} is below the patched 3.5.0 floor (GHSA-528h-pc64-c93x) — firebase-tools must stay on its ^3.6.0 line`,
    );
  }
  for (const { path, range } of declaredRanges(
    packages,
    "firebase-tools",
    "stream-json",
  )) {
    assert.equal(
      range,
      "^3.6.0",
      `firebase-tools at ${path} moved off stream-json ^3.6.0 — re-derive the fix (3.x renames filters/Pick and needs stream-chain 4)`,
    );
  }
  assert.equal(
    Object.hasOwn(manifest().overrides ?? {}, "stream-json"),
    false,
    "no stream-json override: 3.x breaks firebase-tools CJS filters/Pick requires",
  );
  const admin = JSON.parse(read("apps/admin/package.json"));
  assert.equal(admin.devDependencies?.["firebase-tools"] !== undefined, true);
  assert.equal(admin.dependencies?.["firebase-tools"], undefined);
  for (const workspace of ["apps/api", "apps/app"]) {
    let pkg;
    try {
      pkg = JSON.parse(read(`${workspace}/package.json`));
    } catch {
      continue;
    }
    for (const field of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
    ]) {
      assert.equal(
        pkg[field]?.["firebase-tools"],
        undefined,
        `${workspace} ${field} must not depend on firebase-tools (stream-json stays dev-only via apps/admin)`,
      );
    }
  }
});

function srcDirs() {
  const dirs = [];
  for (const scope of ["apps", "packages"]) {
    let entries;
    try {
      entries = readdirSync(resolve(repoRoot, scope));
    } catch {
      continue;
    }
    for (const entry of entries) {
      const src = resolve(repoRoot, scope, entry, "src");
      try {
        if (statSync(src).isDirectory()) dirs.push(src);
      } catch {
        /* workspace without src — skip */
      }
    }
  }
  return dirs;
}

function walkFiles(dir, out) {
  for (const entry of readdirSync(dir)) {
    const full = resolve(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkFiles(full, out);
    } else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

test("app source keeps no direct risky usage of the flagged packages", () => {
  const hits = [];
  for (const dir of srcDirs()) {
    for (const file of walkFiles(dir, [])) {
      const source = readFileSync(file, "utf8");
      const patterns = [
        /from\s+['"]qs['"]/,
        /require\(\s*['"]qs['"]\s*\)/,
        /from\s+['"]query-string['"]/,
        /require\(\s*['"]query-string['"]\s*\)/,
        /from\s+['"]stream-json/,
        /require\(\s*['"]stream-json/,
        /comma\s*:\s*true/,
        /plainObjects\s*:\s*true/,
        /allowPrototypes\s*:\s*true/,
      ];
      for (const pattern of patterns) {
        if (pattern.test(source)) {
          hits.push(`${file.slice(repoRoot.length + 1)} matches ${pattern}`);
        }
      }
    }
  }
  assert.deepEqual(
    hits,
    [],
    "new direct qs/query-string/stream-json usage (or comma/plainObjects/allowPrototypes opt-ins) changes the Sep 2026 DoS reachability analysis — re-derive it",
  );
});
