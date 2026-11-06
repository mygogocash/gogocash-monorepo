import { describe, expect, it } from "vitest";

import { handleMockApiRequest, type MockApiResult } from "@/lib/mockApiCore";
import {
  MAX_APP_OPEN_POPUPS,
  type AppOpenPopup,
  type AppOpenPopupInput,
} from "@gogocash/contracts";

const call = (
  method: string,
  path: string[],
  opts: { body?: unknown; role?: string } = {},
): Promise<MockApiResult> =>
  handleMockApiRequest({
    method,
    path,
    searchParams: new URLSearchParams(),
    body: opts.body,
    role: opts.role ?? "super_admin",
  });

function input(patch: Partial<AppOpenPopupInput> = {}): AppOpenPopupInput {
  return {
    imageDesktop: "",
    imageMobile: "",
    link: "",
    duration: "5",
    startDate: "",
    endForever: true,
    endDate: "",
    enabled: true,
    platforms: ["web", "ios", "android"],
    ...patch,
  };
}

const popupsOf = (res: MockApiResult): AppOpenPopup[] =>
  (res.body as { popups: AppOpenPopup[] }).popups;

describe("mock /admin/app-open-popups", () => {
  it("GET returns a popup set envelope so the admin form has a working mock mode", async () => {
    const res = await call("GET", ["admin", "app-open-popups"]);

    expect(res.status).toBe(200);
    expect(Array.isArray(popupsOf(res))).toBe(true);
  });

  it("PUT replaces the set, assigns 1-based order, and GET reads it back", async () => {
    const put = await call("PUT", ["admin", "app-open-popups"], {
      body: {
        popups: [
          input({ link: "https://a.co" }),
          input({ link: "https://b.co" }),
        ],
      },
    });

    expect(put.status).toBe(200);
    expect(popupsOf(put).map((p) => p.order)).toEqual([1, 2]);
    expect(popupsOf(put).map((p) => p.link)).toEqual([
      "https://a.co",
      "https://b.co",
    ]);
    expect(
      popupsOf(put).every((p) => typeof p.id === "string" && p.id !== ""),
    ).toBe(true);

    const get = await call("GET", ["admin", "app-open-popups"]);
    expect(popupsOf(get).map((p) => p.link)).toEqual([
      "https://a.co",
      "https://b.co",
    ]);

    // Clearing the set is a first-class operation.
    const cleared = await call("PUT", ["admin", "app-open-popups"], {
      body: { popups: [] },
    });
    expect(popupsOf(cleared)).toEqual([]);
  });

  it("PUT keeps each popup's platforms and GET reads them back (#5117)", async () => {
    const put = await call("PUT", ["admin", "app-open-popups"], {
      body: {
        popups: [
          input({ platforms: ["web"] }),
          input({ platforms: ["android", "ios"] }),
        ],
      },
    });

    expect(put.status).toBe(200);
    const get = await call("GET", ["admin", "app-open-popups"]);
    expect(popupsOf(get).map((p) => p.platforms)).toEqual([
      ["web"],
      ["ios", "android"],
    ]);
  });

  it.each([
    ["missing", undefined],
    ["empty", []],
    ["unknown", ["web", "desktop"]],
    ["repeated", ["ios", "ios"]],
  ])(
    "PUT rejects %s platforms with 400, as the API does (#5117)",
    async (_label, platforms) => {
      const res = await call("PUT", ["admin", "app-open-popups"], {
        body: {
          popups: [{ ...input(), platforms } as unknown as AppOpenPopupInput],
        },
      });

      expect(res.status).toBe(400);
      expect((res.body as { message: string }).message).toMatch(/platforms/);
    },
  );

  it("PUT rejects more than the contract cap", async () => {
    const res = await call("PUT", ["admin", "app-open-popups"], {
      body: {
        popups: Array.from({ length: MAX_APP_OPEN_POPUPS + 1 }, () => input()),
      },
    });

    expect(res.status).toBe(400);
  });

  it("PUT is gated by banner:manage, not by the fail-closed adminUsers:manage rule", async () => {
    const res = await call("PUT", ["admin", "app-open-popups"], {
      body: { popups: [] },
      role: "viewer",
    });

    expect(res.status).toBe(403);
    expect((res.body as { message: string }).message).toContain(
      "banner:manage",
    );
  });

  it("POST media returns an absolute url the form can store", async () => {
    const res = await call("POST", ["admin", "app-open-popups", "media"], {
      body: {},
    });

    expect(res.status).toBe(200);
    const url = (res.body as { url: string }).url;
    expect(typeof url).toBe("string");
    expect(() => new URL(url)).not.toThrow();
  });
});
