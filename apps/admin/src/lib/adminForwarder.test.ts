import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ADMIN_CLIENT_IP_HEADER,
  ADMIN_FORWARDER_HEADER,
  adminForwarderHeaders,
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
