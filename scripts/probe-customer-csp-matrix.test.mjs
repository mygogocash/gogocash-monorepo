import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  DEFAULT_MATRIX_PATHS,
  DEFAULT_BROWSERS,
  buildMatrixReceipt,
  classifyViolation,
  exitCodeForReceipt,
  redactUri,
  summarizeViolations,
} from "./probe-customer-csp-matrix.mjs";

const probeSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "probe-customer-csp-matrix.mjs"),
  "utf8",
);

test("probe-customer-csp-matrix > given URL with query and fragment > then redactUri keeps origin+pathname only", () => {
  assert.equal(
    redactUri(
      "https://preview.gogocash.co/login?oobCode=SECRET&apiKey=abc#state=xyz",
    ),
    "https://preview.gogocash.co/login",
  );
});

test("probe-customer-csp-matrix > given inline or empty blocked URI > then redactUri returns stable tokens", () => {
  assert.equal(redactUri("inline"), "inline");
  assert.equal(redactUri(""), "empty");
  assert.equal(redactUri(null), "empty");
  assert.equal(redactUri("data:text/javascript,alert(1)"), "data:");
  assert.equal(redactUri("blob:https://preview.gogocash.co/uuid"), "blob:");
});

test("probe-customer-csp-matrix > given user-specific path segment > then redactUri replaces it", () => {
  assert.equal(
    redactUri("https://preview.gogocash.co/u/507f1f77bcf86cd799439011/wallet"),
    "https://preview.gogocash.co/u/:id/wallet",
  );
});

test("probe-customer-csp-matrix > given Google gapi loader URL > then redactUri collapses to origin", () => {
  assert.equal(
    redactUri("https://apis.google.com/js/api.js"),
    "https://apis.google.com",
  );
  assert.equal(
    redactUri(
      "https://apis.google.com/_/scs/abc-static/_/js/k=gapi.lb.en.x/m=gapi_iframes/cb=gapi.loaded_0",
    ),
    "https://apis.google.com",
  );
});

test("probe-customer-csp-matrix > given SecurityPolicyViolationEvent fields > then classifyViolation is redacted and stable", () => {
  const row = classifyViolation(
    {
      violatedDirective: "script-src-elem",
      effectiveDirective: "script-src-elem",
      blockedURI: "https://evil.example/x.js?token=1",
      documentURI: "https://preview.gogocash.co/login?next=/wallet",
      sourceFile: "https://preview.gogocash.co/assets/index.js?v=9",
      disposition: "report",
      sample: "alert(1)",
    },
    { browser: "chromium", flow: "login-boot" },
  );

  assert.deepEqual(row, {
    browser: "chromium",
    flow: "login-boot",
    disposition: "report",
    violatedDirective: "script-src-elem",
    effectiveDirective: "script-src-elem",
    blockedURI: "https://evil.example/x.js",
    documentURI: "https://preview.gogocash.co/login",
    sourceFile: "https://preview.gogocash.co/assets/index.js",
  });
  assert.equal("sample" in row, false);
});

test("probe-customer-csp-matrix > given default matrix > then covers required unauth surfaces and browsers", () => {
  assert.deepEqual(DEFAULT_MATRIX_PATHS, ["/", "/login", "/privacy"]);
  assert.deepEqual(DEFAULT_BROWSERS, ["chromium", "firefox", "webkit"]);
});

test("probe-customer-csp-matrix > given runtime browser import > then uses declared @playwright/test dep", () => {
  assert.match(probeSource, /import\(["']@playwright\/test["']\)/);
  assert.doesNotMatch(probeSource, /import\(["']playwright["']\)/);
});

test("probe-customer-csp-matrix > given duplicate violations > then summarizeViolations aggregates by key", () => {
  const summary = summarizeViolations([
    {
      browser: "chromium",
      flow: "boot",
      disposition: "report",
      violatedDirective: "script-src-elem",
      effectiveDirective: "script-src-elem",
      blockedURI: "inline",
      documentURI: "https://preview.gogocash.co/",
      sourceFile: "empty",
    },
    {
      browser: "chromium",
      flow: "boot",
      disposition: "report",
      violatedDirective: "script-src-elem",
      effectiveDirective: "script-src-elem",
      blockedURI: "inline",
      documentURI: "https://preview.gogocash.co/",
      sourceFile: "empty",
    },
    {
      browser: "firefox",
      flow: "boot",
      disposition: "report",
      violatedDirective: "connect-src",
      effectiveDirective: "connect-src",
      blockedURI: "https://example.com/api",
      documentURI: "https://preview.gogocash.co/",
      sourceFile: "empty",
    },
  ]);

  assert.equal(summary.total, 3);
  assert.equal(summary.unique, 2);
  assert.equal(
    summary.buckets.find((b) => b.blockedURI === "inline")?.count,
    2,
  );
});

test("probe-customer-csp-matrix > given clean receipt > then exitCodeForReceipt is 0", () => {
  const receipt = buildMatrixReceipt({
    host: "https://preview.gogocash.co",
    commit: "cb166a66ff17",
    runs: [
      { run: 1, browsers: { chromium: { violations: [] } } },
      { run: 2, browsers: { chromium: { violations: [] } } },
    ],
  });
  assert.equal(exitCodeForReceipt(receipt), 0);
  assert.equal(receipt.unexplainedViolationCount, 0);
});

test("probe-customer-csp-matrix > given unexplained violation > then exitCodeForReceipt is 1", () => {
  const receipt = buildMatrixReceipt({
    host: "https://preview.gogocash.co",
    commit: "cb166a66ff17",
    runs: [
      {
        run: 1,
        browsers: {
          chromium: {
            violations: [
              {
                browser: "chromium",
                flow: "boot",
                disposition: "report",
                violatedDirective: "script-src-elem",
                effectiveDirective: "script-src-elem",
                blockedURI: "https://evil.example/x.js",
                documentURI: "https://preview.gogocash.co/",
                sourceFile: "empty",
              },
            ],
          },
        },
      },
    ],
  });
  assert.equal(exitCodeForReceipt(receipt), 1);
  assert.equal(receipt.unexplainedViolationCount, 1);
});
