import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  CANONICAL_PROBES,
  captureOriginBaseline,
  compareBaselineToOrigin,
  compareLivePair,
  parseCliArgs,
} from "./worker-w5-compare.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const FULL_SHA = "a1b2c3d4e5f6789012345678901234567890abcd";
const STALE_SHA = "1111111222222333333444444555555666666777";
const CSP = "default-src 'self'; frame-ancestors 'none'";

function makeStandardResponses({
  mode = "worker",
  commit = FULL_SHA,
  manifestCommit = FULL_SHA.slice(0, 12),
  overrides = {},
} = {}) {
  const originHeaders =
    mode === "worker"
      ? { "x-gogocash-worker-commit": commit, "cf-ray": "999-SIN" }
      : { "x-railway-request-id": "rw-req-999", "cf-ray": "888-SIN" };

  const baseSecurity = {
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "strict-origin-when-cross-origin",
    "content-security-policy": CSP,
  };

  const table = {
    "/": {
      status: 200,
      headers: {
        ...baseSecurity,
        ...originHeaders,
        "content-type": "text/html; charset=utf-8",
      },
      body: "<!doctype html><html><body>app</body></html>",
    },
    "/env-manifest.json": {
      status: 200,
      headers: {
        ...originHeaders,
        "x-content-type-options": "nosniff",
        "content-type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({
        schema: 1,
        app: "app-web",
        commit: manifestCommit,
      }),
    },
    "/robots.txt": {
      status: 200,
      headers: {
        ...originHeaders,
        "x-content-type-options": "nosniff",
        "content-type": "text/plain; charset=utf-8",
      },
      body: "User-agent: *\nAllow: /\n",
    },
    "/sitemap.xml": {
      status: 200,
      headers: {
        ...originHeaders,
        "x-content-type-options": "nosniff",
        "content-type": "application/xml; charset=utf-8",
      },
      body: "<urlset></urlset>",
    },
    "/.well-known/apple-app-site-association": {
      status: 200,
      headers: {
        ...originHeaders,
        "x-content-type-options": "nosniff",
        "content-type": "application/json",
      },
      body: "{}",
    },
    "/.well-known/assetlinks.json": {
      status: 200,
      headers: {
        ...originHeaders,
        "x-content-type-options": "nosniff",
        "content-type": "application/json",
      },
      body: "[]",
    },
    "/shop/shopee-th": {
      status: 200,
      headers: {
        ...baseSecurity,
        ...originHeaders,
        "content-type": "text/html; charset=utf-8",
      },
      body: '<!doctype html><html><meta property="og:title" content="Shopee"></html>',
    },
    "/ingest/static/array.js": {
      status: 200,
      headers: {
        ...originHeaders,
        "content-type": "application/javascript; charset=utf-8",
      },
      body: "console.log('ph');",
    },
    "/__/auth/handler": {
      status: 200,
      headers: {
        ...originHeaders,
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
        "content-type": "text/html; charset=utf-8",
      },
      body: "<html>auth</html>",
    },
    "/nonexistent-source.js.map": {
      status: 404,
      headers: {
        ...originHeaders,
        "content-type": "text/plain; charset=utf-8",
      },
      body: "Not Found",
    },
    "/%5Cgogocash.co@evil.example/": {
      status: 404,
      headers: {
        ...originHeaders,
        "x-content-type-options": "nosniff",
        "content-type": "text/plain; charset=utf-8",
      },
      body: "Not Found",
    },
    ...overrides,
  };

  return table;
}

async function startMockServer(table) {
  const server = http.createServer((req, res) => {
    const rawPath = req.url || "/";
    const entry = table[rawPath] ?? {
      status: 404,
      headers: { "content-type": "text/plain" },
      body: "Not Found",
    };
    res.writeHead(entry.status, entry.headers);
    res.end(entry.body ?? "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test("CANONICAL_PROBES includes all 11 required routes and security guards", () => {
  const paths = CANONICAL_PROBES.map((p) => p.path);
  for (const expected of [
    "/",
    "/env-manifest.json",
    "/robots.txt",
    "/sitemap.xml",
    "/.well-known/apple-app-site-association",
    "/.well-known/assetlinks.json",
    "/shop/shopee-th",
    "/ingest/static/array.js",
    "/__/auth/handler",
    "/nonexistent-source.js.map",
    "/%5Cgogocash.co@evil.example/",
  ]) {
    assert.ok(paths.includes(expected), `missing canonical probe: ${expected}`);
  }
});

test("parseCliArgs parses --capture-baseline, --compare, and --live-pair and rejects invalid flags", () => {
  assert.deepEqual(
    parseCliArgs([
      "--capture-baseline",
      "--origin",
      "https://app.gogocash.co",
      "--out",
      "/tmp/baseline.json",
    ]),
    {
      mode: "capture-baseline",
      originUrl: "https://app.gogocash.co",
      outPath: "/tmp/baseline.json",
      baselinePath: undefined,
      referenceUrl: undefined,
      candidateUrl: undefined,
      expectedOrigin: undefined,
      expectedCommit: undefined,
    },
  );

  assert.deepEqual(
    parseCliArgs([
      "--compare",
      "--baseline",
      "/tmp/baseline.json",
      "--origin",
      "https://app.gogocash.co",
      "--expected-origin",
      "worker",
      "--expected-commit",
      FULL_SHA,
    ]),
    {
      mode: "compare",
      originUrl: "https://app.gogocash.co",
      outPath: undefined,
      baselinePath: "/tmp/baseline.json",
      referenceUrl: undefined,
      candidateUrl: undefined,
      expectedOrigin: "worker",
      expectedCommit: FULL_SHA,
    },
  );

  assert.deepEqual(
    parseCliArgs([
      "--live-pair",
      "--reference",
      "https://railway.example.invalid",
      "--candidate",
      "https://worker.example.invalid",
      "--expected-origin",
      "worker",
      "--expected-commit",
      FULL_SHA,
    ]),
    {
      mode: "live-pair",
      originUrl: undefined,
      outPath: undefined,
      baselinePath: undefined,
      referenceUrl: "https://railway.example.invalid",
      candidateUrl: "https://worker.example.invalid",
      expectedOrigin: "worker",
      expectedCommit: FULL_SHA,
    },
  );

  assert.throws(
    () =>
      parseCliArgs([
        "--compare",
        "--baseline",
        "/tmp/b.json",
        "--origin",
        "https://app.gogocash.co",
        "--expected-origin",
        "nginx",
      ]),
    /invalid --expected-origin/i,
  );
  assert.throws(() => parseCliArgs(["--unknown"]), /unknown cli/i);
});

test("captureOriginBaseline + compareBaselineToOrigin pass when Worker parity, commit, and security headers match", async () => {
  const railway = await startMockServer(
    makeStandardResponses({ mode: "railway" }),
  );
  const worker = await startMockServer(
    makeStandardResponses({ mode: "worker" }),
  );
  try {
    const baseline = await captureOriginBaseline({ originUrl: railway.url });
    assert.equal(baseline.probes.length, 11);

    const comparison = await compareBaselineToOrigin({
      baseline,
      originUrl: worker.url,
      expectedOrigin: "worker",
      expectedCommit: FULL_SHA,
    });
    assert.equal(comparison.ok, true, JSON.stringify(comparison.mismatches));
    assert.deepEqual(comparison.mismatches, []);
    assert.equal(comparison.originProof.workerCommit, FULL_SHA);
  } finally {
    await railway.close();
    await worker.close();
  }
});

test("compareLivePair verifies Railway rollback target when expectedOrigin=railway", async () => {
  const baselineServer = await startMockServer(
    makeStandardResponses({ mode: "railway" }),
  );
  const rolledBack = await startMockServer(
    makeStandardResponses({ mode: "railway" }),
  );
  try {
    const res = await compareLivePair({
      referenceUrl: baselineServer.url,
      candidateUrl: rolledBack.url,
      expectedOrigin: "railway",
      expectedCommit: FULL_SHA,
    });
    assert.equal(res.ok, true, JSON.stringify(res.mismatches));
    assert.equal(res.originProof.railwayRequestId, "rw-req-999");
  } finally {
    await baselineServer.close();
    await rolledBack.close();
  }
});

test("compareLivePair fails closed on status mismatch, security header removal, and commit mismatch", async () => {
  const ref = await startMockServer(makeStandardResponses({ mode: "railway" }));
  const bad = await startMockServer(
    makeStandardResponses({
      mode: "worker",
      commit: STALE_SHA,
      manifestCommit: STALE_SHA.slice(0, 12),
      overrides: {
        "/": {
          status: 200,
          headers: {
            "x-gogocash-worker-commit": STALE_SHA,
            "x-content-type-options": "nosniff",
            "content-type": "text/html; charset=utf-8",
            // Missing x-frame-options, referrer-policy, content-security-policy
          },
          body: "<html></html>",
        },
        "/robots.txt": {
          status: 404,
          headers: {
            "x-content-type-options": "nosniff",
            "content-type": "text/plain",
          },
          body: "Not Found",
        },
      },
    }),
  );

  try {
    const res = await compareLivePair({
      referenceUrl: ref.url,
      candidateUrl: bad.url,
      expectedOrigin: "worker",
      expectedCommit: FULL_SHA,
    });
    assert.equal(res.ok, false);
    const joined = res.mismatches.join("\n");
    assert.match(joined, /worker commit mismatch/i);
    assert.match(joined, /env-manifest\.json commit mismatch/i);
    assert.match(joined, /missing required header.*content-security-policy/i);
    assert.match(joined, /\/robots\.txt.*status mismatch/i);
  } finally {
    await ref.close();
    await bad.close();
  }
});

test("compareLivePair fails closed on origin header mismatch (worker vs railway)", async () => {
  const ref = await startMockServer(makeStandardResponses({ mode: "railway" }));
  const railway = await startMockServer(
    makeStandardResponses({ mode: "railway" }),
  );
  const worker = await startMockServer(
    makeStandardResponses({ mode: "worker" }),
  );
  try {
    // Expecting worker, got railway
    const res1 = await compareLivePair({
      referenceUrl: ref.url,
      candidateUrl: railway.url,
      expectedOrigin: "worker",
    });
    assert.equal(res1.ok, false);
    assert.match(
      res1.mismatches.join("\n"),
      /missing x-gogocash-worker-commit/i,
    );

    // Expecting railway (e.g. rollback), got worker
    const res2 = await compareLivePair({
      referenceUrl: ref.url,
      candidateUrl: worker.url,
      expectedOrigin: "railway",
    });
    assert.equal(res2.ok, false);
    assert.match(res2.mismatches.join("\n"), /missing x-railway-request-id/i);
    assert.match(
      res2.mismatches.join("\n"),
      /unexpected x-gogocash-worker-commit/i,
    );
  } finally {
    await ref.close();
    await railway.close();
    await worker.close();
  }
});

test("compareLivePair fails closed on exposed .map source map and open redirect to evil.example", async () => {
  const ref = await startMockServer(makeStandardResponses({ mode: "railway" }));
  const leaky = await startMockServer(
    makeStandardResponses({
      mode: "worker",
      overrides: {
        "/nonexistent-source.js.map": {
          status: 200,
          headers: {
            "x-gogocash-worker-commit": FULL_SHA,
            "content-type": "application/json",
          },
          body: '{"version":3}',
        },
        "/%5Cgogocash.co@evil.example/": {
          status: 302,
          headers: {
            "x-gogocash-worker-commit": FULL_SHA,
            location: "https://evil.example/phish",
            "content-type": "text/plain",
          },
          body: "",
        },
      },
    }),
  );

  try {
    const res = await compareLivePair({
      referenceUrl: ref.url,
      candidateUrl: leaky.url,
      expectedOrigin: "worker",
      expectedCommit: FULL_SHA,
    });
    assert.equal(res.ok, false);
    const joined = res.mismatches.join("\n");
    assert.match(joined, /nonexistent-source\.js\.map.*exposed/i);
    assert.match(joined, /open redirect.*evil\.example/i);
  } finally {
    await ref.close();
    await leaky.close();
  }
});

function runCliAsync(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("node", args, {
      cwd: REPO_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (status) => {
      resolve({ status, stdout, stderr });
    });
  });
}

test("CLI executes --capture-baseline and --compare end-to-end with non-zero exit on failure", async () => {
  const railway = await startMockServer(
    makeStandardResponses({ mode: "railway" }),
  );
  const workerOk = await startMockServer(
    makeStandardResponses({ mode: "worker" }),
  );
  const workerBad = await startMockServer(
    makeStandardResponses({
      mode: "worker",
      overrides: {
        "/__/auth/handler": {
          status: 502,
          headers: { "content-type": "text/plain" },
          body: "Bad Gateway",
        },
      },
    }),
  );
  const dir = mkdtempSync(path.join(tmpdir(), "w5-compare-cli-"));
  const baselineFile = path.join(dir, "baseline.json");

  try {
    const cap = await runCliAsync([
      "scripts/worker-w5-compare.mjs",
      "--capture-baseline",
      "--origin",
      railway.url,
      "--out",
      baselineFile,
    ]);
    assert.equal(cap.status, 0, cap.stderr);
    const written = JSON.parse(readFileSync(baselineFile, "utf8"));
    assert.equal(written.probes.length, 11);

    const passCmp = await runCliAsync([
      "scripts/worker-w5-compare.mjs",
      "--compare",
      "--baseline",
      baselineFile,
      "--origin",
      workerOk.url,
      "--expected-origin",
      "worker",
      "--expected-commit",
      FULL_SHA,
    ]);
    assert.equal(passCmp.status, 0, `${passCmp.stdout}\n${passCmp.stderr}`);
    assert.equal(JSON.parse(passCmp.stdout).ok, true);

    const failCmp = await runCliAsync([
      "scripts/worker-w5-compare.mjs",
      "--compare",
      "--baseline",
      baselineFile,
      "--origin",
      workerBad.url,
      "--expected-origin",
      "worker",
      "--expected-commit",
      FULL_SHA,
    ]);
    assert.equal(failCmp.status, 1, failCmp.stdout);
    const parsedFail = JSON.parse(failCmp.stdout);
    assert.equal(parsedFail.ok, false);
    assert.ok(parsedFail.mismatches.length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await railway.close();
    await workerOk.close();
    await workerBad.close();
  }
});

test("live calibration: omits x-frame-options, upgrades /ingest 403->200 JS with note, checks no-store directive, and skips .map 4xx media-type diff", async () => {
  const railway = await startMockServer(
    makeStandardResponses({
      mode: "railway",
      overrides: {
        "/": {
          status: 200,
          headers: {
            "x-railway-request-id": "rw-req-999",
            "x-content-type-options": "nosniff",
            "referrer-policy": "strict-origin-when-cross-origin",
            "content-security-policy": CSP,
            "content-type": "text/html; charset=utf-8",
          },
          body: "<html>app</html>",
        },
        "/ingest/static/array.js": {
          status: 403,
          headers: {
            "x-railway-request-id": "rw-req-999",
            "content-type": "text/html",
          },
          body: "CloudFront 403",
        },
        "/__/auth/handler": {
          status: 200,
          headers: {
            "x-railway-request-id": "rw-req-999",
            "x-content-type-options": "nosniff",
            "cache-control": "max-age=1800, no-store",
            "content-type": "text/html; charset=utf-8",
          },
          body: "<html>auth</html>",
        },
        "/nonexistent-source.js.map": {
          status: 404,
          headers: {
            "x-railway-request-id": "rw-req-999",
            "content-type": "text/html; charset=utf-8",
          },
          body: "<html>404</html>",
        },
      },
    }),
  );

  const worker = await startMockServer(
    makeStandardResponses({
      mode: "worker",
      overrides: {
        "/": {
          status: 200,
          headers: {
            "x-gogocash-worker-commit": FULL_SHA,
            "x-content-type-options": "nosniff",
            "referrer-policy": "strict-origin-when-cross-origin",
            "content-security-policy": CSP,
            "content-type": "text/html; charset=utf-8",
          },
          body: "<html>app</html>",
        },
        "/ingest/static/array.js": {
          status: 200,
          headers: {
            "x-gogocash-worker-commit": FULL_SHA,
            "content-type": "application/javascript; charset=utf-8",
          },
          body: "console.log('ph');",
        },
        "/__/auth/handler": {
          status: 200,
          headers: {
            "x-gogocash-worker-commit": FULL_SHA,
            "x-content-type-options": "nosniff",
            "cache-control": "NO-STORE",
            "content-type": "text/html; charset=utf-8",
          },
          body: "<html>auth</html>",
        },
        "/nonexistent-source.js.map": {
          status: 404,
          headers: {
            "x-gogocash-worker-commit": FULL_SHA,
            "content-type": "text/plain; charset=utf-8",
          },
          body: "Not Found",
        },
      },
    }),
  );

  try {
    const res = await compareLivePair({
      referenceUrl: railway.url,
      candidateUrl: worker.url,
      expectedOrigin: "worker",
      expectedCommit: FULL_SHA,
    });
    assert.equal(res.ok, true, JSON.stringify(res.mismatches));
    assert.deepEqual(res.mismatches, []);
    assert.ok(Array.isArray(res.notes) && res.notes.length === 1);
    assert.match(res.notes[0], /\/ingest\/static\/array\.js.*403.*200/);
  } finally {
    await railway.close();
    await worker.close();
  }
});

test("live calibration negative guards: rejects /ingest 200->403 regression, 403->200 non-JS, and missing no-store on /__/auth/handler", async () => {
  const refOk = await startMockServer(
    makeStandardResponses({ mode: "railway" }),
  );
  const ref403 = await startMockServer(
    makeStandardResponses({
      mode: "railway",
      overrides: {
        "/ingest/static/array.js": {
          status: 403,
          headers: { "content-type": "text/html" },
          body: "403",
        },
      },
    }),
  );

  const badRegress = await startMockServer(
    makeStandardResponses({
      mode: "worker",
      overrides: {
        "/ingest/static/array.js": {
          status: 403,
          headers: {
            "x-gogocash-worker-commit": FULL_SHA,
            "content-type": "text/html",
          },
          body: "blocked",
        },
        "/__/auth/handler": {
          status: 200,
          headers: {
            "x-gogocash-worker-commit": FULL_SHA,
            "x-content-type-options": "nosniff",
            "cache-control": "public, max-age=60",
            "content-type": "text/html",
          },
          body: "<html>auth</html>",
        },
      },
    }),
  );

  const badNonJs = await startMockServer(
    makeStandardResponses({
      mode: "worker",
      overrides: {
        "/ingest/static/array.js": {
          status: 200,
          headers: {
            "x-gogocash-worker-commit": FULL_SHA,
            "content-type": "text/html",
          },
          body: "<html>not js</html>",
        },
      },
    }),
  );

  try {
    const r1 = await compareLivePair({
      referenceUrl: refOk.url,
      candidateUrl: badRegress.url,
      expectedOrigin: "worker",
      expectedCommit: FULL_SHA,
    });
    assert.equal(r1.ok, false);
    assert.match(
      r1.mismatches.join("\n"),
      /\/ingest\/static\/array\.js.*status mismatch/,
    );
    assert.match(
      r1.mismatches.join("\n"),
      /\/__\/auth\/handler.*missing required directive no-store/i,
    );

    const r2 = await compareLivePair({
      referenceUrl: ref403.url,
      candidateUrl: badNonJs.url,
      expectedOrigin: "worker",
      expectedCommit: FULL_SHA,
    });
    assert.equal(r2.ok, false);
    assert.match(r2.mismatches.join("\n"), /\/ingest\/static\/array\.js/);
  } finally {
    await refOk.close();
    await ref403.close();
    await badRegress.close();
    await badNonJs.close();
  }
});
