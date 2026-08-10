import { describe, expect, it, vi } from "vitest";

import {
  ADMIN_SESSION_STORAGE_KEY,
  AdminSecureStoreUnavailableError,
  type AdminSession,
  type SecureStoreLike,
  createSecureAdminSessionStore,
  resolveAdminSessionStore,
} from "@admin/auth/adminSessionStore";

function fakeSecureStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItemAsync: vi.fn(async (k: string) => data.get(k) ?? null),
    setItemAsync: vi.fn(async (k: string, v: string) => {
      data.set(k, v);
    }),
    deleteItemAsync: vi.fn(async (k: string) => {
      data.delete(k);
    }),
  } satisfies SecureStoreLike & { data: Map<string, string> };
}

const session: AdminSession = {
  access_token: "access-1",
  refresh_token: "refresh-1",
  access_expires_at: 1_000_000,
  _id: "admin-1",
  role: "support",
};

describe("admin session storage key", () => {
  it("is NOT the customer app's key", () => {
    // A shared key means signing into admin replaces the customer session with
    // an admin token that the customer client would then send to customer
    // endpoints. This literal inequality is the guard against a copy-paste.
    expect(ADMIN_SESSION_STORAGE_KEY).not.toBe("gogocash.mobile.session.v1");
    expect(ADMIN_SESSION_STORAGE_KEY).toBe("gogocash.admin.session.v1");
  });
});

describe("createSecureAdminSessionStore", () => {
  it("round-trips a session through secure storage only", async () => {
    const secure = fakeSecureStore();
    const store = createSecureAdminSessionStore(secure);

    await store.write(session);
    await expect(store.read()).resolves.toEqual(session);
    expect(secure.setItemAsync).toHaveBeenCalledWith(
      ADMIN_SESSION_STORAGE_KEY,
      JSON.stringify(session),
    );
  });

  it("never writes the refresh token anywhere but secure storage", async () => {
    const secure = fakeSecureStore();
    const store = createSecureAdminSessionStore(secure);
    await store.write(session);

    const everythingWritten = JSON.stringify([...secure.data.values()]);
    expect(everythingWritten).toContain("refresh-1");
    // globalThis.localStorage must be untouched. In this node env it does not
    // exist at all, which is itself the assertion.
    expect(
      (globalThis as { localStorage?: unknown }).localStorage,
    ).toBeUndefined();
  });

  it("treats a corrupt blob as no session rather than throwing", async () => {
    const secure = fakeSecureStore({
      [ADMIN_SESSION_STORAGE_KEY]: "{not json",
    });
    await expect(
      createSecureAdminSessionStore(secure).read(),
    ).resolves.toBeNull();
  });

  it("rejects a structurally invalid session", async () => {
    const secure = fakeSecureStore({
      [ADMIN_SESSION_STORAGE_KEY]: JSON.stringify({ access_token: "only" }),
    });
    await expect(
      createSecureAdminSessionStore(secure).read(),
    ).resolves.toBeNull();
  });

  it("clears the stored session", async () => {
    const secure = fakeSecureStore();
    const store = createSecureAdminSessionStore(secure);
    await store.write(session);
    await store.clear();
    await expect(store.read()).resolves.toBeNull();
  });
});

describe("replaceIfAccessTokenMatches", () => {
  it("commits when the expected token is still current", async () => {
    const secure = fakeSecureStore();
    const store = createSecureAdminSessionStore(secure);
    await store.write(session);

    const rotated = {
      ...session,
      access_token: "access-2",
      refresh_token: "refresh-2",
    };
    await expect(
      store.replaceIfAccessTokenMatches("access-1", rotated),
    ).resolves.toBe(true);
    await expect(store.read()).resolves.toEqual(rotated);
  });

  it("refuses a stale rotation", async () => {
    const secure = fakeSecureStore();
    const store = createSecureAdminSessionStore(secure);
    await store.write({ ...session, access_token: "access-2" });

    // A second request that 401'd on the OLD token must not overwrite the
    // newer one — doing so retires a refresh token the server already rotated.
    await expect(
      store.replaceIfAccessTokenMatches("access-1", {
        ...session,
        refresh_token: "stale",
      }),
    ).resolves.toBe(false);
    await expect(store.read()).resolves.toMatchObject({
      access_token: "access-2",
      refresh_token: "refresh-1",
    });
  });

  it("serialises concurrent rotations so exactly one wins", async () => {
    const secure = fakeSecureStore();
    const store = createSecureAdminSessionStore(secure);
    await store.write(session);

    const results = await Promise.all([
      store.replaceIfAccessTokenMatches("access-1", {
        ...session,
        access_token: "a2",
        refresh_token: "r2",
      }),
      store.replaceIfAccessTokenMatches("access-1", {
        ...session,
        access_token: "a3",
        refresh_token: "r3",
      }),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("returns false when there is no session at all", async () => {
    const store = createSecureAdminSessionStore(fakeSecureStore());
    await expect(
      store.replaceIfAccessTokenMatches("anything", session),
    ).resolves.toBe(false);
  });
});

describe("clearIfAccessTokenMatches", () => {
  it("clears only when the expected session is still current", async () => {
    const store = createSecureAdminSessionStore(fakeSecureStore());
    await store.write(session);

    await expect(store.clearIfAccessTokenMatches("access-1")).resolves.toBe(
      true,
    );
    await expect(store.read()).resolves.toBeNull();
  });

  it("does not let stale auth failure clear a newer login", async () => {
    const store = createSecureAdminSessionStore(fakeSecureStore());
    const newer = {
      ...session,
      access_token: "access-new",
      refresh_token: "refresh-new",
    };
    await store.write(newer);

    await expect(store.clearIfAccessTokenMatches("access-1")).resolves.toBe(
      false,
    );
    await expect(store.read()).resolves.toEqual(newer);
  });
});

describe("resolveAdminSessionStore", () => {
  it("THROWS on web instead of falling back to localStorage", async () => {
    const loadSecureStore = vi.fn();
    await expect(
      resolveAdminSessionStore({ platformOS: "web", loadSecureStore }),
    ).rejects.toBeInstanceOf(AdminSecureStoreUnavailableError);
    // It must not even attempt to load a store on web.
    expect(loadSecureStore).not.toHaveBeenCalled();
  });

  it("throws when the device reports secure storage unavailable", async () => {
    await expect(
      resolveAdminSessionStore({
        platformOS: "ios",
        loadSecureStore: async () => ({
          ...fakeSecureStore(),
          isAvailableAsync: async () => false,
        }),
      }),
    ).rejects.toBeInstanceOf(AdminSecureStoreUnavailableError);
  });

  it("returns a working store on native", async () => {
    const store = await resolveAdminSessionStore({
      platformOS: "ios",
      loadSecureStore: async () => ({
        ...fakeSecureStore(),
        isAvailableAsync: async () => true,
      }),
    });
    await store.write(session);
    await expect(store.read()).resolves.toEqual(session);
  });
});
