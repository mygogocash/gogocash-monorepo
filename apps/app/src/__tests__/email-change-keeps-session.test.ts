import { describe, expect, it, vi } from "vitest";

import { changeEmail } from "@mobile/auth/emailLink";
import type { MobileSession } from "@mobile/auth/session";
import { createEmailChangeFlow } from "@mobile/screens/guide/profileInfo/emailChangeFlow";

/*
 * #4430 item 2 (founder decision "other devices"): POST /auth/email/change
 * ends every other session of the account and answers { user, token,
 * refresh_token }. The device that made the change stores the pair and stays
 * signed in. An older API that sends no pair leaves the session as it is.
 */

type Reply = { status: number; body: unknown };

const SESSION: MobileSession = {
  _id: "member-1",
  access_token: "backend-jwt",
  refresh_token: "old-refresh",
};
const OTHER: MobileSession = { _id: "member-2", access_token: "other-jwt" };
const NEW_EMAIL = "new@example.com";

function fakeApi(
  routes: Record<string, Reply[]>,
  onRequest?: (path: string) => void,
) {
  const fetchImpl = vi.fn(async (url: string) => {
    const path = new URL(url).pathname;
    onRequest?.(path);
    const reply = routes[path]?.shift();
    if (!reply) throw new Error(`unexpected request to ${path}`);
    return {
      json: async () => reply.body,
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
    } as unknown as Response;
  });
  return fetchImpl as unknown as typeof fetch;
}

function makeFlow(
  changeBody: unknown,
  onRequest?: (path: string, state: { session: MobileSession | null }) => void,
) {
  const state: { session: MobileSession | null } = { session: { ...SESSION } };
  const store = {
    getSession: vi.fn(async () => state.session),
    updateSessionIfAccessTokenMatches: vi.fn(
      async (accessToken: string, updates: MobileSession) => {
        if (state.session?.access_token !== accessToken) return false;
        state.session = { ...state.session, ...updates };
        return true;
      },
    ),
  };
  const fetchImpl = fakeApi(
    {
      "/auth/reauth/password": [
        { status: 201, body: { reauth_proof: "proof-1" } },
      ],
      "/auth/email/request-otp": [{ status: 201, body: {} }],
      "/auth/email/verify-otp": [
        { status: 200, body: { temp_token: "new-temp" } },
      ],
      "/auth/email/change": [{ status: 201, body: changeBody }],
    },
    (path) => onRequest?.(path, state),
  );
  const flow = createEmailChangeFlow({
    accountDataSource: "backend",
    apiUrl: "https://api.example",
    currentEmail: "somchai@example.com",
    fetchImpl,
    getStore: async () => store,
    owner: { accessToken: "backend-jwt", accountId: "member-1" },
    registerWithEmail: vi.fn(async () => ({ idToken: "new-address-token" })),
    signInWithEmail: vi.fn(async () => ({ idToken: "fresh-password-token" })),
  });
  return { flow, state, store };
}

/** Steps 1 to 3 with the password, as a member does on Personal Information. */
async function changeEmailOnThisDevice(
  flow: ReturnType<typeof makeFlow>["flow"],
) {
  expect(await flow.confirmWithPassword("pw-123456")).toEqual({ ok: true });
  expect(await flow.sendNewCode(NEW_EMAIL)).toEqual({ ok: true });
  return flow.finish("123456", "");
}

describe("email change keeps this device signed in (#4430 item 2)", () => {
  it("changeEmail > given { user, token, refresh_token } > then it returns the email and the trimmed pair", async () => {
    const fetchImpl = fakeApi({
      "/auth/email/change": [
        {
          status: 201,
          body: {
            user: { email: NEW_EMAIL },
            token: " fresh-access ",
            refresh_token: " fresh-refresh ",
          },
        },
      ],
    });

    await expect(
      changeEmail({
        apiUrl: "https://api.example",
        backendAccessToken: "backend-jwt",
        reauthProof: "proof-1",
        tempToken: "new-temp",
        fetchImpl,
      }),
    ).resolves.toEqual({
      email: NEW_EMAIL,
      session: { accessToken: "fresh-access", refreshToken: "fresh-refresh" },
    });
  });

  it("PIN: changeEmail > given no pair > then it returns only the email", async () => {
    const fetchImpl = fakeApi({
      "/auth/email/change": [
        { status: 201, body: { user: { email: NEW_EMAIL } } },
      ],
    });

    await expect(
      changeEmail({
        apiUrl: "https://api.example",
        backendAccessToken: "backend-jwt",
        reauthProof: "proof-1",
        tempToken: "new-temp",
        fetchImpl,
      }),
    ).resolves.toEqual({ email: NEW_EMAIL });
  });

  it("given the change answers a fresh pair > then the session holds it and the new email, so this device stays signed in", async () => {
    const { flow, state, store } = makeFlow({
      user: { email: NEW_EMAIL },
      token: "fresh-access",
      refresh_token: "fresh-refresh",
    });

    expect(await changeEmailOnThisDevice(flow)).toEqual({ ok: true });

    expect(store.updateSessionIfAccessTokenMatches).toHaveBeenLastCalledWith(
      "backend-jwt",
      expect.objectContaining({
        access_token: "fresh-access",
        refresh_token: "fresh-refresh",
      }),
    );
    expect(state.session).toMatchObject({
      _id: "member-1",
      access_token: "fresh-access",
      refresh_token: "fresh-refresh",
      email: NEW_EMAIL,
      has_email_password: true,
    });
  });

  it("PIN: given an older API that sends no pair > then the session keeps its tokens and takes the new email", async () => {
    const { flow, state } = makeFlow({ user: { email: NEW_EMAIL } });

    expect(await changeEmailOnThisDevice(flow)).toEqual({ ok: true });

    expect(state.session).toMatchObject({
      access_token: "backend-jwt",
      refresh_token: "old-refresh",
      email: NEW_EMAIL,
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ["only a token", { token: "fresh-access" }],
    ["only a refresh token", { refresh_token: "fresh-refresh" }],
    ["a blank token", { token: "   ", refresh_token: "fresh-refresh" }],
    ["a token that is not text", { token: 42, refresh_token: "fresh-refresh" }],
    [
      "a blank refresh token",
      { token: "fresh-access", refresh_token: "   " },
    ],
    [
      "a refresh token that is not text",
      { token: "fresh-access", refresh_token: 42 },
    ],
  ])(
    "PIN: given %s > then the stored tokens are not touched",
    async (_name, pair) => {
      const { flow, state } = makeFlow({ user: { email: NEW_EMAIL }, ...pair });

      expect(await changeEmailOnThisDevice(flow)).toEqual({ ok: true });

      expect(state.session).toMatchObject({
        access_token: "backend-jwt",
        refresh_token: "old-refresh",
        email: NEW_EMAIL,
      });
    },
  );

  it("PIN: given another account is signed in when the answer arrives > then that session is not touched", async () => {
    const { flow, state } = makeFlow(
      {
        user: { email: NEW_EMAIL },
        token: "fresh-access",
        refresh_token: "fresh-refresh",
      },
      (path, current) => {
        if (path === "/auth/email/change") current.session = { ...OTHER };
      },
    );

    expect(await changeEmailOnThisDevice(flow)).toEqual({ ok: true });

    expect(state.session).toEqual(OTHER);
  });
});
