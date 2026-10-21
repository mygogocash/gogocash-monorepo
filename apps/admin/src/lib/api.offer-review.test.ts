// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const axiosMock = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("axios", () => ({
  default: Object.assign(axiosMock.request, { isAxiosError: () => false }),
}));

beforeEach(() => {
  vi.resetModules();
  process.env.NEXT_PUBLIC_API_URL = "http://localhost:8080";
  axiosMock.request.mockResolvedValue({ data: { status: "approved" } });
});

afterEach(() => {
  delete process.env.NEXT_PUBLIC_API_URL;
  vi.clearAllMocks();
});

// #3112: "Partner allows cashback" is answered on the review page and saved
// with the approval, so the server never approves an unanswered programme.
it.each([true, false])(
  "posts the cashback answer %p with the approval",
  async (answer) => {
    const { apiClient } = await import("./api");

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

it("sends no body when the answer is already stored on the offer", async () => {
  const { apiClient } = await import("./api");

  await apiClient.approveOffer("draft-1");

  const call = axiosMock.request.mock.calls[0]?.[0] as { data?: unknown };
  expect(call).toMatchObject({
    url: "/api/backend/admin/offer/draft-1/approve",
    method: "POST",
  });
  expect(call.data).toBeUndefined();
});

it("posts the required rejection reason to the real backend route", async () => {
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
