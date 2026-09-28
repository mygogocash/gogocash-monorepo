import { describe, expect, it } from "vitest";

import { tryMockGoGoPassConsoleRequest } from "./mockGoGoPassConsole";
import { handleMockApiRequest } from "./mockApiCore";

const get = (path: string, query = "") => ({
  method: "GET",
  path: path.split("/"),
  searchParams: new URLSearchParams(query),
  body: undefined,
});

describe("mock GoGoPass console", () => {
  it("serves every console list as a page, and the summary as counts", () => {
    for (const path of [
      "admin/gogopass/members",
      "admin/gogopass/stale-verification",
      "admin/gogopass/ledger",
      "admin/gogopass/inbox-failures",
      "admin/gogopass/redemptions",
    ]) {
      const hit = tryMockGoGoPassConsoleRequest(get(path));
      expect(hit?.status, path).toBe(200);
      expect(hit?.body, path).toMatchObject({ page: 1, limit: 20 });
      expect(
        Array.isArray((hit?.body as { data: unknown[] } | undefined)?.data),
      ).toBe(true);
    }
    expect(
      tryMockGoGoPassConsoleRequest(get("admin/gogopass/summary"))?.body,
    ).toMatchObject({ members: { active: expect.any(Number) } });
  });

  it("keeps ledger money in integer satang, refunds negative", () => {
    const body = tryMockGoGoPassConsoleRequest(get("admin/gogopass/ledger"))
      ?.body as { data: Array<{ priceMinor: number | null }> };
    for (const row of body.data) {
      expect(
        row.priceMinor === null || Number.isSafeInteger(row.priceMinor),
      ).toBe(true);
    }
    expect(body.data.some((row) => (row.priceMinor ?? 0) < 0)).toBe(true);
  });

  it("refuses writes like the real API has none", () => {
    expect(
      tryMockGoGoPassConsoleRequest({
        ...get("admin/gogopass/members"),
        method: "DELETE",
      })?.status,
    ).toBe(405);
    expect(tryMockGoGoPassConsoleRequest(get("admin/membership/tiers"))).toBe(
      null,
    );
  });

  it("is reachable through the mock router", async () => {
    const result = await handleMockApiRequest({
      ...get("admin/gogopass/summary"),
      role: "viewer",
    } as Parameters<typeof handleMockApiRequest>[0]);
    expect(result.status).toBe(200);
  });
});
