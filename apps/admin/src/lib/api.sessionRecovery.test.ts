// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * ApiClient (lib/api.ts) shares its request core with the axios client. These
 * pin that the shared core keeps ApiClient's direct-mode refresh-once-and-retry,
 * error mapping, and static mock path intact.
 */

type SentConfig = {
  url?: string;
  headers?: Record<string, string>;
  withCredentials?: boolean;
};

/*
 * Note on concurrency: ApiClient imports axios lazily per request, and
 * concurrent dynamic imports of a vi.mock'ed module after resetModules can
 * resolve to the real module (reproduced on vitest 4.1.11). Parallel tests
 * below therefore START requests one at a time and hold their 401s so they
 * land together — the property under test is concurrent 401s, not concurrent
 * imports.
 */
const { axiosRequest, directApi, handleMockApiRequest } = vi.hoisted(() => ({
  axiosRequest: vi.fn(),
  directApi: { enabled: true },
  handleMockApiRequest: vi.fn(),
}));

vi.mock("axios", () => ({
  default: Object.assign(axiosRequest, {
    isAxiosError: (e: unknown) =>
      Boolean((e as { isAxiosError?: boolean } | null)?.isAxiosError),
  }),
}));
vi.mock("@/lib/adminDirectApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/adminDirectApi")>()),
  isAdminDirectApiEnabled: () => directApi.enabled,
}));
vi.mock("@/lib/mockApiCore", () => ({ handleMockApiRequest }));

const API = "https://api.example.test";

function authOf(config: SentConfig): unknown {
  return config.headers?.Authorization;
}

function ok(config: SentConfig, data: unknown) {
  return {
    data,
    status: 200,
    statusText: "OK",
    headers: {},
    config,
    request: {},
  };
}

function unauthorized(config?: SentConfig) {
  return Object.assign(new Error("Request failed with status code 401"), {
    isAxiosError: true,
    config,
    response: { status: 401, data: { message: "Unauthorized" }, headers: {} },
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function load() {
  const session = await import("@/lib/adminSession");
  session.__resetAdminSessionForTests();
  const { apiClient } = await import("./api");
  return { apiClient, session };
}

describe("apiClient — shared request core", () => {
  let assign: ReturnType<typeof vi.spyOn>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    axiosRequest.mockReset();
    handleMockApiRequest.mockReset();
    directApi.enabled = true;
    vi.stubEnv("NEXT_PUBLIC_API_URL", API);
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    window.history.pushState({}, "", "/users");
    assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    assign.mockRestore();
    window.history.pushState({}, "", "/");
  });

  it("given direct mode and an expired token > then refreshes once and retries", async () => {
    const { apiClient, session } = await load();
    session.setAccessToken("expired", 900);
    fetchMock.mockImplementation(async () =>
      jsonResponse({ token: "renewed", expires_in: 900 }),
    );
    axiosRequest.mockImplementation(async (config: SentConfig) => {
      if (authOf(config) === "Bearer renewed") {
        return ok(config, { data: [], total: 0 });
      }
      throw unauthorized(config);
    });

    await expect(apiClient.getOffers({ limit: 1, page: 1 })).resolves.toEqual({
      data: [],
      total: 0,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(axiosRequest).toHaveBeenCalledTimes(2);
    expect(
      (axiosRequest.mock.calls[0]?.[0] as SentConfig | undefined)
        ?.withCredentials,
    ).toBe(true);
    expect(assign).not.toHaveBeenCalled();
  });

  it("given direct mode and parallel 401s > then one refresh serves them all", async () => {
    const { apiClient, session } = await load();
    session.setAccessToken("expired", 900);
    fetchMock.mockImplementation(async () =>
      jsonResponse({ token: "renewed", expires_in: 900 }),
    );
    // Every expired-token attempt is held until all three are in flight, then
    // all three 401s land together.
    const held: Array<() => void> = [];
    axiosRequest.mockImplementation((config: SentConfig) => {
      if (authOf(config) === "Bearer renewed") {
        return Promise.resolve(ok(config, { data: [], total: 0 }));
      }
      return new Promise((_, reject) => {
        held.push(() => reject(unauthorized(config)));
      });
    });

    // Start the requests one after another (see the note at the top), but let
    // their 401s arrive at the same moment.
    const pending: Array<Promise<unknown>> = [];
    for (const page of [1, 2, 3]) {
      pending.push(apiClient.getOffers({ limit: 1, page }));
      await vi.waitFor(() => expect(held).toHaveLength(page));
    }
    for (const release of held) release();
    await Promise.all(pending);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(axiosRequest).toHaveBeenCalledTimes(6);
  });

  it("given direct mode and a failed refresh > then redirects and throws the mapped session error", async () => {
    const { apiClient, session } = await load();
    session.setAccessToken("expired", 900);
    fetchMock.mockImplementation(async () => jsonResponse({}, 401));
    axiosRequest.mockImplementation(async (config: SentConfig) => {
      throw unauthorized(config);
    });

    await expect(
      apiClient.getOffers({ limit: 1, page: 1 }),
    ).rejects.toMatchObject({ message: "Unauthorized", status: 401 });

    expect(axiosRequest).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith("/signin?callbackUrl=%2Fusers");
  });

  it("given static mock hosting > then serves from the lazily loaded mock core and maps its errors", async () => {
    directApi.enabled = false;
    vi.stubEnv("NEXT_PUBLIC_API_URL", "");
    vi.stubEnv("NEXT_PUBLIC_FIREBASE_STATIC", "1");
    const { apiClient } = await load();
    handleMockApiRequest.mockResolvedValueOnce({
      status: 200,
      body: { data: [{ id: "o1" }], total: 1 },
    });

    await expect(apiClient.getOffers({ limit: 5, page: 2 })).resolves.toEqual({
      data: [{ id: "o1" }],
      total: 1,
    });
    const input = handleMockApiRequest.mock.calls[0]?.[0] as {
      method: string;
      path: string[];
      searchParams: URLSearchParams;
    };
    expect(input.method).toBe("GET");
    expect(input.path).toEqual(["offer", "admin"]);
    expect(input.searchParams.get("page")).toBe("2");

    handleMockApiRequest.mockResolvedValueOnce({
      status: 404,
      body: { message: "Offer not found" },
    });
    await expect(
      apiClient.getOffers({ limit: 5, page: 3 }),
    ).rejects.toMatchObject({ message: "Offer not found", status: 404 });
    expect(axiosRequest).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
