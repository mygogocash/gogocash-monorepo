import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearConsentAccountLinkRepairState,
  repairConsentAccountLinkOnce,
  resetConsentAccountLinkRepairForTests,
} from "@mobile/pdpa/consentAccountLinkRepair";
import type { MobileSession, MobileSessionStore } from "@mobile/auth/session";

function createSessionStore(initial: MobileSession | null): {
  current: MobileSession | null;
  store: MobileSessionStore;
} {
  const state = {
    current: initial,
    store: {} as MobileSessionStore,
  };
  state.store = {
    clearSession: vi.fn(),
    getSession: vi.fn(async () => state.current),
    setSession: vi.fn(),
  };
  return state;
}

describe("bounded consent account-link repair", () => {
  beforeEach(() => {
    resetConsentAccountLinkRepairForTests();
  });

  it("runs once for one account token and sends no caller-controlled identity body", async () => {
    const session = {
      _id: "665f1c2e9b3a7d0012345678",
      access_token: "backend-token-a",
    };
    const state = createSessionStore(session);
    const fetchImpl = vi.fn(async () => Response.json({ linked: true }));
    const options = {
      apiUrl: "https://api.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getConsentId: async () => "install-a",
      getSessionStore: async () => state.store,
      session,
    };

    await expect(repairConsentAccountLinkOnce(options)).resolves.toBe(true);
    await expect(repairConsentAccountLinkOnce(options)).resolves.toBe(false);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.gogocash.co/pdpa/consent/account-link",
      expect.objectContaining({
        headers: {
          Accept: "application/json",
          Authorization: "Bearer backend-token-a",
          "X-PDPA-Consent-ID": "install-a",
        },
        method: "POST",
      }),
    );
    const calls = fetchImpl.mock.calls as unknown as Array<
      [string, RequestInit]
    >;
    expect(calls[0]?.[1]).not.toHaveProperty("body");
  });

  it("retries only after the same account receives a refreshed token", async () => {
    const state = createSessionStore({
      _id: "665f1c2e9b3a7d0012345678",
      access_token: "backend-token-a",
    });
    const fetchImpl = vi.fn(async () => Response.json({ linked: true }));
    const run = (session: MobileSession) =>
      repairConsentAccountLinkOnce({
        apiUrl: "https://api.gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        getConsentId: async () => "install-a",
        getSessionStore: async () => state.store,
        session,
      });

    await expect(run(state.current!)).resolves.toBe(true);
    state.current = {
      _id: "665f1c2e9b3a7d0012345678",
      access_token: "backend-token-b",
    };
    await expect(run(state.current)).resolves.toBe(true);
    await expect(run(state.current)).resolves.toBe(false);

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const calls = fetchImpl.mock.calls as unknown as Array<
      [string, RequestInit]
    >;
    expect(calls[1]?.[1]?.headers).toMatchObject({
      Authorization: "Bearer backend-token-b",
    });
  });

  it("cancels an older account attempt when the authoritative session switches", async () => {
    const sessionA = {
      _id: "665f1c2e9b3a7d0012345678",
      access_token: "backend-token-a",
    };
    const sessionB = {
      _id: "665f1c2e9b3a7d0012345679",
      access_token: "backend-token-b",
    };
    const state = createSessionStore(sessionA);
    let releaseConsentA: ((value: string) => void) | undefined;
    const consentA = new Promise<string>((resolve) => {
      releaseConsentA = resolve;
    });
    const getConsentId = vi
      .fn<() => Promise<string>>()
      .mockReturnValueOnce(consentA)
      .mockResolvedValue("install-b");
    const fetchImpl = vi.fn(async () => Response.json({ linked: true }));

    const attemptA = repairConsentAccountLinkOnce({
      apiUrl: "https://api.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getConsentId,
      getSessionStore: async () => state.store,
      session: sessionA,
    });
    state.current = sessionB;
    const attemptB = repairConsentAccountLinkOnce({
      apiUrl: "https://api.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getConsentId,
      getSessionStore: async () => state.store,
      session: sessionB,
    });
    releaseConsentA?.("install-a");

    await expect(attemptA).resolves.toBe(false);
    await expect(attemptB).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const calls = fetchImpl.mock.calls as unknown as Array<
      [string, RequestInit]
    >;
    expect(calls[0]?.[1]?.headers).toMatchObject({
      Authorization: "Bearer backend-token-b",
      "X-PDPA-Consent-ID": "install-b",
    });
  });

  it("does not poll or retry a failed request until the session token changes", async () => {
    const session = {
      _id: "665f1c2e9b3a7d0012345678",
      access_token: "backend-token-a",
    };
    const state = createSessionStore(session);
    const fetchImpl = vi.fn(async () =>
      Response.json({ linked: false }, { status: 503 }),
    );
    const options = {
      apiUrl: "https://api.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getConsentId: async () => "install-a",
      getSessionStore: async () => state.store,
      session,
    };

    await expect(repairConsentAccountLinkOnce(options)).resolves.toBe(false);
    await expect(repairConsentAccountLinkOnce(options)).resolves.toBe(false);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(state.store.setSession).not.toHaveBeenCalled();
    expect(state.store.clearSession).not.toHaveBeenCalled();
  });

  it("aborts and settles a hung repair request without polling or changing auth", async () => {
    vi.useFakeTimers();
    try {
      const session = {
        _id: "665f1c2e9b3a7d0012345678",
        access_token: "backend-token-a",
      };
      const state = createSessionStore(session);
      const fetchImpl = vi.fn(
        async (_url: string | URL | Request, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              const error = new Error("aborted");
              error.name = "AbortError";
              reject(error);
            });
          }),
      );
      const options = {
        apiUrl: "https://api.gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        getConsentId: async () => "install-a",
        getSessionStore: async () => state.store,
        requestTimeoutMs: 25,
        session,
      };

      const repair = repairConsentAccountLinkOnce(options);
      await vi.advanceTimersByTimeAsync(25);
      await expect(repair).resolves.toBe(false);
      await expect(repairConsentAccountLinkOnce(options)).resolves.toBe(false);

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      const signal = fetchImpl.mock.calls[0]?.[1]?.signal;
      expect(signal?.aborted).toBe(true);
      expect(state.store.setSession).not.toHaveBeenCalled();
      expect(state.store.clearSession).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds a hung session-store resolution before any request starts", async () => {
    vi.useFakeTimers();
    try {
      const session = {
        _id: "665f1c2e9b3a7d0012345678",
        access_token: "backend-token-store",
      };
      const fetchImpl = vi.fn();
      const options = {
        apiUrl: "https://api.gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        getConsentId: async () => "install-store",
        getSessionStore: () =>
          new Promise<MobileSessionStore | null>(() => undefined),
        requestTimeoutMs: 25,
        session,
      };

      const repair = repairConsentAccountLinkOnce(options);
      await vi.advanceTimersByTimeAsync(25);

      await expect(repair).resolves.toBe(false);
      await expect(repairConsentAccountLinkOnce(options)).resolves.toBe(false);
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds a hung initial authoritative session read before fetch", async () => {
    vi.useFakeTimers();
    try {
      const session = {
        _id: "665f1c2e9b3a7d0012345678",
        access_token: "backend-token-initial-read",
      };
      const store: MobileSessionStore = {
        clearSession: vi.fn(),
        getSession: vi.fn(
          () => new Promise<MobileSession | null>(() => undefined),
        ),
        setSession: vi.fn(),
      };
      const fetchImpl = vi.fn();
      const options = {
        apiUrl: "https://api.gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        getConsentId: async () => "install-initial-read",
        getSessionStore: async () => store,
        requestTimeoutMs: 25,
        session,
      };

      const repair = repairConsentAccountLinkOnce(options);
      await vi.advanceTimersByTimeAsync(25);

      await expect(repair).resolves.toBe(false);
      await expect(repairConsentAccountLinkOnce(options)).resolves.toBe(false);
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds a hung final authoritative session read after a successful fetch", async () => {
    vi.useFakeTimers();
    try {
      const session = {
        _id: "665f1c2e9b3a7d0012345678",
        access_token: "backend-token-final-read",
      };
      const getSession = vi
        .fn<() => Promise<MobileSession | null>>()
        .mockResolvedValueOnce(session)
        .mockReturnValueOnce(
          new Promise<MobileSession | null>(() => undefined),
        );
      const store: MobileSessionStore = {
        clearSession: vi.fn(),
        getSession,
        setSession: vi.fn(),
      };
      const fetchImpl = vi.fn(async () => Response.json({ linked: true }));
      const options = {
        apiUrl: "https://api.gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        getConsentId: async () => "install-final-read",
        getSessionStore: async () => store,
        requestTimeoutMs: 25,
        session,
      };

      const repair = repairConsentAccountLinkOnce(options);
      await vi.advanceTimersByTimeAsync(25);

      await expect(repair).resolves.toBe(false);
      await expect(repairConsentAccountLinkOnce(options)).resolves.toBe(false);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(getSession).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("settles at the deadline even when fetch ignores AbortSignal", async () => {
    vi.useFakeTimers();
    try {
      const session = {
        _id: "665f1c2e9b3a7d0012345678",
        access_token: "backend-token-ignore-abort",
      };
      const state = createSessionStore(session);
      const fetchImpl = vi.fn(
        async (_input: RequestInfo | URL, _init?: RequestInit) =>
          new Promise<Response>(() => undefined),
      );
      const options = {
        apiUrl: "https://api.gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        getConsentId: async () => "install-ignore-abort",
        getSessionStore: async () => state.store,
        requestTimeoutMs: 25,
        session,
      };

      const repair = repairConsentAccountLinkOnce(options);
      await vi.advanceTimersByTimeAsync(25);

      await expect(repair).resolves.toBe(false);
      await expect(repairConsentAccountLinkOnce(options)).resolves.toBe(false);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(fetchImpl.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the attempted session generation on logout", async () => {
    const session = {
      _id: "665f1c2e9b3a7d0012345678",
      access_token: "backend-token-logout",
    };
    const state = createSessionStore(session);
    const fetchImpl = vi.fn(async () => Response.json({ linked: true }));
    const options = {
      apiUrl: "https://api.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getConsentId: async () => "install-logout",
      getSessionStore: async () => state.store,
      session,
    };

    await expect(repairConsentAccountLinkOnce(options)).resolves.toBe(true);
    await expect(repairConsentAccountLinkOnce(options)).resolves.toBe(false);

    clearConsentAccountLinkRepairState();

    await expect(repairConsentAccountLinkOnce(options)).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("aborts an in-flight repair when logout clears lifecycle state", async () => {
    const session = {
      _id: "665f1c2e9b3a7d0012345678",
      access_token: "backend-token-active-logout",
    };
    const state = createSessionStore(session);
    let requestStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      requestStarted = resolve;
    });
    const fetchImpl = vi.fn(
      async (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          requestStarted?.();
          init?.signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        }),
    );

    const repair = repairConsentAccountLinkOnce({
      apiUrl: "https://api.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getConsentId: async () => "install-active-logout",
      getSessionStore: async () => state.store,
      session,
    });
    await started;

    clearConsentAccountLinkRepairState();

    await expect(repair).resolves.toBe(false);
    const calls = fetchImpl.mock.calls as unknown as Array<
      [string, RequestInit]
    >;
    expect(calls[0]?.[1]?.signal?.aborted).toBe(true);
  });
});
