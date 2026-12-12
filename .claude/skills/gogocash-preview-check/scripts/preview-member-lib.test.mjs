import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_MEMBER_EMAIL,
  KEYCHAIN_SERVICE,
  PREVIEW_API_ORIGIN,
  RefusedError,
  assertMemberEmail,
  assertPagePath,
  assertPreviewBase,
  assertPreviewFacts,
  decideRequest,
  decideRequestHost,
  safeLine,
} from "./preview-member-lib.mjs";

const goodFacts = () => ({
  manifest: { apiUrl: PREVIEW_API_ORIGIN },
  proof: { environment: "preview" },
  isolation: { providers: { firebase: "staging" }, isolation_gate: { status: "isolated" } },
});

test("the base must be exactly the preview web origin", () => {
  assert.equal(assertPreviewBase("https://preview.gogocash.co"), "https://preview.gogocash.co");
  assert.equal(assertPreviewBase("https://PREVIEW.gogocash.co/login"), "https://preview.gogocash.co");
  for (const bad of [
    "https://app.gogocash.co",
    "https://api.gogocash.co",
    "http://preview.gogocash.co",
    "https://preview.gogocash.co:8443",
    "https://preview.gogocash.co.evil.example",
    "https://evil.example/preview.gogocash.co",
    "https://user:pw@preview.gogocash.co",
    "https://admin-preview.gogocash.co",
    "http://localhost:3000",
    "not a url",
    "",
  ]) {
    assert.throws(() => assertPreviewBase(bad), RefusedError, bad);
  }
});

test("page paths are same-origin paths only", () => {
  assert.equal(assertPagePath("/"), "/");
  assert.equal(assertPagePath("/wallet"), "/wallet");
  for (const bad of ["wallet", "//evil.example", "https://app.gogocash.co/", "/a b", "/a\\b", ""]) {
    assert.throws(() => assertPagePath(bad), RefusedError, bad);
  }
});

test("production hosts are blocked, others allowed", () => {
  assert.equal(decideRequestHost("app.gogocash.co"), "block");
  assert.equal(decideRequestHost("API.gogocash.co"), "block");
  assert.equal(decideRequestHost("gogocash-7518f.firebaseapp.com"), "block");
  assert.equal(decideRequestHost("preview.gogocash.co"), "allow");
  assert.equal(decideRequestHost("api-preview.gogocash.co"), "allow");
  assert.equal(decideRequestHost("identitytoolkit.googleapis.com"), "allow");
});

test("preview facts must all hold", () => {
  assert.doesNotThrow(() => assertPreviewFacts(goodFacts()));

  const wrongApi = goodFacts();
  wrongApi.manifest.apiUrl = "https://api.gogocash.co";
  assert.throws(() => assertPreviewFacts(wrongApi), RefusedError);

  const prodEnv = goodFacts();
  prodEnv.proof.environment = "production";
  assert.throws(() => assertPreviewFacts(prodEnv), RefusedError);

  const prodFirebase = goodFacts();
  prodFirebase.isolation.providers.firebase = "production";
  assert.throws(() => assertPreviewFacts(prodFirebase), RefusedError);

  const breached = goodFacts();
  breached.isolation.isolation_gate.status = "breached";
  assert.throws(() => assertPreviewFacts(breached), RefusedError);

  assert.throws(() => assertPreviewFacts({}), RefusedError);
});

test("the member login is a plain email", () => {
  assert.equal(assertMemberEmail(DEFAULT_MEMBER_EMAIL), DEFAULT_MEMBER_EMAIL);
  for (const bad of ["", "-w@example.com", "a b@example.com", "x@y", "a@b.c;rm", undefined]) {
    assert.throws(() => assertMemberEmail(bad), RefusedError, String(bad));
  }
});

test("printed lines never carry the secret or a Google key", () => {
  assert.equal(safeLine("typed hunter2 here", ["hunter2"]), "typed [redacted] here");
  assert.equal(safeLine("key=AIza" + "a".repeat(35)), "key=[redacted]");
  assert.ok(safeLine("x".repeat(1000)).length <= 300);
});

test("the keychain service is the one the setup documents", () => {
  assert.equal(KEYCHAIN_SERVICE, "gogocash-preview-test-member");
});

test("only sign-in and balance-read POSTs reach the preview API", () => {
  const api = (method, path) => decideRequest({ method, url: `${PREVIEW_API_ORIGIN}${path}` });
  // reads
  assert.equal(api("GET", "/offer"), "allow");
  assert.equal(api("OPTIONS", "/notifications/updates/read"), "allow");
  // the terms sheet and the sign-in itself
  assert.equal(api("POST", "/pdpa/consent"), "allow");
  assert.equal(api("POST", "/auth/log-in"), "allow");
  assert.equal(api("POST", "/auth/log-in/"), "allow");
  assert.equal(api("POST", "/auth/refresh"), "allow");
  // POSTs that only read the balance
  assert.equal(api("POST", "/withdraw/check"), "allow");
  assert.equal(api("POST", "/withdraw/list-check"), "allow");
  assert.equal(api("POST", "/withdraw/check-my-cashback"), "allow");
  // every other write is aborted, including the ones a page fires on load
  assert.equal(api("POST", "/pdpa/consent/account-link"), "block");
  assert.equal(api("PATCH", "/user/locale"), "block");
  assert.equal(api("POST", "/notifications/updates/read"), "block");
  assert.equal(api("PATCH", "/user/profile"), "block");
  assert.equal(api("DELETE", "/offer/favorite/1"), "block");
  assert.equal(api("POST", "/withdraw/signature"), "block");
  // exact paths only: a longer path that starts with an allowed one stays blocked
  assert.equal(api("POST", "/auth/log-in-other"), "block");
  assert.equal(api("POST", "/withdraw/check-my-cashback-admin/1"), "block");
  assert.equal(api("POST", "/withdraw/check/extra"), "block");
  // not the preview API: telemetry and Firebase sign-in pass
  assert.equal(decideRequest({ method: "POST", url: "https://preview.gogocash.co/ingest/i/v1/logs" }), "allow");
  assert.equal(decideRequest({ method: "POST", url: "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword" }), "allow");
  // production is blocked for any method
  assert.equal(decideRequest({ method: "GET", url: "https://api.gogocash.co/offer" }), "block");
});
