import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({ login: vi.fn() }));

vi.mock("@/lib/api", () => ({ apiClient: { login: apiMock.login } }));

import { loginAdminViaApi } from "./adminLoginViaApi";
import { ADMIN_SIGNIN_RATE_LIMITED } from "./adminSignIn";

/**
 * FE-1: the server half of the credentials sign-in. It forwards who is signing
 * in, and keeps "you are rate limited" distinct from "wrong password".
 */
describe("loginAdminViaApi", () => {
  const original = process.env.ADMIN_FORWARDER_SECRET;
  const credentials = {
    email: "admin@gogocash.co",
    password: "secret",
    rememberMe: true,
  };

  beforeEach(() => {
    process.env.ADMIN_FORWARDER_SECRET = "forwarder-secret";
  });

  afterEach(() => {
    if (original === undefined) delete process.env.ADMIN_FORWARDER_SECRET;
    else process.env.ADMIN_FORWARDER_SECRET = original;
    vi.clearAllMocks();
  });

  it("forwards the client IP Railway observed under the forwarder secret", async () => {
    const user = { _id: "a1", token: "nest-jwt" };
    apiMock.login.mockResolvedValue(user);

    await expect(
      loginAdminViaApi(credentials, {
        "x-real-ip": "203.0.113.7",
        "cf-connecting-ip": "1.1.1.1",
      }),
    ).resolves.toBe(user);

    expect(apiMock.login).toHaveBeenCalledWith(credentials, {
      "x-admin-forwarder": "forwarder-secret",
      "x-admin-client-ip": "203.0.113.7",
    });
  });

  it("given a 429 > then throws the rate-limited sign-in error", async () => {
    apiMock.login.mockRejectedValue(
      Object.assign(new Error("Too many sign-in attempts"), { status: 429 }),
    );

    await expect(loginAdminViaApi(credentials, {})).rejects.toThrow(
      ADMIN_SIGNIN_RATE_LIMITED,
    );
  });

  it("given wrong credentials > then returns null for the generic message", async () => {
    apiMock.login.mockRejectedValue(
      Object.assign(new Error("Invalid email or password"), { status: 401 }),
    );

    await expect(loginAdminViaApi(credentials, {})).resolves.toBeNull();
  });

  it("given a transport failure > then returns null", async () => {
    apiMock.login.mockRejectedValue(
      Object.assign(new Error("Couldn't reach the server."), { status: 0 }),
    );

    await expect(loginAdminViaApi(credentials, undefined)).resolves.toBeNull();
  });
});
