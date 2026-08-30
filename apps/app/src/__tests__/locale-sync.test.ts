import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetUserLocaleSyncForTests,
  syncUserLocale,
} from "@mobile/i18n/localeSync";

// `PATCH /user/locale` is the ONLY way `User.locale` is ever set — there is no
// backfill and no server-side inference — so these tests pin the two properties
// that decide whether server-rendered copy is ever translated at all: the write
// happens when there is a real session, and it is silently skipped (never
// thrown) in every other case.
describe("syncUserLocale", () => {
  const env = { apiUrl: "https://api.example.test", accountDataSource: "api" };
  const session = { access_token: "token-a", _id: "account-a" };

  function build(overrides: Record<string, unknown> = {}) {
    const patch = vi.fn(async () => ({ locale: "th" }));
    return {
      patch,
      deps: {
        getEnv: () => env,
        getSession: async () => session as Record<string, unknown>,
        getClient: async () => ({ patch }),
        ...overrides,
      },
    };
  }

  beforeEach(() => {
    resetUserLocaleSyncForTests();
  });

  it("given a usable session > then it PATCHes the locale pinned to that session", async () => {
    const { patch, deps } = build();

    await expect(syncUserLocale("th", deps as never)).resolves.toBe(true);

    expect(patch).toHaveBeenCalledWith(
      "/user/locale",
      { locale: "th" },
      undefined,
      {
        expectedSessionIdentity: {
          accessToken: "token-a",
          accountId: "account-a",
        },
      },
    );
  });

  it("given no session > then it skips instead of writing to nobody", async () => {
    const { patch, deps } = build({ getSession: async () => null });

    await expect(syncUserLocale("th", deps as never)).resolves.toBe(false);
    expect(patch).not.toHaveBeenCalled();
  });

  it("given no API url > then it skips rather than requesting a relative path", async () => {
    const { patch, deps } = build({
      getEnv: () => ({ apiUrl: "", accountDataSource: "api" }),
    });

    await expect(syncUserLocale("th", deps as never)).resolves.toBe(false);
    expect(patch).not.toHaveBeenCalled();
  });

  it("given a failing request > then it resolves false and never throws into the language switch", async () => {
    const patch = vi.fn(async () => {
      throw new Error("offline");
    });
    const { deps } = build({ getClient: async () => ({ patch }) });

    await expect(syncUserLocale("th", deps as never)).resolves.toBe(false);
  });

  it("given the same locale twice on one token > then the second call is deduped", async () => {
    const { patch, deps } = build();

    await syncUserLocale("th", deps as never);
    await syncUserLocale("th", deps as never);

    expect(patch).toHaveBeenCalledTimes(1);
  });

  it("given a different token > then it re-sends even for an unchanged locale", async () => {
    // The sign-in case. A new member's document may hold no locale at all, so a
    // locale-only dedupe would leave them on English forever.
    const { patch, deps } = build();
    await syncUserLocale("th", deps as never);

    const next = build({
      getSession: async () => ({ access_token: "token-b", _id: "account-b" }),
      getClient: async () => ({ patch }),
    });
    await syncUserLocale("th", next.deps as never);

    expect(patch).toHaveBeenCalledTimes(2);
  });
});
