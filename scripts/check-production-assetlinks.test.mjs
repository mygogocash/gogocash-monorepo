import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  PRODUCTION_ASSETLINKS_HOSTS,
  checkProductionAssetLinks,
  evaluateProductionAssetLinks,
  readAllowedFingerprints,
} from "./check-production-assetlinks.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PRODUCTION_FILE = resolve(
  repoRoot,
  "apps/app/well-known/assetlinks.production.json",
);
const STAGING_FILE = resolve(
  repoRoot,
  "apps/app/well-known/assetlinks.staging.json",
);
const PLAY_APP_SIGNING_SHA256 =
  "50:ED:E1:75:7A:7A:2E:3B:AF:A2:D4:5F:8D:31:2E:12:47:42:84:E5:8D:3D:69:10:9C:E6:6E:26:2B:09:43:C9";
const PLAY_UPLOAD_KEY_SHA256 =
  "55:93:C2:41:08:1C:EF:B1:BA:92:19:5E:BD:05:79:0F:1F:03:93:49:E0:BF:63:8D:16:66:34:53:E1:54:93:C4";

const productionBody = readFileSync(PRODUCTION_FILE, "utf8");
const stagingBody = readFileSync(STAGING_FILE, "utf8");
const allowed = readAllowedFingerprints(PRODUCTION_FILE);

function evaluate(overrides) {
  return evaluateProductionAssetLinks({
    status: 200,
    contentType: "application/json",
    body: productionBody,
    allowedFingerprints: allowed,
    ...overrides,
  });
}

test("the allowlist is read from the committed production file: the Play app-signing key only", () => {
  assert.deepEqual([...allowed], [PLAY_APP_SIGNING_SHA256]);
});

test("every production web host is probed, apex and www included", () => {
  assert.deepEqual(PRODUCTION_ASSETLINKS_HOSTS, [
    "gogocash.co",
    "www.gogocash.co",
    "app.gogocash.co",
  ]);
});

test("the committed production file passes", () => {
  assert.deepEqual(evaluate({}), { ok: true, errors: [] });
});

test("the staging file served on a production host fails and names the upload key", () => {
  const result = evaluate({ body: stagingBody });
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((error) => error.includes(PLAY_UPLOAD_KEY_SHA256)),
    result.errors.join("\n"),
  );
});

test("a redirect fails, because Android does not follow redirects for Digital Asset Links", () => {
  const result = evaluate({ status: 301, body: "" });
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /HTTP 301/);
});

test("a 404 fails", () => {
  assert.equal(evaluate({ status: 404, body: "" }).ok, false);
});

test("a non-JSON content type fails", () => {
  const result = evaluate({ contentType: "text/html; charset=utf-8" });
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /content-type/);
});

test("invalid JSON fails", () => {
  assert.equal(evaluate({ body: "<!doctype html>" }).ok, false);
});

test("an extra relation fails", () => {
  const document = JSON.parse(productionBody);
  document[0].relation.push("delegate_permission/common.get_login_creds");
  const result = evaluate({ body: JSON.stringify(document) });
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /relation/);
});

test("a wrong package fails (shape checks are reused from the store preflight)", () => {
  const document = JSON.parse(productionBody);
  document[0].target.package_name = "co.example.app";
  assert.equal(evaluate({ body: JSON.stringify(document) }).ok, false);
});

function fakeFetch(responses) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const next = responses[url]?.shift();
    if (!next) throw new Error(`unexpected fetch ${url}`);
    if (next instanceof Error) throw next;
    return {
      status: next.status ?? 200,
      headers: new Headers({
        "content-type": next.contentType ?? "application/json",
      }),
      text: async () => next.body ?? productionBody,
    };
  };
  return { calls, fetchImpl };
}

const url = (host) => `https://${host}/.well-known/assetlinks.json`;

test("checkProductionAssetLinks fetches every host without following redirects", async () => {
  const { calls, fetchImpl } = fakeFetch(
    Object.fromEntries(PRODUCTION_ASSETLINKS_HOSTS.map((h) => [url(h), [{}]])),
  );
  const results = await checkProductionAssetLinks({
    fetchImpl,
    productionFile: PRODUCTION_FILE,
    retryDelayMs: 0,
  });
  assert.deepEqual(
    results.map((r) => [r.host, r.ok]),
    PRODUCTION_ASSETLINKS_HOSTS.map((h) => [h, true]),
  );
  assert.deepEqual(
    calls.map((c) => c.url),
    PRODUCTION_ASSETLINKS_HOSTS.map(url),
  );
  for (const call of calls) assert.equal(call.init.redirect, "manual");
});

test("checkProductionAssetLinks retries network errors and 5xx, then reports the failure", async () => {
  const host = "gogocash.co";
  const { calls, fetchImpl } = fakeFetch({
    [url(host)]: [
      new Error("ECONNRESET"),
      { status: 503, body: "" },
      { status: 502, body: "" },
    ],
  });
  const [result] = await checkProductionAssetLinks({
    hosts: [host],
    fetchImpl,
    productionFile: PRODUCTION_FILE,
    retryDelayMs: 0,
  });
  assert.equal(calls.length, 3);
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /HTTP 502/);
});

test("checkProductionAssetLinks does not retry a wrong file", async () => {
  const host = "app.gogocash.co";
  const { calls, fetchImpl } = fakeFetch({
    [url(host)]: [{ body: stagingBody }],
  });
  const [result] = await checkProductionAssetLinks({
    hosts: [host],
    fetchImpl,
    productionFile: PRODUCTION_FILE,
    retryDelayMs: 0,
  });
  assert.equal(calls.length, 1);
  assert.equal(result.ok, false);
});
