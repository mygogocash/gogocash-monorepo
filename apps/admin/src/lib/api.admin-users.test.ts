// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const axiosMock = vi.hoisted(() => ({
  request: vi.fn(),
  isAxiosError: vi.fn(),
}));

vi.mock("axios", () => ({
  default: Object.assign(axiosMock.request, {
    isAxiosError: axiosMock.isAxiosError,
  }),
}));

describe("apiClient admin-user routes", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_API_URL = "http://localhost:8080";
    axiosMock.request.mockResolvedValue({
      data: { _id: "admin-1", role: "support" },
    });
    axiosMock.isAxiosError.mockReturnValue(false);
  });

  afterEach(() => {
    delete process.env.NEXT_PUBLIC_API_URL;
    vi.clearAllMocks();
  });

  it("updates an admin role through the Nest PATCH contract", async () => {
    const { apiClient } = await import("./api");

    await apiClient.updateAdminUser("admin-1", { role: "support" });

    expect(axiosMock.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "/api/backend/admin/admin-1",
        method: "PATCH",
        data: { role: "support" },
      }),
    );
  });

  // #5705: the API refuses a save made from an older read only when the page
  // sends what it read, so the client passes both fields through untouched.
  it("sends the role and countries the page read as expectedRole and expectedScope", async () => {
    const { apiClient } = await import("./api");

    await apiClient.updateAdminUser("admin-1", {
      role: "support",
      scope: { kind: "country", countryCodes: ["TH"] },
      expectedRole: "viewer",
      expectedScope: { kind: "country", countryCodes: ["TH"] },
    });

    expect(axiosMock.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "/api/backend/admin/admin-1",
        method: "PATCH",
        data: {
          role: "support",
          scope: { kind: "country", countryCodes: ["TH"] },
          expectedRole: "viewer",
          expectedScope: { kind: "country", countryCodes: ["TH"] },
        },
      }),
    );
  });

  it("uses the matching DELETE contract for admin revocation", async () => {
    const { apiClient } = await import("./api");

    await apiClient.deleteAdminUser("admin-1");

    expect(axiosMock.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "/api/backend/admin/admin-1",
        method: "DELETE",
      }),
    );
  });
});
