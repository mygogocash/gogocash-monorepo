import { readFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  calls,
  lockLineMiniAppViewport,
  redirectLineAuthReturnToCallbackRoute,
  redirectWebAliasToCanonicalHost,
  startImageDownloadDeterrent,
  startLineMiniAppAutoLogin,
  startLineMiniAppSessionKeepAlive,
  startMiniPaySiweAutoLogin,
  startTelegramMiniAppAutoLogin,
} = vi.hoisted(() => {
  const calls: string[] = [];
  const record = (name: string, result?: unknown) =>
    vi.fn(() => {
      calls.push(name);
      return result;
    });
  return {
    calls,
    lockLineMiniAppViewport: record("lockLineMiniAppViewport"),
    redirectLineAuthReturnToCallbackRoute: record(
      "redirectLineAuthReturnToCallbackRoute",
      false,
    ),
    redirectWebAliasToCanonicalHost: record("redirectWebAliasToCanonicalHost", false),
    startImageDownloadDeterrent: record("startImageDownloadDeterrent", () => {}),
    startLineMiniAppAutoLogin: record("startLineMiniAppAutoLogin", Promise.resolve(false)),
    startLineMiniAppSessionKeepAlive: record("startLineMiniAppSessionKeepAlive", () => {}),
    startMiniPaySiweAutoLogin: record("startMiniPaySiweAutoLogin", Promise.resolve(false)),
    startTelegramMiniAppAutoLogin: record(
      "startTelegramMiniAppAutoLogin",
      Promise.resolve(false),
    ),
  };
});

vi.mock("@mobile/auth/canonicalWebOrigin", () => ({ redirectWebAliasToCanonicalHost }));
vi.mock("@mobile/auth/lineLogin", () => ({ redirectLineAuthReturnToCallbackRoute }));
vi.mock("@mobile/auth/lineMiniApp", () => ({
  lockLineMiniAppViewport,
  startLineMiniAppAutoLogin,
  startLineMiniAppSessionKeepAlive,
}));
vi.mock("@mobile/auth/minipaySiwe", () => ({ startMiniPaySiweAutoLogin }));
vi.mock("@mobile/auth/telegramMiniApp", () => ({ startTelegramMiniAppAutoLogin }));
vi.mock("@mobile/security/imageDownloadDeterrent", () => ({ startImageDownloadDeterrent }));

import { startWebLaunchHandoffs } from "@mobile/launch/webLaunchHandoffs.web";
import { startWebLaunchHandoffs as startNativeLaunchHandoffs } from "@mobile/launch/webLaunchHandoffs.native";

describe("startWebLaunchHandoffs (web)", () => {
  beforeEach(() => {
    calls.length = 0;
    vi.clearAllMocks();
  });

  it("runs every web handoff once, redirects first, in the original order", () => {
    startWebLaunchHandoffs();

    expect(calls).toEqual([
      "redirectWebAliasToCanonicalHost",
      "redirectLineAuthReturnToCallbackRoute",
      "startTelegramMiniAppAutoLogin",
      "startLineMiniAppAutoLogin",
      "startLineMiniAppSessionKeepAlive",
      "lockLineMiniAppViewport",
      "startMiniPaySiweAutoLogin",
      "startImageDownloadDeterrent",
    ]);
  });
});

describe("startWebLaunchHandoffs (native)", () => {
  beforeEach(() => {
    calls.length = 0;
    vi.clearAllMocks();
  });

  it("is a no-op that calls none of the web handoffs", () => {
    expect(startNativeLaunchHandoffs()).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it("imports none of the web handoff modules", () => {
    const source = readFileSync(path.resolve(__dirname, "webLaunchHandoffs.native.ts"), "utf8");
    expect(source).not.toMatch(/^\s*import\s/m);
    expect(source).not.toMatch(/\brequire\(/);
  });
});
