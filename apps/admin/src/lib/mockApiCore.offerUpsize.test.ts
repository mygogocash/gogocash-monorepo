import { describe, expect, it } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";

function patchUpsize(role: string, body: Record<string, string>) {
  return handleMockApiRequest({
    method: "PATCH",
    path: ["admin", "offer", "o2", "upsize"],
    searchParams: new URLSearchParams(),
    body,
    role,
  });
}

describe("mock API > PATCH admin/offer/:id/upsize (#6498)", () => {
  it("given an Editor and upsize fields > then the upsize is saved", async () => {
    const result = await patchUpsize("editor", {
      upsize_start_date: "2026-11-20",
      upsize_end_date: "2026-11-30",
    });
    expect(result.status).toBe(200);
    expect((result.body as { data: unknown }).data).toMatchObject({
      upsize_start_date: "2026-11-20",
      upsize_end_date: "2026-11-30",
    });
  });

  it("given a field that is not an upsize field > then it is refused, as the API refuses it", async () => {
    const result = await patchUpsize("editor", {
      upsize_start_date: "2026-11-20",
      commission_store: "12",
    });
    expect(result.status).toBe(400);
  });

  it("given a Viewer > then it is refused", async () => {
    const result = await patchUpsize("viewer", {
      upsize_start_date: "2026-11-20",
    });
    expect(result.status).toBe(403);
  });
});
