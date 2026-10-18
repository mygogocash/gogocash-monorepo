// Contract: API runtime can resolve `react` for @react-email/render.
//
// After #1005 the lockfile nested react under apps/api/node_modules while
// @react-email/render stayed at the root. Node resolves peers from the
// requiring package's walk — boot crashed with MODULE_NOT_FOUND before
// /health bound. Root package.json must hoist react (+ react-dom), and the
// API Dockerfile keeps a symlink fallback if npm nests again.
// knip.json ignoreDependencies lists react/react-dom — root has no import graph.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("root package.json > declares react + react-dom for API react-email peers", () => {
  // The root copy must be the same React the workspaces pin: a root left on an
  // older React than the app puts two copies in the app's render tests (the
  // 2026-10-18 React 19.3 move), and the hoisted copy is what the API resolves.
  const read = (path) => JSON.parse(readFileSync(resolve(repoRoot, path), "utf8"));
  const pkg = read("package.json");
  for (const workspace of ["apps/api/package.json", "apps/app/package.json"]) {
    const deps = read(workspace).dependencies ?? {};
    assert.ok(pkg.dependencies?.react, "root must declare react");
    assert.equal(pkg.dependencies.react, deps.react, `root react matches ${workspace}`);
    assert.equal(pkg.dependencies?.["react-dom"], deps["react-dom"], `root react-dom matches ${workspace}`);
  }
});

test("lockfile > hoists react to node_modules/react", () => {
  const lock = JSON.parse(readFileSync(resolve(repoRoot, "package-lock.json"), "utf8"));
  assert.ok(
    lock.packages?.["node_modules/react"]?.version,
    "react must be hoisted to root node_modules for @react-email/render",
  );
});

test("API Dockerfile > keeps symlink fallback when react is nested under apps/api", () => {
  const dockerfile = readFileSync(resolve(repoRoot, "apps/api/Dockerfile"), "utf8");
  assert.match(dockerfile, /ln -s \.\.\/apps\/api\/node_modules\/react/);
  assert.match(dockerfile, /@react-email\/render/);
});

test("API Dockerfile > runtime drops root while keeping uploads writable", () => {
  const dockerfile = readFileSync(resolve(repoRoot, "apps/api/Dockerfile"), "utf8");
  assert.match(dockerfile, /chown -R node:node \/app\/apps\/api\/uploads/);
  assert.match(dockerfile, /mkdir -p \/app\/apps\/api\/\.e2e/);
  assert.match(dockerfile, /^USER node$/m);
  assert.ok(
    dockerfile.indexOf("USER node") < dockerfile.lastIndexOf("CMD "),
    "the final process must run after privileges are dropped",
  );
});

test("admin package.json > keeps FullCalendar on v6 (v7 needs temporal-polyfill)", () => {
  const pkg = JSON.parse(
    readFileSync(resolve(repoRoot, "apps/admin/package.json"), "utf8"),
  );
  // FullCalendar was removed entirely when the TailAdmin template routes were
  // deleted (#1611) — the only consumer was the demo `calendar` page. The guard
  // still matters: it must stay ABSENT or, if ever reintroduced, be v6. v7
  // requires temporal-polyfill, which is why this test exists at all.
  //
  // Absence is asserted rather than the pin being deleted, so reintroducing
  // FullCalendar at v7 still trips this rather than passing silently.
  for (const name of ["@fullcalendar/core", "@fullcalendar/react"]) {
    const pinned = pkg.dependencies[name];
    if (pinned !== undefined) {
      assert.match(String(pinned), /^[\^~]?6\./);
    }
  }
  // apexcharts moved to v7 (revenue-based license: free under $2M ARR).
  // The pin stays — a major bump here should be a deliberate edit, not a
  // silent one — but it tracks the version main actually ships.
  assert.match(String(pkg.dependencies.apexcharts), /^[\^~]?7\./);
});
