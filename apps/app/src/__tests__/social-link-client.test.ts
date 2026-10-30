import { describe, expect, it, vi } from "vitest";

import {
  fetchSocialLinkState,
  linkFirebaseSocialAccount,
  linkLineAccount,
  linkTelegramAccount,
  SocialLinkError,
  unlinkSocialAccount,
} from "@mobile/auth/socialLinkClient";

const API_URL = "https://api.gogocash.test/";
const TOKEN = "backend.jwt.token";

function jsonResponse(body: unknown, status = 200): Response {
  return {
    json: async () => body,
    ok: status >= 200 && status < 300,
    status,
  } as unknown as Response;
}

const LINKED_BODY = {
  can_unlink: { facebook: false, google: true, line: false, telegram: false },
  links: { facebook: false, google: true, line: true, telegram: false },
  sign_in_methods: ["google", "line"],
};

describe("socialLinkClient", () => {
  it("fetchSocialLinkState > given the status payload > then it maps links + canUnlink", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(LINKED_BODY));

    await expect(
      fetchSocialLinkState({
        apiUrl: API_URL,
        backendAccessToken: TOKEN,
        fetchImpl,
      }),
    ).resolves.toEqual({
      canUnlink: { facebook: false, google: true, line: false, telegram: false },
      links: { facebook: false, google: true, line: true, telegram: false },
    });

    const [url, init] = fetchImpl.mock.calls[0];
    // Trailing slash collapsed; the BACKEND JWT authorises the call.
    expect(url).toBe("https://api.gogocash.test/auth/social-links");
    expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("fetchSocialLinkState > given a payload missing fields > then it rejects stale false status", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({}));

    await expect(
      fetchSocialLinkState({ apiUrl: API_URL, backendAccessToken: TOKEN, fetchImpl }),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  });

  it("linkFirebaseSocialAccount > given an id token > then it posts to /auth/link/social", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(LINKED_BODY, 201));

    await linkFirebaseSocialAccount({
      apiUrl: API_URL,
      backendAccessToken: TOKEN,
      fetchImpl,
      idToken: "firebase.id.token",
    });

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.gogocash.test/auth/link/social");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ idToken: "firebase.id.token" });
  });

  it("linkLineAccount > given a LIFF token > then it travels in its own header", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(LINKED_BODY, 201));

    await linkLineAccount({
      apiUrl: API_URL,
      backendAccessToken: TOKEN,
      fetchImpl,
      idLine: "U999",
      lineAccessToken: "line.access.token",
    });

    const [, init] = fetchImpl.mock.calls[0];
    // Authorization is the GoGoCash session on this route, so the LINE token
    // cannot share it.
    expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(init.headers["x-line-access-token"]).toBe("line.access.token");
    expect(JSON.parse(init.body)).toEqual({ id_line: "U999" });
  });

  it("linkLineAccount > given a proof (s3d-2) > then it goes in the body beside id_line, and the LIFF token stays in its header", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(LINKED_BODY, 201));

    await linkLineAccount({
      apiUrl: API_URL,
      backendAccessToken: TOKEN,
      fetchImpl,
      idLine: "U999",
      lineAccessToken: "line.access.token",
      reauthProof: "proof-1",
    });

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.gogocash.test/auth/link/line");
    expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(init.headers["x-line-access-token"]).toBe("line.access.token");
    expect(JSON.parse(init.body)).toEqual({
      id_line: "U999",
      reauth_proof: "proof-1",
    });
  });

  it("linkTelegramAccount > given a widget payload > then it is forwarded unchanged", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(LINKED_BODY, 201));
    const payload = {
      auth_date: 1_700_000_000,
      first_name: "A",
      hash: "abc",
      id: 77,
    };

    await linkTelegramAccount({
      apiUrl: API_URL,
      backendAccessToken: TOKEN,
      fetchImpl,
      payload,
    });

    // Telegram signs the complete payload; appending anything would break the
    // server's HMAC recomputation.
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual(payload);
  });

  it("linkTelegramAccount > given a proof (s3d) > then it goes beside Telegram's fields, which stay as signed", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(LINKED_BODY, 201));
    const payload = {
      auth_date: 1_700_000_000,
      first_name: "A",
      hash: "abc",
      id: 77,
    };

    await linkTelegramAccount({
      apiUrl: API_URL,
      backendAccessToken: TOKEN,
      fetchImpl,
      payload,
      reauthProof: "proof-1",
    });

    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({
      ...payload,
      reauth_proof: "proof-1",
    });
  });

  it("unlinkSocialAccount > given a provider > then it DELETEs that provider", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(LINKED_BODY));

    await unlinkSocialAccount({
      apiUrl: API_URL,
      backendAccessToken: TOKEN,
      fetchImpl,
      provider: "telegram",
    });

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.gogocash.test/auth/link/telegram");
    expect(init.method).toBe("DELETE");
  });

  // Each server code must survive as a DISTINCT client code: the UI shows
  // different copy per refusal, and collapsing them would tell a member "try
  // again" when the real answer is "you cannot remove your last sign-in method".
  it.each([
    ["SOCIAL_LINK_IDENTITY_TAKEN", 409, "IDENTITY_TAKEN"],
    ["SOCIAL_LINK_DIFFERENT_ACCOUNT_LINKED", 409, "DIFFERENT_ACCOUNT_LINKED"],
    ["SOCIAL_LINK_PROVIDER_MISMATCH", 400, "PROVIDER_MISMATCH"],
    ["SOCIAL_UNLINK_LAST_METHOD", 409, "LAST_METHOD"],
    ["SOCIAL_UNLINK_PRIMARY_METHOD", 409, "PRIMARY_METHOD"],
    ["SOCIAL_UNLINK_NOT_LINKED", 400, "NOT_LINKED"],
  ] as const)(
    "given the server code %s > then it maps to %s",
    async (code, status, expected) => {
      const fetchImpl = vi
        .fn()
        .mockResolvedValue(jsonResponse({ code, message: "nope" }, status));

      const attempt = unlinkSocialAccount({
        apiUrl: API_URL,
        backendAccessToken: TOKEN,
        fetchImpl,
        provider: "line",
      });

      await expect(attempt).rejects.toBeInstanceOf(SocialLinkError);
      await expect(attempt).rejects.toMatchObject({ code: expected, status });
    },
  );

  it("given a 409 with no code > then it still refuses rather than reporting success", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({}, 409));

    await expect(
      unlinkSocialAccount({
        apiUrl: API_URL,
        backendAccessToken: TOKEN,
        fetchImpl,
        provider: "line",
      }),
    ).rejects.toMatchObject({ code: "DIFFERENT_ACCOUNT_LINKED" });
  });

  it("given a 401 > then it asks for re-auth", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({}, 401));

    await expect(
      fetchSocialLinkState({ apiUrl: API_URL, backendAccessToken: TOKEN, fetchImpl }),
    ).rejects.toMatchObject({ code: "SESSION_REAUTH_REQUIRED" });
  });

  it("given the network throws > then it reports the provider as unavailable", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("offline"));

    await expect(
      fetchSocialLinkState({ apiUrl: API_URL, backendAccessToken: TOKEN, fetchImpl }),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  });

  it("given an empty session token > then it never reaches the network", async () => {
    const fetchImpl = vi.fn();

    await expect(
      fetchSocialLinkState({ apiUrl: API_URL, backendAccessToken: "  ", fetchImpl }),
    ).rejects.toMatchObject({ code: "SESSION_REAUTH_REQUIRED" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

// #4417: the Google and Facebook link (/auth/link/social), (s3d) the Telegram
// link and (s3d-2) the LINE link can ask for step 1 or for support.
describe("socialLinkClient step-up codes by route (#4417)", () => {
  it.each([
    ["ADD_SIGN_IN_PROOF_REQUIRED", "STEP_UP_REQUIRED"],
    ["SUPPORT_REQUIRED", "SUPPORT_REQUIRED"],
  ] as const)(
    "given %s on the LINE link (s3d-2) > then it asks for %s",
    async (code, expected) => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ code }, 400));

      await expect(
        linkLineAccount({
          apiUrl: API_URL,
          backendAccessToken: TOKEN,
          fetchImpl,
          idLine: "U999",
          lineAccessToken: "line.access.token",
        }),
      ).rejects.toMatchObject({ code: expected, status: 400 });
    },
  );

  it("PIN: a 400 with another code on the LINE link > then it keeps LINK_FAILED", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(jsonResponse({ code: "SOMETHING_ELSE" }, 400));

    await expect(
      linkLineAccount({
        apiUrl: API_URL,
        backendAccessToken: TOKEN,
        fetchImpl,
        idLine: "U999",
        lineAccessToken: "line.access.token",
      }),
    ).rejects.toMatchObject({ code: "LINK_FAILED", status: 400 });
  });

  it.each([
    ["ADD_SIGN_IN_PROOF_REQUIRED", "STEP_UP_REQUIRED"],
    ["SUPPORT_REQUIRED", "SUPPORT_REQUIRED"],
  ] as const)(
    "given %s on the Telegram link (s3d) > then it asks for %s",
    async (code, expected) => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ code }, 400));

      await expect(
        linkTelegramAccount({
          apiUrl: API_URL,
          backendAccessToken: TOKEN,
          fetchImpl,
          payload: {
            auth_date: 1_700_000_000,
            first_name: "A",
            hash: "abc",
            id: 77,
          },
        }),
      ).rejects.toMatchObject({ code: expected, status: 400 });
    },
  );

  it("given ADD_SIGN_IN_PROOF_REQUIRED on the Google or Facebook link > then it asks for step 1", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        jsonResponse({ code: "ADD_SIGN_IN_PROOF_REQUIRED" }, 400),
      );

    await expect(
      linkFirebaseSocialAccount({
        apiUrl: API_URL,
        backendAccessToken: TOKEN,
        fetchImpl,
        idToken: "firebase.id.token",
      }),
    ).rejects.toMatchObject({ code: "STEP_UP_REQUIRED", status: 400 });
  });

  it("given SUPPORT_REQUIRED on the Google or Facebook link > then it shows the support path", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(jsonResponse({ code: "SUPPORT_REQUIRED" }, 400));

    await expect(
      linkFirebaseSocialAccount({
        apiUrl: API_URL,
        backendAccessToken: TOKEN,
        fetchImpl,
        idToken: "firebase.id.token",
      }),
    ).rejects.toMatchObject({ code: "SUPPORT_REQUIRED", status: 400 });
  });
});
