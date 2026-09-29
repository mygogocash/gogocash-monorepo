// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The 7k-line mock core must never be a static dependency of the root client
 * bundle. `ClientProviders` → `installFirebaseStaticShims` and the shared axios
 * client are imported by every admin page, so both load it with a dynamic
 * import, and only on the static-hosting mock path.
 */

interface MockInput {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body?: unknown;
}

const { handleMockApiRequest } = vi.hoisted(() => ({
  handleMockApiRequest: vi.fn(async (_input: MockInput) => ({
    status: 200,
    body: { mocked: true } as unknown,
  })),
}));
vi.mock("@/lib/mockApiCore", () => ({ handleMockApiRequest }));

const STATIC_IMPORT = /^\s*import[^;]*from\s+["']@\/lib\/mockApiCore["']/m;
const src = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");

describe("mock core stays out of the root client bundle", () => {
  it.each([
    "./installFirebaseStaticShims.ts",
    "./axios/client.ts",
    "./axios/requestCore.ts",
    "./api.ts",
    "./api/client/core.ts",
    "../components/providers/ClientProviders.tsx",
  ])("%s has no static import of @/lib/mockApiCore", (rel) => {
    expect(src(rel)).not.toMatch(STATIC_IMPORT);
  });
});

type ShimWindow = Window & { __gogocashFetchShimInstalled?: boolean };

describe("static-hosting behaviour", () => {
  let origFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    handleMockApiRequest.mockClear();
    delete (window as ShimWindow).__gogocashFetchShimInstalled;
    origFetch = vi.fn(async () => new Response("passthrough"));
    window.fetch = origFetch as unknown as typeof window.fetch;
    vi.stubEnv("NEXT_PUBLIC_FIREBASE_STATIC", "1");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("mock mode: the fetch shim serves /api/mock/* from the lazily loaded core", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "");
    await import("@/lib/installFirebaseStaticShims");
    expect(handleMockApiRequest).not.toHaveBeenCalled();

    const res = await window.fetch("/api/mock/admin/offers?page=2", {
      method: "POST",
      body: JSON.stringify({ a: 1 }),
    });

    expect(await res.json()).toEqual({ mocked: true });
    expect(handleMockApiRequest).toHaveBeenCalledTimes(1);
    const input = handleMockApiRequest.mock.calls[0][0];
    expect(input.method).toBe("POST");
    expect(input.path).toEqual(["admin", "offers"]);
    expect(input.searchParams.get("page")).toBe("2");
    expect(input.body).toEqual({ a: 1 });
    expect(origFetch).not.toHaveBeenCalled();
  });

  it("real-API mode: the fetch shim never loads the mock core", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
    await import("@/lib/installFirebaseStaticShims");

    const res = await window.fetch("/api/mock/admin/offers");

    expect(await res.text()).toBe("passthrough");
    expect(origFetch).toHaveBeenCalledTimes(1);
    expect(handleMockApiRequest).not.toHaveBeenCalled();
  });

  it("mock mode: the axios client adapter serves requests from the lazily loaded core", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "");
    const { default: client } = await import("@/lib/axios/client");
    expect(handleMockApiRequest).not.toHaveBeenCalled();

    const res = await client.get("/admin/offers", { params: { q: "x" } });

    expect(res.status).toBe(200);
    expect(res.data).toEqual({ mocked: true });
    const input = handleMockApiRequest.mock.calls[0][0];
    expect(input.method).toBe("GET");
    expect(input.path).toEqual(["admin", "offers"]);
    expect(input.searchParams.get("q")).toBe("x");
  });
});
