import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  readAndValidateGitleaksIgnore,
  validateBaselineRegister,
  validateGitleaksIgnore,
} from "./gitleaks-baseline-validate.mjs";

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
      ...process.env,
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
    { cwd: repoRoot, encoding: "utf8" },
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

/**
 * #2974 / #2995 — signing material for the dApp Store and Solana work.
 *
 * `eas build --local` with `credentialsSource: local` reads apps/app/credentials.json,
 * which holds the keystore passwords in plaintext, next to a keystore file in the
 * shared working tree. Solana tooling writes 64-byte secret keys as JSON arrays or
 * base58 strings. None of these may ever be committable or pass the scan. Fixtures
 * are generated at runtime so this file never holds a scannable value itself.
 */
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base58(bytes) {
  let value = BigInt(`0x${Buffer.from(bytes).toString("hex")}`);
  let out = "";
  while (value > 0n) {
    out = BASE58_ALPHABET[Number(value % 58n)] + out;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    out = `1${out}`;
  }
  return out;
}

function scanCanaryFiles(files) {
  const root = mkdtempSync(join(tmpdir(), "gitleaks-signing-canary-"));
  temporaryRoots.push(root);
  const reportPath = join(root, "report.json");
  const fixtureConfig = join(root, ".gitleaks.toml");
  cpSync(configPath, fixtureConfig);

  git(root, "init", "-q", "--initial-branch=main");
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(root, name), body, { mode: 0o600 });
  }
  git(root, "add", ".");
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
  assert.equal(result.error, undefined, `gitleaks did not start: ${result.error}`);
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    report: JSON.parse(readFileSync(reportPath, "utf8")),
  };
}

function assertReported(report, file, ruleId) {
  assert.ok(
    report.some(
      (finding) =>
        finding.File === file && finding.RuleID === ruleId && finding.Secret === "REDACTED",
    ),
    `${file} must be reported by ${ruleId}, redacted; got ${JSON.stringify(
      report.map((finding) => [finding.File, finding.RuleID]),
    )}`,
  );
}

test("#2974: keystores, local EAS credentials and Solana keypairs are git-ignored", () => {
  const mustBeIgnored = [
    "apps/app/credentials.json",
    "apps/app/credentials/android/keystore.jks",
    "apps/app/dappstore-release.jks",
    "dappstore-upload.keystore",
    "apps/app/credentials/ios/dist-cert.p12",
    "release-signing.p12",
    "deployer-keypair.json",
    "apps/api/fee-payer.keypair.json",
  ];
  const notIgnored = mustBeIgnored.filter(
    (path) =>
      spawnSync("git", ["check-ignore", "-q", "--no-index", path], { cwd: repoRoot }).status !== 0,
  );
  assert.deepEqual(notIgnored, [], `must be git-ignored: ${notIgnored.join(", ")}`);
});

test("regression canary > Android keystore passwords are caught (#2974)", () => {
  const password = () => randomUUID().replaceAll("-", "").slice(0, 20);
  const credentials = {
    android: {
      keystore: {
        keystorePath: "credentials/android/keystore.jks",
        keystorePassword: password(),
        keyAlias: "upload",
        keyPassword: password(),
      },
    },
  };
  const { status, output, report } = scanCanaryFiles({
    "credentials.json.txt": `${JSON.stringify(credentials, null, 2)}\n`,
    "signing.gradle": `storePassword '${password()}'\n`,
  });

  assert.equal(status, 1, `expected leak exit 1, got ${status}\n${output}`);
  assertReported(report, "credentials.json.txt", "gogocash-android-keystore-password");
  assertReported(report, "signing.gradle", "gogocash-android-keystore-password");
});

test("regression canary > a Solana secret key is caught as a JSON array or base58 (#2974)", () => {
  const { status, output, report } = scanCanaryFiles({
    "devnet-wallet.json.txt": `${JSON.stringify([...randomBytes(64)])}\n`,
    "settings.txt": `SOLANA_CLAIM_AUTHORITY_KEYPAIR=${base58(randomBytes(64))}\n`,
  });

  assert.equal(status, 1, `expected leak exit 1, got ${status}\n${output}`);
  assertReported(report, "devnet-wallet.json.txt", "gogocash-solana-keypair-json");
  assertReported(report, "settings.txt", "gogocash-solana-secret-key-base58");
});

test("#2974: public keys, short byte arrays and env references are not flagged", () => {
  const { status, output } = scanCanaryFiles({
    "deployment.json.txt": `${JSON.stringify(
      {
        programId: base58(randomBytes(32)),
        publicKey: base58(randomBytes(32)),
        discriminator: [...randomBytes(8)],
        seed: [...randomBytes(32)],
      },
      null,
      2,
    )}\n`,
    "eas-env.txt": 'keystorePassword: "$ANDROID_KEYSTORE_PASSWORD"\n',
  });

  assert.equal(status, 0, `public data and env references must not be flagged\n${output}`);
});
