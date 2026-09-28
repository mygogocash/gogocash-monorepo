// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";

const axiosMock = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("axios", () => ({
  default: Object.assign(axiosMock.request, { isAxiosError: () => false }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("posts only the numeric Involve offer id to the import route (#2885)", async () => {
  vi.stubEnv("NEXT_PUBLIC_API_URL", "http://localhost:8080");
  const { apiClient } = await import("./api");
  const result = {
    outcome: "imported",
    offer: {
      _id: "draft-5120",
      offer_id: 5120,
      status: "pending_review",
      name: "Makro PRO (TH)",
    },
  };
  axiosMock.request.mockResolvedValue({ data: result });

  await expect(apiClient.importInvolveOffer(5120)).resolves.toEqual(result);

  expect(axiosMock.request).toHaveBeenCalledWith(
    expect.objectContaining({
      url: "/api/backend/involve/import-offer",
      method: "POST",
      data: { offer_id: 5120 },
    }),
  );
});
