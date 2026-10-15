#!/usr/bin/env node
// Gateway proof check for pre-deploy verify (migration program P2/W0: "the
// pre-deploy verify step checks both the Nest SHA and the gateway proof").
//
// GETs <api>/__gateway/proof, which the Cloudflare gateway Worker answers
// itself (infra/cloudflare/gateway). With EXPECT_GATEWAY=1 a missing or
// wrong proof fails; otherwise the result is only reported, because only the
// preview API host runs the gateway today.
//
//   node scripts/check-gateway-proof.mjs <api-url>
//
// Exit 0: the gateway answered (PASS). Exit 1: expected but absent or wrong
// (FAIL), or a proof that fails whether or not a gateway is expected: degraded
// brakes, misconfigured owner routing, or Worker routing without a working kill
// switch (brakes available and control configured). Exit 2: not expected and
// absent (INFO). One line on stdout, built only from the proof's own fields;
// nothing secret is involved.

const PROOF_PATH = "/__gateway/proof";
const GATEWAY_SERVICE = "gogocash-gateway";

/**
 * @param {string} apiUrl
 * @param {{ expect: boolean, fetchImpl?: typeof fetch, timeoutMs?: number }} options
 * @returns {Promise<{ code: 0 | 1 | 2, line: string }>}
 */
export async function checkGatewayProof(apiUrl, { expect, fetchImpl = fetch, timeoutMs = 15_000 }) {
  const absent = (why) =>
    expect
      ? { code: 1, line: `gateway proof missing on the API host (${why})` }
      : { code: 2, line: `no gateway on the API host (${why}); not expected here` };

  let target;
  try {
    target = new URL(PROOF_PATH, new URL(apiUrl).origin);
  } catch {
    return { code: 1, line: "gateway proof: API_URL is not a URL" };
  }
  let response;
  try {
    response = await fetchImpl(target, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    return absent("request failed");
  }
  if (response.status !== 200) return absent(`HTTP ${response.status}`);
  let proof;
  try {
    proof = await response.json();
  } catch {
    return absent("not JSON");
  }
  if (proof?.service !== GATEWAY_SERVICE) return absent("another service answered");

  const fields = ["stage", "revision", "brakes", "edgeSecretConfigured", "routing", "workerOps", "lane", "control"]
    .filter((name) => proof[name] !== undefined)
    .map((name) => `${name}=${String(proof[name]).replace(/[^\w.:-]/g, "")}`)
    .join(" ");
  if (proof.brakes === "degraded") {
    return { code: 1, line: `gateway proof reports degraded brakes (${fields})` };
  }
  if (proof.routing === "misconfigured") {
    return { code: 1, line: `gateway proof reports misconfigured routing (${fields})` };
  }
  // Worker routing needs both kill switches: the brakes to refuse, and the control surface to flip them.
  if (proof.routing === "workers" && (proof.brakes !== "available" || proof.control !== "configured")) {
    return { code: 1, line: `gateway proof reports Worker routing without a working kill switch (${fields})` };
  }
  return { code: 0, line: `gateway proof answered (${fields})` };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const apiUrl = process.argv[2] ?? process.env.API_URL ?? "";
  const result = await checkGatewayProof(apiUrl, { expect: process.env.EXPECT_GATEWAY === "1" });
  process.stdout.write(`${result.line}\n`);
  process.exitCode = result.code;
}
