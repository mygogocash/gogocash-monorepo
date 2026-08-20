// @vitest-environment happy-dom
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { type AdminApiClient, createAdminApiClient } from "@admin/api/client";
import { createSecureAdminSessionStore } from "@admin/auth/adminSessionStore";
import { useAdminSession } from "@admin/auth/useAdminSession";

function client(overrides: Partial<AdminApiClient> = {}): AdminApiClient {
  return {
    login: vi.fn(),
    logout: vi.fn(),
    request: vi.fn(),
    ...overrides,
  } as unknown as AdminApiClient;
}

describe("initial resolution", () => {
  it("starts loading then settles signed-out with no stored session", async () => {
    const { result } = renderHook(() =>
      useAdminSession({
        getClient: async () => client(),
        readIdentity: async () => null,
      }),
    );
    expect(result.current.state.status).toBe("loading");
    await waitFor(() => expect(result.current.state.status).toBe("signed-out"));
  });

  it("restores a stored session", async () => {
    const { result } = renderHook(() =>
      useAdminSession({
        getClient: async () => client(),
        readIdentity: async () => ({
          _id: "admin-1",
          role: "support",
          writesEnabled: false,
        }),
      }),
    );
    await waitFor(() => expect(result.current.state.status).toBe("signed-in"));
    expect(result.current.state).toMatchObject({
      identity: { _id: "admin-1", role: "support", writesEnabled: false },
    });
  });

  it("treats an unreadable store as signed out, not a crash", async () => {
    // The web store THROWS by design — that path must land here rather than
    // taking the shell down.
    const { result } = renderHook(() =>
      useAdminSession({
        getClient: async () => client(),
        readIdentity: async () => {
          throw new Error("Secure storage is unavailable (running on web).");
        },
      }),
    );
    await waitFor(() => expect(result.current.state.status).toBe("signed-out"));
  });
});

describe("live client session changes", () => {
  it("updates the shared React identity immediately when refresh revokes writes", async () => {
    let raw: string | null = null;
    const store = createSecureAdminSessionStore({
      getItemAsync: vi.fn(async () => raw),
      setItemAsync: vi.fn(async (_key: string, value: string) => {
        raw = value;
      }),
      deleteItemAsync: vi.fn(async () => {
        raw = null;
      }),
    });
    await store.write({
      access_token: "secret-access-1",
      refresh_token: "secret-refresh-1",
      access_expires_at: 0,
      _id: "admin-1",
      role: "support",
      writes_enabled: true,
    });
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            token: "secret-access-2",
            refresh_token: "secret-refresh-2",
            expires_in: 900,
            writes_enabled: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    const apiClient = createAdminApiClient({
      baseUrl: "https://api.example",
      store,
      fetchImpl,
      now: () => 1,
    });
    const { result } = renderHook(() =>
      useAdminSession({
        getClient: async () => apiClient,
        readIdentity: async () => ({
          _id: "admin-1",
          role: "support",
          writesEnabled: true,
        }),
      }),
    );
    await waitFor(() => expect(result.current.state.status).toBe("signed-in"));

    await act(async () => {
      await apiClient.request("/admin/partners");
    });

    expect(result.current.state).toEqual({
      status: "signed-in",
      identity: { _id: "admin-1", role: "support", writesEnabled: false },
    });
    expect(JSON.stringify(result.current.state)).not.toContain("secret-access");
    expect(JSON.stringify(result.current.state)).not.toContain(
      "secret-refresh",
    );
  });
});

describe("signIn", () => {
  it("signs in and exposes identity — never the token", async () => {
    const login = vi.fn().mockResolvedValue({
      access_token: "secret-access",
      refresh_token: "secret-refresh",
      access_expires_at: 1,
      _id: "admin-1",
      role: "support",
    });
    const { result } = renderHook(() =>
      useAdminSession({
        getClient: async () => client({ login }),
        readIdentity: async () => null,
      }),
    );
    await waitFor(() => expect(result.current.state.status).toBe("signed-out"));

    await act(async () => {
      await result.current.signIn("ops@gogocash.co", "pw");
    });

    expect(result.current.state).toEqual({
      status: "signed-in",
      identity: { _id: "admin-1", role: "support", writesEnabled: false },
    });
    // The token must not be reachable from the hook's surface at all.
    expect(JSON.stringify(result.current.state)).not.toContain("secret-access");
    expect(JSON.stringify(result.current.state)).not.toContain(
      "secret-refresh",
    );
  });

  it("surfaces a failure without stranding the UI in loading", async () => {
    const login = vi.fn().mockRejectedValue(new Error("Sign-in failed."));
    const { result } = renderHook(() =>
      useAdminSession({
        getClient: async () => client({ login }),
        readIdentity: async () => null,
      }),
    );
    await waitFor(() => expect(result.current.state.status).toBe("signed-out"));

    await act(async () => {
      await result.current.signIn("ops@gogocash.co", "wrong");
    });

    expect(result.current.state).toMatchObject({
      status: "signed-out",
      error: "Sign-in failed.",
    });
  });

  it("copies login geo scope onto the in-memory identity", async () => {
    const login = vi.fn().mockResolvedValue({
      access_token: "secret-access",
      refresh_token: "secret-refresh",
      access_expires_at: 1,
      _id: "admin-1",
      role: "support",
      writes_enabled: false,
      scope: { kind: "country", countryCodes: ["VN"] },
      countrySet: ["VN"],
    });
    const { result } = renderHook(() =>
      useAdminSession({
        getClient: async () => client({ login }),
        readIdentity: async () => null,
      }),
    );
    await waitFor(() => expect(result.current.state.status).toBe("signed-out"));

    await act(async () => {
      await result.current.signIn("vn@gogocash.co", "pw");
    });

    expect(result.current.state).toEqual({
      status: "signed-in",
      identity: {
        _id: "admin-1",
        role: "support",
        writesEnabled: false,
        scope: { kind: "country", countryCodes: ["VN"] },
        countrySet: ["VN"],
      },
    });
  });

  it("reports the flag being off in the operator's own words", async () => {
    const login = vi
      .fn()
      .mockRejectedValue(
        new Error("Native admin sign-in is not enabled on this server."),
      );
    const { result } = renderHook(() =>
      useAdminSession({
        getClient: async () => client({ login }),
        readIdentity: async () => null,
      }),
    );
    await waitFor(() => expect(result.current.state.status).toBe("signed-out"));
    await act(async () => {
      await result.current.signIn("ops@gogocash.co", "pw");
    });
    expect(result.current.state).toMatchObject({ error: /not enabled/ });
  });
});

describe("signOut", () => {
  it("clears state and calls the client", async () => {
    const logout = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useAdminSession({
        getClient: async () => client({ logout }),
        readIdentity: async () => ({
          _id: "admin-1",
          role: "support",
          writesEnabled: false,
        }),
      }),
    );
    await waitFor(() => expect(result.current.state.status).toBe("signed-in"));

    await act(async () => {
      await result.current.signOut();
    });
    expect(logout).toHaveBeenCalled();
    expect(result.current.state.status).toBe("signed-out");
  });

  it("keeps signed-in state and surfaces an error when persisted clear fails", async () => {
    const logout = vi
      .fn()
      .mockRejectedValue(new Error("secure store unavailable"));
    const { result } = renderHook(() =>
      useAdminSession({
        getClient: async () => client({ logout }),
        readIdentity: async () => ({
          _id: "admin-1",
          role: "support",
          writesEnabled: false,
        }),
      }),
    );
    await waitFor(() => expect(result.current.state.status).toBe("signed-in"));

    await act(async () => {
      await result.current.signOut().catch(() => undefined);
    });

    expect(result.current.state).toMatchObject({
      status: "signed-in",
      identity: { _id: "admin-1", role: "support" },
      error: expect.stringMatching(/session is still active/i),
    });
  });
});
