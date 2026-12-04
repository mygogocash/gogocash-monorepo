import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { findHardcodedGoogleApiKeys } from "./no-hardcoded-google-api-keys.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Keys are derived at runtime, so this file never holds a scannable one.
const syntheticGoogleKey = (label, infix = "") =>
  "AIzaSy" +
  (
    infix +
    createHash("sha256")
      .update(`canary-7352-not-a-real-key-${label}`)
      .digest("hex")
  ).slice(0, 33);
const shortKey = (length) => "AIzaSy" + "0123456789abcdefghijklmnop".slice(0, length);

function fixtureRepo(t, files) {
  const root = mkdtempSync(join(tmpdir(), "google-key-walk-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

test("#7352: no app source under apps/*/src or apps/*/lib holds a Google API key", () => {
  const findings = findHardcodedGoogleApiKeys(repoRoot);
  assert.deepEqual(
    findings,
    [],
    `Google API key hard-coded at ${findings
      .map(({ file, line }) => `${file}:${line}`)
      .join(", ")}. Read it from the app's environment instead, and rotate it if it is a real key.`,
  );
});

test("#7352: a key is reported by file and line wherever it sits in app source", (t) => {
  const dummyKey = syntheticGoogleKey("dummy", "dummy");
  assert.equal(dummyKey.length, 39);
  const keys = [
    syntheticGoogleKey("maps-url"),
    dummyKey,
    syntheticGoogleKey("tests-dir"),
    syntheticGoogleKey("call-argument"),
    shortKey(20),
  ];
  const root = fixtureRepo(t, {
    // A Maps URL: the key is followed by `&`, which the upstream gcp-api-key rule misses.
    "apps/app/src/maps.ts": `// map\nconst url = "https://maps.googleapis.com/maps/api/js?key=${keys[0]}&libraries=places";\n`,
    // #7352's acceptance case: gitleaks' global allowlist skips any value containing "dummy".
    "apps/app/lib/keys.ts": `export const MAPS_KEY = "${keys[1]}";\n`,
    // .gitleaks.toml skips every __tests__ directory; this walk only skips *.test.* and *.spec.* names.
    "apps/app/src/components/__tests__/fixtures.ts": `export const key = '${keys[2]}';\n`,
    "apps/web/lib/load.mjs": `\n\nloadMaps(${keys[3]}, { region: "TH" });\n`,
    // The shortest value the pattern takes, below gcp-api-key's length and entropy floor.
    "apps/admin/src/short.tsx": `const k = "${keys[4]}";\n`,
  });

  const findings = findHardcodedGoogleApiKeys(root);

  assert.deepEqual(findings, [
    { file: "apps/admin/src/short.tsx", line: 1 },
    { file: "apps/app/lib/keys.ts", line: 1 },
    { file: "apps/app/src/components/__tests__/fixtures.ts", line: 1 },
    { file: "apps/app/src/maps.ts", line: 2 },
    { file: "apps/web/lib/load.mjs", line: 3 },
  ]);
  const report = JSON.stringify(findings);
  for (const key of keys) assert.equal(report.includes(key), false, "a finding must never carry the key");
});

test("#7352: the walk keeps the admin test's roots and skips", (t) => {
  const key = syntheticGoogleKey("skipped");
  const root = fixtureRepo(t, {
    "apps/app/src/maps.test.ts": `const k = "${key}";\n`,
    "apps/app/src/maps.spec.tsx": `const k = "${key}";\n`,
    "apps/admin/lib/env.test.mjs": `const k = "${key}";\n`,
    "apps/app/src/node_modules/maps-sdk/index.js": `const k = "${key}";\n`,
    "apps/admin/src/.next/chunk.js": `const k = "${key}";\n`,
    "apps/app/lib/dist/bundle.js": `const k = "${key}";\n`,
    "apps/app/src/firebase.json": `{"apiKey": "${key}"}\n`,
    "apps/app/GoogleService-Info.plist": `<string>${key}</string>\n`,
    "apps/app/app/(tabs)/index.tsx": `const k = "${key}";\n`,
    "packages/shared/src/maps.ts": `const k = "${key}";\n`,
    // One character short of the pattern's 20-character floor after AIzaSy.
    "apps/app/src/almost.ts": `const k = "${shortKey(19)}";\n`,
  });

  assert.deepEqual(findHardcodedGoogleApiKeys(root), []);
});

test("#7352: a repository without apps reports nothing", (t) => {
  const root = fixtureRepo(t, { "README.md": "# empty\n" });
  assert.deepEqual(findHardcodedGoogleApiKeys(root), []);
});
