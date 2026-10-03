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

/*
 * #3096 — every tracking tap should say which app build made it. The app sends
 * `X-GoGoCash-Client: <platform>/<version>` and the API stores the two parts on
 * the tap row. Only native builds send it for now: a browser would fail CORS
 * preflight on the mint until the API that allows the header is live, which
 * is the same reason the Play Integrity headers are Android-only.
 */

const originalOS = Platform.OS;

afterEach(() => {
  (Platform as { OS: string }).OS = originalOS;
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
  it("only native builds put the header on the wire for now", () => {
    expect([...CLIENT_BUILD_HEADER_WIRE_PLATFORMS].sort()).toEqual([
      "android",
      "ios",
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

  it("a web build sends nothing until the API allows the header", () => {
    (Platform as { OS: string }).OS = "web";
    expect(readClientBuildHeader()).toBeNull();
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
