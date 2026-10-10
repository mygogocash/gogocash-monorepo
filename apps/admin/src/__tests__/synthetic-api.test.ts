import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MIN_SYNTHETIC_PASSWORD_LENGTH,
  SYNTHETIC_TOKEN_PREFIX,
  handleSyntheticRequest,
  type SyntheticApiEnv,
} from "../../synthetic-api/handler";
import { mockAdminUsers, mockCoupons } from "@/app/api/mock/data";
import {
  CLOUDFLARE_CONTEXT_SYMBOL,
  SYNTHETIC_API_BINDING,
  SYNTHETIC_API_ORIGIN,
} from "@/lib/adminWorkersUpstream";
import { proxyToBackend, resolveBackendTransport } from "@/lib/backendProxy";

/**
 * The admin preview's synthetic API Worker (preview D2): fixture data only,
 * its own sign-in secret, and no outbound network call. Every value is
 * synthetic.
 */
const SECRET = "synthetic-preview-password-0123456789";
const env: SyntheticApiEnv = { SYNTHETIC_ADMIN_PASSWORD: SECRET };
const call = (path: string, init: RequestInit = {}) =>
  handleSyntheticRequest(
    new Request(`${SYNTHETIC_API_ORIGIN}${path}`, init),
    env,
  );
const signIn = (email: string, password: string, e: SyntheticApiEnv = env) =>
  handleSyntheticRequest(
    new Request(`${SYNTHETIC_API_ORIGIN}/admin/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    }),
    e,
  );
const as = (id: string, extra: Record<string, string> = {}) => ({
  authorization: `Bearer ${SYNTHETIC_TOKEN_PREFIX}${id}`,
  ...extra,
});
const json = { "content-type": "application/json" };

let network: ReturnType<typeof vi.fn>;
const fixtureAdmins = mockAdminUsers.map((admin) => ({ ...admin }));
beforeEach(() => {
  network = vi.fn(async () => new Response("live", { status: 200 }));
  vi.stubGlobal("fetch", network);
});
afterEach(() => {
  const calls = network.mock.calls.length;
  vi.unstubAllGlobals();
  // Profile edits write the fixtures; restore them for the next test.
  mockAdminUsers.splice(
    0,
    mockAdminUsers.length,
    ...fixtureAdmins.map((admin) => ({ ...admin })),
  );
  expect(calls, "the synthetic API must not call the network").toBe(0);
});

describe("synthetic API > sign-in", () => {
  it("given no secret or a short one > then sign-in is refused as not configured", async () => {
    expect((await signIn("admin@gogocash.co", "", {})).status).toBe(503);
    const short = "x".repeat(MIN_SYNTHETIC_PASSWORD_LENGTH - 1);
    expect(
      (
        await signIn("admin@gogocash.co", short, {
          SYNTHETIC_ADMIN_PASSWORD: short,
        })
      ).status,
    ).toBe(503);
  });

  it("given the mock's fixed password, a wrong one or an unknown email > then 401", async () => {
    expect((await signIn("admin@gogocash.co", "1234")).status).toBe(401);
    expect((await signIn("admin@gogocash.co", `${SECRET}x`)).status).toBe(401);
    expect((await signIn("nobody@example.test", SECRET)).status).toBe(401);
  });

  it("given a fixture admin and the secret > then that admin's role and a synthetic token", async () => {
    const res = await signIn(" Admin@GoGoCash.co ", SECRET);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({
      _id: "a1",
      email: "admin@gogocash.co",
      role: "super_admin",
      token: `${SYNTHETIC_TOKEN_PREFIX}a1`,
    });
  });
});

describe("synthetic API > requests", () => {
  it("given no bearer or a token it did not issue > then 401 before any fixture runs", async () => {
    expect((await call("/dashboard/stats")).status).toBe(401);
    expect(
      (
        await call("/dashboard/stats", {
          headers: { authorization: "Bearer mock-jwt-token-for-development" },
        })
      ).status,
    ).toBe(401);
    expect(
      (await call("/dashboard/stats", { headers: as("nope") })).status,
    ).toBe(401);
  });

  it("given a signed-in admin > then the real API's dashboard path is served from the fixtures", async () => {
    const real = await call("/admin/dashboard/stats", { headers: as("a1") });
    const mock = await call("/dashboard/stats", { headers: as("a1") });
    expect(real.status).toBe(200);
    expect(await real.json()).toEqual(await mock.json());
  });

  it("given the bearer's role > then a super admin may delete a coupon and a viewer may not", async () => {
    const id = mockCoupons[0]._id;
    const viewer = await call(`/offer/coupons/${id}`, {
      method: "DELETE",
      headers: as("a4"),
    });
    expect(viewer.status).toBe(403);
    const superAdmin = await call(`/offer/coupons/${id}`, {
      method: "DELETE",
      headers: as("a1"),
    });
    expect(superAdmin.status).toBe(200);
    expect(await superAdmin.json()).toMatchObject({ archived: true, id });
  });

  it("given HEAD > then GET's status with no body", async () => {
    const res = await call("/dashboard/stats", {
      method: "HEAD",
      headers: as("a1"),
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
  });

  it("given a PUT with no body > then the fixtures get {} as /api/mock gives them, not a crash", async () => {
    const res = await call("/admin/a2", { method: "PUT", headers: as("a1") });
    expect(res.status).not.toBe(500);
  });

  it("given a body the runtime cannot parse > then a JSON 500, never an unlabelled error", async () => {
    const res = await call("/admin/update-offer/x", {
      method: "PATCH",
      headers: as("a1", { "content-type": "multipart/form-data" }),
      body: "not multipart",
    });
    expect(res.status).toBe(500);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      message: "The synthetic API could not handle this request.",
    });
  });
});

describe("synthetic API > routes the fixtures do not model", () => {
  it("given the recovery paths without a bearer > then the real API's answers", async () => {
    const forgot = await call("/admin/forgot-password", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ email: "nobody@example.test" }),
    });
    expect(forgot.status).toBe(200);
    expect(await forgot.json()).toEqual({
      message: "If that email is registered, a reset link has been sent.",
    });
    const reset = await call("/admin/reset-password", {
      method: "POST",
      headers: json,
      body: "{}",
    });
    expect(reset.status).toBe(400);
    expect(await reset.json()).toEqual({
      message: "Invalid or expired reset link",
    });
    const invite = await call("/admin/accept-invite", {
      method: "POST",
      headers: json,
      body: "{}",
    });
    expect(invite.status).toBe(400);
    expect(await invite.json()).toEqual({
      message: "Invalid or expired invitation",
    });
  });

  it("given BFF sign-out > then 2xx for every signed-in role and 401 without a bearer", async () => {
    for (const admin of ["a1", "a2", "a3", "a4"]) {
      const res = await call("/admin/session/bff/logout", {
        method: "POST",
        headers: as(admin),
      });
      expect(res.status, admin).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    }
    expect(
      (await call("/admin/session/bff/logout", { method: "POST" })).status,
    ).toBe(401);
  });

  it("given sign-out through the admin BFF and the binding > then the browser sees a 2xx", async () => {
    const scope = {
      [CLOUDFLARE_CONTEXT_SYMBOL]: {
        env: {
          [SYNTHETIC_API_BINDING]: {
            fetch: (request: Request) => handleSyntheticRequest(request, env),
          },
        },
      },
    };
    const transport = resolveBackendTransport(scope, {});
    if (!transport.ok) throw new Error(transport.reason);
    const res = await proxyToBackend({
      method: "POST",
      pathSegments: ["admin", "session", "bff", "logout"],
      search: "",
      requestHeaders: new Headers(),
      body: null,
      accessToken: `${SYNTHETIC_TOKEN_PREFIX}a4`,
      upstreamBase: transport.url,
      fetchImpl: transport.fetchImpl,
    });
    expect(res.ok).toBe(true);
  });

  it("given the profile routes > then they answer for the bearer's admin, and an edit changes only that admin", async () => {
    for (const path of ["/admin/profile", "/auth/profile"]) {
      const res = await call(path, { headers: as("a4") });
      expect(await res.json()).toMatchObject({
        _id: "a4",
        email: "analyst@gogocash.co",
      });
    }
    const edit = await call("/admin/profile", {
      method: "PATCH",
      headers: as("a4", json),
      body: JSON.stringify({ username: "Analyst Renamed" }),
    });
    expect(await edit.json()).toMatchObject({
      _id: "a4",
      username: "Analyst Renamed",
    });
    const a1 = await call("/admin/profile", { headers: as("a1") });
    expect(await a1.json()).toMatchObject({
      _id: "a1",
      username: fixtureAdmins[0].username,
    });
    const tooShort = await call("/admin/profile", {
      method: "PATCH",
      headers: as("a4", json),
      body: JSON.stringify({ username: "x" }),
    });
    expect(tooShort.status).toBe(400);
  });
});

describe("synthetic API > Worker files", () => {
  const dir = join(__dirname, "../../synthetic-api");

  it("given the Worker entry > then it exports only the default handler", async () => {
    const entry = await import("../../synthetic-api/worker");
    expect(Object.keys(entry)).toEqual(["default"]);
  });

  it("given wrangler.preview.jsonc > then no exposure, no route, no vars and no secret assignment", () => {
    const raw = readFileSync(join(dir, "wrangler.preview.jsonc"), "utf8");
    const config = JSON.parse(
      raw.replace(/^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1"),
    ) as Record<string, unknown>;
    expect(config).toMatchObject({
      name: "gogocash-admin-synthetic-api-preview",
      main: "./worker.ts",
      workers_dev: false,
      preview_urls: false,
      observability: { enabled: false },
    });
    for (const key of ["routes", "route", "vars", "services"]) {
      expect(config).not.toHaveProperty(key);
    }
    // The secret is applied by the P1 tooling, never written into the file.
    expect(raw).not.toMatch(/"SYNTHETIC_ADMIN_PASSWORD"\s*:/);
  });
});
