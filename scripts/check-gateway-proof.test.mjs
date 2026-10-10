import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import test from "node:test";

import { checkGatewayProof } from "./check-gateway-proof.mjs";

/** A local API host whose /__gateway/proof answers with the given status and body. */
async function apiHost(status, body) {
  const server = createServer((request, response) => {
    if (request.url !== "/__gateway/proof") {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(status, { "content-type": "application/json" }).end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, close: () => new Promise((resolve) => server.close(resolve)) };
}

const PROOF = JSON.stringify({
  service: "gogocash-gateway",
  stage: "pass-through",
  brakes: "available",
  revision: "cf59a074c0de",
  edgeSecretConfigured: false,
});

test("gateway proof > given the gateway answering > then PASS with its fields, expected or not", async () => {
  const host = await apiHost(200, PROOF);
  try {
    for (const expect of [true, false]) {
      const result = await checkGatewayProof(`${host.url}/ignored/path?x=1`, { expect });
      assert.equal(result.code, 0);
      assert.equal(result.line, "gateway proof answered (stage=pass-through revision=cf59a074c0de brakes=available edgeSecretConfigured=false)");
    }
  } finally {
    await host.close();
  }
});

test("gateway proof > given no gateway (Nest 404, another service, not JSON, unreachable) > then FAIL when expected, INFO otherwise", async () => {
  const cases = [
    [404, '{"statusCode":404}', "HTTP 404"],
    [200, '{"service":"something-else"}', "another service answered"],
    [200, "<html>", "not JSON"],
  ];
  for (const [status, body, why] of cases) {
    const host = await apiHost(status, body);
    try {
      assert.deepEqual(await checkGatewayProof(host.url, { expect: true }), { code: 1, line: `gateway proof missing on the API host (${why})` });
      assert.deepEqual(await checkGatewayProof(host.url, { expect: false }), { code: 2, line: `no gateway on the API host (${why}); not expected here` });
    } finally {
      await host.close();
    }
  }
  const closed = await apiHost(200, PROOF);
  await closed.close();
  assert.equal((await checkGatewayProof(closed.url, { expect: true })).code, 1);
  assert.equal((await checkGatewayProof("not a url", { expect: false })).code, 1);
});

test("gateway proof > given brakes the manifest no longer covers > then FAIL even when not expected", async () => {
  const host = await apiHost(200, JSON.stringify({ service: "gogocash-gateway", stage: "pass-through", brakes: "degraded" }));
  try {
    assert.equal((await checkGatewayProof(host.url, { expect: false })).code, 1);
  } finally {
    await host.close();
  }
});

test("gateway proof > given hostile proof fields > then the printed line keeps only safe characters", async () => {
  const host = await apiHost(200, JSON.stringify({ service: "gogocash-gateway", stage: "x\u001b[31m; rm -rf /", revision: "$(id)" }));
  try {
    const { line } = await checkGatewayProof(host.url, { expect: true });
    assert.equal(line, "gateway proof answered (stage=x31mrm-rf revision=id)");
  } finally {
    await host.close();
  }
});

test("railway-acceptance and pre-deploy verify > run the gateway proof, expected on the preview lane only", () => {
  const script = readFileSync(new URL("./railway-acceptance.sh", import.meta.url), "utf8");
  assert.match(script, /node scripts\/check-gateway-proof\.mjs "\$API_URL"/);
  const workflow = readFileSync(new URL("../.depot/workflows/pre-deploy-verify.yml", import.meta.url), "utf8");
  assert.match(workflow, /EXPECT_GATEWAY: \$\{\{ steps\.env\.outputs\.lane == 'preview' && '1' \|\| '' \}\}/);
});
