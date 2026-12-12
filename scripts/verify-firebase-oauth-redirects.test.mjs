import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  REDIRECT_PROBE_LANES,
  SAME_ORIGIN_SOURCE_PATH,
  buildAuthorizeUrl,
  classifyGoogleResponse,
  handlerUrl,
  parseGateArg,
  readSameOriginHostsFromSource,
  resolveVerdict,
  shouldRetryVerdict,
  summarize,
} from "./verify-firebase-oauth-redirects.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("handlerUrl > given a host > then builds the Firebase helper callback", () => {
  assert.equal(
    handlerUrl("app.gogocash.co"),
    "https://app.gogocash.co/__/auth/handler",
  );
});

test("buildAuthorizeUrl > given client and redirect > then encodes both for Google", () => {
  const url = new URL(
    buildAuthorizeUrl("123-abc.apps.googleusercontent.com", handlerUrl("app.gogocash.co")),
  );

  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/auth");
  assert.equal(url.searchParams.get("client_id"), "123-abc.apps.googleusercontent.com");
  assert.equal(
    url.searchParams.get("redirect_uri"),
    "https://app.gogocash.co/__/auth/handler",
  );
  assert.equal(url.searchParams.get("response_type"), "code");
});

test("classifyGoogleResponse > given a mismatch page > then reports redirect_uri_mismatch", () => {
  const html = "<h1>Access blocked</h1><p>Error 400: redirect_uri_mismatch</p>";
  assert.equal(classifyGoogleResponse(html), "redirect_uri_mismatch");
});

test("classifyGoogleResponse > given a different 400 > then surfaces that code verbatim", () => {
  const html = "<h1>Access blocked</h1><p>Error 400: invalid_request</p>";
  assert.equal(classifyGoogleResponse(html), "invalid_request");
});

test("classifyGoogleResponse > given the account chooser > then reports registered", () => {
  const html = "<html><title>Sign in - Google Accounts</title><form>...</form></html>";
  assert.equal(classifyGoogleResponse(html), "registered");
});

// Default flipped 2026-08-01: all three handler URIs are registered and
// production measured a clean 20/20, so every lane now blocks. The old
// production-only default existed purely because staging and preview were
// unregistered and would have wedged every deploy.
test("parseGateArg > given no flag > then gates every lane", () => {
  assert.deepEqual(
    [...parseGateArg([])].sort(),
    REDIRECT_PROBE_LANES.map((lane) => lane.name).sort(),
  );
});

test("parseGateArg > given --gate=production > then gates production only", () => {
  assert.deepEqual([...parseGateArg(["--gate=production"])], ["production"]);
});

test("parseGateArg > given --gate=all > then gates every lane", () => {
  assert.deepEqual(
    [...parseGateArg(["--gate=all"])].sort(),
    REDIRECT_PROBE_LANES.map((lane) => lane.name).sort(),
  );
});

test("parseGateArg > given an unknown lane > then throws", () => {
  assert.throws(() => parseGateArg(["--gate=nope"]), /unknown lane/i);
});

test("readSameOriginHostsFromSource > given the Set literal > then extracts every host", () => {
  const source = `
const SAME_ORIGIN_FIREBASE_AUTH_HOSTS = new Set([
  "a.example.com",
  "b.example.com",
]);
`;
  assert.deepEqual(readSameOriginHostsFromSource(source), [
    "a.example.com",
    "b.example.com",
  ]);
});

// Drift guard: the rewrite list in the app is the reason these URIs must be
// registered. If someone adds a host there, this preflight must learn about it
// in the same change — otherwise the mode ships ahead of its console entry
// again (the exact #1118 regression that broke production Google sign-in).
test("REDIRECT_PROBE_LANES > given the shipped rewrite list > then covers every same-origin host", () => {
  const source = readFileSync(path.join(repoRoot, SAME_ORIGIN_SOURCE_PATH), "utf8");
  const shipped = readSameOriginHostsFromSource(source);
  const covered = REDIRECT_PROBE_LANES.flatMap((lane) => lane.sameOriginHosts);

  assert.ok(shipped.length > 0, "expected to parse hosts from firebaseClient.ts");
  assert.deepEqual([...shipped].sort(), [...covered].sort());
});

// Google replicates OAuth client changes across regions over minutes-to-hours,
// so a freshly registered URI intermittently returns redirect_uri_mismatch from
// stale replicas (measured 2/15 on production, 4/15 on preview, ~10 min after
// the console save). The asymmetry that makes retrying sound: Google will never
// serve a sign-in page for an *unregistered* URI, so "registered" is always
// trustworthy while "mismatch" may be stale. Retry mismatches; trust a pass.
test("shouldRetryVerdict > given a mismatch > then retries", () => {
  assert.equal(shouldRetryVerdict("redirect_uri_mismatch"), true);
});

test("shouldRetryVerdict > given registered > then does not retry", () => {
  assert.equal(shouldRetryVerdict("registered"), false);
});

test("shouldRetryVerdict > given a real config error > then does not retry", () => {
  assert.equal(shouldRetryVerdict("invalid_request"), false);
});

test("resolveVerdict > given one registered among stale mismatches > then registered", () => {
  assert.equal(
    resolveVerdict(["redirect_uri_mismatch", "redirect_uri_mismatch", "registered"]),
    "registered",
  );
});

test("resolveVerdict > given every attempt mismatched > then reports the mismatch", () => {
  assert.equal(
    resolveVerdict(["redirect_uri_mismatch", "redirect_uri_mismatch"]),
    "redirect_uri_mismatch",
  );
});

test("resolveVerdict > given no attempts > then unknown", () => {
  assert.equal(resolveVerdict([]), "unknown");
});

test("summarize > given all hosts registered > then exits zero", () => {
  const { exitCode } = summarize(
    [
      { lane: "production", host: "app.gogocash.co", verdict: "registered" },
      { lane: "staging", host: "preview.gogocash.co", verdict: "registered" },
    ],
    new Set(["production"]),
  );
  assert.equal(exitCode, 0);
});

test("summarize > given a gated lane fails > then exits non-zero", () => {
  const { exitCode } = summarize(
    [{ lane: "production", host: "app.gogocash.co", verdict: "redirect_uri_mismatch" }],
    new Set(["production"]),
  );
  assert.equal(exitCode, 1);
});

test("summarize > given only an ungated lane fails > then warns without failing", () => {
  const { exitCode, warnings } = summarize(
    [
      { lane: "production", host: "app.gogocash.co", verdict: "registered" },
      { lane: "staging", host: "preview.gogocash.co", verdict: "redirect_uri_mismatch" },
    ],
    new Set(["production"]),
  );

  assert.equal(exitCode, 0);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /preview\.gogocash\.co/);
});
