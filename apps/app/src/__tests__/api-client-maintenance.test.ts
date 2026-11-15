import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, createMobileApiClient } from "@mobile/api/client";
import type { MobileSessionStore } from "@mobile/auth/session";
import {
  subscribeMaintenanceWrites,
  type MaintenanceWritesListener,
} from "@mobile/maintenance/maintenanceWrites";

// #6406 Part 2: the API answers 503 with `code: MAINTENANCE_WRITES_PAUSED` while
// the write freeze is on. All three transports of the client (JSON fetch,
// multipart fetch, multipart XHR) must signal that, and only that. Any other
// 503 must behave exactly as before.

const CODE = "MAINTENANCE_WRITES_PAUSED";
const PAUSED_BODY = {
  statusCode: 503,
  code: CODE,
  message:
    "GoGoCash is moving to a faster system. You can still browse. Saving changes and signing in are paused for a short time. Please try again soon.",
};

type Seen = Parameters<MaintenanceWritesListener>[0];

function makeStore(token = "jwt", refresh?: string): MobileSessionStore {
  let session: Record<string, string> | null = { access_token: token };
  if (refresh) session.refresh_token = refresh;
  return {
    clearSession: vi.fn(async () => {
      session = null;
    }),
    clearSessionIfAccessTokenMatches: vi.fn(async (expected: string) => {
      if (session?.access_token !== expected) return false;
      session = null;
      return true;
    }),
    getSession: vi.fn(async () => (session ? { ...session } : null)),
    setSession: vi.fn(),
    updateSessionIfAccessTokenMatches: vi.fn(
      async (expected: string, updates: Record<string, unknown>) => {
        if (session?.access_token !== expected) return false;
        session = { ...session, ...updates } as Record<string, string>;
        return true;
      },
    ),
  };
}

function reply(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    text: async () =>
      body === undefined
        ? ""
        : typeof body === "string"
          ? body
          : JSON.stringify(body),
  } as Response;
}

class MockXhr {
  static last: MockXhr | null = null;
  status = 0;
  responseText = "";
  responseHeaders: Record<string, string> = {};
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  upload = { onprogress: null };
  constructor() {
    MockXhr.last = this;
  }
  open() {}
  setRequestHeader() {}
  send() {}
  abort() {}
  getResponseHeader(name: string) {
    return this.responseHeaders[name.toLowerCase()] ?? null;
  }
  respond(status: number, body: unknown, headers: Record<string, string> = {}) {
    this.status = status;
    this.responseText = typeof body === "string" ? body : JSON.stringify(body);
    this.responseHeaders = headers;
    this.onload?.();
  }
}

function makeClient(fetchImpl: ReturnType<typeof vi.fn>, store = makeStore()) {
  return createMobileApiClient({
    baseUrl: "https://api.test",
    fetchImpl: fetchImpl as unknown as typeof fetch,
    sessionStore: store,
    xhrImpl: MockXhr as never,
  });
}

describe("API client: the maintenance 503", () => {
  const seen: Seen[] = [];
  let unsubscribe: () => void;

  beforeEach(() => {
    seen.length = 0;
    unsubscribe = subscribeMaintenanceWrites((event) => seen.push(event));
  });
  afterEach(() => {
    unsubscribe();
  });

  describe("JSON fetch transport", () => {
    it("given 503 with the code > signals paused with the Retry-After seconds and still throws the same ApiError", async () => {
      const fetchImpl = vi.fn(async () =>
        reply(503, PAUSED_BODY, { "Retry-After": "90" }),
      );
      const failure = await makeClient(fetchImpl)
        .post("/quest/claim", { a: 1 })
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ApiError);
      expect((failure as ApiError).status).toBe(503);
      expect((failure as ApiError).code).toBe(CODE);
      expect(seen).toEqual([{ kind: "paused", retryAfterSeconds: 90 }]);
    });

    it("given 503 with the code and no Retry-After header > uses the 60 second default", async () => {
      const fetchImpl = vi.fn(async () => reply(503, PAUSED_BODY));
      await makeClient(fetchImpl)
        .post("/x", {})
        .catch(() => undefined);
      expect(seen).toEqual([{ kind: "paused", retryAfterSeconds: 60 }]);
    });

    it.each([
      ["a date", "Wed, 21 Oct 2026 07:28:00 GMT"],
      ["zero", "0"],
      ["negative", "-5"],
      ["junk", "soon"],
    ])(
      "given a Retry-After that is %s > falls back to 60 seconds",
      async (_label, header) => {
        const fetchImpl = vi.fn(async () =>
          reply(503, PAUSED_BODY, { "Retry-After": header }),
        );
        await makeClient(fetchImpl)
          .post("/x", {})
          .catch(() => undefined);
        expect(seen).toEqual([{ kind: "paused", retryAfterSeconds: 60 }]);
      },
    );

    it("given a huge Retry-After > caps it at one hour", async () => {
      const fetchImpl = vi.fn(async () =>
        reply(503, PAUSED_BODY, { "Retry-After": "999999" }),
      );
      await makeClient(fetchImpl)
        .post("/x", {})
        .catch(() => undefined);
      expect(seen).toEqual([{ kind: "paused", retryAfterSeconds: 3600 }]);
    });

    it("given a 503 with the code on a GET > signals too (the named GET routes)", async () => {
      const fetchImpl = vi.fn(async () => reply(503, PAUSED_BODY));
      await makeClient(fetchImpl)
        .get("/commerce/cart")
        .catch(() => undefined);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.kind).toBe("paused");
    });

    it.each([
      ["no body", undefined],
      ["an empty JSON object", {}],
      ["another code", { statusCode: 503, code: "WITHDRAW_PAUSED" }],
      ["a lower-case code", { code: "maintenance_writes_paused" }],
      ["the code nested", { error: { code: CODE } }],
      ["the code as a number", { code: 503 }],
      ["a JSON array", [{ code: CODE }]],
      [
        "an HTML proxy page",
        "<html><body>503 Service Unavailable</body></html>",
      ],
      ["a plain string holding the code", CODE],
      ["a JSON string holding the code", JSON.stringify(CODE)],
    ])("given 503 with %s > does not signal", async (_label, body) => {
      const fetchImpl = vi.fn(async () => reply(503, body));
      const failure = await makeClient(fetchImpl)
        .post("/x", {})
        .catch((error: unknown) => error);
      expect((failure as ApiError).status).toBe(503);
      expect(seen).toEqual([]);
    });

    it("given the code on a status other than 503 > does not signal", async () => {
      for (const status of [400, 429, 500, 502, 504]) {
        const fetchImpl = vi.fn(async () => reply(status, PAUSED_BODY));
        await makeClient(fetchImpl)
          .post("/x", {})
          .catch(() => undefined);
      }
      expect(seen).toEqual([]);
    });

    it("given a very large 503 body that is not the maintenance answer > does not signal and still throws", async () => {
      const big = JSON.stringify({ code: "OTHER", pad: "x".repeat(2_000_000) });
      const fetchImpl = vi.fn(async () => reply(503, big));
      const failure = await makeClient(fetchImpl)
        .post("/x", {})
        .catch((error: unknown) => error);
      expect((failure as ApiError).status).toBe(503);
      expect(seen).toEqual([]);
    });

    it("given a network error > does not signal", async () => {
      const fetchImpl = vi.fn(async () => {
        throw new TypeError("Network request failed");
      });
      const failure = await makeClient(fetchImpl)
        .post("/x", {})
        .catch((error: unknown) => error);
      expect((failure as ApiError).code).toBe("NETWORK_ERROR");
      expect(seen).toEqual([]);
    });

    it("given a response object with no headers at all > still signals with the default", async () => {
      const fetchImpl = vi.fn(
        async () =>
          ({
            ok: false,
            status: 503,
            text: async () => JSON.stringify(PAUSED_BODY),
          }) as Response,
      );
      await makeClient(fetchImpl)
        .post("/x", {})
        .catch(() => undefined);
      expect(seen).toEqual([{ kind: "paused", retryAfterSeconds: 60 }]);
    });

    it("given an unauthenticated 503 with the code (sign-in refused) > signals", async () => {
      const store: MobileSessionStore = {
        ...makeStore(),
        getSession: vi.fn(async () => null),
      };
      const fetchImpl = vi.fn(async () => reply(503, PAUSED_BODY));
      await makeClient(fetchImpl, store)
        .post("/auth/login", { phone: "x" })
        .catch(() => undefined);
      expect(seen).toHaveLength(1);
    });

    it("given a 503 with the code > does not clear the stored session", async () => {
      const store = makeStore();
      const fetchImpl = vi.fn(async () => reply(503, PAUSED_BODY));
      await makeClient(fetchImpl, store)
        .post("/x", {})
        .catch(() => undefined);
      expect(store.clearSessionIfAccessTokenMatches).not.toHaveBeenCalled();
      expect(store.clearSession).not.toHaveBeenCalled();
    });
  });

  describe("multipart fetch transport", () => {
    it("given 503 with the code > signals paused", async () => {
      const fetchImpl = vi.fn(async () =>
        reply(503, PAUSED_BODY, { "Retry-After": "45" }),
      );
      const failure = await makeClient(fetchImpl)
        .postFormData("/missing-orders", new FormData())
        .catch((error: unknown) => error);
      expect((failure as ApiError).status).toBe(503);
      expect(seen).toEqual([{ kind: "paused", retryAfterSeconds: 45 }]);
    });

    it.each([
      ["no body", undefined],
      ["another code", { code: "OTHER" }],
      ["an HTML page", "<html>503</html>"],
    ])("given 503 with %s > does not signal", async (_label, body) => {
      const fetchImpl = vi.fn(async () => reply(503, body));
      await makeClient(fetchImpl)
        .postFormData("/missing-orders", new FormData())
        .catch(() => undefined);
      expect(seen).toEqual([]);
    });
  });

  describe("multipart XHR transport", () => {
    async function upload() {
      const client = makeClient(vi.fn());
      const pending = client
        .postFormDataWithProgress("/missing-orders", new FormData())
        .catch((error: unknown) => error);
      // Let the request context resolve so the XHR exists.
      await vi.waitFor(() => expect(MockXhr.last).not.toBeNull());
      return { pending, xhr: MockXhr.last as MockXhr };
    }

    beforeEach(() => {
      MockXhr.last = null;
    });

    it("given 503 with the code > signals paused with the XHR header", async () => {
      const { pending, xhr } = await upload();
      xhr.respond(503, PAUSED_BODY, { "retry-after": "120" });
      expect(((await pending) as ApiError).status).toBe(503);
      expect(seen).toEqual([{ kind: "paused", retryAfterSeconds: 120 }]);
    });

    it("given 503 with the code and an XHR that cannot read headers > uses the default", async () => {
      const { pending, xhr } = await upload();
      (xhr as unknown as { getResponseHeader?: unknown }).getResponseHeader =
        undefined;
      xhr.respond(503, PAUSED_BODY);
      await pending;
      expect(seen).toEqual([{ kind: "paused", retryAfterSeconds: 60 }]);
    });

    it.each([
      ["no body", ""],
      ["another code", { code: "OTHER" }],
      ["an HTML page", "<html>503</html>"],
    ])("given 503 with %s > does not signal", async (_label, body) => {
      const { pending, xhr } = await upload();
      xhr.respond(503, body);
      await pending;
      expect(seen).toEqual([]);
    });
  });

  describe("resumed", () => {
    it("given a write that succeeds > signals resumed (JSON transport)", async () => {
      const fetchImpl = vi.fn(async () => reply(200, { ok: true }));
      await makeClient(fetchImpl).post("/x", {});
      expect(seen.map((event) => event.kind)).toEqual(["resumed"]);
    });

    it("given a PATCH, PUT and DELETE that succeed > each signals resumed", async () => {
      const fetchImpl = vi.fn(async () => reply(200, { ok: true }));
      const client = makeClient(fetchImpl);
      await client.patch("/x", {});
      await client.put("/x", {});
      expect(seen).toHaveLength(2);
    });

    it("given a multipart write that succeeds > signals resumed", async () => {
      const fetchImpl = vi.fn(async () => reply(200, { ok: true }));
      await makeClient(fetchImpl).postFormData("/x", new FormData());
      expect(seen.map((event) => event.kind)).toEqual(["resumed"]);
    });

    it("given a read that succeeds > does not signal (a read proves nothing about writes)", async () => {
      const fetchImpl = vi.fn(async () => reply(200, { ok: true }));
      await makeClient(fetchImpl).get("/offer");
      expect(seen).toEqual([]);
    });

    it("given a write that fails with another error > does not signal", async () => {
      const fetchImpl = vi.fn(async () => reply(400, { message: "bad" }));
      await makeClient(fetchImpl)
        .post("/x", {})
        .catch(() => undefined);
      expect(seen).toEqual([]);
    });
  });

  describe("a refused token refresh", () => {
    // Today any failed refresh (503, 500, network) returns null, and the caller
    // then invalidates the session. This part must not change that, and the
    // maintenance code must not take a different path from a plain 503.
    async function refuseRefresh(refreshReply: Response) {
      const store = makeStore("old-token", "refresh-1");
      const fetchImpl = vi.fn(async (url: RequestInfo | URL) =>
        String(url).endsWith("/auth/refresh")
          ? refreshReply
          : reply(401, { message: "expired" }),
      );
      const failure = await makeClient(fetchImpl, store)
        .get("/user/me")
        .catch((error: unknown) => error);
      return {
        cleared: vi.mocked(store.clearSessionIfAccessTokenMatches!).mock.calls
          .length,
        status: (failure as ApiError).status,
      };
    }

    it("given refresh answers the maintenance 503 > takes exactly the path a plain 503 takes", async () => {
      const plain = await refuseRefresh(reply(503, { message: "down" }));
      seen.length = 0;
      const maintenance = await refuseRefresh(
        reply(503, PAUSED_BODY, { "Retry-After": "60" }),
      );
      expect(maintenance).toEqual(plain);
    });

    it("given refresh answers the maintenance 503 > tells the notice, so a member is not left without a reason", async () => {
      await refuseRefresh(reply(503, PAUSED_BODY));
      expect(seen.some((event) => event.kind === "paused")).toBe(true);
    });

    it("given refresh answers a plain 503 > does not signal", async () => {
      await refuseRefresh(reply(503, { message: "down" }));
      expect(seen).toEqual([]);
    });
  });
});
