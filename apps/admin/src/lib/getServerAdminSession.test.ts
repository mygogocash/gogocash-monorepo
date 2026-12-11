import type { Session } from "next-auth";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  getServerSession: vi.fn(),
  verifyAccessGate: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: mocks.headers,
}));
vi.mock("next-auth/next", () => ({
  getServerSession: mocks.getServerSession,
}));
vi.mock("@/lib/authOptions", () => ({
  authOptions: { providers: [] },
}));
vi.mock("@/lib/cloudflareAccess", () => ({
  verifyAccessGate: mocks.verifyAccessGate,
}));

import { getServerAdminSession } from "./getServerAdminSession";

function makeSession(email: string): Session {
  return {
    expires: "2099-01-01T00:00:00.000Z",
    user: {
      id: "admin-1",
      name: "Operator",
      email,
    },
  };
}

describe("getServerAdminSession", () => {
  const originalBuildFlag = process.env.BUILD_FOR_FIREBASE;

  beforeEach(() => {
    delete process.env.BUILD_FOR_FIREBASE;
    mocks.headers.mockReset().mockResolvedValue(new Headers());
    mocks.getServerSession.mockReset();
    mocks.verifyAccessGate.mockReset();
  });

  afterEach(() => {
    if (originalBuildFlag === undefined) {
      delete process.env.BUILD_FOR_FIREBASE;
    } else {
      process.env.BUILD_FOR_FIREBASE = originalBuildFlag;
    }
  });

  it("returns undefined (client fallback) when BUILD_FOR_FIREBASE is 1", async () => {
    process.env.BUILD_FOR_FIREBASE = "1";

    await expect(getServerAdminSession()).resolves.toBeUndefined();
    expect(mocks.headers).not.toHaveBeenCalled();
    expect(mocks.getServerSession).not.toHaveBeenCalled();
  });

  it("returns undefined (client fallback) when headers() or getServerSession throws", async () => {
    mocks.headers.mockRejectedValue(new Error("outside request scope"));

    await expect(getServerAdminSession()).resolves.toBeUndefined();
    expect(mocks.getServerSession).not.toHaveBeenCalled();
  });

  it("returns null when Cloudflare Access denies the request", async () => {
    mocks.verifyAccessGate.mockResolvedValue({
      denial: new Response("Forbidden", { status: 403 }),
    });

    await expect(getServerAdminSession()).resolves.toBeNull();
    expect(mocks.getServerSession).not.toHaveBeenCalled();
  });

  it("returns null when Cloudflare Access human email does not match the NextAuth cookie email", async () => {
    mocks.verifyAccessGate.mockResolvedValue({
      denial: null,
      mode: "enforce",
      isHuman: true,
      email: "fronk@gogocash.co",
    });
    mocks.getServerSession.mockResolvedValue(makeSession("info@gogocash.co"));

    await expect(getServerAdminSession()).resolves.toBeNull();
  });

  it("returns the session when Cloudflare Access human email matches case-insensitively", async () => {
    const session = makeSession("Fronk@GoGoCash.co");
    mocks.verifyAccessGate.mockResolvedValue({
      denial: null,
      mode: "enforce",
      isHuman: true,
      email: "fronk@gogocash.co",
    });
    mocks.getServerSession.mockResolvedValue(session);

    await expect(getServerAdminSession()).resolves.toBe(session);
  });

  it("returns the session or null normally when Cloudflare Access is off", async () => {
    const session = makeSession("ops@gogocash.co");
    mocks.verifyAccessGate.mockResolvedValue({ denial: null, mode: "off" });
    mocks.getServerSession.mockResolvedValueOnce(session);
    mocks.getServerSession.mockResolvedValueOnce(null);

    await expect(getServerAdminSession()).resolves.toBe(session);
    await expect(getServerAdminSession()).resolves.toBeNull();
  });
});
