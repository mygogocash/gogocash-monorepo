import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { REPO_ROOT } from "../../../scripts/cloudflare-workers.mjs";

import { EDGE_SECRET, FIXTURE_PATH, forgedHeaders, generateEdgeClientIpFixture } from "./edge-client-ip.fixture.mjs";

// The two-IP contract (P1 step 5): the headers the API receives for each way a client IP reaches it.
// The fixture is generated from the real gateway and admin-mcp transport. These tests pin its shape,
// its documentation-only addresses, and the rules each shape must keep.

const PINNED_IDS = [
  "mobile/gateway",
  "mobile/gateway-cf-ip-dropped",
  "mobile/gateway-cf-ip-egress",
  "mobile/gateway-forged-rotation",
  "mobile/gateway-no-gateway-secret",
  "mobile/gateway-secret-rotated",
  "mobile/gateway-mixed-case-header",
  "mobile/transform-rule",
  "mobile/direct-forged",
  "mobile/direct-guessed-secret",
  "web/gateway",
  "web/transform-rule",
  "admin-bff/upstream",
  "admin-bff/upstream-secrets-unset",
  "admin-bff/forged-rotation",
  "admin-mcp/binding",
  "admin-mcp/no-binding",
  "postback/gateway",
  "postback/transform-rule",
  "postback/rule-misses-host",
];

const REGENERATE = "node infra/cloudflare/gateway/edge-client-ip.fixture.mjs --write";

// A missing fixture reads as an empty one, so each assertion names what is wrong (E1 names the fix).
function committed() {
  return existsSync(join(REPO_ROOT, FIXTURE_PATH)) ? JSON.parse(readFileSync(join(REPO_ROOT, FIXTURE_PATH), "utf8")) : { cases: [] };
}

/** The IP a header value names: a bare address, or the for= token of Forwarded. */
function addressesOf(name, value) {
  if (name === "x-forwarded-for") return value.split(",").map((entry) => entry.trim());
  if (name === "forwarded") return [value.replace(/^for=/, "")];
  return [value];
}

const DOCUMENTATION = /^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}$/;
const ADDRESS_HEADERS = ["cf-connecting-ip", "x-real-ip", "x-forwarded-for", "true-client-ip", "forwarded"];

test("edge client-IP fixture > given the committed file > then it equals what the real gateway and admin-mcp produce today", async () => {
  assert.ok(existsSync(join(REPO_ROOT, FIXTURE_PATH)), `the fixture is missing; regenerate with ${REGENERATE}`);
  const generated = await generateEdgeClientIpFixture();
  assert.deepEqual(committed(), generated, `the fixture drifted from the gateway or admin-mcp; regenerate with ${REGENERATE}, then review the diff`);
});

test("edge client-IP fixture > given its cases > then the 20 ids are pinned, every address is documentation-only, the secret is only ever x-edge-auth, and authorization is synthetic", () => {
  const fixture = committed();
  assert.deepEqual(fixture.cases.map((item) => item.id), PINNED_IDS);
  for (const item of fixture.cases) {
    for (const request of item.requests) {
      assert.ok(DOCUMENTATION.test(request.client) || request.client.startsWith("2001:db8:"), `${item.id}: client ${request.client}`);
      for (const [name, value] of Object.entries(request.headers)) {
        if (ADDRESS_HEADERS.includes(name)) {
          for (const address of addressesOf(name, value)) {
            assert.ok(DOCUMENTATION.test(address) || address.startsWith("2001:db8:"), `${item.id}: ${name}=${address}`);
          }
        }
        if (name !== "x-edge-auth") assert.ok(!value.includes(fixture.edgeSecret), `${item.id}: the secret appears in ${name}`);
        if (name === "authorization") assert.match(value, /^Bearer synthetic-/, `${item.id}: authorization`);
      }
    }
  }
});

test("edge client-IP fixture > given a gateway shape > then x-real-ip and x-forwarded-for are the client, and no true-client-ip or forwarded remains", () => {
  const fixture = committed();
  const gatewayShapes = fixture.cases.filter((item) => item.shape.startsWith("gateway") || item.shape === "admin-mcp-binding");
  assert.ok(gatewayShapes.length >= 8, "the gateway shapes are covered");
  for (const item of gatewayShapes) {
    for (const request of item.requests) {
      assert.equal(request.headers["x-real-ip"], request.client, item.id);
      assert.equal(request.headers["x-forwarded-for"], request.client, item.id);
      assert.equal(request.headers["true-client-ip"], undefined, item.id);
      assert.equal(request.headers.forwarded, undefined, item.id);
    }
  }
});

test("edge client-IP fixture > given admin-bff > then the upstream carries no cf-connecting-ip and no cookie", () => {
  const bff = committed().cases.filter((item) => item.shape === "admin-bff");
  assert.equal(bff.length, 3);
  for (const item of bff) {
    for (const request of item.requests) {
      assert.equal(request.headers["cf-connecting-ip"], undefined, item.id);
      assert.equal(request.headers.cookie, undefined, item.id);
    }
  }
});

test("edge client-IP fixture > given a gateway or transform-rule case > then the forged cf-connecting-ip and x-forwarded-for differ between the two requests", () => {
  const forged = [forgedHeaders(0), forgedHeaders(1)];
  assert.notEqual(forged[0]["cf-connecting-ip"], forged[1]["cf-connecting-ip"]);
  assert.notEqual(forged[0]["x-forwarded-for"], forged[1]["x-forwarded-for"]);
  assert.notEqual(forged[0]["x-real-ip"], forged[1]["x-real-ip"]);
  assert.notEqual(forged[0]["true-client-ip"], forged[1]["true-client-ip"]);
  assert.notEqual(forged[0]["x-edge-auth"], forged[1]["x-edge-auth"]);
  const edged = committed().cases.filter((item) => item.shape.startsWith("gateway") || item.shape.startsWith("transform"));
  assert.ok(edged.length >= 6, "the gateway and transform-rule cases are covered");
});

test("edge client-IP fixture > given each expectation > then per-client, collapse and shared-unverified cases use two distinct client IPs, and same-client uses one", () => {
  for (const item of committed().cases) {
    const [first, second] = item.requests;
    if (item.expect === "same-client") assert.equal(second.client, first.client, item.id);
    else assert.notEqual(second.client, first.client, item.id);
  }
});

test("edge client-IP fixture > given the schema > then every case names its expectation, and only the known divergence is marked", () => {
  const fixture = committed();
  assert.equal(fixture.schema, "gogocash.edge-client-ip.v1");
  assert.equal(fixture.edgeHeader, "x-edge-auth");
  const marked = fixture.cases.filter((item) => item.knownDivergence !== undefined).map((item) => item.id);
  assert.deepEqual(marked, ["mobile/gateway-mixed-case-header"]);
  for (const item of fixture.cases) {
    assert.ok(["per-client", "same-client", "shared-unverified", "collapse"].includes(item.expect), item.id);
    assert.equal(item.requests.length, 2, item.id);
  }
  assert.equal(fixture.edgeSecret, EDGE_SECRET);
});
