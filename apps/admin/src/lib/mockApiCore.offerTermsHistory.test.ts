import { describe, expect, it } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";

describe("mock API > GET admin/offer/:id/terms-history (#3106)", () => {
  it("answers the brand's sample terms versions, newest first", async () => {
    const result = await handleMockApiRequest({
      method: "GET",
      path: ["admin", "offer", "o1", "terms-history"],
      searchParams: new URLSearchParams(),
      body: undefined,
      role: "viewer",
    });
    expect(result.status).toBe(200);
    const body = result.body as {
      data: Array<{ id: string; effective_from: string }>;
      total: number;
    };
    expect(body.data.length).toBeGreaterThan(0);
    expect(body.total).toBe(body.data.length);
    const times = body.data.map((v) => Date.parse(v.effective_from));
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });
});
