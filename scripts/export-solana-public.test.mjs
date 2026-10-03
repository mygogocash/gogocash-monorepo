import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ALLOWLIST,
  AREAS,
  DENYLIST,
  EXPORTED_EXTENSIONS,
  PUBLIC_PACKAGE_NAME,
  REVIEWED_SUBJECTS,
  RISKY_SUBJECT,
  SCANNER_SKIPPED_DIRS,
  STRICT_GITLEAKS_CONFIG,
  areaOf,
  caseFoldCollisions,
  classifyCommits,
  evaluateGitleaks,
  evaluateHiddenCode,
  isSafeRelativePath,
  isSolanaTrack,
  isUpstreamGitleaksSkipped,
  main,
  mapSourcePath,
  parseCliArgs,
  parseGitLog,
  parseLsTree,
  reviewedSubjectProblems,
  runCommand,
  selectEntries,
  stripRefs,
} from "./export-solana-public.mjs";

/*
 * Every export test reads throwaway git repos built in os.tmpdir(): no
 * network, and the scanner runner is injected. The real monorepo is read only
 * for its gitleaks configs, scripts/check-hidden-code.mjs, and the one check
 * that the strict config's allowlisted values are really in the exported
 * paths. Tests that run the real gitleaks binary skip when it is not on PATH.
 */

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HAS_GITLEAKS = spawnSync("gitleaks", ["version"], { encoding: "utf8" }).status === 0;
const NO_GITLEAKS = HAS_GITLEAKS ? false : "gitleaks is not on PATH";

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");
const shaShort = (sha) => sha.slice(0, 12);
const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "export-solana-public-test-")));
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

const ISOLATED_GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  // No personal excludes file (~/.config/git/ignore) may hide fixture files.
  XDG_CONFIG_HOME: path.join(tmpRoot, "xdg-config"),
};
const FIXED_DATE = "2026-09-25T08:00:00Z";

// No background auto-maintenance or gc: a detached `git maintenance --auto`
// after a fixture commit writes and removes .git/objects/maintenance.lock
// while a snapshot is walking the tree (seen in CI).
const NO_AUTO_MAINTENANCE = ["-c", "maintenance.auto=false", "-c", "gc.auto=0"];

function fixtureGit(repo, args, date, input) {
  return execFileSync("git", [...NO_AUTO_MAINTENANCE, ...args], {
    cwd: repo,
    env: date
      ? { ...ISOLATED_GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
      : ISOLATED_GIT_ENV,
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  }).toString();
}

function writeFiles(root, files) {
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

function commit(repo, date, subject, files) {
  writeFiles(repo, files);
  fixtureGit(repo, ["add", "-A"]);
  fixtureGit(repo, ["commit", "-q", "--no-verify", "--allow-empty", "-m", subject], date);
  return fixtureGit(repo, ["rev-parse", "HEAD"]).trim();
}

function initRepo(dirOrName) {
  const repo = path.isAbsolute(dirOrName) ? dirOrName : path.join(tmpRoot, dirOrName);
  fs.mkdirSync(repo, { recursive: true });
  fixtureGit(repo, ["init", "-q", "-b", "main"]);
  return repo;
}

const publishOriginMain = (repo, rev = "HEAD") =>
  fixtureGit(repo, ["update-ref", "refs/remotes/origin/main", fixtureGit(repo, ["rev-parse", rev]).trim()]);

const hashBlob = (repo, content) =>
  fixtureGit(repo, ["hash-object", "-w", "--stdin"], undefined, content).trim();

const MINIMAL_PUBLIC_GITLEAKS = "title = \"fixture public config\"\n[extend]\nuseDefault = true\n";

/** A fake gogocash-public checkout: a git repo with one clean commit. */
function makePublicCheckout(
  dirOrName,
  {
    anchor = true,
    programs = true,
    contract = true,
    packageName = PUBLIC_PACKAGE_NAME,
    gitleaksConfig = MINIMAL_PUBLIC_GITLEAKS,
    gitRepo = true,
    files = {},
  } = {},
) {
  const out = path.isAbsolute(dirOrName) ? dirOrName : path.join(tmpRoot, dirOrName);
  fs.mkdirSync(out, { recursive: true });
  if (anchor) fs.writeFileSync(path.join(out, "Anchor.toml"), "[programs.devnet]\n");
  if (programs) writeFiles(out, { "programs/gogocash_cashback/src/lib.rs": "// program\n" });
  if (contract) writeFiles(out, { "docs/CONTRACT.md": "# contract\n" });
  if (packageName !== null) {
    writeFiles(out, { "package.json": `${JSON.stringify({ name: packageName, private: true })}\n` });
  }
  if (gitleaksConfig !== null) writeFiles(out, { ".gitleaks.toml": gitleaksConfig });
  writeFiles(out, { "README.md": "# public\n", ...files });
  if (gitRepo) {
    fixtureGit(out, ["init", "-q", "-b", "main"]);
    fixtureGit(out, ["add", "-A"]);
    fixtureGit(out, ["commit", "-q", "--no-verify", "-m", "public"], FIXED_DATE);
  }
  return out;
}

/** Commit whatever the export (or a test) left in a public checkout. */
function commitPublic(out, subject = "export") {
  fixtureGit(out, ["add", "-A"]);
  fixtureGit(out, ["commit", "-q", "--no-verify", "--allow-empty", "-m", subject], FIXED_DATE);
}

/** A public checkout that already holds a committed export, for "untouched" checks. */
function makePopulatedCheckout(name) {
  return makePublicCheckout(name, {
    files: {
      "mobile/src/solana/keep.ts": "export const keep = 1;\n",
      "api/src/withdraw/solana/keep.ts": "export const keep = 2;\n",
      "EXPORT.json": "{\"previous\": true}\n",
      "DISCLOSURE.md": "# previous\n",
    },
  });
}

const CRLF_AND_BINARY = Buffer.from([0x63, 0x6f, 0x6e, 0x73, 0x74, 0x0d, 0x0a, 0x00, 0xff, 0xfe, 0x0d, 0x0a]);
const DENIED_SOURCE = "apps/api/src/withdraw/solana/solana-admin.controller.spec.ts";
const DENIED_MARKER = "ADMIN_SESSION_INTERNALS_MARKER";

// Subjects that must never reach DISCLOSURE.md or stdout.
const SECRET_SUBJECTS = [
  "chore: baseline before the window with codename AURORA",
  "fix(api): contain the security incident #2785 fallout",
  "chore: rotate the internal keys runbook",
  "refactor(app): tidy shared helpers",
];

let repo;
let headSha;
let preWindowSha;

before(() => {
  repo = initRepo("monorepo");
  commit(repo, "2026-09-01T10:00:00Z", SECRET_SUBJECTS[0], {
    "apps/app/src/legacy.ts": "export const legacy = 1;\n",
    "package.json": "{}\n",
  });
  // 30 minutes before the window opens (00:00 UTC): exported, never listed.
  preWindowSha = commit(repo, "2026-09-13T23:30:00Z", "feat: solana pre-window spike", {
    "apps/app/src/solana/spike.ts": "export const spike = true;\n",
  });
  commit(repo, "2026-09-14T00:30:00Z", "feat(app): solana withdraw panel (#99)", {
    "apps/app/src/solana/a.ts": "export const a = 'committed';\n",
    "apps/app/src/solana/crlf.ts": CRLF_AND_BINARY,
    "apps/app/src/withdraw/solana/b.ts": "export const b = 2;\n",
    "apps/app/src/screens/customerMoneyAction/SolanaWalletWithdrawPanel.tsx": "export default null;\n",
    "apps/app/src/screens/customerMoneyAction/Other.tsx": "export default 'not exported';\n",
    "apps/api/src/withdraw/solana/c.ts": "export const c = 3;\n",
    "apps/api/src/withdraw/solana/schemas/d.ts": "export const d = 4;\n",
    [DENIED_SOURCE]: `export const marker = '${DENIED_MARKER}';\n`,
    "apps/api/src/withdraw/other.ts": "export const other = 'not exported';\n",
    "apps/api/src/withdraw/solana-old/x.ts": "export const trap = 'not exported';\n",
    "apps/app/src/withdraw/solanaLegacy.ts": "export const trap = 'not exported';\n",
  });
  commit(repo, "2026-09-15T08:00:00Z", SECRET_SUBJECTS[1], {
    "apps/api/src/auth/guard.ts": "export const guard = true;\n",
  });
  commit(repo, "2026-09-16T08:00:00Z", "feat: wire the payout vault", {
    "packages/solana-cashback/src/vault.ts": "export const vault = 1;\n",
  });
  commit(repo, "2026-09-17T08:00:00Z", SECRET_SUBJECTS[2], {
    "packages/money/src/index.ts": "export const money = 1;\n",
    "scripts/tool.mjs": "export {};\n",
    "docs/note.md": "# note\n",
    ".github/workflows/ci.yml": "name: ci\n",
    "README.md": "# monorepo\n",
    "package.json": "{\"private\": true}\n",
    "infra/main.tf": "# infra\n",
  });
  commit(repo, "2026-09-18T08:00:00Z", SECRET_SUBJECTS[3], {
    "apps/app/src/solanaHelpers.ts": "export const helper = 1;\n",
    "apps/admin/src/page.tsx": "export default null;\n",
  });
  commit(repo, "2026-09-19T08:00:00Z", "docs: Seeker runbook (#12) (#34)", {
    "docs/seeker.md": "# seeker\n",
  });
  // Solana-track by subject only: SOLANA_ is bounded by "_", not a letter.
  commit(repo, "2026-09-20T08:00:00Z", "chore(api): read SOLANA_RPC_URL from config (#50)", {
    "apps/api/src/config/env.ts": "export const env = 1;\n",
  });
  // Solana-track by path only: scripts/solana-*.
  commit(repo, "2026-09-21T08:00:00Z", "chore: tidy the preview env generator", {
    "scripts/solana-preview-env.mjs": "export {};\n",
  });
  headSha = commit(repo, "2026-09-22T08:00:00Z", "feat(api): #41 payout rows (#42, #43)", {
    "apps/api/src/withdraw/solana/rows.ts": "export const rows = [];\n",
  });
  publishOriginMain(repo);

  // Working-tree state after the last commit: none of it may be exported.
  fs.appendFileSync(path.join(repo, "apps/app/src/solana/a.ts"), "// LOCAL EDIT\n");
  writeFiles(repo, { "apps/app/src/solana/untracked.ts": "export const untracked = 1;\n" });
  fs.writeFileSync(path.join(repo, "apps/api/src/withdraw/solana/c.ts"), "export const c = 'staged';\n");
  fixtureGit(repo, ["add", "apps/api/src/withdraw/solana/c.ts"]);
});

/**
 * A small source repo: one base commit, then a second commit that adds
 * `files` and whatever `index(repo)` stages; origin/main is the result.
 */
function makeSourceRepo(name, { subject = "feat: solana change", files = {}, index } = {}) {
  const source = initRepo(name);
  fixtureGit(source, ["config", "core.ignorecase", "false"]);
  commit(source, "2026-09-20T08:00:00Z", "feat: solana base", {
    "apps/app/src/solana/a.ts": "export const a = 1;\n",
    "apps/api/src/withdraw/solana/c.ts": "export const c = 3;\n",
  });
  writeFiles(source, files);
  fixtureGit(source, ["add", "-A"]);
  index?.(source);
  fixtureGit(source, ["commit", "-q", "--no-verify", "--allow-empty", "-m", subject], "2026-09-21T08:00:00Z");
  publishOriginMain(source);
  return source;
}

const cleanScanner = (calls = []) => (command, args, options) => {
  calls.push({ command, args, options });
  if (command === "gitleaks") return { status: 0, stdout: "[]\n", stderr: "", error: null };
  return { status: 0, stdout: "check-hidden-code: clean.\n", stderr: "", error: null };
};

function runExport(argv, deps = {}) {
  let out = "";
  let err = "";
  const status = main(argv, {
    repo,
    run: cleanScanner(),
    stdout: (text) => {
      out += text;
    },
    stderr: (text) => {
      err += text;
    },
    ...deps,
  });
  return { status, stdout: out, stderr: err };
}

/**
 * Every file under dir (the .git directory included), relative path -> bytes
 * or link target. Git's transient *.lock files are skipped: they are not state.
 */
function snapshot(dir) {
  const files = {};
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const key = path.relative(dir, full).split(path.sep).join("/");
      if (entry.name.endsWith(".lock")) continue;
      if (entry.isSymbolicLink()) files[key] = `-> ${fs.readlinkSync(full)}`;
      else if (entry.isDirectory()) walk(full);
      else files[key] = fs.readFileSync(full);
    }
  };
  walk(dir);
  return files;
}

/** What the export writes: mobile/, api/, EXPORT.json and DISCLOSURE.md. */
function exportedFiles(out) {
  return Object.fromEntries(
    Object.entries(snapshot(out)).filter(
      ([file]) =>
        file.startsWith("mobile/") ||
        file.startsWith("api/") ||
        file === "EXPORT.json" ||
        file === "DISCLOSURE.md",
    ),
  );
}

const EXPECTED_EXPORT = [
  "api/README.md",
  "api/src/withdraw/solana/c.ts",
  "api/src/withdraw/solana/rows.ts",
  "api/src/withdraw/solana/schemas/d.ts",
  "mobile/README.md",
  "mobile/src/screens/customerMoneyAction/SolanaWalletWithdrawPanel.tsx",
  "mobile/src/solana/a.ts",
  "mobile/src/solana/crlf.ts",
  "mobile/src/solana/spike.ts",
  "mobile/src/withdraw/solana/b.ts",
];

describe("pure helpers", () => {
  test("mapSourcePath maps the allowlist and nothing else", () => {
    assert.equal(mapSourcePath("apps/app/src/solana/x/y.ts"), "mobile/src/solana/x/y.ts");
    assert.equal(mapSourcePath("apps/app/src/withdraw/solana/z.ts"), "mobile/src/withdraw/solana/z.ts");
    assert.equal(
      mapSourcePath("apps/app/src/screens/customerMoneyAction/SolanaWalletWithdrawPanel.tsx"),
      "mobile/src/screens/customerMoneyAction/SolanaWalletWithdrawPanel.tsx",
    );
    assert.equal(mapSourcePath("apps/api/src/withdraw/solana/a/b.ts"), "api/src/withdraw/solana/a/b.ts");
    for (const outside of [
      "apps/app/src/solanaHelpers.ts",
      "apps/app/src/solana",
      "apps/app/src/withdraw/solanaLegacy.ts",
      "apps/app/src/screens/customerMoneyAction/Other.tsx",
      "apps/app/src/screens/customerMoneyAction/SolanaWalletWithdrawPanel.test.tsx",
      "apps/api/src/withdraw/solana-old/x.ts",
      "apps/api/src/withdraw/other.ts",
      "packages/solana-cashback/src/vault.ts",
      "x/apps/app/src/solana/a.ts",
    ]) {
      assert.equal(mapSourcePath(outside), null, outside);
    }
    assert.equal(ALLOWLIST.length, 4);
  });

  test("every DENYLIST entry is an exact allowlisted path with a reason", () => {
    assert.ok(DENYLIST.some(({ source }) => source === DENIED_SOURCE));
    for (const { source, reason } of DENYLIST) {
      assert.notEqual(mapSourcePath(source), null, `${source} is not on the allowlist`);
      assert.doesNotMatch(source, /[*?]/, `${source} must be an exact path`);
      assert.ok(typeof reason === "string" && reason.length > 10, `${source} needs a reason`);
    }
  });

  test("isSafeRelativePath rejects traversal and absolute paths", () => {
    assert.equal(isSafeRelativePath("mobile/src/a.ts"), true);
    for (const bad of ["", "/abs", "a/../b", "a/./b", "a//b", "a\\b", "..", "a/", "a\0b"]) {
      assert.equal(isSafeRelativePath(bad), false, JSON.stringify(bad));
    }
  });

  test("selectEntries applies the allowlist, then the denylist, then the safety checks", () => {
    const blob = (file, mode = "100644", type = "blob") => ({ mode, type, sha: "0".repeat(40), size: 1, path: file });
    const { entries, withheld, problems } = selectEntries([
      blob("apps/app/src/solana/ok.ts"),
      blob("apps/app/src/legacy.ts"),
      blob(DENIED_SOURCE, "120000"),
      blob("apps/app/src/solana/.."),
      blob("apps/app/src/solana/a\\b.ts"),
      blob("apps/app/src/solana/.git/config"),
      blob("apps/app/src/solana/Coverage/x.ts"),
      blob("apps/app/src/solana/sub/.gitleaksignore"),
      blob("apps/app/src/solana/x.gitleaks.toml"),
      blob("apps/app/src/solana/link.ts", "120000"),
      blob("apps/app/src/solana/sub", "160000", "commit"),
      blob("apps/app/src/solana/run.sh", "100755"),
    ]);
    assert.deepEqual(entries.map((entry) => entry.target), ["mobile/src/solana/ok.ts"]);
    // A denied path is withheld without any check: it never leaves.
    assert.deepEqual(withheld, [{ path: mapSourcePath(DENIED_SOURCE), source_path: DENIED_SOURCE }]);
    assert.deepEqual(problems, [
      "apps/app/src/solana/..: unsafe path",
      "apps/app/src/solana/a\\b.ts: unsafe path",
      "apps/app/src/solana/.git/config: has a .git/ segment, which check-hidden-code --dir does not walk",
      "apps/app/src/solana/Coverage/x.ts: has a Coverage/ segment, which check-hidden-code --dir does not walk",
      "apps/app/src/solana/sub/.gitleaksignore: is a gitleaks control file, which would steer the scan of the export",
      "apps/app/src/solana/x.gitleaks.toml: is a gitleaks control file, which would steer the scan of the export",
      "apps/app/src/solana/link.ts: not a regular file (mode 120000); refusing to export it",
      "apps/app/src/solana/sub: not a regular file (mode 160000); refusing to export it",
      "apps/app/src/solana/run.sh: mode 100755; only 100644 regular files are exported",
    ]);
  });

  test("selectEntries refuses extensions outside EXPORTED_EXTENSIONS and paths gitleaks' upstream allowlist skips", () => {
    const blob = (file) => ({ mode: "100644", type: "blob", sha: "0".repeat(40), size: 1, path: file });
    assert.deepEqual(EXPORTED_EXTENSIONS, [".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".md"]);
    const accepted = EXPORTED_EXTENSIONS.map((extension) => `apps/app/src/solana/ok${extension}`);
    const refusedExtensions = ["logo.svg", "blob.bin", "icon.png", "noext", "a.TS", "a.ts.map", "yarn.lock"];
    const refusedPaths = [
      "package-lock.json",
      "npm-shrinkwrap.json",
      "javascript.json",
      "bootstrap.js",
      "plotlyChart.js",
      "jquery-ui.min.js",
      "vendor/github.com/x.ts",
      "bower_components/x.ts",
      "env/lib/x.ts",
      "venv/lib64/x.js",
      "lib/python3.11/site-packages/x.ts",
      "foo-1.0.dist-info/x.json",
      "verification-metadata.xml.ts",
      "DatabaseXrefactorlog.ts",
      "gitleaks.toml.d/x.ts",
      "x.gitleaks.toml.ts",
    ];
    const { entries, problems } = selectEntries([
      ...accepted.map(blob),
      ...[...refusedExtensions, ...refusedPaths].map((file) => blob(`apps/app/src/solana/${file}`)),
    ]);
    assert.deepEqual(entries.map((entry) => entry.sourcePath), accepted);
    assert.equal(problems.length, refusedExtensions.length + refusedPaths.length, problems.join("\n"));
    for (const file of refusedExtensions) {
      assert.ok(
        problems.some((problem) => problem.startsWith(`apps/app/src/solana/${file}: extension `) && problem.includes("is not exported")),
        file,
      );
    }
    for (const file of refusedPaths) {
      assert.ok(problems.includes(`apps/app/src/solana/${file}: is a path gitleaks' upstream allowlist skips, so it would leave unscanned`), file);
    }
    // The real export's paths are not caught by the upstream patterns.
    for (const file of ["mobile/src/solana/env.ts", "api/src/withdraw/solana/solana-env-attestation.spec.ts", "mobile/src/solana/lib/x.ts"]) {
      assert.equal(isUpstreamGitleaksSkipped(file), false, file);
    }
  });

  test("caseFoldCollisions finds targets one case-insensitive file system would merge", () => {
    assert.deepEqual(caseFoldCollisions(["mobile/src/a.ts", "mobile/src/b.ts"]), []);
    assert.deepEqual(caseFoldCollisions(["mobile/src/A.ts", "mobile/src/a.ts"]), [
      "mobile/src/a.ts: collides with mobile/src/A.ts on a case-insensitive file system",
    ]);
    assert.deepEqual(caseFoldCollisions(["api/src/Dir/a.ts", "api/src/dir/b.ts"]), [
      "api/src/dir: collides with api/src/Dir on a case-insensitive file system",
    ]);
    // NFC and NFD spellings of one name, and a target over a generated README.
    assert.equal(caseFoldCollisions(["mobile/caf\u00e9.ts", "mobile/cafe\u0301.ts"]).length, 1);
    assert.equal(caseFoldCollisions(["mobile/readme.md"]).length, 1);
  });

  test("parseLsTree reads mode, type, sha, size and path", () => {
    const sha = "a".repeat(40);
    assert.deepEqual(
      parseLsTree(`100644 blob ${sha}      12\tapps/a b.ts\x00160000 commit ${sha}       -\tsub\x00`),
      [
        { mode: "100644", type: "blob", sha, size: 12, path: "apps/a b.ts" },
        { mode: "160000", type: "commit", sha, size: Number.NaN, path: "sub" },
      ],
    );
  });

  test("stripRefs removes every PR and issue reference, wherever it is", () => {
    for (const [subject, expected] of [
      ["feat: x (#1234)", "feat: x"],
      ["feat: x (#12) (#34)", "feat: x"],
      ["feat: x(#12) (#34)", "feat: x"],
      ["feat: x (#2996, #2997) (#3150)", "feat: x"],
      ["fix (#12) the thing", "fix the thing"],
      ["feat(api): #41 payout rows (#42, #43)", "feat(api): payout rows"],
      ["fix: follow-up to #77, see #78", "fix: follow-up to, see"],
      ["feat: x (#12 follow-up)", "feat: x (follow-up)"],
      ["feat: no refs", "feat: no refs"],
    ]) {
      const stripped = stripRefs(subject);
      assert.equal(stripped, expected, subject);
      assert.doesNotMatch(stripped, /#\d/, subject);
    }
  });

  test("isSolanaTrack matches paths and subject words bounded by letters and digits", () => {
    const by = (subject, paths = ["README.md"]) => isSolanaTrack({ subject, paths });
    for (const subject of [
      "feat: Solana rail",
      "feat: dApp Store kit",
      "feat: dappstore lane",
      "feat: Mobile Wallet Adapter",
      "fix: MWA hand-back",
      "docs: Seeker runbook",
      "feat: CLOCK IN quest",
      "feat: clockin streak",
      "chore: read SOLANA_RPC_URL",
      "chore: SOLANA_KEYPAIR in env",
      "chore: set EXPO_PUBLIC_SOLANA_CLUSTER",
      "fix: the solana-cashback build",
    ]) {
      assert.equal(by(subject), true, subject);
    }
    for (const subject of ["feat: clock instance", "chore: seekers list", "fix: solanas", "fix: xsolana"]) {
      assert.equal(by(subject), false, subject);
    }
    for (const file of [
      "apps/app/src/solana/a.ts",
      "apps/app/src/withdraw/solana/b.ts",
      "apps/app/src/screens/customerMoneyAction/SolanaWalletWithdrawPanel.tsx",
      "apps/api/src/withdraw/solana/c.ts",
      "packages/solana-cashback/x.ts",
      "apps/app/store/dappstore/listing.md",
      "apps/app/evidence/dappstore/run.md",
      "scripts/solana-preview-env.mjs",
      "scripts/solana-keypair-to-env.test.mjs",
    ]) {
      assert.equal(by("chore: unrelated", [file]), true, file);
    }
    assert.equal(by("chore: unrelated", ["apps/app/src/solanaHelpers.ts"]), false);
    assert.equal(by("chore: unrelated", ["scripts/check-solana.mjs"]), false);
  });

  test("areaOf collapses paths to the seven disclosure areas", () => {
    for (const [file, area] of [
      ["apps/app/src/a.ts", "apps/app"],
      ["apps/api/src/a.ts", "apps/api"],
      ["apps/admin/src/a.ts", "apps/admin"],
      ["apps/admin-native/src/a.ts", "other"],
      ["packages/money/src/a.ts", "packages"],
      ["packages/README.md", "packages"],
      ["scripts/a.mjs", "tooling/CI"],
      [".depot/workflows/ci.yml", "tooling/CI"],
      [".github/workflows/ci.yml", "tooling/CI"],
      ["package.json", "tooling/CI"],
      [".gitleaks.toml", "tooling/CI"],
      ["docs/a.md", "docs"],
      ["README.md", "docs"],
      ["infra/main.tf", "other"],
    ]) {
      assert.equal(areaOf(file), area, file);
      assert.ok(AREAS.includes(area));
    }
    assert.deepEqual(AREAS, ["apps/app", "apps/api", "apps/admin", "packages", "tooling/CI", "docs", "other"]);
  });

  test("classifyCommits never carries a non-Solana subject", () => {
    const commits = parseGitLog(
      "\x1eaaa\x1f2026-09-20T10:00:00+07:00\x1fchore: secret thing\0\napps/api/src/x.ts\0" +
        "\x1ebbb\x1f2026-09-19T01:00:00+07:00\x1ffeat: solana (#1)\0\nREADME.md\0" +
        "\x1eccc\x1f2026-09-18T10:00:00+07:00\x1fchore: empty\0",
    );
    assert.equal(commits.length, 3);
    const classified = classifyCommits(commits);
    // 01:00 +07:00 on the 19th is the 18th in UTC.
    assert.deepEqual(classified.solana, [{ date: "2026-09-18", subject: "feat: solana" }]);
    assert.deepEqual(classified.flagged, []);
    assert.equal(classified.otherCommits, 2);
    assert.deepEqual(classified.areas, [
      { area: "apps/api", commits: 1 },
      { area: "other", commits: 1 },
    ]);
    assert.doesNotMatch(JSON.stringify(classified), /secret|empty/);
  });

  test("classifyCommits flags a Solana-track subject that names security work, by short sha only", () => {
    const terms = [
      "#2785",
      "security",
      "incident",
      "payload",
      "hidden",
      "vuln",
      "CVE",
      "exploit",
      "leak",
      "secret",
      "compromise",
      "breach",
      "rotation",
    ];
    const records = terms.map(
      (term, i) =>
        `\x1e${String(i).padStart(2, "0")}${"f".repeat(38)}\x1f2026-09-20T10:00:00Z\x1ffeat: solana ${term} work\0\nREADME.md\0`,
    );
    const classified = classifyCommits(parseGitLog(records.join("")));
    assert.equal(classified.flagged.length, terms.length);
    assert.deepEqual(classified.solana, []);
    for (const sha of classified.flagged) assert.match(sha, /^\d{2}f{10}$/);
    assert.doesNotMatch(JSON.stringify(classified.flagged), /work|solana/);
    for (const term of terms) assert.match(term, RISKY_SUBJECT);
    // Non-Solana subjects are only counted, so they are never flagged.
    assert.deepEqual(
      classifyCommits(parseGitLog("\x1eaaa\x1f2026-09-20T10:00:00Z\x1ffix: security incident\0\napps/api/x.ts\0")).flagged,
      [],
    );
  });

  test("REVIEWED_SUBJECTS lists a reviewed Solana-track commit with its publicSubject, by exact full sha only", () => {
    const sha = "c".repeat(36) + "1234";
    const other = "c".repeat(36) + "1235";
    const record = (id, subject) => `\x1e${id}\x1f2026-09-20T10:00:00Z\x1f${subject}\0\napps/app/src/solana/a.ts\0`;
    const log = parseGitLog(record(sha, "fix(app): solana key rotation after the leak (#2785)") + record(other, "feat: solana panel (#9)"));
    const review = (publicSubject) => ({ publicSubject, reviewer: "Founder", date: "2026-10-03", reason: "wording checked" });

    const listed = classifyCommits(log, { [sha]: review("fix(app): solana withdraw key handling (#3001)") });
    assert.deepEqual(listed.flagged, []);
    assert.deepEqual(listed.solana, [
      { date: "2026-09-20", subject: "feat: solana panel" },
      { date: "2026-09-20", subject: "fix(app): solana withdraw key handling" },
    ]);
    assert.doesNotMatch(JSON.stringify(listed), /rotation|leak|2785|3001/);

    // Unreviewed: still flagged by short sha only.
    assert.deepEqual(classifyCommits(log, {}).flagged, [shaShort(sha)]);
    // Exact lookup: a prefix, a different sha, or another spelling does not match.
    for (const key of [sha.slice(0, 12), sha.slice(0, 39), "d".repeat(40), sha.toUpperCase(), ` ${sha}`]) {
      const result = classifyCommits(log, { [key]: review("fix: solana fine") });
      assert.deepEqual(result.flagged, [shaShort(sha)], JSON.stringify(key));
      assert.ok(!result.solana.some((entry) => entry.subject === "fix: solana fine"), JSON.stringify(key));
    }
    // A publicSubject that itself names security work, before or after refs are stripped, is flagged.
    for (const publicSubject of ["fix: solana security follow-up", "fix: solana sec#12urity", "", undefined]) {
      const result = classifyCommits(log, { [sha]: review(publicSubject) });
      assert.deepEqual(result.flagged, [shaShort(sha)], String(publicSubject));
      assert.equal(result.solana.length, 1);
    }
  });

  test("reviewedSubjectProblems checks keys and fields without echoing a key or a subject", () => {
    const sha = "a".repeat(40);
    const ok = { publicSubject: "fix: solana copy", reviewer: "Founder", date: "2026-10-03", reason: "checked" };
    assert.deepEqual(reviewedSubjectProblems({}), []);
    assert.deepEqual(reviewedSubjectProblems({ [sha]: ok }), []);
    // The checked-in table is frozen and valid, so the founder's entries are checked on every run.
    assert.ok(Object.isFrozen(REVIEWED_SUBJECTS));
    assert.deepEqual(reviewedSubjectProblems(REVIEWED_SUBJECTS), []);

    const pasted = "fix(app): solana key rotation";
    const problems = reviewedSubjectProblems({
      [sha.slice(0, 12)]: ok,
      [sha.toUpperCase()]: ok,
      [pasted]: ok,
      ["b".repeat(40)]: { ...ok, reviewer: " ", date: "2026-02-30" },
      ["c".repeat(40)]: { ...ok, publicSubject: "fix: solana secret handling" },
      ["d".repeat(40)]: { publicSubject: "fix: solana copy" },
    });
    assert.deepEqual(problems, [
      "a key of 12 character(s) is not a full 40-character lowercase commit sha",
      "a key of 40 character(s) is not a full 40-character lowercase commit sha",
      `a key of ${pasted.length} character(s) is not a full 40-character lowercase commit sha`,
      "bbbbbbbbbbbb: reviewer is missing",
      "bbbbbbbbbbbb: date must be a calendar date, YYYY-MM-DD",
      "cccccccccccc: publicSubject itself names security work (RISKY_SUBJECT)",
      "dddddddddddd: reviewer is missing",
      "dddddddddddd: date is missing",
      "dddddddddddd: reason is missing",
    ]);
    assert.doesNotMatch(problems.join("\n"), /rotation|secret handling|solana copy/);
  });

  test("the pending REVIEWED_SUBJECTS entries are named by short sha only", () => {
    const source = fs.readFileSync(path.join(REPO_ROOT, "scripts/export-solana-public.mjs"), "utf8");
    const block = /\n\/\*\*\n((?: \*.*\n)+?) \*\/\nexport const REVIEWED_SUBJECTS = /.exec(source);
    assert.ok(block, "the REVIEWED_SUBJECTS comment block is missing");
    const pending = block[1].split("Pending founder review")[1] ?? "";
    assert.deepEqual(
      [...pending.matchAll(/^ \*\s+(\S+)$/gm)].map((match) => match[1]),
      ["c6cdd7b6bc19", "b559689a41e3"],
    );
  });

  test("parseCliArgs validates flags and defaults --ref to origin/main", () => {
    assert.deepEqual(parseCliArgs(["--out", "/x"]), {
      out: "/x",
      ref: "origin/main",
      since: "2026-09-14",
      help: false,
    });
    assert.equal(parseCliArgs(["--help"]).help, true);
    assert.throws(() => parseCliArgs([]), /--out <dir> is required/);
    assert.throws(() => parseCliArgs(["--out"]), /needs a value/);
    assert.throws(() => parseCliArgs(["--out", "/x", "--since", "2026-02-30"]), /calendar date/);
    assert.throws(() => parseCliArgs(["--out", "/x", "--since", "2026-13-01"]), /calendar date/);
    assert.throws(() => parseCliArgs(["--out", "/x", "--since", "14/09/2026"]), /calendar date/);
    assert.throws(() => parseCliArgs(["--out", "/x", "--path", "apps"]), /not a recognised option/);
    assert.throws(() => parseCliArgs(["--out", "/x", "--out", "/y"]), /given twice/);
  });

  test("evaluateGitleaks reads rule, file and line only, and fails closed", () => {
    const leak = ["mongodb+srv://u", "LEAKVALUE@cluster.example.invalid"].join(":");
    const report = JSON.stringify([
      { RuleID: "generic-api-key", File: "/o/api/src/k.ts", StartLine: 7, Match: leak, Secret: leak },
    ]);
    const verdict = evaluateGitleaks("api/", { status: 1, stdout: report, stderr: "" }, "/o");
    assert.equal(verdict.ok, false);
    assert.deepEqual(verdict.findings, [{ location: "api/src/k.ts:7", rule: "generic-api-key" }]);
    assert.doesNotMatch(JSON.stringify(verdict), /LEAKVALUE/);
    assert.equal(evaluateGitleaks("api/", { status: 0, stdout: "[]", stderr: "" }, "/o").ok, true);
    // Exit 0 with a finding, an unreadable report, a crash, or no binary all FAIL.
    assert.equal(evaluateGitleaks("api/", { status: 0, stdout: report, stderr: "" }, "/o").ok, false);
    assert.equal(evaluateGitleaks("api/", { status: 1, stdout: "", stderr: "" }, "/o").ok, false);
    assert.equal(evaluateGitleaks("api/", { status: 126, stdout: "[]", stderr: "boom" }, "/o").ok, false);
    const missing = evaluateGitleaks(
      "api/",
      { status: null, stdout: "", stderr: "", error: Object.assign(new Error("spawn"), { code: "ENOENT" }) },
      "/o",
    );
    assert.equal(missing.ok, false);
    assert.match(missing.detail, /not on PATH/);
  });

  test("evaluateHiddenCode keeps location and rule, drops the payload preview", () => {
    const verdict = evaluateHiddenCode({
      status: 1,
      stdout:
        'check-hidden-code: FAILED\n\n  mobile/src/a.ts:3  CONCEALED  250 characters hidden after a run of whitespace: "PAYLOAD"…\n',
      stderr: "",
    });
    assert.equal(verdict.ok, false);
    assert.deepEqual(verdict.findings, [{ location: "mobile/src/a.ts:3", rule: "CONCEALED" }]);
    assert.doesNotMatch(JSON.stringify(verdict), /PAYLOAD/);
    assert.equal(evaluateHiddenCode({ status: 0, stdout: "check-hidden-code: clean.\n" }).ok, true);
    assert.equal(evaluateHiddenCode({ status: 0, stdout: "" }).ok, false);
    assert.equal(evaluateHiddenCode({ status: 2, stdout: "", stderr: "bad" }).ok, false);
    assert.equal(evaluateHiddenCode({ status: 1, stdout: "check-hidden-code: FAILED\n" }).ok, false);
  });

  test("SCANNER_SKIPPED_DIRS matches the SKIPPED_DIRS of check-hidden-code.mjs", () => {
    const source = fs.readFileSync(path.join(REPO_ROOT, "scripts/check-hidden-code.mjs"), "utf8");
    const literal = /const SKIPPED_DIRS = new Set\(\[([\s\S]*?)\]\)/.exec(source);
    assert.ok(literal, "SKIPPED_DIRS not found in check-hidden-code.mjs");
    const names = [...literal[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual([...names].sort(), [...SCANNER_SKIPPED_DIRS].sort());
  });
});

/** The [[rules]] blocks of a gitleaks TOML, verbatim, from "[[rules]]" to the next blank line. */
function ruleBlocks(toml) {
  const lines = toml.split("\n");
  const blocks = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i] !== "[[rules]]") continue;
    let end = i;
    while (end < lines.length && lines[end].trim() !== "") end += 1;
    blocks.push(lines.slice(i, end).join("\n"));
    i = end;
  }
  return blocks;
}
const ruleId = (block) => /^id = "([^"]+)"$/m.exec(block)?.[1];

/** The GoGoCash custom rule ids; adding or removing one in the monorepo config must update this list. */
const PINNED_CUSTOM_RULE_IDS = [
  "gogocash-mongodb-uri-with-credentials",
  "gogocash-jwt-secret",
  "gogocash-resend-api-key",
  "gogocash-cloudflare-r2-credential",
  "gogocash-involve-secret",
  "gogocash-jwt-in-url",
  "gogocash-android-keystore-password",
  "gogocash-solana-keypair-json",
  "gogocash-solana-secret-key-base58",
];

describe("the strict gitleaks config (pass 1)", () => {
  const strictPath = path.join(REPO_ROOT, STRICT_GITLEAKS_CONFIG);
  const strict = fs.readFileSync(strictPath, "utf8");
  const monorepo = fs.readFileSync(path.join(REPO_ROOT, ".gitleaks.toml"), "utf8");

  test("copies the GoGoCash custom rules verbatim from the monorepo config, ids pinned", () => {
    const monorepoCustom = ruleBlocks(monorepo).filter((block) => ruleId(block)?.startsWith("gogocash-"));
    const strictBlocks = ruleBlocks(strict);
    assert.deepEqual(monorepoCustom.map(ruleId), PINNED_CUSTOM_RULE_IDS);
    assert.deepEqual(strictBlocks.map(ruleId), PINNED_CUSTOM_RULE_IDS);
    assert.deepEqual(strictBlocks, monorepoCustom);
  });

  test("extends the upstream rules and has no path allowlist", () => {
    assert.match(strict, /^\[extend\]\n(?:#.*\n)*useDefault = true$/m);
    assert.doesNotMatch(strict, /^\s*paths\s*=/m);
    assert.doesNotMatch(strict, /^\s*stopwords\s*=/m);
    assert.doesNotMatch(strict, /^\[allowlist\]/m);
  });

  test("has no per-rule allowlist, and [extend] holds only useDefault = true", () => {
    const headers = strict
      .split("\n")
      .filter((line) => line.trimStart().startsWith("["))
      .map((line) => line.trim());
    assert.deepEqual([...new Set(headers)].sort(), ["[[allowlists]]", "[[rules]]", "[extend]"]);
    assert.equal(headers.filter((header) => header === "[extend]").length, 1);
    assert.doesNotMatch(strict, /^\s*\[{1,2}\s*rules\s*\.\s*allowlists?\s*\]{1,2}/m);
    assert.doesNotMatch(strict, /^\s*allowlists?\s*[.=]/m);
    const lines = strict.split("\n");
    const start = lines.indexOf("[extend]") + 1;
    const end = lines.findIndex((line, i) => i >= start && line.trimStart().startsWith("["));
    const body = lines
      .slice(start, end)
      .map((line) => line.replace(/#.*$/, "").trim())
      .filter(Boolean);
    assert.deepEqual(body, ["useDefault = true"]);
  });

  test("allowlists only exact, anchored literals, each scoped to named rules and really in the export", () => {
    const sections = strict.split(/^\[\[allowlists\]\]$/m).slice(1);
    assert.equal(sections.length, 2);
    const values = [];
    for (const section of sections) {
      assert.match(section, /^targetRules = \["[a-z0-9-]+"(?:, "[a-z0-9-]+")*\]$/m);
      const regexes = [...section.matchAll(/^\s*'''(.*)'''\s*,?\s*$/gm)].map((match) => match[1]);
      assert.ok(regexes.length > 0);
      for (const regex of regexes) {
        assert.match(regex, /^\^.*\$$/, regex);
        const body = regex.slice(1, -1);
        const unescaped = body.replace(/\\([.+?*()[\]{}|\\/^$])/g, "$1");
        assert.doesNotMatch(body.replace(/\\[.+?*()[\]{}|\\/^$]/g, ""), /[.*+?()[\]{}|\\^$]/, `${regex} is not a literal`);
        values.push(unescaped);
      }
    }
    assert.equal(values.length, 4);
    const exportedDirs = ALLOWLIST.map(({ source }) => source.replace(/\/\*\*$/, ""));
    for (const value of values) {
      const found = spawnSync("git", ["grep", "-q", "-F", "-e", value, "HEAD", "--", ...exportedDirs], {
        cwd: REPO_ROOT,
      });
      assert.equal(found.status, 0, `${value.slice(0, 12)}... is not in an exported path at HEAD; remove it`);
    }
  });

  /** Runs the real gitleaks with `config` over `dir`; returns the scanned files that had a finding, per rule. */
  const realScan = (config, dir) => {
    const empty = fs.mkdtempSync(path.join(tmpRoot, "real-scan-empty-"));
    const result = runCommand(
      "gitleaks",
      ["dir", dir, "--config", config, "--gitleaks-ignore-path", empty, "--ignore-gitleaks-allow", "--redact", "--no-banner", "--no-color", "--report-format", "json", "--report-path", "-"],
      { cwd: empty },
    );
    return evaluateGitleaks("canary", result, dir);
  };

  test("each pinned custom rule fires on its own canary", { skip: NO_GITLEAKS }, () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "custom-canary-"));
    // Built from parts so this file never holds a matching literal. None is a real credential.
    const keypairBytes = Array.from({ length: 64 }, (_, i) => (i * 37 + 11) % 256).join(", ");
    const canaries = {
      "gogocash-mongodb-uri-with-credentials": `const URI = "${["mongodb+srv://canary", "n0tReal9@cluster9.internal.invalid"].join(":")}/db";`,
      "gogocash-jwt-secret": `JWT_SECRET=${["canary", "not", "real", "0123456789abcdef"].join("-")}`,
      "gogocash-resend-api-key": `const KEY = "${["re", "Canary12_NotARealKey0000"].join("_")}";`,
      "gogocash-cloudflare-r2-credential": `R2_SECRET_ACCESS_KEY=${["canary", "NotReal", "0123456789abcdef"].join("")}`,
      "gogocash-involve-secret": `INVOLVE_SECRET=${["canary", "NotReal", "01234567"].join("")}`,
      "gogocash-jwt-in-url": `const url = "gogocash://auth/callback?token=${["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJjYW5hcnkifQ", "c2lnbmF0dXJlLW5vdC1yZWFs"].join(".")}&callbackUrl=%2F";`,
      "gogocash-android-keystore-password": `const signing = { "keystorePassword": "${["canary", "NotReal9"].join("")}" };`,
      "gogocash-solana-keypair-json": `export const bytes = [${keypairBytes}];`,
      "gogocash-solana-secret-key-base58": `SOLANA_PAYER_KEYPAIR=${"CanaryNotReaL9xyz".repeat(6).slice(0, 88)}`,
    };
    assert.deepEqual(Object.keys(canaries), PINNED_CUSTOM_RULE_IDS);
    writeFiles(dir, Object.fromEntries(Object.entries(canaries).map(([id, line]) => [`${id}.ts`, `${line}\n`])));
    const verdict = realScan(strictPath, dir);
    assert.equal(verdict.ok, false);
    const found = verdict.findings.map(({ location, rule }) => `${location} ${rule}`);
    for (const id of PINNED_CUSTOM_RULE_IDS) {
      assert.ok(found.includes(`${id}.ts:1 ${id}`), `${id} did not fire on its canary:\n${found.join("\n")}`);
    }
    assert.doesNotMatch(JSON.stringify(verdict), /n0tReal9|NotARealKey|CanaryNotReaL/);
  });

  test("every sampled path gitleaks' upstream allowlist skips is one the export refuses", { skip: NO_GITLEAKS }, () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "upstream-skip-"));
    const samples = [
      ...EXPORTED_EXTENSIONS.map((extension) => `ok${extension}`),
      "nested/dir/ok.ts",
      "logo.svg",
      "blob.bin",
      "icon.png",
      "font.woff2",
      "doc.pdf",
      "yarn.lock",
      "package-lock.json",
      "npm-shrinkwrap.json",
      "javascript.json",
      "bootstrap.js",
      "plotlyChart.js",
      "jquery-ui.min.js",
      "swagger-ui-bundle.js",
      "vendor/github.com/x.ts",
      "bower_components/x.ts",
      "node_modules/x.ts",
      "env/lib/x.ts",
      "venv/lib64/x.js",
      "lib/python3.11/site-packages/x.ts",
      "foo-1.0.dist-info/x.json",
      "vendor/bundle/x.ts",
      "verification-metadata.xml.ts",
      "DatabaseXrefactorlog.ts",
      "gitleaks.toml.d/x.ts",
      "x.gitleaks.toml.ts",
    ];
    const line = `JWT_SECRET=${["canary", "not", "real", "0123456789abcdef"].join("-")}\n`;
    writeFiles(dir, Object.fromEntries(samples.map((file) => [file, line])));
    const scanned = new Set(realScan(strictPath, dir).findings.map(({ location }) => location.replace(/:\d+$/, "")));
    const exportable = (file) =>
      selectEntries([{ mode: "100644", type: "blob", sha: "0".repeat(40), size: 1, path: `apps/app/src/solana/${file}` }])
        .problems.length === 0;
    const skipped = samples.filter((file) => !scanned.has(file));
    for (const file of skipped) {
      assert.equal(exportable(file), false, `${file}: gitleaks skips it, so the export must refuse it`);
    }
    // The probe is live: every exported extension is scanned, and the upstream allowlist is in force.
    for (const extension of EXPORTED_EXTENSIONS) assert.ok(scanned.has(`ok${extension}`), extension);
    assert.ok(skipped.length > 0, "gitleaks skipped no sample; the probe no longer exercises its allowlist");
  });

  test("catches credentials in spec, test and __tests__ files that the monorepo config skips", { skip: NO_GITLEAKS }, () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "strict-canary-"));
    const empty = fs.mkdtempSync(path.join(tmpRoot, "strict-empty-"));
    const uri = ["mongodb+srv://svc", "s3cretpass9@cluster9.internal.net"].join(":");
    writeFiles(dir, {
      "a.spec.ts": `const URI = '${uri}/db';\n`,
      "__tests__/b.ts": `JWT_SECRET=${["canary", "not", "real", "0123456789abcdef"].join("-")}\n`,
      "near.spec.ts": `const HOSTED = '${["mongodb+srv://user", "pw@cluster1.example.mongodb.net"].join(":")}/x';\n`,
      "placeholder.spec.ts": [
        `const HOSTED = '${["mongodb+srv://user", "pw@cluster0.example.mongodb.net"].join(":")}/gogocash';`,
        `const LOCAL = '${["mongodb://user", "secret@localhost:27017"].join(":")}/gogocash';`,
        "const KEY = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';",
        "const TEST_KEY_1 = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';",
        "",
      ].join("\n"),
    });
    const scan = (config) => {
      const result = runCommand(
        "gitleaks",
        ["dir", dir, "--config", config, "--gitleaks-ignore-path", empty, "--ignore-gitleaks-allow", "--redact", "--no-banner", "--report-format", "json", "--report-path", "-"],
        { cwd: empty },
      );
      return evaluateGitleaks("canary", result, dir);
    };
    const verdict = scan(strictPath);
    assert.equal(verdict.ok, false);
    const found = verdict.findings.map(({ location, rule }) => `${location} ${rule}`);
    assert.ok(found.includes("a.spec.ts:1 gogocash-mongodb-uri-with-credentials"), found.join("\n"));
    assert.ok(found.includes("__tests__/b.ts:1 gogocash-jwt-secret"), found.join("\n"));
    assert.ok(found.includes("near.spec.ts:1 gogocash-mongodb-uri-with-credentials"), found.join("\n"));
    assert.ok(!found.some((entry) => entry.startsWith("placeholder.spec.ts")), found.join("\n"));
    assert.doesNotMatch(JSON.stringify(verdict), /s3cretpass9|canary-not-real/);
    // The gap this config closes: the monorepo config does not scan these paths.
    assert.equal(scan(path.join(REPO_ROOT, ".gitleaks.toml")).ok, true);
  });
});

describe("export into a gogocash-public checkout", () => {
  test("exports only the allowlisted files, through the path map, minus the denylist", () => {
    const out = makePublicCheckout("public-allowlist");
    const result = runExport(["--out", out]);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.deepEqual(Object.keys(exportedFiles(out)).filter((file) => file.includes("/")).sort(), EXPECTED_EXPORT);
    // Byte for byte, CR/LF and NUL included.
    assert.deepEqual(fs.readFileSync(path.join(out, "mobile/src/solana/crlf.ts")), CRLF_AND_BINARY);
    assert.match(result.stdout, /exported 8 files, \d+ bytes: mobile\/ 5, api\/ 3 \(plus a README\.md in each\); withheld 1: api\/src\/withdraw\/solana\/solana-admin\.controller\.spec\.ts/);
    for (const file of Object.values(exportedFiles(out))) {
      assert.ok(!file.toString("latin1").includes(DENIED_MARKER), "denied content must not leave");
    }
  });

  test("replaces mobile/ and api/ wholesale and leaves the rest of the checkout alone", () => {
    const out = makePublicCheckout("public-stale", {
      files: {
        "mobile/stale.ts": "stale\n",
        "mobile/src/solana/removed.ts": "removed upstream\n",
        "api/old/x.ts": "old\n",
        "src/sdk.ts": "export const sdk = 1;\n",
      },
    });
    const before = snapshot(out);
    const result = runExport(["--out", out]);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const afterRun = snapshot(out);
    for (const gone of ["mobile/stale.ts", "mobile/src/solana/removed.ts", "api/old/x.ts"]) {
      assert.equal(afterRun[gone], undefined, gone);
    }
    for (const [file, content] of Object.entries(before)) {
      if (file.startsWith("mobile/") || file.startsWith("api/")) continue;
      assert.deepEqual(afterRun[file], content, `${file} must be untouched`);
    }
  });

  test("reads the ref from the object store, never the working tree or the index", () => {
    const out = makePublicCheckout("public-ref");
    assert.equal(runExport(["--out", out]).status, 0);
    assert.equal(
      fs.readFileSync(path.join(out, "mobile/src/solana/a.ts"), "utf8"),
      "export const a = 'committed';\n",
    );
    assert.equal(fs.readFileSync(path.join(out, "api/src/withdraw/solana/c.ts"), "utf8"), "export const c = 3;\n");
    assert.equal(fs.existsSync(path.join(out, "mobile/src/solana/untracked.ts")), false);

    // An older ref exports that commit's tree.
    const older = makePublicCheckout("public-older-ref");
    assert.equal(runExport(["--out", older, "--ref", preWindowSha]).status, 0);
    assert.deepEqual(
      Object.keys(exportedFiles(older)).filter((file) => file.includes("/")).sort(),
      ["api/README.md", "mobile/README.md", "mobile/src/solana/spike.ts"],
    );
  });

  test("EXPORT.json records the commit, a matching hash for every file, and the withheld paths", () => {
    const out = makePublicCheckout("public-manifest");
    assert.equal(runExport(["--out", out]).status, 0);
    const raw = fs.readFileSync(path.join(out, "EXPORT.json"), "utf8");
    const manifest = JSON.parse(raw);
    assert.deepEqual(Object.keys(manifest), ["source", "source_commit", "source_commit_date", "allowlist", "files", "withheld"]);
    assert.equal(manifest.source, "GoGoCash monorepo (private)");
    assert.equal(manifest.source_commit, headSha);
    // The commit's own date, not the time of the run.
    assert.equal(manifest.source_commit_date, fixtureGit(repo, ["show", "-s", "--format=%cI", "HEAD"]).trim());
    assert.equal(Date.parse(manifest.source_commit_date), Date.parse("2026-09-22T08:00:00Z"));
    assert.deepEqual(manifest.allowlist, ALLOWLIST.map(({ source, target }) => ({ source, target })));
    const paths = manifest.files.map((file) => file.path);
    assert.deepEqual(paths, [...paths].sort());
    assert.deepEqual(paths, EXPECTED_EXPORT.filter((file) => !file.endsWith("README.md")));
    for (const file of manifest.files) {
      const bytes = fs.readFileSync(path.join(out, file.path));
      assert.equal(file.sha256, sha256(bytes), file.path);
      assert.equal(file.bytes, bytes.length, file.path);
      assert.equal(mapSourcePath(file.source_path), file.path);
      assert.deepEqual(
        execFileSync("git", ["show", `HEAD:${file.source_path}`], { cwd: repo }),
        bytes,
        file.path,
      );
    }
    // The withheld file is named, never described by content or hash.
    assert.deepEqual(manifest.withheld, [{ path: mapSourcePath(DENIED_SOURCE), source_path: DENIED_SOURCE }]);
    const deniedBlob = execFileSync("git", ["show", `HEAD:${DENIED_SOURCE}`], { cwd: repo });
    assert.ok(!raw.includes(sha256(deniedBlob)));
    assert.ok(!raw.includes(DENIED_MARKER));
  });

  test("two runs at the same ref are byte-identical", () => {
    const first = makePublicCheckout("public-determinism-a");
    const second = makePublicCheckout("public-determinism-b");
    assert.equal(runExport(["--out", first, "--ref", headSha]).status, 0);
    const once = exportedFiles(first);
    commitPublic(first);
    assert.equal(runExport(["--out", first, "--ref", headSha]).status, 0);
    assert.deepEqual(exportedFiles(first), once);
    assert.equal(runExport(["--out", second, "--ref", "main"]).status, 0);
    assert.deepEqual(exportedFiles(second), once);
  });

  test("no wall-clock time or time zone reaches the output", () => {
    const reference = makePublicCheckout("public-clock-reference");
    assert.equal(runExport(["--out", reference]).status, 0);

    const shifted = makePublicCheckout("public-clock-shifted");
    const RealDate = globalThis.Date;
    const fixedNow = RealDate.parse("2031-02-03T04:05:06Z");
    class FakeDate extends RealDate {
      constructor(...args) {
        super(...(args.length > 0 ? args : [fixedNow]));
      }
      static now() {
        return fixedNow;
      }
    }
    const previousTz = process.env.TZ;
    let result;
    let fakeWasLive;
    globalThis.Date = FakeDate;
    process.env.TZ = "Pacific/Kiritimati";
    try {
      fakeWasLive = new Date().toISOString() === "2031-02-03T04:05:06.000Z";
      result = runExport(["--out", shifted]);
    } finally {
      globalThis.Date = RealDate;
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
    }
    assert.ok(fakeWasLive, "the fake clock must be in force during the run");
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.deepEqual(exportedFiles(shifted), exportedFiles(reference));
    const text = Object.values(exportedFiles(shifted)).map((bytes) => bytes.toString("latin1")).join("\n");
    assert.doesNotMatch(text, /2031|Kiritimati|\+14:00/);
  });

  test("DISCLOSURE.md and both READMEs match their golden text", () => {
    const out = makePublicCheckout("public-golden");
    const result = runExport(["--out", out]);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.equal(
      fs.readFileSync(path.join(out, "DISCLOSURE.md"), "utf8"),
      [
        "# Disclosure: what was built before and during the hackathon window",
        "",
        `Generated by \`scripts/export-solana-public.mjs\` in the private GoGoCash monorepo from \`git log --since=2026-09-14T00:00:00Z --no-merges\` at source commit \`${headSha}\`. The window opens on 2026-09-14 at 00:00 UTC. It is regenerated on every export and not edited by hand.`,
        "",
        "## 1. Built before the window",
        "",
        "The GoGoCash cashback app and the GoGoTrack MCP server existed before the window opened on 2026-09-14. They live in the private GoGoCash monorepo and are not part of this submission, except for the read-only Solana files exported under `mobile/` and `api/` (see `EXPORT.json`).",
        "",
        "The Solana program, the SDK and the devnet tooling live in this public repository.",
        "",
        "## 2. Solana work in the window",
        "",
        "Commits to the private monorepo in the window that changed the exported Solana files, the Solana cashback package, the Solana scripts or the Solana dApp Store listing and evidence, or whose subject names Solana, the dApp Store, the Mobile Wallet Adapter, Seeker or CLOCK IN. Dates are commit dates in UTC, oldest first. PR and issue numbers are removed because they point into the private repository.",
        "",
        "- 2026-09-14 feat(app): solana withdraw panel",
        "- 2026-09-16 feat: wire the payout vault",
        "- 2026-09-19 docs: Seeker runbook",
        "- 2026-09-20 chore(api): read SOLANA_RPC_URL from config",
        "- 2026-09-21 chore: tidy the preview env generator",
        "- 2026-09-22 feat(api): payout rows",
        "",
        "## 3. Other in-window monorepo work (out of scope)",
        "",
        "3 other commits landed in the private monorepo in the same window. They are not part of this submission, and their subjects are not listed.",
        "",
        "By area (a commit that touches several areas counts once in each):",
        "",
        "- apps/app: 1",
        "- apps/api: 1",
        "- apps/admin: 1",
        "- packages: 1",
        "- tooling/CI: 1",
        "- docs: 1",
        "- other: 1",
        "",
      ].join("\n"),
    );
    assert.equal(
      fs.readFileSync(path.join(out, "mobile/README.md"), "utf8"),
      [
        "# GoGoCash mobile app: Solana code (read-only export)",
        "",
        "This directory is a read-only export from the private GoGoCash monorepo, published so hackathon judges can read the Solana code. It is not buildable on its own: these files import modules from the rest of the monorepo, which stays private.",
        "",
        `- Source commit: \`${headSha}\``,
        "- `apps/app/src/solana/**` in the monorepo is `mobile/src/solana/**` here",
        "- `apps/app/src/withdraw/solana/**` in the monorepo is `mobile/src/withdraw/solana/**` here",
        "- `apps/app/src/screens/customerMoneyAction/SolanaWalletWithdrawPanel.tsx` in the monorepo is `mobile/src/screens/customerMoneyAction/SolanaWalletWithdrawPanel.tsx` here",
        "- Verify: `../EXPORT.json` lists the SHA-256 and size of every exported file. For example, `shasum -a 256 src/solana/<file>` must print the `sha256` recorded for `mobile/src/solana/<file>`.",
        "",
        "Changes are made in the monorepo and re-exported, so pull requests against this directory are not merged.",
        "",
      ].join("\n"),
    );
    assert.equal(
      fs.readFileSync(path.join(out, "api/README.md"), "utf8"),
      [
        "# GoGoCash API: Solana code (read-only export)",
        "",
        "This directory is a read-only export from the private GoGoCash monorepo, published so hackathon judges can read the Solana code. It is not buildable on its own: these files import modules from the rest of the monorepo, which stays private.",
        "",
        `- Source commit: \`${headSha}\``,
        "- `apps/api/src/withdraw/solana/**` in the monorepo is `api/src/withdraw/solana/**` here",
        "- Verify: `../EXPORT.json` lists the SHA-256 and size of every exported file. For example, `shasum -a 256 src/withdraw/solana/<file>` must print the `sha256` recorded for `api/src/withdraw/solana/<file>`.",
        "",
        "Changes are made in the monorepo and re-exported, so pull requests against this directory are not merged.",
        "",
      ].join("\n"),
    );
    for (const subject of SECRET_SUBJECTS) assert.ok(!result.stdout.includes(subject), subject);
    for (const fragment of ["security incident", "2785", "AURORA", "rotate the internal", "tidy shared"]) {
      assert.ok(!result.stdout.includes(fragment), fragment);
    }
    assert.match(result.stdout, /6 Solana-track commit\(s\) listed, 3 other commit\(s\) counted by area only/);
  });

  test("section 3 wording for zero and one other commit", () => {
    const zero = makePublicCheckout("public-zero-other");
    assert.equal(runExport(["--out", zero, "--since", "2026-09-19"]).status, 0);
    const zeroText = fs.readFileSync(path.join(zero, "DISCLOSURE.md"), "utf8");
    assert.match(zeroText, /\n## 3\. Other in-window monorepo work \(out of scope\)\n\nNo other commits landed in the private monorepo in the same window\.\n$/);
    assert.doesNotMatch(zeroText, /By area/);

    const one = makePublicCheckout("public-one-other");
    assert.equal(runExport(["--out", one, "--since", "2026-09-18"]).status, 0);
    const oneText = fs.readFileSync(path.join(one, "DISCLOSURE.md"), "utf8");
    assert.match(oneText, /\n1 other commit landed in the private monorepo in the same window\. It is not part of this submission, and its subject is not listed\.\n/);
    assert.match(oneText, /- apps\/app: 1\n- apps\/admin: 1\n$/);
    assert.match(oneText, /- 2026-09-19 docs: Seeker runbook/);
    assert.doesNotMatch(oneText, /withdraw panel|payout vault/);
  });

  test("a Solana-track subject that names security work fails closed and prints its short sha only", () => {
    for (const [name, subject] of [
      ["risky-rotate", "fix(app): solana key rotation runbook"],
      ["risky-2785", "feat: harden the solana rail after (#2785)"],
    ]) {
      const source = makeSourceRepo(`monorepo-${name}`, { subject, files: { "README.md": `${name}\n` } });
      const flaggedSha = fixtureGit(source, ["rev-parse", "HEAD"]).trim();
      const out = makePopulatedCheckout(`public-${name}`);
      const before = snapshot(out);
      const result = runExport(["--out", out], { repo: source });
      assert.equal(result.status, 1, name);
      assert.match(result.stderr, /review commit subject/);
      assert.ok(result.stderr.includes(`  ${flaggedSha.slice(0, 12)}\n`), result.stderr);
      assert.ok(!result.stderr.includes(flaggedSha), "the short sha only");
      for (const word of ["rotation", "harden", "runbook", "2785"]) {
        assert.ok(!(result.stdout + result.stderr).includes(word), word);
      }
      assert.deepEqual(snapshot(out), before, `${name}: nothing may be written`);
    }
  });
});

describe("reviewed subjects (REVIEWED_SUBJECTS)", () => {
  const RISKY = "fix(app): solana key rotation after the leak (#2785)";
  const review = (publicSubject) => ({ publicSubject, reviewer: "Founder", date: "2026-10-03", reason: "wording checked" });
  const riskySource = (name) => {
    const source = makeSourceRepo(`monorepo-${name}`, { subject: RISKY, files: { "README.md": `${name}\n` } });
    return { source, sha: fixtureGit(source, ["rev-parse", "HEAD"]).trim() };
  };
  const neverEchoed = (result) => {
    for (const word of ["rotation", "after the leak", "2785", "#3001"]) {
      assert.ok(!(result.stdout + result.stderr).includes(word), word);
    }
  };

  test("a reviewed commit is listed in DISCLOSURE.md with its publicSubject, refs stripped", () => {
    const { source, sha } = riskySource("reviewed");
    const out = makePublicCheckout("public-reviewed");
    const result = runExport(["--out", out], {
      repo: source,
      reviewedSubjects: { [sha]: review("fix(app): solana withdraw key handling (#3001)") },
    });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const disclosure = fs.readFileSync(path.join(out, "DISCLOSURE.md"), "utf8");
    assert.match(disclosure, /\n- 2026-09-20 feat: solana base\n- 2026-09-21 fix\(app\): solana withdraw key handling\n/);
    assert.doesNotMatch(disclosure, /rotation|leak|2785|3001/);
    neverEchoed(result);
  });

  test("an unreviewed risky subject still fails closed, by short sha only, when other commits are reviewed", () => {
    const { source, sha } = riskySource("unreviewed");
    const out = makePopulatedCheckout("public-unreviewed");
    const before = snapshot(out);
    const result = runExport(["--out", out], {
      repo: source,
      reviewedSubjects: { ["e".repeat(40)]: review("fix: solana something else") },
    });
    assert.equal(result.status, 1, result.stderr + result.stdout);
    assert.match(result.stderr, /review commit subject: 1 Solana-track commit/);
    assert.match(result.stderr, /REVIEWED_SUBJECTS/);
    assert.ok(result.stderr.includes(`  ${shaShort(sha)}\n`), result.stderr);
    assert.ok(!result.stderr.includes(sha), "the short sha only");
    neverEchoed(result);
    assert.deepEqual(snapshot(out), before);
  });

  test("a reviewed entry whose publicSubject is itself risky exits 1 and writes nothing", () => {
    const { source, sha } = riskySource("reviewed-risky");
    const out = makePopulatedCheckout("public-reviewed-risky");
    const before = snapshot(out);
    const result = runExport(["--out", out], {
      repo: source,
      reviewedSubjects: { [sha]: review("fix(app): solana breach clean-up") },
    });
    assert.equal(result.status, 1, result.stderr + result.stdout);
    assert.match(result.stderr, /REVIEWED_SUBJECTS has 1 problem\(s\)/);
    assert.ok(result.stderr.includes(`  ${shaShort(sha)}: publicSubject itself names security work`), result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /breach clean-up/);
    neverEchoed(result);
    assert.deepEqual(snapshot(out), before);
  });

  test("a key that is a prefix of the sha matches nothing and is refused", () => {
    const { source, sha } = riskySource("reviewed-prefix");
    const out = makePopulatedCheckout("public-reviewed-prefix");
    const before = snapshot(out);
    const result = runExport(["--out", out], {
      repo: source,
      reviewedSubjects: { [shaShort(sha)]: review("fix: solana fine") },
    });
    assert.equal(result.status, 1, result.stderr + result.stdout);
    assert.match(result.stderr, /a key of 12 character\(s\) is not a full 40-character lowercase commit sha/);
    assert.ok(!result.stderr.includes(shaShort(sha)), "a malformed key is never echoed");
    neverEchoed(result);
    assert.deepEqual(snapshot(out), before);
  });
});

describe("refusing an unsafe --out", () => {
  const refused = (argv, pattern, deps) => {
    const result = runExport(argv, deps);
    assert.equal(result.status, 2, `${argv.join(" ")}: ${result.stderr}${result.stdout}`);
    assert.match(result.stderr, pattern);
    return result;
  };

  test("refuses a checkout without the gogocash-public shape, and touches nothing", () => {
    for (const [name, shape, pattern] of [
      ["public-no-anchor", { anchor: false }, /missing Anchor\.toml/],
      ["public-no-programs", { programs: false }, /missing programs/],
      ["public-no-contract", { contract: false }, /missing docs\/CONTRACT\.md/],
      ["public-no-package", { packageName: null }, /missing package\.json/],
      ["public-wrong-package", { packageName: "gogocash-public" }, /package\.json "name" must be "gogocash-solana-payout"/],
      ["public-no-gitleaks", { gitleaksConfig: null }, /missing \.gitleaks\.toml/],
      // "not the top" when os.tmpdir() itself sits inside some git checkout.
      ["public-not-git", { gitRepo: false }, /not a git checkout|not the top of its own git checkout/],
    ]) {
      const out = makePublicCheckout(name, { ...shape, files: { "mobile/keep.ts": "keep\n" } });
      const before = snapshot(out);
      refused(["--out", out], pattern);
      assert.deepEqual(snapshot(out), before, `${name} must be untouched`);
    }
    refused(["--out", path.join(tmpRoot, "does-not-exist")], /does not exist/);
    assert.equal(runExport([]).status, 2);
    const help = runExport(["--help"]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /usage: export-solana-public\.mjs --out/);
  });

  test("refuses odd --out values: the root, the source repo, inside it, around it", () => {
    refused(["--out", "/"], /file system root/);
    refused(["--out", repo], /inside the source repo/);
    refused(["--out", "."], /inside the source repo/, { cwd: path.join(repo, "apps") });
    const nested = makePublicCheckout(path.join(repo, "nested-public"));
    refused(["--out", nested], /inside the source repo/);
    fs.rmSync(nested, { recursive: true, force: true });
    refused(["--out", tmpRoot], /contains the source repo/);
  });

  test("resolves a relative --out against the working directory", () => {
    const out = makePublicCheckout("public-relative");
    const result = runExport(["--out", "public-relative"], { cwd: tmpRoot });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.ok(fs.existsSync(path.join(out, "EXPORT.json")));
    refused(["--out", "public-relative"], /does not exist/, { cwd: path.join(out, "docs") });
  });

  test("refuses a directory that is not the top of its own checkout, or a worktree of the source", () => {
    const parent = makePublicCheckout("public-parent");
    const sub = makePublicCheckout(path.join(parent, "sub"), { gitRepo: false });
    refused(["--out", sub], /not the top of its own git checkout/);

    const worktree = path.join(tmpRoot, "source-worktree");
    fixtureGit(repo, ["worktree", "add", "-q", "--detach", worktree, "HEAD"]);
    makePublicCheckout(worktree, { gitRepo: false });
    refused(["--out", worktree], /a worktree of the source repo/);
    fixtureGit(repo, ["worktree", "remove", "--force", worktree]);
  });

  test("refuses an --out, or a temporary directory, whose path gitleaks' upstream allowlist skips", () => {
    const out = makePublicCheckout(path.join(tmpRoot, "env", "lib", "public"), { files: { "mobile/keep.ts": "keep\n" } });
    const before = snapshot(out);
    refused(["--out", out], /its path matches gitleaks' upstream path allowlist/);
    assert.deepEqual(snapshot(out), before);

    const clean = makePopulatedCheckout("public-upstream-tmpdir");
    const cleanBefore = snapshot(clean);
    const tmp = path.join(tmpRoot, "site-packages");
    fs.mkdirSync(tmp, { recursive: true });
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = tmp;
    let result;
    try {
      result = runExport(["--out", clean]);
    } finally {
      if (previous === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
    }
    assert.equal(result.status, 1, result.stderr + result.stdout);
    assert.match(result.stderr, /the temporary directory \S+ matches gitleaks' upstream path allowlist/);
    assert.deepEqual(snapshot(clean), cleanBefore);
    assert.deepEqual(fs.readdirSync(tmp), [], "the scratch directory is removed");
  });

  test("refuses uncommitted, untracked or ignored work under mobile/ or api/", () => {
    const cases = [
      ["public-dirty-untracked", (out) => writeFiles(out, { "mobile/new.ts": "new\n" })],
      ["public-dirty-modified", (out) => fs.appendFileSync(path.join(out, "api/src/withdraw/solana/keep.ts"), "// edit\n")],
      [
        "public-dirty-ignored",
        (out) => {
          writeFiles(out, { ".gitignore": "*.log\n" });
          commitPublic(out, "ignore logs");
          writeFiles(out, { "mobile/debug.log": "log\n" });
        },
      ],
    ];
    for (const [name, dirty] of cases) {
      const out = makePopulatedCheckout(name);
      dirty(out);
      const before = snapshot(out);
      refused(["--out", out], /mobile\/ and api\/ have uncommitted, untracked or ignored changes/);
      assert.deepEqual(snapshot(out), before, `${name} must be untouched`);
    }
  });

  test("refuses a .gitleaks.toml that is not the one the public CI enforces", () => {
    const untracked = makePublicCheckout("public-gitleaks-untracked", { gitleaksConfig: null });
    writeFiles(untracked, { ".gitleaks.toml": MINIMAL_PUBLIC_GITLEAKS });
    refused(["--out", untracked], /\.gitleaks\.toml is not tracked/);

    const modified = makePublicCheckout("public-gitleaks-modified");
    fs.appendFileSync(path.join(modified, ".gitleaks.toml"), "# loosened\n");
    refused(["--out", modified], /\.gitleaks\.toml has uncommitted changes/);

    const linked = makePublicCheckout("public-gitleaks-symlink", { gitleaksConfig: null });
    fs.writeFileSync(path.join(tmpRoot, "elsewhere.toml"), MINIMAL_PUBLIC_GITLEAKS);
    fs.symlinkSync(path.join(tmpRoot, "elsewhere.toml"), path.join(linked, ".gitleaks.toml"));
    refused(["--out", linked], /missing \.gitleaks\.toml/);
  });

  test("refuses a symlinked EXPORT.json, DISCLOSURE.md, mobile/ or api/, and writes through none", () => {
    for (const name of ["EXPORT.json", "DISCLOSURE.md", "mobile", "api"]) {
      const out = makePublicCheckout(`public-symlink-${name.replace(".", "-")}`);
      const target = path.join(tmpRoot, `symlink-target-${name}`);
      if (name.includes(".")) fs.writeFileSync(target, "precious\n");
      else writeFiles(target, { "precious.ts": "precious\n" });
      fs.symlinkSync(target, path.join(out, name));
      commitPublic(out);
      const before = snapshot(out);
      const targetBefore = fs.lstatSync(target).isDirectory() ? snapshot(target) : fs.readFileSync(target);
      refused(["--out", out], new RegExp(`${name.replace(".", "\\.")} is a symlink`));
      assert.deepEqual(snapshot(out), before);
      assert.deepEqual(fs.lstatSync(target).isDirectory() ? snapshot(target) : fs.readFileSync(target), targetBefore);
    }
  });
});

describe("refusing an unsafe --ref", () => {
  test("defaults to origin/main, not HEAD", () => {
    const source = makeSourceRepo("monorepo-default-ref");
    const published = fixtureGit(source, ["rev-parse", "HEAD"]).trim();
    commit(source, "2026-09-23T08:00:00Z", "feat: solana unmerged work", {
      "apps/app/src/solana/unmerged.ts": "export const unmerged = 1;\n",
    });
    const out = makePublicCheckout("public-default-ref");
    const result = runExport(["--out", out], { repo: source });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, "EXPORT.json"), "utf8")).source_commit, published);
    assert.equal(fs.existsSync(path.join(out, "mobile/src/solana/unmerged.ts")), false);

    // HEAD is ahead of origin/main, so asking for it is refused.
    const ahead = makePublicCheckout("public-ahead-ref");
    const refusedHead = runExport(["--out", ahead, "--ref", "HEAD"], { repo: source });
    assert.equal(refusedHead.status, 2);
    assert.match(refusedHead.stderr, /is not on origin\/main; only merged code is exported/);
  });

  test("refuses a commit off origin/main and a repo without origin/main", () => {
    const side = fixtureGit(repo, ["commit-tree", `${headSha}^{tree}`, "-p", headSha, "-m", "side"], FIXED_DATE).trim();
    const out = makePopulatedCheckout("public-side-ref");
    const before = snapshot(out);
    const result = runExport(["--out", out, "--ref", side]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, new RegExp(`${side.slice(0, 12)} is not on origin/main`));
    assert.deepEqual(snapshot(out), before);

    assert.equal(runExport(["--out", out, "--ref", "no-such-ref"]).status, 2);

    const orphan = initRepo("monorepo-no-origin");
    commit(orphan, "2026-09-20T08:00:00Z", "feat: solana base", { "apps/app/src/solana/a.ts": "export {};\n" });
    const noOrigin = runExport(["--out", out, "--ref", "HEAD"], { repo: orphan });
    assert.equal(noOrigin.status, 2);
    assert.match(noOrigin.stderr, /refs\/remotes\/origin\/main does not resolve; fetch origin first/);
  });
});

describe("refusing allowlisted entries that cannot be exported safely", () => {
  /** Runs the export of `source` into a populated checkout; it must exit 1 and touch nothing. */
  function refusedEntries(name, source, patterns, argv = []) {
    const out = makePopulatedCheckout(`public-${name}`);
    const before = snapshot(out);
    const result = runExport(["--out", out, ...argv], { repo: source });
    assert.equal(result.status, 1, `${name}: ${result.stderr}${result.stdout}`);
    assert.match(result.stderr, /the allowlist matched entries that cannot be exported/);
    for (const pattern of patterns) assert.match(result.stderr, pattern);
    assert.deepEqual(snapshot(out), before, `${name}: a pre-populated --out must stay byte-identical`);
  }

  test("a committed symlink", () => {
    const source = makeSourceRepo("monorepo-symlink", {
      index: (dir) => {
        fs.symlinkSync("../../../../package.json", path.join(dir, "apps/app/src/solana/link.ts"));
        fixtureGit(dir, ["add", "apps/app/src/solana/link.ts"]);
      },
    });
    refusedEntries("symlink", source, [/apps\/app\/src\/solana\/link\.ts: not a regular file \(mode 120000\)/]);
  });

  test("a gitlink (submodule entry)", () => {
    const source = makeSourceRepo("monorepo-gitlink", {
      index: (dir) => {
        const sha = fixtureGit(dir, ["rev-parse", "HEAD"]).trim();
        fixtureGit(dir, ["update-index", "--add", "--cacheinfo", `160000,${sha},apps/app/src/solana/sub`]);
      },
    });
    refusedEntries("gitlink", source, [/apps\/app\/src\/solana\/sub: not a regular file \(mode 160000\)/]);
  });

  test("an executable blob (mode 100755)", () => {
    const source = makeSourceRepo("monorepo-executable", {
      files: { "apps/api/src/withdraw/solana/run.ts": "export {};\n" },
      index: (dir) => fixtureGit(dir, ["update-index", "--chmod=+x", "apps/api/src/withdraw/solana/run.ts"]),
    });
    refusedEntries("executable", source, [/run\.ts: mode 100755; only 100644 regular files are exported/]);
  });

  test("an unsafe path built with git mktree", () => {
    const source = initRepo("monorepo-unsafe-path");
    const blob = hashBlob(source, "export {};\n");
    const mktree = (entries) =>
      fixtureGit(
        source,
        ["mktree", "-z"],
        undefined,
        entries.map(([mode, type, sha, name]) => `${mode} ${type} ${sha}\t${name}\0`).join(""),
      ).trim();
    let tree = mktree([
      ["100644", "blob", blob, ".."],
      ["100644", "blob", blob, "a\\b.ts"],
      ["100644", "blob", blob, "ok.ts"],
    ]);
    for (const name of ["solana", "src", "app", "apps"]) tree = mktree([["040000", "tree", tree, name]]);
    const crafted = fixtureGit(source, ["commit-tree", tree, "-m", "feat: solana crafted"], FIXED_DATE).trim();
    fixtureGit(source, ["update-ref", "refs/remotes/origin/main", crafted]);
    refusedEntries(
      "unsafe-path",
      source,
      [/apps\/app\/src\/solana\/\.\.: unsafe path/, /apps\/app\/src\/solana\/a\\b\.ts: unsafe path/],
      ["--ref", crafted],
    );
  });

  test("a path under a directory check-hidden-code --dir skips, or a gitleaks control file", () => {
    const skippable = SCANNER_SKIPPED_DIRS.filter((dir) => dir !== ".git"); // git cannot commit .git/
    const source = makeSourceRepo("monorepo-skipped-dirs", {
      files: {
        ...Object.fromEntries(skippable.map((name) => [`apps/app/src/solana/${name}/x.ts`, "export {};\n"])),
        "apps/api/src/withdraw/solana/Build/y.ts": "export {};\n",
        "apps/api/src/withdraw/solana/deep/.gitleaksignore": "x:generic-api-key:1\n",
      },
    });
    refusedEntries("skipped-dirs", source, [
      ...skippable.map(
        (name) =>
          new RegExp(`apps/app/src/solana/${name.replace(".", "\\.")}/x\\.ts: has a ${name.replace(".", "\\.")}/ segment`),
      ),
      /apps\/api\/src\/withdraw\/solana\/Build\/y\.ts: has a Build\/ segment/,
      /deep\/\.gitleaksignore: is a gitleaks control file/,
    ]);
  });

  // Separate fixtures: each refusal must be fatal on its own, or one could mask the other.
  test("an .svg and a .bin under the allowlist are refused on their own", () => {
    const source = makeSourceRepo("monorepo-extensions", {
      files: {
        "apps/app/src/solana/logo.svg": '<svg xmlns="http://www.w3.org/2000/svg"/>\n',
        "apps/api/src/withdraw/solana/blob.bin": CRLF_AND_BINARY,
      },
    });
    refusedEntries("extensions", source, [
      /apps\/app\/src\/solana\/logo\.svg: extension \.svg is not exported \(only \.ts \.tsx \.js \.mjs \.cjs \.json \.md\)/,
      /apps\/api\/src\/withdraw\/solana\/blob\.bin: extension \.bin is not exported/,
    ]);
  });

  test("a lockfile name gitleaks' upstream allowlist skips is refused on its own", () => {
    const source = makeSourceRepo("monorepo-lockfile", {
      files: { "apps/api/src/withdraw/solana/package-lock.json": "{}\n" },
    });
    refusedEntries("lockfile", source, [
      /apps\/api\/src\/withdraw\/solana\/package-lock\.json: is a path gitleaks' upstream allowlist skips/,
    ]);
  });

  test("targets that differ only by case", () => {
    const source = makeSourceRepo("monorepo-case-fold", {
      index: (dir) => {
        const blob = hashBlob(dir, "export {};\n");
        for (const file of [
          "apps/app/src/solana/Dup.ts",
          "apps/app/src/solana/dup.ts",
          "apps/api/src/withdraw/solana/Dir/a.ts",
          "apps/api/src/withdraw/solana/dir/b.ts",
        ]) {
          fixtureGit(dir, ["update-index", "--add", "--cacheinfo", `100644,${blob},${file}`]);
        }
      },
    });
    refusedEntries("case-fold", source, [
      /mobile\/src\/solana\/(dup|Dup)\.ts: collides with mobile\/src\/solana\/(Dup|dup)\.ts/,
      /api\/src\/withdraw\/solana\/(dir|Dir): collides with api\/src\/withdraw\/solana\/(Dir|dir)/,
    ]);
  });
});

describe("scanning", () => {
  const isMetadataScan = (args) => args.some((arg) => arg.endsWith(`${path.sep}rendered`));

  test("scans the rendered metadata before writing, then mobile/ and api/, with both gitleaks passes", () => {
    const out = makePublicCheckout("public-scan-order");
    const calls = [];
    const stagedSnapshots = [];
    const run = (command, args, options) => {
      if (isMetadataScan(args)) {
        // Nothing may be written before the metadata scan.
        assert.equal(fs.existsSync(path.join(out, "EXPORT.json")), false);
        stagedSnapshots.push(snapshot(command === "gitleaks" ? args[1] : args[args.indexOf("--dir") + 1]));
      }
      return cleanScanner(calls)(command, args, options);
    };
    const result = runExport(["--out", out], { run });
    assert.equal(result.status, 0, result.stderr + result.stdout);

    // The metadata scan sees exactly the four rendered files, byte for byte what then lands in <out>.
    assert.equal(stagedSnapshots.length, 3);
    for (const staged of stagedSnapshots) {
      assert.deepEqual(Object.keys(staged).sort(), ["DISCLOSURE.md", "EXPORT.json", "api/README.md", "mobile/README.md"]);
      for (const [file, bytes] of Object.entries(staged)) {
        assert.deepEqual(bytes, fs.readFileSync(path.join(out, file)), `${file} differs from what was scanned`);
      }
    }

    const [metaHidden, ...rest] = calls;
    const metaGitleaks = rest.slice(0, 2);
    const [postHidden, ...postGitleaks] = rest.slice(2);
    const staged = metaHidden.args[2];
    assert.ok(metaHidden.args[0].endsWith(path.join("scripts", "check-hidden-code.mjs")));
    assert.deepEqual(metaHidden.args.slice(1), ["--dir", staged]);
    assert.equal(metaHidden.options.cwd, staged);
    assert.deepEqual(fs.existsSync(staged), false, "the staging directory is removed");
    assert.deepEqual(metaGitleaks.map((call) => call.args[1]), [staged, staged]);
    assert.deepEqual(postHidden.args.slice(1), ["--dir", path.join(out, "mobile"), "--dir", path.join(out, "api")]);
    assert.equal(postHidden.options.cwd, out);
    assert.deepEqual(
      postGitleaks.map((call) => call.args[1]),
      [path.join(out, "mobile"), path.join(out, "api"), path.join(out, "mobile"), path.join(out, "api")],
    );

    const gitleaks = [...metaGitleaks, ...postGitleaks];
    assert.equal(calls.length, 8);
    for (const call of gitleaks) {
      assert.equal(call.args[0], "dir");
      for (const flag of ["--redact", "--no-banner"]) assert.ok(call.args.includes(flag), flag);
      const config = call.args[call.args.indexOf("--config") + 1];
      const ignorePath = call.args[call.args.indexOf("--gitleaks-ignore-path") + 1];
      assert.equal(call.options.cwd, ignorePath, "gitleaks runs where no .gitleaksignore can be");
      assert.ok(!ignorePath.startsWith(out) && !ignorePath.startsWith(REPO_ROOT));
      if (config === path.join(REPO_ROOT, STRICT_GITLEAKS_CONFIG)) {
        assert.ok(call.args.includes("--ignore-gitleaks-allow"), "pass 1 ignores gitleaks:allow");
      } else {
        assert.equal(config, path.join(out, ".gitleaks.toml"));
        assert.ok(!call.args.includes("--ignore-gitleaks-allow"), "pass 2 runs as the public CI does");
      }
    }
    assert.equal(gitleaks.filter((call) => call.args.includes("--ignore-gitleaks-allow")).length, 3);
    assert.match(result.stdout, /scan check-hidden-code metadata: PASS/);
    assert.match(result.stdout, /scan gitleaks pass 1 \(strict\) metadata: PASS/);
    assert.match(result.stdout, /scan gitleaks pass 2 \(public config\) metadata: PASS/);
    assert.match(result.stdout, /scan gitleaks pass 1 \(strict\) mobile\/: PASS/);
    assert.match(result.stdout, /scan gitleaks pass 2 \(public config\) api\/: PASS/);
  });

  test("a finding in the rendered metadata fails closed and writes nothing", () => {
    for (const scanner of ["hidden", "pass1", "pass2", "gitleaks-missing"]) {
      const out = makePopulatedCheckout(`public-meta-${scanner}`);
      const before = snapshot(out);
      const run = (command, args, options) => {
        if (!isMetadataScan(args)) return cleanScanner()(command, args, options);
        const strict = args.includes("--ignore-gitleaks-allow");
        if (scanner === "hidden" && command !== "gitleaks") {
          return { status: 1, stdout: "check-hidden-code: FAILED\n\n  DISCLOSURE.md:9  BIDI  bidi control\n", stderr: "", error: null };
        }
        if (command === "gitleaks" && ((scanner === "pass1" && strict) || (scanner === "pass2" && !strict))) {
          const report = [{ RuleID: "generic-api-key", File: path.join(args[1], "EXPORT.json"), StartLine: 4, Secret: "LEAKVALUE" }];
          return { status: 1, stdout: JSON.stringify(report), stderr: "", error: null };
        }
        if (command === "gitleaks" && scanner === "gitleaks-missing") {
          return { status: null, stdout: "", stderr: "", error: Object.assign(new Error("spawn gitleaks ENOENT"), { code: "ENOENT" }) };
        }
        return cleanScanner()(command, args, options);
      };
      const result = runExport(["--out", out], { run });
      assert.equal(result.status, 1, scanner);
      assert.match(result.stdout, /did not scan clean; nothing was written/);
      assert.deepEqual(snapshot(out), before, `${scanner}: --out must be untouched`);
      assert.doesNotMatch(result.stdout + result.stderr, /LEAKVALUE/);
    }
  });

  test("a finding in mobile/ or api/ exits 1, keeps the output, and prints no value", () => {
    const out = makePublicCheckout("public-finding");
    const leak = ["mongodb+srv://u", "LEAKVALUE@cluster.example.invalid"].join(":");
    const run = (command, args, options) => {
      if (command === "gitleaks" && args[1] === path.join(out, "api") && !args.includes("--ignore-gitleaks-allow")) {
        return {
          status: 1,
          stdout: JSON.stringify([
            {
              RuleID: "generic-api-key",
              File: path.join(out, "api/src/withdraw/solana/c.ts"),
              StartLine: 1,
              Match: leak,
              Secret: "REDACTED",
            },
          ]),
          stderr: "leaks found: 1",
          error: null,
        };
      }
      return cleanScanner()(command, args, options);
    };
    const result = runExport(["--out", out], { run });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /scan gitleaks pass 2 \(public config\) api\/: FAIL \(1 finding\(s\)\)/);
    assert.match(result.stdout, /api\/src\/withdraw\/solana\/c\.ts:1 {2}generic-api-key/);
    assert.match(result.stdout, /scan gitleaks pass 1 \(strict\) api\/: PASS/);
    assert.match(result.stdout, /output is kept/);
    assert.doesNotMatch(result.stdout + result.stderr, /LEAKVALUE/);
    assert.ok(fs.existsSync(path.join(out, "api/src/withdraw/solana/c.ts")), "output kept for inspection");

    // A scanner that cannot run is a failure too.
    const again = makePublicCheckout("public-finding-missing");
    const missing = runExport(["--out", again], {
      run: (command, args, options) =>
        command === "gitleaks" && !isMetadataScan(args)
          ? { status: null, stdout: "", stderr: "", error: Object.assign(new Error("spawn gitleaks ENOENT"), { code: "ENOENT" }) }
          : cleanScanner()(command, args, options),
    });
    assert.equal(missing.status, 1);
    assert.match(missing.stdout, /gitleaks is not on PATH/);
  });

  test("fails when the strict config is missing instead of letting gitleaks fall back", () => {
    const toolRoot = fs.mkdtempSync(path.join(tmpRoot, "tool-root-"));
    const out = makePopulatedCheckout("public-no-strict-config");
    const before = snapshot(out);
    const result = runExport(["--out", out], { toolRoot });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /export-solana-public\.gitleaks\.toml is missing/);
    assert.deepEqual(snapshot(out), before);
  });
});

describe("the real scanners", () => {
  const realHiddenCode = (command, args, options) =>
    command === "gitleaks"
      ? { status: 0, stdout: "[]", stderr: "", error: null }
      : runCommand(command, args, options);

  test("check-hidden-code passes a clean export", () => {
    const out = makePublicCheckout("public-real-clean");
    const result = runExport(["--out", out], { run: realHiddenCode });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /scan check-hidden-code metadata: PASS \(clean\)/);
    assert.match(result.stdout, /scan check-hidden-code mobile\/ api\/: PASS \(clean\)/);
  });

  test("check-hidden-code fails on code concealed behind whitespace, without echoing it", () => {
    const payload = `PAYLOAD_MARKER(${"x".repeat(240)});`;
    const source = makeSourceRepo("monorepo-concealed", {
      files: { "apps/api/src/withdraw/solana/k.ts": `export const k = 1;${" ".repeat(40)}${payload}\n` },
    });
    const out = makePublicCheckout("public-real-concealed");
    const result = runExport(["--out", out], { repo: source, run: realHiddenCode });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /scan check-hidden-code mobile\/ api\/: FAIL \(1 finding\(s\)\)/);
    assert.match(result.stdout, /api\/src\/withdraw\/solana\/k\.ts:1 {2}CONCEALED/);
    assert.doesNotMatch(result.stdout, /PAYLOAD_MARKER/);
  });

  test("both gitleaks passes run for real and pass a clean export", { skip: NO_GITLEAKS }, () => {
    const out = makePublicCheckout("public-real-gitleaks-clean");
    const result = runExport(["--out", out], { run: runCommand });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal((result.stdout.match(/: PASS/g) ?? []).length, 8);
  });

  test("pass 1 catches a credential in an exported spec file, without printing it", { skip: NO_GITLEAKS }, () => {
    const credential = ["mongodb+srv://svc", "SPECLEAK77@cluster9.internal.net"].join(":");
    const source = makeSourceRepo("monorepo-spec-credential", {
      files: {
        "apps/api/src/withdraw/solana/k.spec.ts": `// gitleaks:allow\nconst URI = '${credential}/db'; // gitleaks:allow\n`,
      },
    });
    const out = makePublicCheckout("public-real-spec-credential");
    const result = runExport(["--out", out], { repo: source, run: runCommand });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /scan gitleaks pass 1 \(strict\) api\/: FAIL \(1 finding\(s\)\)/);
    assert.match(result.stdout, /api\/src\/withdraw\/solana\/k\.spec\.ts:2 {2}gogocash-mongodb-uri-with-credentials/);
    assert.doesNotMatch(result.stdout + result.stderr, /SPECLEAK77/);
  });
});
