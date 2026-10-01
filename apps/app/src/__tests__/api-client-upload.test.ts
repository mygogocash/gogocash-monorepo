import { describe, expect, it, vi } from "vitest";

import { ApiError, createMobileApiClient } from "@mobile/api/client";
import type { MobileSessionStore } from "@mobile/auth/session";

// #1861 slice 2 — the progress-capable multipart sibling of postFormData.
// fetch has NO upload progress events, so this path rides XMLHttpRequest; it
// must keep the exact session-identity fencing postFormData carries (that
// fencing is why uploads go through this client at all), reject with the same
// ApiError shape so existing error mapping works, and treat a member-initiated
// abort as a DISTINCT outcome rather than a generic failure.

type ProgressHandler = (event: { loaded: number; total: number }) => void;

class MockXhr {
  static instances: MockXhr[] = [];

  headers: Record<string, string> = {};
  opened: { method: string; url: string } | null = null;
  sentBody: unknown = null;
  aborted = false;
  status = 0;
  responseText = "";
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  upload: { onprogress: ProgressHandler | null } = { onprogress: null };

  constructor() {
    MockXhr.instances.push(this);
  }

  open(method: string, url: string): void {
    this.opened = { method, url };
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }

  send(body: unknown): void {
    this.sentBody = body;
  }

  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }

  respond(status: number, body: unknown): void {
    this.status = status;
    this.responseText = typeof body === "string" ? body : JSON.stringify(body);
    this.onload?.();
  }
}

function resetXhr(): void {
  MockXhr.instances = [];
}

function createSessionStore(session: {
  _id?: string;
  access_token: string;
  refresh_token?: string;
} | null): MobileSessionStore {
  let current = session;
  return {
    clearSession: vi.fn(async () => {
      current = null;
    }),
    clearSessionIfAccessTokenMatches: vi.fn(async (expected: string) => {
      if (current?.access_token !== expected) return false;
      current = null;
      return true;
    }),
    getSession: vi.fn(async () => current),
    setSession: vi.fn(),
    updateSessionIfAccessTokenMatches: vi.fn(
      async (expected: string, updates: Record<string, unknown>) => {
        if (current?.access_token !== expected) return false;
        current = {
          ...current,
          access_token:
            typeof updates.access_token === "string"
              ? updates.access_token
              : current.access_token,
        };
        return true;
      },
    ),
  };
}

function createUploadClient(sessionStore: MobileSessionStore, fetchImpl?: typeof fetch) {
  return createMobileApiClient({
    baseUrl: "https://api-staging.gogocash.co",
    fetchImpl: fetchImpl ?? (vi.fn() as unknown as typeof fetch),
    sessionStore,
    xhrImpl: MockXhr as never,
  });
}

const identityA = { accessToken: "upload-token-a", accountId: "user-a" };

describe("postFormDataWithProgress", () => {
  it("sends the multipart body over XHR with the bearer + no manual Content-Type, and surfaces progress events", async () => {
    resetXhr();
    const sessionStore = createSessionStore({
      _id: "user-a",
      access_token: "upload-token-a",
    });
    const client = createUploadClient(sessionStore);
    const onUploadProgress = vi.fn();

    const promise = client.postFormDataWithProgress(
      "/offer/saveMissingOrder",
      new FormData(),
      { expectedSessionIdentity: identityA, onUploadProgress },
    );

    await vi.waitFor(() => expect(MockXhr.instances.length).toBe(1));
    const xhr = MockXhr.instances[0];
    expect(xhr.opened).toEqual({
      method: "POST",
      url: "https://api-staging.gogocash.co/offer/saveMissingOrder",
    });
    expect(xhr.headers.Authorization).toBe("Bearer upload-token-a");
    // XHR writes the multipart boundary itself — a manual Content-Type would
    // strip it and the server would reject the whole claim.
    expect(xhr.headers["Content-Type"]).toBeUndefined();
    expect(xhr.sentBody).toBeInstanceOf(FormData);

    xhr.upload.onprogress?.({ loaded: 10, total: 100 });
    xhr.upload.onprogress?.({ loaded: 100, total: 100 });
    expect(onUploadProgress).toHaveBeenNthCalledWith(1, 10, 100);
    expect(onUploadProgress).toHaveBeenNthCalledWith(2, 100, 100);

    xhr.respond(200, { ok: true });
    await expect(promise).resolves.toEqual({ ok: true });
  });

  it("rejects an aborted upload with a DISTINCT AbortError, not a generic ApiError", async () => {
    resetXhr();
    const sessionStore = createSessionStore({
      _id: "user-a",
      access_token: "upload-token-a",
    });
    const client = createUploadClient(sessionStore);
    const controller = new AbortController();

    const promise = client.postFormDataWithProgress(
      "/offer/saveMissingOrder",
      new FormData(),
      { signal: controller.signal },
    );

    await vi.waitFor(() => expect(MockXhr.instances.length).toBe(1));
    controller.abort();

    const caught = await promise.catch((error) => error);
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).name).toBe("AbortError");
    expect(caught).not.toBeInstanceOf(ApiError);
    expect(MockXhr.instances[0].aborted).toBe(true);
  });

  it("maps an HTTP error to the same ApiError shape as postFormData (server's named 400 reason)", async () => {
    resetXhr();
    const sessionStore = createSessionStore({
      _id: "user-a",
      access_token: "upload-token-a",
    });
    const client = createUploadClient(sessionStore);

    const promise = client.postFormDataWithProgress(
      "/offer/saveMissingOrder",
      new FormData(),
      { expectedSessionIdentity: identityA },
    );

    await vi.waitFor(() => expect(MockXhr.instances.length).toBe(1));
    MockXhr.instances[0].respond(400, {
      message: "receipt-2.png could not be re-encoded",
    });

    const caught = await promise.catch((error) => error);
    expect(caught).toBeInstanceOf(ApiError);
    expect(caught).toMatchObject({
      message: "receipt-2.png could not be re-encoded",
      status: 400,
    });
  });

  it("fences a session-identity mismatch BEFORE any XHR is constructed (same check as postFormData)", async () => {
    resetXhr();
    const sessionStore = createSessionStore({
      _id: "user-b",
      access_token: "upload-token-b",
    });
    const client = createUploadClient(sessionStore);

    await expect(
      client.postFormDataWithProgress(
        "/offer/saveMissingOrder",
        new FormData(),
        { expectedSessionIdentity: identityA },
      ),
    ).rejects.toMatchObject({ code: "SESSION_CHANGED" });
    expect(MockXhr.instances.length).toBe(0);
  });

  it("rotates a 401'd token through /auth/refresh and retries once with the new bearer", async () => {
    resetXhr();
    const sessionStore = createSessionStore({
      _id: "user-a",
      access_token: "stale-token",
      refresh_token: "refresh-1",
    });
    const fetchMock = vi.fn(async () =>
      Response.json({ refresh_token: "refresh-2", token: "rotated-token" }),
    );
    const client = createUploadClient(sessionStore, fetchMock as never);

    const promise = client.postFormDataWithProgress(
      "/offer/saveMissingOrder",
      new FormData(),
    );

    await vi.waitFor(() => expect(MockXhr.instances.length).toBe(1));
    MockXhr.instances[0].respond(401, { message: "expired" });

    await vi.waitFor(() => expect(MockXhr.instances.length).toBe(2));
    expect(MockXhr.instances[1].headers.Authorization).toBe(
      "Bearer rotated-token",
    );
    MockXhr.instances[1].respond(200, { ok: true });
    await expect(promise).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api-staging.gogocash.co/auth/refresh",
      expect.objectContaining({ method: "POST" }),
    );
  });

  // #3041 — the XHR sibling of api-client-maintenance-refresh.test.ts: a
  // refresh refused for maintenance must not sign the member out mid-upload.
  it("keeps the session when the refresh is refused for maintenance", async () => {
    resetXhr();
    const sessionStore = createSessionStore({
      _id: "user-a",
      access_token: "stale-token",
      refresh_token: "refresh-1",
    });
    const invalidateSession = vi.fn(async () => {});
    const fetchMock = vi.fn(async () =>
      Response.json(
        {
          code: "MAINTENANCE",
          message: "maintenance",
          retry_after_seconds: 90,
        },
        { status: 503 },
      ),
    );
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchMock as never,
      invalidateSession,
      sessionStore,
      xhrImpl: MockXhr as never,
    });

    const promise = client.postFormDataWithProgress(
      "/offer/saveMissingOrder",
      new FormData(),
    );

    await vi.waitFor(() => expect(MockXhr.instances.length).toBe(1));
    MockXhr.instances[0].respond(401, { message: "expired" });

    await expect(promise).rejects.toMatchObject({
      code: "MAINTENANCE",
      retryAfterSeconds: 90,
      status: 503,
    });
    expect(MockXhr.instances.length).toBe(1);
    expect(invalidateSession).not.toHaveBeenCalled();
    expect(
      sessionStore.clearSessionIfAccessTokenMatches,
    ).not.toHaveBeenCalled();
  });
});
