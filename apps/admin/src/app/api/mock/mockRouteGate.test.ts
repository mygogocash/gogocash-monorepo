import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #5862 P-L6: `/api/mock/*` serves fake in-memory data for local work with no
 * API. It answers only while `NEXT_PUBLIC_API_URL` is unset, as the comments
 * in `mockApiCore.ts` say. With an API configured (preview and production)
 * every method answers 404 before the session is read or the mock runs.
 */

const mocks = vi.hoisted(() => ({
  handleMockApiRequest: vi.fn(),
  getToken: vi.fn(),
}));

vi.mock("@/lib/mockApiCore", () => ({
  handleMockApiRequest: mocks.handleMockApiRequest,
}));
vi.mock("next-auth/jwt", () => ({ getToken: mocks.getToken }));

import { DELETE, GET, PATCH, POST, PUT } from "./[...path]/route";

const METHODS = { GET, POST, PUT, PATCH, DELETE } as const;
type Method = keyof typeof METHODS;

function call(method: Method) {
  const init: { method: string; body?: string; headers?: HeadersInit } = {
    method,
  };
  if (method !== "GET" && method !== "DELETE") {
    init.body = JSON.stringify({ name: "x" });
    init.headers = { "content-type": "application/json" };
  }
  const request = new NextRequest(
    "http://admin.test/api/mock/admin/get-fee-rate",
    init,
  );
  return METHODS[method](request, {
    params: Promise.resolve({ path: ["admin", "get-fee-rate"] }),
  });
}

beforeEach(() => {
  mocks.handleMockApiRequest.mockReset();
  mocks.handleMockApiRequest.mockResolvedValue({
    status: 200,
    body: { ok: true },
  });
  mocks.getToken.mockReset();
  mocks.getToken.mockResolvedValue({ role: "super_admin" });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/api/mock/* answers only in local mock mode (#5862 P-L6)", () => {
  it.each(Object.keys(METHODS) as Method[])(
    "%s answers 404 and runs nothing when NEXT_PUBLIC_API_URL is configured",
    async (method) => {
      vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");

      const response = await call(method);

      expect(response.status).toBe(404);
      expect(mocks.handleMockApiRequest).not.toHaveBeenCalled();
      expect(mocks.getToken).not.toHaveBeenCalled();
    },
  );

  it.each(Object.keys(METHODS) as Method[])(
    "%s still answers from the mock when NEXT_PUBLIC_API_URL is unset",
    async (method) => {
      vi.stubEnv("NEXT_PUBLIC_API_URL", "");

      const response = await call(method);

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ ok: true });
      expect(mocks.handleMockApiRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          method,
          path: ["admin", "get-fee-rate"],
          role: "super_admin",
        }),
      );
    },
  );

  it("treats a blank NEXT_PUBLIC_API_URL as unset, as the admin client does", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "   ");

    const response = await call("GET");

    expect(response.status).toBe(200);
    expect(mocks.handleMockApiRequest).toHaveBeenCalledTimes(1);
  });
});
