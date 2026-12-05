import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { scrubGitEnv } from "./lib/scrub-git-env.mjs";

import {
  readAndValidateGitleaksIgnore,
  validateBaselineRegister,
  validateGitleaksIgnore,
} from "./gitleaks-baseline-validate.mjs";
import { GOOGLE_API_KEY_PATTERN } from "./no-hardcoded-google-api-keys.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ignorePath = resolve(repoRoot, ".gitleaksignore");
const unsafeReportPath = resolve(repoRoot, ".gitleaks-baseline.json");
const metadataPath = resolve(repoRoot, ".gitleaks-baseline-metadata.json");
const configPath = resolve(repoRoot, ".gitleaks.toml");
const temporaryRoots = [];

function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...scrubGitEnv(),
      GIT_AUTHOR_NAME: "Gitleaks Canary",
      GIT_AUTHOR_EMAIL: "gitleaks-canary@test.invalid",
      GIT_COMMITTER_NAME: "Gitleaks Canary",
      GIT_COMMITTER_EMAIL: "gitleaks-canary@test.invalid",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
    },
  });
}

test.after(() => {
  for (const root of temporaryRoots) {
    rmSync(root, { recursive: true, force: true });
  }
});

test("baseline > committed ignore contains only exact immutable fingerprints", () => {
  const summary = readAndValidateGitleaksIgnore(ignorePath);

  assert.ok(summary.fingerprintCount > 0);
  assert.equal(
    existsSync(unsafeReportPath),
    false,
    "raw Gitleaks JSON reports duplicate contributor PII and must not be committed",
  );
});

test("baseline > metadata is complete, value-free, and matches the ignore", () => {
  const ignoredFingerprints = readFileSync(ignorePath, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .sort();
  const metadataText = readFileSync(metadataPath, "utf8");
  const metadata = JSON.parse(metadataText);
  const metadataFingerprints = metadata.fingerprints
    .map((item) => item.fingerprint)
    .sort();

  assert.match(metadata.source_sha, /^[0-9a-f]{40}$/);
  const sourceIsReachable = spawnSync(
    "git",
    ["merge-base", "--is-ancestor", metadata.source_sha, "HEAD"],
    { cwd: repoRoot, encoding: "utf8", env: scrubGitEnv() },
  );
  assert.equal(sourceIsReachable.status, 0);
  assert.equal(
    metadata.config_sha256,
    createHash("sha256").update(readFileSync(configPath)).digest("hex"),
  );
  assert.equal(metadata.scanner.version, "8.30.1");
  assert.ok(metadata.finding_count >= ignoredFingerprints.length);
  assert.equal(metadata.fingerprint_count, ignoredFingerprints.length);
  assert.deepEqual(metadataFingerprints, ignoredFingerprints);
  assert.ok(
    metadata.fingerprints.every((item) =>
      ["rotate", "restrict", "revoke", "justified false positive"].includes(
        item.disposition,
      ),
    ),
  );
  assert.doesNotMatch(metadataText, /"Secret"|"Match"|"Author"|"Email"/);
});

// WHY THESE EXIST: suppressing a historical fingerprint is containment, not
// remediation. Before these checks, every rotate/restrict entry carried a
// free-text status like "pending provider-side receipt" that nothing asserted
// and nothing expired, so the register read identically whether or not a single
// credential had actually been rotated. An unresolved actionable entry now has
// to name a date, and a resolved one has to name a value-free receipt.
const registerEntry = (overrides = {}) => ({
  fingerprint: "0000000000000000000000000000000000000000:file.ts:gcp-api-key:1",
  rule: "gcp-api-key",
  historical_path: "file.ts",
  owner: "Founder / Google Cloud console",
  disposition: "restrict",
  status: "pending",
  due_by: "2099-01-01",
  ...overrides,
});
const registerOf = (...entries) => ({
  classified_at: "2026-07-28",
  fingerprints: entries,
});
const TODAY = "2026-07-28";

test("register > the committed register satisfies the disposition contract", () => {
  const metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
  const summary = validateBaselineRegister(metadata, { today: TODAY });

  assert.equal(summary.total, metadata.fingerprints.length);
  assert.equal(
    summary.actionableOpen + summary.actionableComplete + summary.falsePositives,
    summary.total,
    "every entry must be actionable-open, actionable-complete, or a false positive",
  );
  assert.match(metadata.classified_at, /^\d{4}-\d{2}-\d{2}$/);
});

test("register > an unresolved rotation must name a deadline", () => {
  assert.throws(
    () => validateBaselineRegister(registerOf(registerEntry({ due_by: undefined })), { today: TODAY }),
    /due_by/,
    "a pending rotate/restrict/revoke entry without a date can sit forever",
  );
  assert.throws(
    () => validateBaselineRegister(registerOf(registerEntry({ due_by: "next week" })), { today: TODAY }),
    /due_by/,
  );
});

test("register > a deadline that has passed fails the gate", () => {
  assert.throws(
    () => validateBaselineRegister(registerOf(registerEntry({ due_by: "2026-07-27" })), { today: TODAY }),
    /overdue/i,
    "an expired deadline must break the gate, not be ignored",
  );
  // The boundary day itself is still inside the window.
  assert.doesNotThrow(() =>
    validateBaselineRegister(registerOf(registerEntry({ due_by: TODAY })), { today: TODAY }),
  );
});

test("register > a completed rotation must carry a value-free receipt", () => {
  assert.throws(
    () =>
      validateBaselineRegister(
        registerOf(registerEntry({ status: "complete", due_by: undefined })),
        { today: TODAY },
      ),
    /receipt/,
    "claiming completion without evidence is exactly the gap being closed",
  );
  assert.doesNotThrow(() =>
    validateBaselineRegister(
      registerOf(
        registerEntry({
          status: "complete",
          due_by: undefined,
          receipt: "issue #1058 comment 2026-08-01: key uid restricted, provider receipt attached",
        }),
      ),
      { today: TODAY },
    ),
  );
});

test("register > a false positive has nothing to complete and needs a rationale", () => {
  const fp = { disposition: "justified false positive", due_by: undefined };
  assert.throws(
    () =>
      validateBaselineRegister(registerOf(registerEntry({ ...fp, status: "pending" })), {
        today: TODAY,
      }),
    /not applicable/,
  );
  assert.throws(
    () =>
      validateBaselineRegister(
        registerOf(registerEntry({ ...fp, status: "not applicable" })),
        { today: TODAY },
      ),
    /rationale/,
  );
  assert.doesNotThrow(() =>
    validateBaselineRegister(
      registerOf(
        registerEntry({
          ...fp,
          status: "not applicable",
          rationale: "fixture, documentation, or non-secret token name",
        }),
      ),
      { today: TODAY },
    ),
  );
});

test("register > unknown status or disposition values are rejected", () => {
  assert.throws(
    () => validateBaselineRegister(registerOf(registerEntry({ status: "almost done" })), { today: TODAY }),
    /status/,
  );
  assert.throws(
    () => validateBaselineRegister(registerOf(registerEntry({ disposition: "ignore" })), { today: TODAY }),
    /disposition/,
  );
  assert.throws(
    () => validateBaselineRegister(registerOf(), { today: TODAY }),
    /at least one/,
  );
});

test("register > a receipt may not smuggle a credential-shaped value", () => {
  assert.throws(
    () =>
      validateBaselineRegister(
        registerOf(
          registerEntry({
            status: "complete",
            due_by: undefined,
            receipt: `restricted key AIzaSy${"A1b2C3d4E5f6G7h8J9k0L1m2N3o4P5q6"}`,
          }),
        ),
        { today: TODAY },
      ),
    /value-free/i,
  );
});

test("baseline > broad, duplicate, or unsorted ignores fail validation", () => {
  const first = "0000000000000000000000000000000000000000:file:rule:1";
  const second = "1111111111111111111111111111111111111111:file:rule:2";
  assert.throws(
    () => validateGitleaksIgnore(["file:rule"]),
    /not an exact/,
  );
  assert.throws(
    () => validateGitleaksIgnore([first, first]),
    /duplicated/,
  );
  assert.throws(() => validateGitleaksIgnore([second, first]), /must be sorted/);
});

test("baseline > current HEAD history passes against the committed baseline", () => {
  const result = spawnSync(
    "gitleaks",
    [
      "git",
      "--no-banner",
      "--redact=100",
      "--config",
      configPath,
      "--log-opts=HEAD",
    ],
    { cwd: repoRoot, encoding: "utf8" },
  );

  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});

test("regression canary > a newly committed fake credential fails with a redacted report", () => {
  const root = mkdtempSync(join(tmpdir(), "gitleaks-canary-"));
  temporaryRoots.push(root);
  const reportPath = join(root, "report.json");
  const fixtureConfig = join(root, ".gitleaks.toml");
  cpSync(configPath, fixtureConfig);

  git(root, "init", "-q", "--initial-branch=main");
  writeFileSync(
    join(root, "canary.env"),
    `JWT_SECRET=${["canary", "not", "real", "0123456789abcdef"].join("-")}\n`,
    { mode: 0o600 },
  );
  git(root, "add", "canary.env");
  git(root, "commit", "-q", "-m", "canary");

  const result = spawnSync(
    "gitleaks",
    [
      "git",
      "--no-banner",
      "--redact=100",
      "--config",
      fixtureConfig,
      "--report-format",
      "json",
      "--report-path",
      reportPath,
      "--log-opts=HEAD",
    ],
    { cwd: root, encoding: "utf8" },
  );

  assert.equal(
    result.status,
    1,
    `expected leak exit 1, got ${result.status}\n${result.stdout}${result.stderr}`,
  );
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  assert.ok(
    report.some(
      (finding) =>
        finding.File === "canary.env" &&
        finding.RuleID === "gogocash-jwt-secret" &&
        finding.Secret === "REDACTED",
    ),
    "canary report must contain the expected redacted fixture finding",
  );
});

test("regression canary > a JWT inside a URL query is caught (#2819)", () => {
  // The upstream `jwt` rule needs a quote, whitespace, `;` or end of line after
  // the token; in a URL it is followed by `&`, which is how twelve real session
  // JWTs reached apps/app/evidence/ unflagged. Built at runtime so this file
  // never holds a scannable token itself.
  const segment = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const jwt = [
    segment({ alg: "HS256", typ: "JWT" }),
    segment({ userId: "canary-not-a-real-user", exp: 1 }),
    Buffer.from("canary-signature-not-real-0123456789").toString("base64url"),
  ].join(".");

  const root = mkdtempSync(join(tmpdir(), "gitleaks-jwt-url-canary-"));
  temporaryRoots.push(root);
  const reportPath = join(root, "report.json");
  const fixtureConfig = join(root, ".gitleaks.toml");
  cpSync(configPath, fixtureConfig);

  git(root, "init", "-q", "--initial-branch=main");
  writeFileSync(
    join(root, "report.json.txt"),
    `{"detail":"gogocash://auth/callback?token=${jwt}&callbackUrl=%2F opened"}\n`,
    { mode: 0o600 },
  );
  git(root, "add", "report.json.txt");
  git(root, "commit", "-q", "-m", "canary");

  const result = spawnSync(
    "gitleaks",
    [
      "git",
      "--no-banner",
      "--redact=100",
      "--config",
      fixtureConfig,
      "--report-format",
      "json",
      "--report-path",
      reportPath,
      "--log-opts=HEAD",
    ],
    { cwd: root, encoding: "utf8" },
  );

  assert.equal(
    result.status,
    1,
    `expected leak exit 1, got ${result.status}\n${result.stdout}${result.stderr}`,
  );
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  assert.ok(
    report.some(
      (finding) =>
        finding.File === "report.json.txt" &&
        finding.RuleID === "gogocash-jwt-in-url" &&
        finding.Secret === "REDACTED",
    ),
    "a JWT in a URL query must be reported by gogocash-jwt-in-url, redacted",
  );
});

test("regression canary > a JWT before <, ), a comma or a full stop is caught, by one rule", () => {
  // The upstream `jwt` rule ends a token only at a quote, `|`, whitespace, a
  // backtick, `;` or end of line, so a token in an XML value, a call argument,
  // a list or a sentence passed every gate. gogocash-jwt-any-ending reports
  // those endings and leaves the quoted and URL cases to the rules that
  // already report them. Built at runtime so this file never holds a token.
  const segment = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const jwt = [
    segment({ alg: "HS256", typ: "JWT" }),
    segment({ userId: "canary-not-a-real-user", exp: 1 }),
    Buffer.from("canary-signature-not-real-0123456789").toString("base64url"),
  ].join(".");

  const root = mkdtempSync(join(tmpdir(), "gitleaks-jwt-ending-canary-"));
  temporaryRoots.push(root);
  const reportPath = join(root, "report.json");
  const fixtureConfig = join(root, ".gitleaks.toml");
  cpSync(configPath, fixtureConfig);

  const cases = {
    "xml-value.txt": { line: `<token>${jwt}</token>`, rule: "gogocash-jwt-any-ending" },
    "call-argument.txt": { line: `call(${jwt})`, rule: "gogocash-jwt-any-ending" },
    "list-item.txt": { line: `list = [${jwt}, x]`, rule: "gogocash-jwt-any-ending" },
    "sentence.txt": { line: `see ${jwt}.`, rule: "gogocash-jwt-any-ending" },
    "quoted.txt": { line: `header: "${jwt}"`, rule: "jwt" },
    "url-query.txt": { line: `https://x.test/cb?token=${jwt}&next=1`, rule: "gogocash-jwt-in-url" },
  };

  git(root, "init", "-q", "--initial-branch=main");
  for (const [file, { line }] of Object.entries(cases)) {
    writeFileSync(join(root, file), `${line}\n`, { mode: 0o600 });
  }
  git(root, "add", ...Object.keys(cases));
  git(root, "commit", "-q", "-m", "canary");

  const result = spawnSync(
    "gitleaks",
    [
      "git",
      "--no-banner",
      "--redact=100",
      "--config",
      fixtureConfig,
      "--report-format",
      "json",
      "--report-path",
      reportPath,
      "--log-opts=HEAD",
    ],
    { cwd: root, encoding: "utf8" },
  );

  assert.equal(
    result.status,
    1,
    `expected leak exit 1, got ${result.status}\n${result.stdout}${result.stderr}`,
  );
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  for (const [file, { rule }] of Object.entries(cases)) {
    const rules = report
      .filter((finding) => finding.File === file)
      .map((finding) => finding.RuleID)
      .sort();
    assert.deepEqual(rules, [rule], `${file} must be reported by ${rule} alone`);
  }
  assert.ok(
    report.every((finding) => finding.Secret === "REDACTED"),
    "every finding must be redacted",
  );
});

test("#6920: a non-publish secret in legal-documents-p7 recordings is still flagged", () => {
  // gitleaks 8.30.1 scopes a top-level allowlist to rules only through
  // targetRules. A `rules` key is ignored, the block becomes global, and
  // `gitleaks dir` then skips every file the path matches. This canary fails
  // closed on that regression: the publish line stays quiet, and both a
  // non-publish api_key line and a JWT on a publish line are still reported.
  // Values are built at runtime so this file never holds a scannable token.
  const config = readFileSync(configPath, "utf8");
  assert.match(config, /targetRules = \["generic-api-key"\]/);
  assert.equal(config.includes('rules = ["generic-api-key"]'), false);

  const segment = (value) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const jwt = [
    segment({ alg: "HS256", typ: "JWT" }),
    segment({ userId: "canary-not-a-real-user", exp: 1 }),
    Buffer.from("canary-signature-not-real-0123456789").toString("base64url"),
  ].join(".");
  const apiKey = ["0123456789abcdef", "fedcba9876543210", "0011223344556677"].join(
    "",
  );
  const publishLine = 2;
  const apiLine = 3;
  const jwtLine = 4;
  const recording = [
    "{",
    '  "publish_request_key": "publish-canary-step",',
    `  "api_key": "${apiKey}",`,
    `  "publish_request_key": "publish-canary-step", "session": "${jwt}"`,
    "}",
    "",
  ].join("\n");

  const root = mkdtempSync(join(tmpdir(), "gitleaks-legal-p7-canary-"));
  temporaryRoots.push(root);
  const rel =
    "apps/api/src/test-support/recorded/legal-documents-p7/canary.json";
  const fixtureConfig = join(root, ".gitleaks.toml");
  cpSync(configPath, fixtureConfig);
  mkdirSync(join(root, dirname(rel)), { recursive: true });
  writeFileSync(join(root, rel), recording, { mode: 0o600 });
  git(root, "init", "-q", "--initial-branch=main");
  git(root, "add", rel);
  git(root, "commit", "-q", "-m", "canary");

  const assertScoped = (report, mode) => {
    const on = (line) => report.filter((finding) => finding.StartLine === line);
    assert.deepEqual(
      on(publishLine).map((finding) => finding.RuleID),
      [],
      `${mode}: the publish line must stay allowlisted`,
    );
    assert.ok(
      on(apiLine).some(
        (finding) =>
          finding.RuleID === "generic-api-key" &&
          finding.File.endsWith("canary.json") &&
          finding.Secret === "REDACTED",
      ),
      `${mode}: a non-publish api_key line must still be flagged`,
    );
    assert.ok(
      on(jwtLine).some(
        (finding) =>
          finding.RuleID === "jwt" &&
          finding.File.endsWith("canary.json") &&
          finding.Secret === "REDACTED",
      ),
      `${mode}: a JWT on a publish line must still be flagged`,
    );
  };

  for (const mode of ["dir", "git"]) {
    const reportPath = join(root, `report-${mode}.json`);
    const args = [
      mode,
      "--no-banner",
      "--redact=100",
      "--config",
      fixtureConfig,
      "--report-format",
      "json",
      "--report-path",
      reportPath,
    ];
    if (mode === "git") args.push("--log-opts=HEAD");
    else args.push(".");
    const result = spawnSync("gitleaks", args, { cwd: root, encoding: "utf8" });
    assert.equal(
      result.status,
      1,
      `${mode}: expected leak exit 1, got ${result.status}\n${result.stdout}${result.stderr}`,
    );
    assertScoped(JSON.parse(readFileSync(reportPath, "utf8")), mode);
  }
});

test("#6905: provisional-score recordings mute generic-api-key in their own folder only", () => {
  // The #6403 Part 6 block is targetRules = ["generic-api-key"] on
  // quest-provisional-score-p6/[^/]*\.json$. In a file of that folder an
  // event_key sha256 stays quiet and a JWT is still reported, because every
  // other rule stays on. The same event_key one folder down is still
  // reported, because the path ends at the folder's own files (#6905 review
  // M4 and L5). Values are built at runtime so this file never holds a
  // scannable token.
  const folder = "apps/api/src/test-support/recorded/quest-provisional-score-p6";
  const config = readFileSync(configPath, "utf8");
  assert.ok(
    config.includes(`'''(^|/)${folder}/[^/]*\\.json$'''`),
    "the #6403 Part 6 path must end at the folder's own json files",
  );

  const segment = (value) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const jwt = [
    segment({ alg: "HS256", typ: "JWT" }),
    segment({ userId: "canary-not-a-real-member", exp: 1 }),
    Buffer.from("canary-signature-not-real-6905").toString("base64url"),
  ].join(".");
  const eventKey = createHash("sha256")
    .update("canary-not-a-real-score-transition")
    .digest("hex");
  const eventLine = 2;
  const jwtLine = 3;
  const own = `${folder}/canary.json`;
  const nested = `${folder}/nested/canary.json`;
  const recording = (third) =>
    ["{", `  "event_key": "${eventKey}",`, third, "}", ""].join("\n");

  const root = mkdtempSync(join(tmpdir(), "gitleaks-p6-canary-"));
  temporaryRoots.push(root);
  const fixtureConfig = join(root, ".gitleaks.toml");
  cpSync(configPath, fixtureConfig);
  for (const [rel, third] of [
    [own, `  "session": "${jwt}"`],
    [nested, '  "note": "canary"'],
  ]) {
    mkdirSync(join(root, dirname(rel)), { recursive: true });
    writeFileSync(join(root, rel), recording(third), { mode: 0o600 });
  }
  git(root, "init", "-q", "--initial-branch=main");
  git(root, "add", own, nested);
  git(root, "commit", "-q", "-m", "canary");

  for (const mode of ["dir", "git"]) {
    const reportPath = join(root, `report-${mode}.json`);
    const args = [
      mode,
      "--no-banner",
      "--redact=100",
      "--config",
      fixtureConfig,
      "--report-format",
      "json",
      "--report-path",
      reportPath,
    ];
    if (mode === "git") args.push("--log-opts=HEAD");
    else args.push(".");
    const result = spawnSync("gitleaks", args, { cwd: root, encoding: "utf8" });
    assert.equal(
      result.status,
      1,
      `${mode}: expected leak exit 1, got ${result.status}\n${result.stdout}${result.stderr}`,
    );
    const report = JSON.parse(readFileSync(reportPath, "utf8"));
    const rulesOn = (file, line) =>
      report
        .filter(
          (finding) => finding.File.endsWith(file) && finding.StartLine === line,
        )
        .map((finding) => finding.RuleID);
    assert.deepEqual(
      rulesOn(own, eventLine),
      [],
      `${mode}: the folder's event_key line must stay allowlisted`,
    );
    assert.ok(
      rulesOn(own, jwtLine).includes("jwt"),
      `${mode}: a JWT in the folder must still be flagged`,
    );
    assert.ok(
      rulesOn(nested, eventLine).includes("generic-api-key"),
      `${mode}: an event_key line one folder down must still be flagged`,
    );
  }
});

test("regression canary > a scanner launch failure cannot pass as detection", () => {
  const result = spawnSync("gitleaks-binary-that-does-not-exist", [], {
    cwd: repoRoot,
    encoding: "utf8",
  });

  assert.equal(result.status, null);
  assert.ok(result.error);
});

/**
 * #1760 — the scan reported 33 findings on a clean checkout, every one in a
 * git-ignored, GENERATED path (.next build chunks, coverage HTML, .expo dev
 * logs, local env files, the E2E seed). A scan that is red on a clean tree is
 * worthless: real drift would be buried in permanent noise. These assertions
 * pin the allowlist entries that keep the clean-tree run at zero findings.
 */
test("#1760: generated and local-only paths are allowlisted", () => {
  const config = readFileSync(configPath, "utf8");
  for (const marker of [
    "\\.next/",
    "coverage/",
    "\\.expo/",
    "\\.e2e/",
    "\\.env(",
  ]) {
    assert.ok(
      config.includes(marker),
      `.gitleaks.toml is missing the ${marker} allowlist entry`,
    );
  }
});

test("#1760: secret-scan fails loudly when the config is missing", () => {
  // `gitleaks --config <missing>` prints FTL and still exits 0 — a deleted
  // config would silently downgrade the scan to default rules. The npm script
  // must assert the file exists first.
  const pkg = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8"));
  const script = pkg.scripts["secret-scan"];
  assert.match(script, /test -f \.gitleaks\.toml/);
});

// #7352: the upstream gcp-api-key rule ends a key at a quote, a backtick,
// whitespace, `;` or the end of the line, and it needs a minimum entropy. A
// working key in a Maps URL (`?key=<key>&libraries=places`), a call argument,
// a list or XML therefore passed the pre-commit hook and CI (#7346 binding
// review L4). gogocash-google-api-key uses the pattern of
// scripts/no-hardcoded-google-api-keys.mjs, so a key that check fails on is
// caught on the PR that adds it, in any folder.
// Keys are derived at runtime, so this file never holds a scannable one.
const syntheticGoogleKey = (label, length = 33) =>
  "AIzaSy" +
  createHash("sha256")
    .update(`canary-7352-not-a-real-key-${label}`)
    .digest("base64url")
    .slice(0, length);

const canaryJwt = () => {
  const segment = (value) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return [
    segment({ alg: "HS256", typ: "JWT" }),
    segment({ userId: "canary-not-a-real-member", exp: 1 }),
    Buffer.from("canary-signature-not-real-7352").toString("base64url"),
  ].join(".");
};

function commitFixture(prefix, files) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  temporaryRoots.push(root);
  cpSync(configPath, join(root, ".gitleaks.toml"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(root, dirname(rel)), { recursive: true });
    writeFileSync(join(root, rel), content, { mode: 0o600 });
  }
  git(root, "init", "-q", "--initial-branch=main");
  git(root, "add", ...Object.keys(files));
  git(root, "commit", "-q", "-m", "canary");
  return root;
}

// Runs the clean-tree scan (`dir`, the CI secrets job) and the history scan
// (`git`, DevSecOps and the pre-commit hook) and returns each JSON report.
function scanBothModes(root) {
  const reports = {};
  for (const mode of ["dir", "git"]) {
    const reportPath = join(root, `report-${mode}.json`);
    const args = [
      mode,
      "--no-banner",
      "--redact=100",
      "--config",
      join(root, ".gitleaks.toml"),
      "--report-format",
      "json",
      "--report-path",
      reportPath,
    ];
    if (mode === "git") args.push("--log-opts=HEAD");
    else args.push(".");
    const result = spawnSync("gitleaks", args, { cwd: root, encoding: "utf8" });
    assert.ok(
      result.status === 0 || result.status === 1,
      `${mode}: gitleaks did not run (exit ${result.status})\n${result.stdout}${result.stderr}`,
    );
    reports[mode] = JSON.parse(readFileSync(reportPath, "utf8"));
  }
  return reports;
}

test("#7352: a Google API key is caught whatever character follows it", () => {
  const cases = [
    {
      name: "in a Maps URL, before &",
      line: (key) =>
        `const maps = "https://maps.googleapis.com/maps/api/js?key=${key}&libraries=places";`,
    },
    { name: "as a call argument, before )", line: (key) => `loadMaps(${key});` },
    { name: "in a list, before ,", line: (key) => `const keys = [${key}, fallback];` },
    { name: "as an XML value, before <", line: (key) => `<string>${key}</string>` },
    {
      name: "a short key in quotes",
      line: (key) => `const short = "${key}";`,
      length: 20,
    },
  ];
  const rel = "apps/app/src/canary-maps.ts";
  const source = cases
    .map((item, index) => item.line(syntheticGoogleKey(index, item.length)))
    .concat("")
    .join("\n");
  const root = commitFixture("gitleaks-google-key-canary-", { [rel]: source });

  for (const [mode, report] of Object.entries(scanBothModes(root))) {
    cases.forEach((item, index) => {
      assert.ok(
        report.some(
          (finding) =>
            finding.File.endsWith(rel) &&
            finding.StartLine === index + 1 &&
            finding.RuleID === "gogocash-google-api-key" &&
            finding.Secret === "REDACTED",
        ),
        `${mode}: a key ${item.name} must be reported by gogocash-google-api-key, redacted`,
      );
    });
  }
});

test("#7352: only apps/app's iOS Firebase config is muted, and only for this rule", () => {
  // GoogleService-Info.plist is iOS client config, public by design like the
  // allowlisted google-services.json. The entry names that one file, anchored
  // at the repository root, and sets targetRules, so every other rule still
  // reads it and the same file in any other folder, including a nested copy
  // of the same path, is still reported.
  const keyLine = 4;
  const jwtLine = 5;
  const plist = [
    "<plist>",
    "<dict>",
    "<key>API_KEY</key>",
    `<string>${syntheticGoogleKey("plist")}</string>`,
    `<!-- canary session ${canaryJwt()} -->`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
  const allowed = "apps/app/GoogleService-Info.plist";
  const elsewhere = [
    "apps/web/GoogleService-Info.plist",
    "archive/apps/app/GoogleService-Info.plist",
  ];
  const root = commitFixture("gitleaks-ios-plist-canary-", {
    [allowed]: plist,
    ...Object.fromEntries(elsewhere.map((rel) => [rel, plist])),
  });

  for (const [mode, report] of Object.entries(scanBothModes(root))) {
    // Exact repository-relative match: archive/apps/app/... ends with the
    // allowlisted path, so a suffix match would mix the two files up.
    const inFile = (rel) =>
      report.filter((finding) => finding.File.replace(/^\.\//, "") === rel);
    assert.deepEqual(
      inFile(allowed)
        .filter((finding) => finding.RuleID === "gogocash-google-api-key")
        .map((finding) => finding.StartLine),
      [],
      `${mode}: the apps/app iOS config key must stay allowlisted`,
    );
    assert.ok(
      inFile(allowed).some(
        (finding) => finding.RuleID === "jwt" && finding.StartLine === jwtLine,
      ),
      `${mode}: other rules must still read the apps/app iOS config`,
    );
    for (const rel of elsewhere) {
      assert.ok(
        inFile(rel).some(
          (finding) =>
            finding.RuleID === "gogocash-google-api-key" &&
            finding.StartLine === keyLine &&
            finding.Secret === "REDACTED",
        ),
        `${mode}: ${rel} must still be reported`,
      );
    }
  }
});

test("#7352: gogocash-google-api-key keeps the repo-wide key check's pattern", () => {
  const rule = readFileSync(configPath, "utf8").match(
    /id = "gogocash-google-api-key"[\s\S]*?\nregex = '''(.+)'''/,
  );
  assert.ok(rule, ".gitleaks.toml must define gogocash-google-api-key");
  assert.equal(rule[1], GOOGLE_API_KEY_PATTERN);
});
