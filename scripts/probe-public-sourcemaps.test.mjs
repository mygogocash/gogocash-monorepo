import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  evaluateMapResponse,
  extractExpoJsPaths,
  extractNextChunkPaths,
  formatReceiptMarkdown,
  isSpaShell,
  mapPathForJs,
  runProbe,
} from "./probe-public-sourcemaps.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(resolve(repoRoot, path), "utf8");

test("probe-public-sourcemaps > given expo homepage html > then extracts web js paths", () => {
  const html = `
    <script src="/_expo/static/js/web/index-abc123.js"></script>
    <script src="/_expo/static/js/web/entry-def456.js?platform=web"></script>
    <link href="/assets/foo.png" />
  `;
  assert.deepEqual(extractExpoJsPaths(html), [
    "/_expo/static/js/web/index-abc123.js",
    "/_expo/static/js/web/entry-def456.js",
  ]);
});

test("probe-public-sourcemaps > given next admin html > then extracts chunk paths", () => {
  const html = `<script src="/_next/static/chunks/main-app-deadbeef.js"></script>`;
  assert.deepEqual(extractNextChunkPaths(html), [
    "/_next/static/chunks/main-app-deadbeef.js",
  ]);
});

test("probe-public-sourcemaps > given js path > then mapPathForJs appends .map", () => {
  assert.equal(
    mapPathForJs("/_expo/static/js/web/index-abc.js"),
    "/_expo/static/js/web/index-abc.js.map",
  );
});

test("probe-public-sourcemaps > given SPA html > then isSpaShell is true", () => {
  assert.equal(
    isSpaShell(
      '<!DOCTYPE html><html><div id="root"></div><script src="/_expo/static/js/web/x.js"></script>',
      "text/html",
    ),
    true,
  );
  assert.equal(
    isSpaShell(
      "<html><head><title>404 Not Found</title></head><body>404 Not Found</body></html>",
      "text/html",
    ),
    false,
  );
  assert.equal(isSpaShell('{"version":3}', "application/json"), false);
});

test("probe-public-sourcemaps > given nginx 404 html without SPA markers > then passes", () => {
  const nginx404 = evaluateMapResponse({
    status: 404,
    contentType: "text/html",
    body: "<html><head><title>404 Not Found</title></head><body>404 Not Found</body></html>",
    requestId: "req-1",
    bytes: 80,
  });
  assert.equal(nginx404.ok, true);
  assert.equal(nginx404.spaShell, false);

  const plain = evaluateMapResponse({
    status: 404,
    contentType: "text/plain",
    body: "Not Found",
    requestId: "req-2",
    bytes: 9,
  });
  assert.equal(plain.ok, true);
  assert.equal(plain.spaShell, false);
});

test("probe-public-sourcemaps > given 200 SPA shell for map > then evaluateMapResponse fails", () => {
  const bad = evaluateMapResponse({
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: '<!DOCTYPE html><html><body id="root"></body></html>',
    requestId: "req-3",
    bytes: 64,
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.spaShell, true);
});

test("probe-public-sourcemaps > given mocked hosts > then every map path must hard-fail unless it is a non-SPA 404", async () => {
  const requests = [];
  const responses = new Map([
    [
      "https://gogocash.co/",
      {
        status: 200,
        headers: { "content-type": "text/html" },
        body: `<script src="/_expo/static/js/web/index-abc.js"></script>`,
      },
    ],
    [
      "https://gogocash.co/_expo/static/js/web/index-abc.js.map",
      {
        status: 404,
        headers: { "content-type": "text/plain", "x-request-id": "map-1" },
        body: "Not Found",
      },
    ],
    [
      "https://gogocash.co/index.js.map",
      {
        status: 200,
        headers: { "content-type": "text/html" },
        body: '<!DOCTYPE html><html><div id="root"></div>',
      },
    ],
    [
      "https://admin.gogocash.co/",
      {
        status: 200,
        headers: { "content-type": "text/html" },
        body: `<script src="/_next/static/chunks/main-app.js"></script>`,
      },
    ],
    [
      "https://admin.gogocash.co/_next/static/chunks/main-app.js.map",
      {
        status: 404,
        headers: { "content-type": "text/plain", "x-request-id": "adm-1" },
        body: "Not Found",
      },
    ],
  ]);

  const fetchImpl = async (url, init) => {
    requests.push(init);
    const hit = responses.get(url);
    if (!hit) throw new Error(`unexpected fetch ${url}`);
    return {
      status: hit.status,
      headers: {
        get: (name) => hit.headers[name.toLowerCase()] || null,
      },
      arrayBuffer: async () => Buffer.from(hit.body),
    };
  };

  const result = await runProbe({
    fetchImpl,
    customerHosts: ["https://gogocash.co"],
    adminHost: "https://admin.gogocash.co",
  });

  assert.equal(result.hardFailures.length, 1);
  assert.equal(result.hardFailures[0].path, "/index.js.map");
  assert.equal(result.hardFailures[0].status, 200);
  assert.equal("softWarnings" in result, false);
  assert.equal(
    requests.every(
      (init) => init.redirect === "manual" && init.credentials === "omit",
    ),
    true,
  );
});

test("probe-public-sourcemaps > given an admin homepage without real chunks > then discovery hard-fails", async () => {
  const responses = new Map([
    [
      "https://admin.gogocash.co/",
      {
        status: 200,
        headers: { "content-type": "text/html" },
        body: "<html><body>login wall without asset references</body></html>",
      },
    ],
    [
      "https://admin.gogocash.co/_next/static/chunks/main-app.js.map",
      {
        status: 404,
        headers: { "content-type": "text/plain" },
        body: "Not Found",
      },
    ],
  ]);
  const fetchImpl = async (url) => {
    const hit = responses.get(url);
    if (!hit) throw new Error(`unexpected fetch ${url}`);
    return {
      status: hit.status,
      headers: {
        get: (name) => hit.headers[name.toLowerCase()] || null,
      },
      arrayBuffer: async () => Buffer.from(hit.body),
    };
  };

  const result = await runProbe({
    fetchImpl,
    customerHosts: [],
    adminHost: "https://admin.gogocash.co",
  });

  assert.equal(result.hardFailures.length, 1);
  assert.equal(result.hardFailures[0].path, "/");
  assert.match(result.hardFailures[0].note, /no \/_next\/static\/chunks/i);
});

test("probe-public-sourcemaps > given an admin same-origin redirect > then discovery follows it without credentials", async () => {
  const requestedUrls = [];
  const responses = new Map([
    [
      "https://admin.gogocash.co/",
      {
        status: 307,
        headers: { location: "/login" },
        body: "",
      },
    ],
    [
      "https://admin.gogocash.co/login",
      {
        status: 200,
        headers: { "content-type": "text/html" },
        body: `<script src="/_next/static/chunks/main-app.js"></script>`,
      },
    ],
    [
      "https://admin.gogocash.co/_next/static/chunks/main-app.js.map",
      {
        status: 404,
        headers: { "content-type": "text/plain" },
        body: "Not Found",
      },
    ],
  ]);
  const fetchImpl = async (url, init) => {
    requestedUrls.push(url);
    assert.equal(init.redirect, "manual");
    assert.equal(init.credentials, "omit");
    const hit = responses.get(url);
    if (!hit) throw new Error(`unexpected fetch ${url}`);
    return {
      status: hit.status,
      headers: {
        get: (name) => hit.headers[name.toLowerCase()] || null,
      },
      arrayBuffer: async () => Buffer.from(hit.body),
    };
  };

  const result = await runProbe({
    fetchImpl,
    customerHosts: [],
    adminHost: "https://admin.gogocash.co",
  });

  assert.equal(result.hardFailures.length, 0);
  assert.deepEqual(requestedUrls, [
    "https://admin.gogocash.co/",
    "https://admin.gogocash.co/login",
    "https://admin.gogocash.co/_next/static/chunks/main-app.js.map",
  ]);
});

test("probe-public-sourcemaps > given a cross-origin redirect > then the target is never requested and the probe fails closed", async () => {
  const requestedUrls = [];
  const fetchImpl = async (url) => {
    requestedUrls.push(url);
    if (requestedUrls.length > 1) {
      throw new Error(`redirect target must not be requested: ${url}`);
    }
    return {
      status: 307,
      headers: {
        get: (name) =>
          name.toLowerCase() === "location"
            ? "http://169.254.169.254/latest/meta-data/"
            : null,
      },
      arrayBuffer: async () => Buffer.alloc(0),
    };
  };

  const result = await runProbe({
    fetchImpl,
    customerHosts: [],
    adminHost: "https://admin.gogocash.co",
  });

  assert.deepEqual(requestedUrls, ["https://admin.gogocash.co/"]);
  assert.equal(result.hardFailures.length, 1);
  assert.equal(result.hardFailures[0].error, "redirect-rejected");
});

test("probe-public-sourcemaps > given stalled origins > then each request times out and produces a hard-failure row", async () => {
  const fetchImpl = async (_url, init = {}) =>
    new Promise((_resolve, reject) => {
      assert.ok(init.signal, "live requests must carry an AbortSignal");
      init.signal.addEventListener(
        "abort",
        () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        },
        { once: true },
      );
    });

  const result = await runProbe({
    fetchImpl,
    customerHosts: ["https://gogocash.co"],
    adminHost: "https://admin.gogocash.co",
    requestTimeoutMs: 5,
  });

  assert.equal(result.hardFailures.length, 2);
  assert.equal(
    result.hardFailures.every((row) => row.error === "timeout"),
    true,
  );
});

test("probe-public-sourcemaps > given an oversized response body > then reading is cancelled and discovery fails closed", async () => {
  const oversized = Buffer.alloc(600 * 1024, "x");
  let cancelled = false;
  let read = false;
  const fetchImpl = async () => ({
    status: 200,
    headers: {
      get: (name) =>
        name.toLowerCase() === "content-type" ? "text/html" : null,
    },
    body: {
      getReader: () => ({
        cancel: async () => {
          cancelled = true;
        },
        read: async () => {
          if (read) return { done: true, value: undefined };
          read = true;
          return { done: false, value: oversized };
        },
      }),
    },
    arrayBuffer: async () => oversized,
  });

  const result = await runProbe({
    fetchImpl,
    customerHosts: [],
    adminHost: "https://admin.gogocash.co",
  });

  assert.equal(result.hardFailures.length, 1);
  assert.equal(result.hardFailures[0].truncated, true);
  assert.equal(result.hardFailures[0].bytes <= 512 * 1024, true);
  assert.equal(cancelled, true);
});

test("probe-public-sourcemaps > given hostile response metadata > then the Markdown receipt cannot inject rows or markup", () => {
  const row = {
    host: "https://admin.gogocash.co",
    path: "/_next/static/chunks/x|injected\n## forged.js.map",
    status: 404,
    contentType: "text/plain|evil\n<script>alert(1)</script>",
    spaShell: false,
    requestId:
      "req|evil\n- forged ![pixel](https://attacker.invalid/receipt-pixel)",
    bytes: 9,
    truncated: false,
    error: null,
    ok: true,
  };
  const receipt = formatReceiptMarkdown({
    rows: [row],
    hardFailures: [],
  });

  assert.doesNotMatch(receipt, /\n## forged/);
  assert.doesNotMatch(receipt, /<script>/);
  assert.doesNotMatch(receipt, /\|injected\s*\|/);
  assert.doesNotMatch(receipt, /!\[pixel\]\(https:\/\/attacker\.invalid/);
  assert.match(receipt, /\\\|/);
});

test("probe script is wired beside the nginx map-404 contract", () => {
  assert.match(read("scripts/probe-public-sourcemaps.mjs"), /index\.js\.map/);
  assert.match(
    read("apps/app/nginx.conf.template"),
    /location\s+~\*\s+\\\.map\$/,
  );
});
