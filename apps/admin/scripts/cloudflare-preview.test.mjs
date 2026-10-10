import assert from "node:assert/strict";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { inspectCloudflarePreview } from "./check-cloudflare-preview.mjs";

// Node >=24 strips TS types. Resolve only the pure source helpers used here;
// this avoids an install, a dev server, and shared node_modules/cache writes.
const sourceRoot = fileURLToPath(new URL("../src/", import.meta.url));
const helpers = new Set([
  "adminApiMode",
  "adminUpstreamSafety",
  "adminWorkersUpstream",
  "uploadLimits",
]);
registerHooks({
  resolve(specifier, context, nextResolve) {
    const helper = specifier.replace(/^@\/lib\//, "");
    if (specifier.startsWith("@/lib/") && helpers.has(helper)) {
      return {
        url: pathToFileURL(resolve(sourceRoot, "lib", `${helper}.ts`)).href,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const {
  assertProxyBodyWithinLimit,
  filterOutgoingRequestHeaders,
  isPublicBackendPath,
  MAX_PROXY_BODY_BYTES,
  proxyToBackend,
  resolveAdminApiBaseURL,
} = await import("../src/lib/backendProxy.ts");
const { resolveAdminUpstream } =
  await import("../src/lib/adminUpstreamSafety.ts");
const { resolveNextAuthSecret } = await import("../src/lib/nextAuthSecret.ts");
const { isMockAdminPasswordAllowed } =
  await import("../src/lib/mockAuthPolicy.ts");

test("approved toolchain declarations cannot certify runtime or deployment", () => {
  const report = inspectCloudflarePreview();
  const byId = Object.fromEntries(
    report.checks.map((check) => [check.id, check]),
  );
  assert.equal(report.deploymentReady, false);
  assert.equal(report.status, "unverified");
  assert.equal(byId["next-version"].status, "source-compatible");
  assert.equal(byId["node-proxy"].status, "pending");
  assert.equal(byId["adapter-toolchain"].status, "pending");
  assert.equal(byId["dynamic-auth-and-bff"].status, "source-compatible");
  assert.equal(byId["worker-upstream"].status, "source-compatible");
  assert.equal(byId["workerd-acceptance"].status, "pending");
});

// A copy of the files the check reads, so a test can change one of them.
function adminCopy(edit) {
  const adminRoot = fileURLToPath(new URL("../", import.meta.url));
  const root = mkdtempSync(resolve(tmpdir(), "admin-cf-check-"));
  for (const path of [
    "package.json",
    "wrangler.preview.jsonc",
    "src/proxy.ts",
    "src/lib/adminWorkersUpstream.ts",
    "src/app/api/auth/[...nextauth]/route.ts",
    "src/app/api/backend/[...path]/route.ts",
  ]) {
    cpSync(resolve(adminRoot, path), resolve(root, path), { recursive: true });
  }
  edit((path, change) =>
    writeFileSync(
      resolve(root, path),
      change(readFileSync(resolve(root, path), "utf8")),
    ),
  );
  try {
    return Object.fromEntries(
      inspectCloudflarePreview(root).checks.map((check) => [check.id, check]),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a real-data binding must target the gateway's AdminUpstream entrypoint", () => {
  const withBinding = (entrypoint) => (config) =>
    config.replace(
      '"services": [',
      `"services": [ { "binding": "ADMIN_API_UPSTREAM", "service": "gogocash-gateway-preview"${entrypoint} },`,
    );
  assert.equal(
    adminCopy((edit) => edit("wrangler.preview.jsonc", withBinding("")))[
      "worker-upstream"
    ].status,
    "blocked",
  );
  assert.equal(
    adminCopy((edit) =>
      edit(
        "wrangler.preview.jsonc",
        withBinding(', "entrypoint": "AdminUpstream"'),
      ),
    )["worker-upstream"].status,
    "source-compatible",
  );
});

test("the BFF and sign-in must pass Cloudflare's own client IP, not another header", () => {
  const swap = (source) =>
    source.replaceAll('"cf-connecting-ip"', '"x-forwarded-for"');
  assert.equal(
    adminCopy((edit) => edit("src/app/api/backend/[...path]/route.ts", swap))[
      "worker-upstream"
    ].status,
    "pending",
  );
  assert.equal(
    adminCopy((edit) => edit("src/app/api/auth/[...nextauth]/route.ts", swap))[
      "worker-upstream"
    ].status,
    "pending",
  );
});

test("a deployed session gets no development-secret or mock-login fallback", () => {
  assert.equal(resolveNextAuthSecret({ NODE_ENV: "production" }), undefined);
  assert.equal(isMockAdminPasswordAllowed({ NODE_ENV: "production" }), false);
  assert.equal(
    isMockAdminPasswordAllowed({
      NODE_ENV: "production",
      NEXT_PUBLIC_API_URL: "https://synthetic.example.invalid",
    }),
    false,
  );
});

test("Railway keeps private routing and rejects a public production upstream", () => {
  assert.equal(
    resolveAdminUpstream({ RAILWAY_ENVIRONMENT: "preview" }).ok,
    false,
  );
  assert.equal(
    resolveAdminUpstream({
      RAILWAY_ENVIRONMENT: "preview",
      API_URL: "http://synthetic.railway.internal:8080",
    }).ok,
    true,
  );
  assert.equal(
    resolveAdminUpstream({ API_URL: "https://api.gogocash.co" }).ok,
    false,
  );
  assert.equal(
    resolveAdminApiBaseURL({
      realApiUrl: "https://synthetic.example.invalid",
      isBrowser: true,
    }),
    "/api/backend",
  );
});

test("non-Railway fallback and mock opt-in cannot certify synthetic isolation", () => {
  // These are existing local-dev behaviors, not an approved Worker boundary.
  // Record them so the spike cannot treat missing Railway markers as safety.
  assert.equal(
    resolveAdminUpstream({ NEXT_PUBLIC_API_URL: "https://api.gogocash.co" }).ok,
    true,
  );
  assert.equal(
    isMockAdminPasswordAllowed({
      NODE_ENV: "production",
      NEXT_PUBLIC_API_URL: "https://synthetic.example.invalid",
      ALLOW_MOCK_ADMIN_PASSWORD: "true",
    }),
    true,
  );
});

test("public BFF recovery paths match exactly and reject traversal", () => {
  assert.equal(isPublicBackendPath(["admin", "forgot-password"]), true);
  for (const path of [
    ["admin", "forgot-password", "extra"],
    ["admin", "forgot-password-x"],
    ["admin", "..", "forgot-password"],
    ["admin/forgot-password"],
  ]) {
    assert.equal(isPublicBackendPath(path), false);
  }
});

test("browser credentials and edge headers cannot become upstream authority", () => {
  const result = filterOutgoingRequestHeaders(
    new Headers({
      Authorization: "Bearer synthetic-client-token",
      Cookie: "synthetic-cookie=value",
      "CF-Access-Client-Secret": "synthetic-client-value",
      "CF-Connecting-IP": "192.0.2.1",
      "Content-Type": "multipart/form-data; boundary=synthetic",
    }),
  );
  for (const header of [
    "authorization",
    "cookie",
    "cf-access-client-secret",
    "cf-connecting-ip",
  ]) {
    assert.equal(result.has(header), false);
  }
  assert.equal(
    result.get("content-type"),
    "multipart/form-data; boundary=synthetic",
  );
});

test("unauthenticated BFF traffic never touches an upstream", async () => {
  let calls = 0;
  const response = await proxyToBackend({
    method: "GET",
    pathSegments: ["admin", "users"],
    search: "",
    requestHeaders: new Headers(),
    body: null,
    accessToken: null,
    upstreamBase: "https://synthetic.example.invalid",
    fetchImpl: async () => {
      calls++;
      throw new Error("No real fetch is permitted in this test.");
    },
  });
  assert.equal(response.status, 401);
  assert.equal(calls, 0);
});

test("multipart bytes and server bearer survive a synthetic BFF round trip", async () => {
  const body = new TextEncoder().encode(
    "--synthetic\r\nfixture\r\n--synthetic--\r\n",
  ).buffer;
  const response = await proxyToBackend({
    method: "POST",
    pathSegments: ["admin", "upload"],
    search: "",
    requestHeaders: new Headers({
      Authorization: "Bearer synthetic-client-token",
      "Content-Type": "multipart/form-data; boundary=synthetic",
    }),
    body,
    accessToken: "synthetic-server-token",
    upstreamBase: "https://synthetic.example.invalid",
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://synthetic.example.invalid/admin/upload");
      assert.equal(
        init.headers.get("authorization"),
        "Bearer synthetic-server-token",
      );
      assert.equal(
        init.headers.get("content-type"),
        "multipart/form-data; boundary=synthetic",
      );
      assert.equal(init.body, body);
      assert.equal(init.redirect, "manual");
      return new Response("synthetic-upload-ok", { status: 201 });
    },
  });
  assert.equal(response.status, 201);
  assert.equal(await response.text(), "synthetic-upload-ok");
});

test("upload declarations enforce 32 MiB without allocating an upload", () => {
  assert.equal(MAX_PROXY_BODY_BYTES, 32 * 1024 * 1024);
  const headers = (bytes) => new Headers({ "Content-Length": String(bytes) });
  assert.equal(
    assertProxyBodyWithinLimit(headers(MAX_PROXY_BODY_BYTES), null),
    null,
  );
  assert.equal(
    assertProxyBodyWithinLimit(headers(MAX_PROXY_BODY_BYTES + 1), null).status,
    413,
  );
  assert.equal(
    assertProxyBodyWithinLimit(headers(100), new ArrayBuffer(10)).status,
    413,
  );
});

test("preview Worker config keeps exposure off and secrets out of the file", () => {
  const raw = readFileSync(
    new URL("../wrangler.preview.jsonc", import.meta.url),
    "utf8",
  );
  const config = JSON.parse(
    raw.replace(/^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1"),
  );
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  // Attaching the admin host is the owner-approved cutover, not a default.
  assert.equal(config.routes, undefined);
  assert.equal(config.route, undefined);
  assert.equal(config.main, ".open-next/worker.js");
  assert.deepEqual(config.assets, {
    directory: ".open-next/assets",
    binding: "ASSETS",
  });
  // nodejs_compat for the OpenNext server; enable_request_signal so the BFF's
  // request.signal (#3416) fires when a browser disconnects.
  assert.deepEqual(config.compatibility_flags, [
    "nodejs_compat",
    "enable_request_signal",
  ]);
  assert.deepEqual(config.observability, { enabled: false });
  // Preview D2 phase 2: the only upstream is the gateway's AdminUpstream
  // entrypoint, which pins the staff IP and keeps the origin fixed.
  assert.deepEqual(config.services, [
    {
      binding: "ADMIN_API_UPSTREAM",
      service: "gogocash-gateway-preview",
      entrypoint: "AdminUpstream",
    },
  ]);
  // Server inputs are Worker secrets, never plain vars in the repository.
  assert.equal(config.vars, undefined);
  assert.doesNotMatch(raw, /NEXTAUTH_SECRET|API_KEY|TOKEN\s*"/);
});
