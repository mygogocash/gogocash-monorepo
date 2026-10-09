import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MIN_SYNTHETIC_PASSWORD_LENGTH,
  SYNTHETIC_TOKEN_PREFIX,
  handleSyntheticRequest,
  type SyntheticApiEnv,
} from "../../synthetic-api/handler";
import { SYNTHETIC_API_ORIGIN } from "@/lib/adminWorkersUpstream";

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
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

let network: ReturnType<typeof vi.fn>;
beforeEach(() => {
  network = vi.fn(async () => {
    throw new Error("the synthetic API must not call the network");
  });
  vi.stubGlobal("fetch", network);
});
afterEach(() => {
  expect(network).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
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
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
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
          headers: bearer("mock-jwt-token-for-development"),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await call("/dashboard/stats", {
          headers: bearer(`${SYNTHETIC_TOKEN_PREFIX}nope`),
        })
      ).status,
    ).toBe(401);
  });

  it("given a signed-in admin > then the real API's dashboard path is served from the fixtures", async () => {
    const headers = bearer(`${SYNTHETIC_TOKEN_PREFIX}a1`);
    const real = await call("/admin/dashboard/stats", { headers });
    const mock = await call("/dashboard/stats", { headers });
    expect(real.status).toBe(200);
    expect(await real.json()).toEqual(await mock.json());
  });

  it("given a viewer > then the fixtures' role check still refuses a write", async () => {
    const res = await call("/offer/coupons/c1", {
      method: "DELETE",
      headers: bearer(`${SYNTHETIC_TOKEN_PREFIX}a4`),
    });
    expect(res.status).toBe(403);
  });

  it("given a public recovery path without a bearer > then it reaches the fixtures, not a 401", async () => {
    const res = await call("/admin/forgot-password", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "admin@gogocash.co" }),
    });
    expect(res.status).not.toBe(401);
  });
});

describe("synthetic API > Worker files", () => {
  const dir = join(__dirname, "../../synthetic-api");

  it("given the Worker entry > then it exports only the default handler", async () => {
    const entry = await import("../../synthetic-api/worker");
    expect(Object.keys(entry)).toEqual(["default"]);
  });

  it("given wrangler.preview.jsonc > then no exposure, no route, no vars and no secret value", () => {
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
    expect(raw).not.toContain(SECRET);
  });
});
