import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  __resetAdminSessionForTests,
  hasFreshAccessToken,
} from "./adminSession";
import {
  ADMIN_ACCESS_TTL_SECONDS,
  ADMIN_SIGNIN_RATE_LIMITED,
  signInAdmin,
} from "./adminSignIn";

const creds = { email: "a@b.co", password: "pw", rememberMe: true };

beforeEach(() => __resetAdminSessionForTests());
afterEach(() => __resetAdminSessionForTests());

describe("BFF mode (flag off)", () => {
  it("delegates to NextAuth and forwards rememberMe as a string", async () => {
    const nextAuthSignIn = vi.fn().mockResolvedValue({ ok: true });
    const directLogin = vi.fn();

    await expect(
      signInAdmin({
        ...creds,
        directApi: false,
        nextAuthSignIn,
        directLogin,
      }),
    ).resolves.toEqual({ ok: true });

    expect(directLogin).not.toHaveBeenCalled();
    expect(nextAuthSignIn).toHaveBeenCalledWith("credentials", {
      email: "a@b.co",
      password: "pw",
      rememberMe: "true",
      redirect: false,
    });
  });

  it("maps a NextAuth error to the generic message", async () => {
    const nextAuthSignIn = vi
      .fn()
      .mockResolvedValue({ error: "CredentialsSignin" });
    await expect(
      signInAdmin({
        ...creds,
        directApi: false,
        nextAuthSignIn,
        directLogin: vi.fn(),
      }),
    ).resolves.toEqual({ ok: false, error: "Invalid email or password" });
  });

  // FE-1: a 429 used to read as "Invalid email or password", so operators kept
  // retrying into the backoff. Say what happened instead.
  it("maps a rate-limited sign-in to a wait-and-retry message", async () => {
    const nextAuthSignIn = vi
      .fn()
      .mockResolvedValue({ error: ADMIN_SIGNIN_RATE_LIMITED });
    await expect(
      signInAdmin({
        ...creds,
        directApi: false,
        nextAuthSignIn,
        directLogin: vi.fn(),
      }),
    ).resolves.toEqual({
      ok: false,
      error:
        "Too many sign-in attempts. Please wait a few minutes and try again.",
    });
  });

  it("treats an undefined result as failure", async () => {
    await expect(
      signInAdmin({
        ...creds,
        directApi: false,
        nextAuthSignIn: vi.fn().mockResolvedValue(undefined),
        directLogin: vi.fn(),
      }),
    ).resolves.toEqual({ ok: false, error: "Invalid email or password" });
  });
});

describe("direct mode (flag on)", () => {
  it("logs in against the API and stores the token in memory", async () => {
    const directLogin = vi.fn().mockResolvedValue({ token: "access-tok" });
    const nextAuthSignIn = vi.fn();

    await expect(
      signInAdmin({ ...creds, directApi: true, nextAuthSignIn, directLogin }),
    ).resolves.toEqual({ ok: true });

    expect(nextAuthSignIn).not.toHaveBeenCalled();
    expect(directLogin).toHaveBeenCalledWith({
      email: "a@b.co",
      password: "pw",
      rememberMe: true,
    });
    expect(hasFreshAccessToken()).toBe(true);
  });

  it("uses the API's own 15-minute access TTL", () => {
    expect(ADMIN_ACCESS_TTL_SECONDS).toBe(900);
  });

  it("fails closed when the API throws", async () => {
    await expect(
      signInAdmin({
        ...creds,
        directApi: true,
        nextAuthSignIn: vi.fn(),
        directLogin: vi.fn().mockRejectedValue(new Error("401")),
      }),
    ).resolves.toEqual({ ok: false, error: "Invalid email or password" });
    expect(hasFreshAccessToken()).toBe(false);
  });

  it("never appears signed in when the response carries no usable token", async () => {
    for (const token of [undefined, "", 42, null]) {
      __resetAdminSessionForTests();
      await expect(
        signInAdmin({
          ...creds,
          directApi: true,
          nextAuthSignIn: vi.fn(),
          directLogin: vi.fn().mockResolvedValue({ token }),
        }),
      ).resolves.toEqual({ ok: false, error: "Invalid email or password" });
      expect(hasFreshAccessToken()).toBe(false);
    }
  });

  it("does not distinguish a bad password from a transport failure", async () => {
    const authFail = await signInAdmin({
      ...creds,
      directApi: true,
      nextAuthSignIn: vi.fn(),
      directLogin: vi.fn().mockRejectedValue(new Error("Unauthorized")),
    });
    const transportFail = await signInAdmin({
      ...creds,
      directApi: true,
      nextAuthSignIn: vi.fn(),
      directLogin: vi.fn().mockRejectedValue(new Error("Network Error")),
    });
    expect(authFail).toEqual(transportFail);
  });
});
