import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_CLIENT_IP_HEADER,
  ADMIN_FORWARDER_HEADER,
  adminForwarderHeaders,
  adminForwarderMisconfigured,
} from "./adminForwarder";

/**
 * FE-1: the admin server reaches the API over Railway's private network, so
 * the API cannot see who is signing in. These headers carry the client IP
 * Railway's edge observed, under a secret only the admin server and the API
 * hold. Without them every admin shares one rate-limit bucket.
 */
describe("adminForwarderHeaders", () => {
  const original = process.env.ADMIN_FORWARDER_SECRET;

  beforeEach(() => {
    process.env.ADMIN_FORWARDER_SECRET = "forwarder-secret";
  });

  afterEach(() => {
    if (original === undefined) delete process.env.ADMIN_FORWARDER_SECRET;
    else process.env.ADMIN_FORWARDER_SECRET = original;
    // @ts-expect-error test cleanup of a simulated browser global
    delete globalThis.window;
  });

  it("matches the header names the API trusts", () => {
    expect(ADMIN_FORWARDER_HEADER).toBe("x-admin-forwarder");
    expect(ADMIN_CLIENT_IP_HEADER).toBe("x-admin-client-ip");
  });

  it("given the secret and Railway's X-Real-IP > then forwards both", () => {
    expect(
      adminForwarderHeaders(new Headers({ "X-Real-IP": " 203.0.113.7 " })),
    ).toEqual({
      "x-admin-forwarder": "forwarder-secret",
      "x-admin-client-ip": "203.0.113.7",
    });
    expect(adminForwarderHeaders({ "x-real-ip": "2001:db8::1" })).toEqual({
      "x-admin-forwarder": "forwarder-secret",
      "x-admin-client-ip": "2001:db8::1",
    });
  });

  it("never uses headers a caller hitting the origin directly can forge", () => {
    expect(
      adminForwarderHeaders({
        "cf-connecting-ip": "1.1.1.1",
        "x-forwarded-for": "2.2.2.2, 3.3.3.3",
      }),
    ).toEqual({ "x-admin-forwarder": "forwarder-secret" });
  });

  it("given a malformed X-Real-IP > then forwards the secret alone", () => {
    expect(
      adminForwarderHeaders({ "x-real-ip": "203.0.113.7\r\nx-evil: 1" }),
    ).toEqual({ "x-admin-forwarder": "forwarder-secret" });
    expect(adminForwarderHeaders({ "x-real-ip": "not-an-ip" })).toEqual({
      "x-admin-forwarder": "forwarder-secret",
    });
  });

  it("given no secret configured > then forwards nothing", () => {
    delete process.env.ADMIN_FORWARDER_SECRET;
    expect(adminForwarderHeaders({ "x-real-ip": "203.0.113.7" })).toEqual({});
    process.env.ADMIN_FORWARDER_SECRET = "   ";
    expect(adminForwarderHeaders({ "x-real-ip": "203.0.113.7" })).toEqual({});
  });

  it("given a browser runtime > then never attaches the secret", () => {
    // @ts-expect-error simulate the browser bundle
    globalThis.window = {};
    expect(adminForwarderHeaders({ "x-real-ip": "203.0.113.7" })).toEqual({});
  });
});

describe("adminForwarderMisconfigured", () => {
  const KEYS = [
    "ADMIN_FORWARDER_SECRET",
    "RAILWAY_ENVIRONMENT",
    "RAILWAY_ENVIRONMENT_NAME",
    "RAILWAY_PROJECT_ID",
    "RAILWAY_SERVICE_NAME",
  ] as const;
  const ORIGINAL = Object.fromEntries(
    KEYS.map((key) => [key, process.env[key]]),
  );

  beforeEach(() => {
    for (const key of KEYS) delete process.env[key];
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const key of KEYS) {
      if (ORIGINAL[key] === undefined) delete process.env[key];
      else process.env[key] = ORIGINAL[key];
    }
  });

  it("given Railway and no secret > then is misconfigured", () => {
    process.env.RAILWAY_ENVIRONMENT = "production";

    expect(adminForwarderMisconfigured()).toBe(true);
  });

  it("given Railway and a blank secret > then is misconfigured", () => {
    process.env.RAILWAY_SERVICE_NAME = "gogocash-admin";
    process.env.ADMIN_FORWARDER_SECRET = "   ";

    expect(adminForwarderMisconfigured()).toBe(true);
  });

  it("given Railway and the secret > then is not misconfigured", () => {
    process.env.RAILWAY_PROJECT_ID = "project-id";
    process.env.ADMIN_FORWARDER_SECRET = "forwarder-secret";

    expect(adminForwarderMisconfigured()).toBe(false);
  });

  it("given off Railway with no secret > then is not misconfigured, even in NODE_ENV production", () => {
    vi.stubEnv("NODE_ENV", "production");

    expect(adminForwarderMisconfigured()).toBe(false);
  });
});
