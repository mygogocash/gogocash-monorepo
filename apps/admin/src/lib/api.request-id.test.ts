// @vitest-environment happy-dom
/**
 * #5710 E2: `apiClient` throws an Error, so the failed response's headers are
 * gone by the time a page hands it to the error kit. It carries the API's
 * correlation id (`x-request-id`) as `requestId`, so the kit's "Ref: <id>"
 * shows for these failures too.
 */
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

const ID = "3f2b8c1e-9d4a-4e6b-8a7c-1d2e3f4a5b6c";

function rejectWith(status: number, headers: Record<string, unknown>) {
  axiosMock.request.mockRejectedValue({
    isAxiosError: true,
    response: {
      status,
      data: { statusCode: status, message: "Not for this role" },
      headers,
    },
  });
}

describe("apiClient: the correlation id on a failed request (#5710 E2)", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_API_URL = "http://localhost:8080";
    axiosMock.isAxiosError.mockReturnValue(true);
  });

  afterEach(() => {
    delete process.env.NEXT_PUBLIC_API_URL;
    vi.clearAllMocks();
  });

  it("an answer with x-request-id > the thrown error carries it as requestId, lowercase", async () => {
    rejectWith(403, { "x-request-id": ID.toUpperCase() });
    const { apiClient } = await import("./api");

    const thrown = await apiClient.getProfile("t").catch((e: unknown) => e);

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).toMatchObject({
      status: 403,
      message: "Not for this role",
      requestId: ID,
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ["no x-request-id", {}],
    ["an x-request-id that is not a UUID", { "x-request-id": "a@b.co" }],
  ])("an answer with %s > no requestId at all", async (_label, headers) => {
    rejectWith(500, headers);
    const { apiClient } = await import("./api");

    const thrown = await apiClient.getProfile("t").catch((e: unknown) => e);

    expect(thrown).toMatchObject({ status: 500 });
    expect(thrown).not.toHaveProperty("requestId");
  });
});
