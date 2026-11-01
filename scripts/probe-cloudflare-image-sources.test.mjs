import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  MAX_BODY_BYTES,
  PROBE_DEFINITIONS,
  buildProbeDefinitions,
  buildJsonReceipt,
  exitCodeForResult,
  runProbe,
} from "./probe-cloudflare-image-sources.mjs";
import {
  areaMatches,
  loadAreasManifest,
  resolveTouchedAreas,
  toShellFlags,
} from "./ci/touched-areas.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) =>
  readFileSync(resolve(repoRoot, relativePath), "utf8");

function mockResponse({
  bodyChunks = [Buffer.from("ok")],
  headers = {},
  status,
}) {
  let chunkIndex = 0;
  const state = { cancelled: false, reads: 0 };

  return {
    response: {
      status,
      headers: {
        get(name) {
          return headers[name.toLowerCase()] ?? null;
        },
      },
      body: {
        getReader() {
          return {
            async cancel() {
              state.cancelled = true;
            },
            async read() {
              state.reads += 1;
              if (chunkIndex >= bodyChunks.length) {
                return { done: true, value: undefined };
              }
              const value = bodyChunks[chunkIndex];
              chunkIndex += 1;
              return { done: false, value };
            },
          };
        },
      },
    },
    state,
  };
}

function passingResponseFor(probe) {
  if (probe.expectation === "transformed") {
    return mockResponse({
      status: 200,
      headers: {
        "cf-cache-status": "HIT",
        "cf-resized": "internal=ok",
        "content-length": "2",
        "content-type": "image/png",
      },
    }).response;
  }

  return mockResponse({
    status: 403,
    headers: {
      "cf-cache-status": "DYNAMIC",
      "cf-not-resized": "err=9524",
      "content-length": "2",
      "content-type": "text/plain;charset=UTF-8",
    },
  }).response;
}

test("probe-cloudflare-image-sources > definitions are fixed to both GoGoCash media hosts and four bounded cases", () => {
  assert.deepEqual(
    [...new Set(PROBE_DEFINITIONS.map((probe) => probe.host))],
    ["media.gogocash.co", "media-staging.gogocash.co"],
  );
  for (const host of ["media.gogocash.co", "media-staging.gogocash.co"]) {
    assert.deepEqual(
      PROBE_DEFINITIONS.filter((probe) => probe.host === host).map(
        (probe) => probe.kind,
      ),
      ["same-zone", "external", "loopback", "link-local"],
    );
  }
  assert.equal(
    PROBE_DEFINITIONS.some((probe) => probe.url.includes("169.254.169.254")),
    true,
  );
  assert.equal(
    PROBE_DEFINITIONS.some((probe) => probe.url.includes("127.0.0.1")),
    true,
  );
});

test("probe-cloudflare-image-sources > external cache keys rotate once per UTC day without changing any origin", () => {
  const firstDay = buildProbeDefinitions(new Date("2026-07-30T23:59:59.000Z"));
  const nextDay = buildProbeDefinitions(new Date("2026-07-31T00:00:00.000Z"));
  const firstExternal = firstDay.filter((probe) => probe.kind === "external");
  const nextExternal = nextDay.filter((probe) => probe.kind === "external");

  assert.equal(firstExternal.length, 2);
  assert.equal(nextExternal.length, 2);
  assert.equal(
    firstExternal.every((probe) =>
      probe.url.endsWith("?gogocash-source-policy-probe=20260730"),
    ),
    true,
  );
  assert.equal(
    nextExternal.every((probe) =>
      probe.url.endsWith("?gogocash-source-policy-probe=20260731"),
    ),
    true,
  );
  assert.deepEqual(
    firstExternal.map((probe) => new URL(probe.url).hostname),
    ["media.gogocash.co", "media-staging.gogocash.co"],
  );
  assert.notDeepEqual(
    firstExternal.map((probe) => probe.url),
    nextExternal.map((probe) => probe.url),
  );
});

test("probe-cloudflare-image-sources > passing edge policy transforms canaries and rejects every disallowed source", async () => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ init, url });
    const probe = PROBE_DEFINITIONS.find((candidate) => candidate.url === url);
    assert.ok(probe, `unexpected fixed probe URL: ${url}`);
    return passingResponseFor(probe);
  };

  const result = await runProbe({ fetchImpl, timeoutMs: 100 });

  assert.equal(result.rows.length, 8);
  assert.equal(result.hardFailures.length, 0);
  assert.equal(exitCodeForResult(result), 0);
  assert.equal(
    result.rows.every((row) => row.ok),
    true,
  );
  assert.equal(
    result.rows
      .filter((row) => row.expectation === "transformed")
      .every(
        (row) =>
          row.status === 200 &&
          row.contentKind === "image" &&
          row.cfOutcome === "resized",
      ),
    true,
  );
  assert.equal(
    result.rows
      .filter((row) => row.expectation === "rejected")
      .every(
        (row) =>
          row.status === 403 &&
          row.contentKind === "text" &&
          row.cfOutcome === "not-resized",
      ),
    true,
  );

  for (const { init } of requests) {
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "manual");
    assert.equal(init.credentials, "omit");
    assert.ok(init.signal);
    assert.equal("authorization" in init.headers, false);
    assert.equal("cookie" in init.headers, false);
  }
});

test("probe-cloudflare-image-sources > an externally transformed image is a hard failure", async () => {
  const fetchImpl = async (url) => {
    const probe = PROBE_DEFINITIONS.find((candidate) => candidate.url === url);
    assert.ok(probe);
    if (probe.host === "media.gogocash.co" && probe.kind === "external") {
      return mockResponse({
        status: 200,
        headers: {
          "cf-resized": "internal=ok",
          "content-length": "2",
          "content-type": "image/png",
        },
      }).response;
    }
    return passingResponseFor(probe);
  };

  const result = await runProbe({ fetchImpl, timeoutMs: 100 });

  assert.equal(result.hardFailures.length, 1);
  assert.equal(result.hardFailures[0].probeId, "production-external");
  assert.equal(exitCodeForResult(result), 1);
});

test("probe-cloudflare-image-sources > a same-zone 200 without Cloudflare transform proof is a hard failure", async () => {
  const fetchImpl = async (url) => {
    const probe = PROBE_DEFINITIONS.find((candidate) => candidate.url === url);
    assert.ok(probe);
    if (
      probe.host === "media-staging.gogocash.co" &&
      probe.kind === "same-zone"
    ) {
      return mockResponse({
        status: 200,
        headers: {
          "content-length": "2",
          "content-type": "image/png",
        },
      }).response;
    }
    return passingResponseFor(probe);
  };

  const result = await runProbe({ fetchImpl, timeoutMs: 100 });

  assert.equal(result.hardFailures.length, 1);
  assert.equal(result.hardFailures[0].probeId, "staging-same-zone");
});

test("probe-cloudflare-image-sources > oversized bodies are cancelled and fail closed", async () => {
  let oversizedState;
  const fetchImpl = async (url) => {
    const probe = PROBE_DEFINITIONS.find((candidate) => candidate.url === url);
    assert.ok(probe);
    if (probe.host === "media.gogocash.co" && probe.kind === "same-zone") {
      const oversized = mockResponse({
        status: 200,
        headers: {
          "cf-resized": "internal=ok",
          "content-type": "image/png",
        },
        bodyChunks: [Buffer.alloc(MAX_BODY_BYTES + 1)],
      });
      oversizedState = oversized.state;
      return oversized.response;
    }
    return passingResponseFor(probe);
  };

  const result = await runProbe({ fetchImpl, timeoutMs: 100 });

  assert.equal(result.hardFailures.length, 1);
  assert.equal(result.hardFailures[0].probeId, "production-same-zone");
  assert.equal(result.hardFailures[0].truncated, true);
  assert.equal(oversizedState.cancelled, true);
});

test("probe-cloudflare-image-sources > request failures are sanitized and fail closed", async () => {
  const fetchImpl = async (url) => {
    const probe = PROBE_DEFINITIONS.find((candidate) => candidate.url === url);
    assert.ok(probe);
    if (probe.kind === "link-local") {
      throw new Error(`credential-like-value at ${url}`);
    }
    return passingResponseFor(probe);
  };

  const result = await runProbe({ fetchImpl, timeoutMs: 100 });
  const serialized = JSON.stringify(result);

  assert.equal(result.hardFailures.length, 2);
  assert.equal(
    result.hardFailures.every((row) => row.error === "request-failed"),
    true,
  );
  assert.doesNotMatch(serialized, /credential-like-value/);
});

test("probe-cloudflare-image-sources > stalled requests time out and fail closed", async () => {
  const fetchImpl = async (url, init) => {
    const probe = PROBE_DEFINITIONS.find((candidate) => candidate.url === url);
    assert.ok(probe);
    if (probe.probeId !== "production-external") {
      return passingResponseFor(probe);
    }

    return new Promise((resolve, reject) => {
      init.signal.addEventListener(
        "abort",
        () => reject(new Error("fixed test timeout")),
        { once: true },
      );
    });
  };

  const result = await runProbe({ fetchImpl, timeoutMs: 5 });

  assert.equal(result.hardFailures.length, 1);
  assert.equal(result.hardFailures[0].probeId, "production-external");
  assert.equal(result.hardFailures[0].error, "timeout");
  assert.equal(result.requestTimeoutMs, 5);
  assert.equal(buildJsonReceipt(result).requestTimeoutMs, 5);
});

test("probe-cloudflare-image-sources > JSON receipt excludes URLs, response bodies, and raw edge headers", async () => {
  const result = await runProbe({
    fetchImpl: async (url) => {
      const probe = PROBE_DEFINITIONS.find(
        (candidate) => candidate.url === url,
      );
      assert.ok(probe);
      return passingResponseFor(probe);
    },
    timeoutMs: 100,
  });

  const receipt = buildJsonReceipt(result, "2026-07-30T00:00:00.000Z");
  const serialized = JSON.stringify(receipt);

  assert.equal(receipt.schema, "gogocash.cloudflare-image-sources/1");
  assert.equal(receipt.credentialsUsed, false);
  assert.equal(receipt.hardFailureCount, 0);
  assert.doesNotMatch(serialized, /googlelogo|127\.0\.0\.1|169\.254/);
  assert.doesNotMatch(serialized, /internal=ok|err=9524/);
  assert.doesNotMatch(serialized, /https?:\/\//);
});

test("probe-cloudflare-image-sources > package wiring is manual-only and delivery tests include the mocked suite", () => {
  const packageJson = JSON.parse(read("package.json"));
  assert.equal(
    packageJson.scripts["security:probe:cloudflare-image-sources"],
    "node scripts/probe-cloudflare-image-sources.mjs",
  );
  assert.match(
    packageJson.scripts["test:delivery-scripts"],
    /scripts\/probe-cloudflare-image-sources\.test\.mjs/,
  );

  const ci = read(".depot/workflows/ci.yml");
  const prePush = read(".githooks/pre-push");
  const areas = loadAreasManifest();
  const delivery = areas.areas.find((area) => area.id === "delivery");
  for (const path of [
    "scripts/probe-cloudflare-image-sources.mjs",
    "scripts/probe-cloudflare-image-sources.test.mjs",
  ]) {
    assert.match(ci, new RegExp(`- '${path.replaceAll(".", "\\.")}'`));
    assert.ok(areaMatches(path, delivery), `${path} must match delivery`);
    assert.match(
      toShellFlags(resolveTouchedAreas([path], areas).resolved, areas),
      /^DELIVERY_SCRIPTS=1$/m,
    );
  }
  assert.match(prePush, /node scripts\/ci\/touched-areas\.mjs --shell/);
  assert.doesNotMatch(ci, /security:probe:cloudflare-image-sources/);
  assert.doesNotMatch(prePush, /security:probe:cloudflare-image-sources/);
});
