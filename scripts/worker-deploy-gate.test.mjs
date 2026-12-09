import assert from "node:assert/strict";
import { test } from "node:test";

import {
  parseCliArgs,
  runWorkerPreDeployGate,
  verifyWorkerLiveVersion,
} from "./worker-deploy-gate.mjs";

const EXPECTED_SHA = "a1b2c3d4e5f6789012345678901234567890abcd";
const STALE_SHA = "1111111222222333333444444555555666666777";

test("runWorkerPreDeployGate runs typecheck and test with safe arg arrays and passes when green", () => {
  const calls = [];
  const runner = (cmd, args, opts) => {
    calls.push({ cmd, args, cwd: opts?.cwd });
    return { status: 0, stdout: "ok", stderr: "" };
  };

  const result = runWorkerPreDeployGate({ cwd: "/repo/root", runner });
  assert.equal(result.ok, true);
  assert.deepEqual(calls, [
    {
      cmd: "npm",
      args: ["run", "typecheck", "-w", "@gogocash/customer-web-worker"],
      cwd: "/repo/root",
    },
    {
      cmd: "npm",
      args: ["run", "test", "-w", "@gogocash/customer-web-worker"],
      cwd: "/repo/root",
    },
  ]);
});

test("runWorkerPreDeployGate refuses deploy when route parity tests fail", () => {
  const runner = (_cmd, args) => {
    if (args.includes("test")) {
      return {
        status: 1,
        stdout: "",
        stderr: "not ok - /q/ parity failed",
      };
    }
    return { status: 0, stdout: "ok", stderr: "" };
  };

  assert.throws(
    () => runWorkerPreDeployGate({ cwd: "/repo/root", runner }),
    /pre-deploy gate failed.*test/i,
  );
});

test("runWorkerPreDeployGate refuses deploy when typecheck fails before running tests", () => {
  const calls = [];
  const runner = (_cmd, args) => {
    calls.push(args);
    return { status: 2, stdout: "", stderr: "TS error" };
  };

  assert.throws(
    () => runWorkerPreDeployGate({ cwd: "/repo/root", runner }),
    /pre-deploy gate failed.*typecheck/i,
  );
  assert.equal(calls.length, 1);
});

test("verifyWorkerLiveVersion passes when x-gogocash-worker-commit and env-manifest.json match and reports origin headers", async () => {
  const requested = [];
  const fetchImpl = async (url) => {
    requested.push(String(url));
    if (String(url).endsWith("/env-manifest.json")) {
      return new Response(JSON.stringify({ commit: EXPECTED_SHA }), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }
    return new Response("<html></html>", {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "x-gogocash-worker-commit": EXPECTED_SHA,
        "cf-ray": "9123456789abcdef-SIN",
        "x-railway-request-id": "rw-req-123",
        server: "cloudflare",
      },
    });
  };

  const result = await verifyWorkerLiveVersion({
    originUrl: "https://app.gogocash.co",
    expectedCommit: EXPECTED_SHA,
    fetchImpl,
  });

  assert.equal(result.ok, true);
  assert.equal(result.workerCommit, EXPECTED_SHA);
  assert.equal(result.manifestCommit, EXPECTED_SHA);
  assert.equal(result.originHeaders["cf-ray"], "9123456789abcdef-SIN");
  assert.equal(result.originHeaders["x-railway-request-id"], "rw-req-123");
  assert.deepEqual(requested, [
    "https://app.gogocash.co/",
    "https://app.gogocash.co/env-manifest.json",
  ]);
});

test("verifyWorkerLiveVersion matches 40-char expectedCommit against 12-char env-manifest.json commit prefix", async () => {
  const fetchImpl = async (url) => {
    if (String(url).endsWith("/env-manifest.json")) {
      return new Response(
        JSON.stringify({ commit: EXPECTED_SHA.slice(0, 12) }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }
    return new Response("<html></html>", {
      status: 200,
      headers: {
        "x-gogocash-worker-commit": EXPECTED_SHA,
        "cf-ray": "abc-SIN",
      },
    });
  };

  const result = await verifyWorkerLiveVersion({
    originUrl: "https://worker-preview.gogocash.co",
    expectedCommit: EXPECTED_SHA,
    fetchImpl,
  });
  assert.equal(result.ok, true);
  assert.equal(result.workerCommit, EXPECTED_SHA);
  assert.equal(result.manifestCommit, EXPECTED_SHA.slice(0, 12));
});

test("verifyWorkerLiveVersion allows missing /env-manifest.json (404) when worker commit header matches", async () => {
  const fetchImpl = async (url) => {
    if (String(url).endsWith("/env-manifest.json")) {
      return new Response("Not Found", { status: 404 });
    }
    return new Response("<html></html>", {
      status: 200,
      headers: {
        "x-gogocash-worker-commit": EXPECTED_SHA,
        "cf-ray": "abc-SIN",
      },
    });
  };

  const result = await verifyWorkerLiveVersion({
    originUrl: "https://preview.gogocash.co",
    expectedCommit: EXPECTED_SHA,
    fetchImpl,
  });
  assert.equal(result.ok, true);
  assert.equal(result.manifestCommit, null);
  assert.equal(result.originHeaders["cf-ray"], "abc-SIN");
});

test("verifyWorkerLiveVersion fails closed on missing x-gogocash-worker-commit header", async () => {
  const fetchImpl = async () =>
    new Response("<html></html>", {
      status: 200,
      headers: { "cf-ray": "abc-SIN" },
    });

  await assert.rejects(
    () =>
      verifyWorkerLiveVersion({
        originUrl: "https://app.gogocash.co",
        expectedCommit: EXPECTED_SHA,
        fetchImpl,
      }),
    /missing x-gogocash-worker-commit/i,
  );
});

test("verifyWorkerLiveVersion fails closed on stale or mismatched x-gogocash-worker-commit header", async () => {
  const fetchImpl = async () =>
    new Response("<html></html>", {
      status: 200,
      headers: {
        "x-gogocash-worker-commit": STALE_SHA,
        "cf-ray": "abc-SIN",
      },
    });

  await assert.rejects(
    () =>
      verifyWorkerLiveVersion({
        originUrl: "https://app.gogocash.co",
        expectedCommit: EXPECTED_SHA,
        fetchImpl,
      }),
    /commit mismatch/i,
  );
});

test("verifyWorkerLiveVersion fails closed on mismatched 12-char or full env-manifest.json commit", async () => {
  for (const staleManifestCommit of [STALE_SHA, STALE_SHA.slice(0, 12)]) {
    const fetchImpl = async (url) => {
      if (String(url).endsWith("/env-manifest.json")) {
        return new Response(JSON.stringify({ commit: staleManifestCommit }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("<html></html>", {
        status: 200,
        headers: { "x-gogocash-worker-commit": EXPECTED_SHA },
      });
    };

    await assert.rejects(
      () =>
        verifyWorkerLiveVersion({
          originUrl: "https://app.gogocash.co",
          expectedCommit: EXPECTED_SHA,
          fetchImpl,
        }),
      /env-manifest\.json.*mismatch/i,
    );
  }
});

test("verifyWorkerLiveVersion fails closed when /env-manifest.json serves SPA fallback HTML", async () => {
  const fetchImpl = async (url) => {
    if (String(url).endsWith("/env-manifest.json")) {
      return new Response("<!doctype html><html></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    return new Response("<html></html>", {
      status: 200,
      headers: { "x-gogocash-worker-commit": EXPECTED_SHA },
    });
  };

  await assert.rejects(
    () =>
      verifyWorkerLiveVersion({
        originUrl: "https://worker-preview.gogocash.co",
        expectedCommit: EXPECTED_SHA,
        fetchImpl,
      }),
    /non-JSON content-type/i,
  );
});

test("verifyWorkerLiveVersion refuses invalid expectedCommit or originUrl", async () => {
  const fetchImpl = async () => {
    throw new Error("should not fetch on invalid input");
  };

  for (const badCommit of ["", "short", "abc\r\ndef", "bad commit", "../etc"]) {
    await assert.rejects(
      () =>
        verifyWorkerLiveVersion({
          originUrl: "https://app.gogocash.co",
          expectedCommit: badCommit,
          fetchImpl,
        }),
      /invalid expected commit/i,
    );
  }

  for (const badUrl of ["", "ftp://app.gogocash.co", "not-a-url"]) {
    await assert.rejects(
      () =>
        verifyWorkerLiveVersion({
          originUrl: badUrl,
          expectedCommit: EXPECTED_SHA,
          fetchImpl,
        }),
      /invalid origin url/i,
    );
  }
});

test("parseCliArgs parses --pre-deploy and --verify-live flags", () => {
  assert.deepEqual(
    parseCliArgs([
      "--pre-deploy",
      "--verify-live",
      "--origin",
      "https://app.gogocash.co",
      "--expected-commit",
      EXPECTED_SHA,
      "--cwd",
      "/tmp/repo",
    ]),
    {
      preDeploy: true,
      verifyLive: true,
      originUrl: "https://app.gogocash.co",
      expectedCommit: EXPECTED_SHA,
      cwd: "/tmp/repo",
    },
  );
  assert.throws(() => parseCliArgs(["--origin"]), /Missing value/);
});
