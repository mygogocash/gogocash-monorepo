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

it("posts the required rejection reason to the real backend route", async () => {
  vi.stubEnv("NEXT_PUBLIC_API_URL", "http://localhost:8080");
  const { apiClient } = await import("./api");
  axiosMock.request.mockResolvedValue({ data: { status: "rejected" } });

  await apiClient.rejectOffer("draft-1", "  Not suitable for this market  ");

  expect(axiosMock.request).toHaveBeenCalledWith(
    expect.objectContaining({
      url: "/api/backend/admin/offer/draft-1/reject",
      method: "POST",
      data: { reason: "Not suitable for this market" },
    }),
  );
});

// #3112: "Partner allows cashback" is answered on the review page and saved
// with the approval, so the server never approves an unanswered programme.
it.each([true, false])(
  "posts the cashback answer %p with the approval",
  async (answer) => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://localhost:8080");
    const { apiClient } = await import("./api");
    axiosMock.request.mockResolvedValue({ data: { status: "approved" } });

    await apiClient.approveOffer("draft-1", answer);

    expect(axiosMock.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "/api/backend/admin/offer/draft-1/approve",
        method: "POST",
        data: { cashback_allowed: answer },
      }),
    );
  },
);
