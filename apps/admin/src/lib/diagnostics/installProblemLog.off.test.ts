// @vitest-environment happy-dom
/**
 * With no redesign piece on (NEXT_PUBLIC_ADMIN_DESIGN_MIX unset, the classic
 * admin), nothing can draw "Report this problem", so the logs it reads stay
 * off: console.error is untouched and no call is logged (#5710 E3, fail
 * closed like the design mix).
 */
import { AxiosError, type AxiosAdapter } from "axios";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const notFound: AxiosAdapter = async (config) => {
  throw new AxiosError(
    "Request failed with status code 404",
    "ERR_BAD_REQUEST",
    config,
    {},
    {
      data: {},
      status: 404,
      statusText: "",
      headers: {},
      config,
    },
  );
};

let originalConsoleError: typeof console.error;

beforeAll(() => {
  vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
  originalConsoleError = console.error;
});

afterAll(() => {
  vi.unstubAllEnvs();
});

describe("installProblemLog with the design mix off", () => {
  it("leaves console.error alone and logs no call", async () => {
    const { default: client } = await import("@/lib/axios/client");
    await import("./installProblemLog");
    const { recentCalls } = await import("./problemLog");
    expect(console.error).toBe(originalConsoleError);
    await client
      .get("/admin/brands", { adapter: notFound })
      .catch(() => undefined);
    expect(recentCalls()).toEqual([]);
  });
});
