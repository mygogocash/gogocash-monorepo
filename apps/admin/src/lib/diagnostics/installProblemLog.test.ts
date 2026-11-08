// @vitest-environment happy-dom
/**
 * The logs "Copy for AI" reads are on from app start with a redesign piece on
 * (#5710 E3): the shared admin client and axios's default instance
 * (`apiClient`) both log their calls, and console errors are kept. The shared
 * client's own handling still reaches the page unchanged. The off case is
 * `installProblemLog.off.test.ts`.
 */
import axios, { AxiosError, type AxiosAdapter } from "axios";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

type Log = typeof import("./problemLog");
let client: typeof import("@/lib/axios/client").default;
let clearProblemLog: Log["clearProblemLog"];
let recentCalls: Log["recentCalls"];
let recentConsoleErrors: Log["recentConsoleErrors"];

function answering(status: number): AxiosAdapter {
  return async (config) => {
    const response = {
      data: { statusCode: status, message: "Not found" },
      status,
      statusText: "",
      headers: {},
      config,
      request: {},
    };
    if (status >= 400) {
      throw new AxiosError(
        `Request failed with status code ${status}`,
        "ERR_BAD_REQUEST",
        config,
        {},
        response,
      );
    }
    return response;
  };
}

beforeAll(async () => {
  // Read when the modules load, so stubbed before the first import.
  vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "brands");
  vi.spyOn(console, "error").mockImplementation(() => {});
  client = (await import("@/lib/axios/client")).default;
  await import("./installProblemLog");
  ({ clearProblemLog, recentCalls, recentConsoleErrors } =
    await import("./problemLog"));
});

afterAll(() => {
  vi.unstubAllEnvs();
});

afterEach(() => {
  clearProblemLog();
});

describe("installProblemLog", () => {
  it("logs the shared admin client's calls, and the page still gets the client's own rejection", async () => {
    const rejected = await client
      .get("/admin/brands/66f1c2a9e4b07d3a1c5e8f20", {
        adapter: answering(404),
      })
      .catch((error: unknown) => error);
    // The client rejects with the response itself (lib/axios/client.ts).
    expect(rejected).toMatchObject({ status: 404 });
    expect(rejected).not.toBeInstanceOf(AxiosError);
    expect(recentCalls()).toEqual([
      expect.objectContaining({
        method: "GET",
        route: "/admin/brands/:id",
        status: 404,
        outcome: null,
      }),
    ]);
  });

  it("logs the calls apiClient makes through axios's default instance", async () => {
    await axios.post(
      "/api/backend/admin-v2/withdraws/66f1c2a9e4b07d3a1c5e8f20/approve",
      { note: "ok" },
      { adapter: answering(200) },
    );
    expect(recentCalls()).toEqual([
      expect.objectContaining({
        method: "POST",
        route: "/admin-v2/withdraws/:id/approve",
        status: 200,
      }),
    ]);
  });

  it("keeps console errors", () => {
    console.error("Chart failed for 66f1c2a9e4b07d3a1c5e8f20");
    expect(recentConsoleErrors().map((entry) => entry.message)).toEqual([
      "Chart failed for [id]",
    ]);
  });
});
