import { Platform } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMobileApiClient } from "@mobile/api/client";
import {
  CLIENT_BUILD_HEADER,
  CLIENT_BUILD_HEADER_WIRE_PLATFORMS,
  formatClientBuildHeader,
  readClientBuildHeader,
  resolveClientBuildPlatform,
} from "@mobile/api/clientBuildHeader";
import type { MobileSessionStore } from "@mobile/auth/session";

const { isMiniPayRuntimeMock } = vi.hoisted(() => ({
  isMiniPayRuntimeMock: vi.fn(() => false),
}));

// clientBuildHeader reads the MiniPay check from its own module (#5364), not
// from minipaySiwe, so the mock goes there.
vi.mock("@mobile/auth/miniPayRuntime", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/auth/miniPayRuntime")>();
  return { ...actual, isMiniPayRuntime: isMiniPayRuntimeMock };
});

/*
 * #3096 — every tracking tap should say which app build made it. The app sends
 * `X-GoGoCash-Client: <platform>/<version>` and the API stores the two parts on
 * the tap row. Every platform sends it: the API lists the header in
 * API_CORS_ALLOWED_HEADERS (apps/api/src/common/cors-origins.ts), so a browser
 * preflight accepts it.
 */

const originalOS = Platform.OS;

afterEach(() => {
  (Platform as { OS: string }).OS = originalOS;
  isMiniPayRuntimeMock.mockReturnValue(false);
});

function sessionStore(): MobileSessionStore {
  return {
    clearSession: vi.fn(async () => {}),
    getSession: vi.fn(async () => ({ access_token: "token" })),
    setSession: vi.fn(async () => {}),
  };
}

function headersOf(fetchMock: ReturnType<typeof vi.fn>, call = 0) {
  const init = fetchMock.mock.calls[call]?.[1] as RequestInit | undefined;
  return (init?.headers ?? {}) as Record<string, string>;
}

describe("formatClientBuildHeader (#3096)", () => {
  it("joins platform and version", () => {
    expect(formatClientBuildHeader("android", "1.0.10")).toBe("android/1.0.10");
    expect(formatClientBuildHeader("ios", "1.0.10")).toBe("ios/1.0.10");
    expect(formatClientBuildHeader("miniapp", "2")).toBe("miniapp/2");
  });

  it.each([
    ["1.0.10-beta"],
    ["v1.0.10"],
    ["1.2.3.4.5"],
    [""],
    [null],
    [undefined],
    ["1." + "0".repeat(19)],
  ])("sends nothing for the version %j the API would drop", (version) => {
    expect(formatClientBuildHeader("android", version)).toBeNull();
  });

  it("sends nothing without a platform", () => {
    expect(formatClientBuildHeader(undefined, "1.0.10")).toBeNull();
  });
});

describe("resolveClientBuildPlatform (#3096)", () => {
  it("uses the OS, and the MiniApp runtime wins over web", () => {
    expect(resolveClientBuildPlatform("ios")).toBe("ios");
    expect(resolveClientBuildPlatform("android")).toBe("android");
    expect(resolveClientBuildPlatform("web")).toBe("web");
    expect(resolveClientBuildPlatform("web", { miniAppRuntime: true })).toBe(
      "miniapp",
    );
    expect(resolveClientBuildPlatform("windows")).toBeUndefined();
  });
});

describe("readClientBuildHeader (#3096)", () => {
  it("every platform puts the header on the wire", () => {
    expect([...CLIENT_BUILD_HEADER_WIRE_PLATFORMS].sort()).toEqual([
      "android",
      "ios",
      "miniapp",
      "web",
    ]);
  });

  it("an Android build sends android/<app version>", () => {
    (Platform as { OS: string }).OS = "android";
    // expo-application is stubbed to 1.0.0 in the node lane.
    expect(readClientBuildHeader()).toBe("android/1.0.0");
  });

  it("an iOS build sends ios/<app version>", () => {
    (Platform as { OS: string }).OS = "ios";
    expect(readClientBuildHeader()).toBe("ios/1.0.0");
  });

  it("a web build sends web/<app version>", () => {
    (Platform as { OS: string }).OS = "web";
    expect(readClientBuildHeader()).toBe("web/1.0.0");
  });

  it("a MiniApp build sends miniapp/<app version>", () => {
    (Platform as { OS: string }).OS = "web";
    isMiniPayRuntimeMock.mockReturnValue(true);
    expect(readClientBuildHeader()).toBe("miniapp/1.0.0");
  });
});

describe("mobile API client > client build header (#3096)", () => {
  it.each([
    ["POST", "/affiliate/tracking-link"],
    ["POST", "/involve/xtra-click"],
    ["POST", "/involve/manual-click"],
    ["POST", "/gototrack/activate"],
    ["GET", "/go/abc123"],
  ])("puts the build on %s %s", async (method, path) => {
    const fetchMock = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit) =>
        Response.json({ ok: true }),
    );
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchMock,
      getClientBuildHeader: () => "android/1.0.10",
      sessionStore: sessionStore(),
    });

    if (method === "GET") await client.get(path);
    else await client.post(path, { offer_id: 5031 });

    expect(headersOf(fetchMock)[CLIENT_BUILD_HEADER]).toBe("android/1.0.10");
  });

  it("sends no build header when the reader has none", async () => {
    const fetchMock = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit) =>
        Response.json({ ok: true }),
    );
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchMock,
      getClientBuildHeader: () => null,
      sessionStore: sessionStore(),
    });

    await client.post("/affiliate/tracking-link", { offer_id: 5031 });

    expect(headersOf(fetchMock)).not.toHaveProperty(CLIENT_BUILD_HEADER);
  });

  it("a throwing reader cannot block the mint", async () => {
    const fetchMock = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit) =>
        Response.json({ deeplink: "https://invl.me/x" }),
    );
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchMock,
      getClientBuildHeader: () => {
        throw new Error("expo-application unavailable");
      },
      sessionStore: sessionStore(),
    });

    await expect(
      client.post("/affiliate/tracking-link", { offer_id: 5031 }),
    ).resolves.toEqual({ deeplink: "https://invl.me/x" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(headersOf(fetchMock)).not.toHaveProperty(CLIENT_BUILD_HEADER);
  });
});
