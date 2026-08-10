import { describe, expect, it } from "vitest";

import {
  isAdminDirectApiEnabled,
  resolveAdminTransportBaseURL,
} from "./adminDirectApi";

describe("isAdminDirectApiEnabled", () => {
  it("stays disabled even when the prototype flag is set", () => {
    expect(isAdminDirectApiEnabled({ NEXT_PUBLIC_ADMIN_DIRECT_API: "1" })).toBe(
      false,
    );
  });

  it("fails closed on anything else", () => {
    for (const value of ["true", "TRUE", "yes", "0", "", " 1", "1 "]) {
      expect(
        isAdminDirectApiEnabled({ NEXT_PUBLIC_ADMIN_DIRECT_API: value }),
      ).toBe(false);
    }
    expect(isAdminDirectApiEnabled({})).toBe(false);
  });
});

describe("resolveAdminTransportBaseURL", () => {
  const base = {
    bffBaseUrl: "/api/backend",
    mockBaseUrl: "/api/mock",
  };

  it("browser + requested direct mode still uses the BFF", () => {
    expect(
      resolveAdminTransportBaseURL({
        ...base,
        realApiUrl: "https://api.example/",
        isBrowser: true,
        directApi: true,
      }),
    ).toBe("/api/backend");
  });

  it("browser + real API + BFF mode → same-origin proxy (unchanged today)", () => {
    expect(
      resolveAdminTransportBaseURL({
        ...base,
        realApiUrl: "https://api.example",
        isBrowser: true,
        directApi: false,
      }),
    ).toBe("/api/backend");
  });

  it("server-side always uses the absolute API, direct or not", () => {
    for (const directApi of [true, false]) {
      expect(
        resolveAdminTransportBaseURL({
          ...base,
          realApiUrl: "https://api.example",
          isBrowser: false,
          directApi,
        }),
      ).toBe("https://api.example");
    }
  });

  it("no real API → mock in the browser, empty on the server", () => {
    expect(
      resolveAdminTransportBaseURL({
        ...base,
        realApiUrl: undefined,
        isBrowser: true,
        directApi: true,
      }),
    ).toBe("/api/mock");
    expect(
      resolveAdminTransportBaseURL({
        ...base,
        realApiUrl: "   ",
        isBrowser: false,
        directApi: true,
      }),
    ).toBe("");
  });
});
