import { describe, expect, it, vi } from "vitest";

import {
  EMAIL_CHANGE_ERROR_COPY,
  linkEmailPassword,
  proveCurrentEmail,
} from "@mobile/auth/emailLink";
import { linkFirebaseSocialAccount } from "@mobile/auth/socialLinkClient";

/*
 * #4417: the add routes' answers that ask for step 1 or for support, and the
 * proof on the retry, on today's clients. With no proof the body is exactly
 * today's (both switches off).
 */

type Reply = { status: number; body: unknown };

function fakeFetch(replies: Reply[]) {
  const bodies: unknown[] = [];
  const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
    bodies.push(init?.body ? JSON.parse(String(init.body)) : undefined);
    const reply = replies.shift();
    if (!reply) throw new TypeError("network down");
    return {
      json: async () => reply.body,
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
    } as unknown as Response;
  });
  return { bodies, fetchImpl: fetchImpl as unknown as typeof fetch };
}

const LINKED = {
  can_unlink: { facebook: false, google: true, line: false, telegram: false },
  links: { facebook: false, google: true, line: false, telegram: false },
};
const BASE = { apiUrl: "https://api.test", backendAccessToken: "backend-jwt" };

describe("Google or Facebook link: step 1 answers (#4417)", () => {
  it("PIN: no proof > the body is exactly { idToken }", async () => {
    const api = fakeFetch([{ body: LINKED, status: 201 }]);
    await linkFirebaseSocialAccount({
      ...BASE,
      fetchImpl: api.fetchImpl,
      idToken: "g-token",
    });
    expect(api.bodies).toEqual([{ idToken: "g-token" }]);
  });

  it("a proof > reauth_proof rides in the body", async () => {
    const api = fakeFetch([{ body: LINKED, status: 201 }]);
    await linkFirebaseSocialAccount({
      ...BASE,
      fetchImpl: api.fetchImpl,
      idToken: "g-token",
      reauthProof: "proof-1",
    });
    expect(api.bodies).toEqual([
      { idToken: "g-token", reauth_proof: "proof-1" },
    ]);
  });

  it.each([
    ["ADD_SIGN_IN_PROOF_REQUIRED", "STEP_UP_REQUIRED"],
    ["SUPPORT_REQUIRED", "SUPPORT_REQUIRED"],
  ])("a 400 %s > SocialLinkError %s", async (code, expected) => {
    const api = fakeFetch([{ body: { code, message: "words" }, status: 400 }]);
    await expect(
      linkFirebaseSocialAccount({
        ...BASE,
        fetchImpl: api.fetchImpl,
        idToken: "g-token",
      }),
    ).rejects.toMatchObject({ code: expected, name: "SocialLinkError" });
  });

  it("PIN: a 400 with another code keeps today's LINK_FAILED", async () => {
    const api = fakeFetch([{ body: { code: "SOMETHING_ELSE" }, status: 400 }]);
    await expect(
      linkFirebaseSocialAccount({
        ...BASE,
        fetchImpl: api.fetchImpl,
        idToken: "g-token",
      }),
    ).rejects.toMatchObject({ code: "LINK_FAILED" });
  });
});

describe("email and password link: step 1 answers (#4417)", () => {
  const input = { ...BASE, firebaseIdToken: "pw-token", tempToken: "tmp-new" };

  it("PIN: no proof > the body is exactly idToken and temp_token", async () => {
    const api = fakeFetch([
      { body: { user: { email: "a@b.co" } }, status: 201 },
    ]);
    await linkEmailPassword({ ...input, fetchImpl: api.fetchImpl });
    expect(api.bodies).toEqual([
      { idToken: "pw-token", temp_token: "tmp-new" },
    ]);
  });

  it("a proof > reauth_proof rides in the body", async () => {
    const api = fakeFetch([
      { body: { user: { email: "a@b.co" } }, status: 201 },
    ]);
    await linkEmailPassword({
      ...input,
      fetchImpl: api.fetchImpl,
      reauthProof: "proof-1",
    });
    expect(api.bodies).toEqual([
      { idToken: "pw-token", reauth_proof: "proof-1", temp_token: "tmp-new" },
    ]);
  });

  it.each([["ADD_SIGN_IN_PROOF_REQUIRED"], ["SUPPORT_REQUIRED"]])(
    "a 400 %s > EmailLinkError with that code",
    async (code) => {
      const api = fakeFetch([
        { body: { code, message: "words" }, status: 400 },
      ]);
      await expect(
        linkEmailPassword({ ...input, fetchImpl: api.fetchImpl }),
      ).rejects.toMatchObject({ code, name: "EmailLinkError" });
    },
  );
});

describe("email change step 1 under the switch (#4417)", () => {
  it.each([["SUPPORT_REQUIRED"], ["PROOF_METHOD_NOT_AVAILABLE"]])(
    "POST /auth/reauth/email answering %s keeps the code and has its words",
    async (code) => {
      const api = fakeFetch([
        { body: { code, message: "words" }, status: 400 },
      ]);
      await expect(
        proveCurrentEmail({
          ...BASE,
          fetchImpl: api.fetchImpl,
          tempToken: "tmp-cur",
        }),
      ).rejects.toMatchObject({ code });
      expect(
        EMAIL_CHANGE_ERROR_COPY[code as keyof typeof EMAIL_CHANGE_ERROR_COPY],
      ).toBe(
        code === "SUPPORT_REQUIRED"
          ? "For your safety, our support team will confirm it's you before you change your email."
          : "This way can't confirm it's you right now. Choose another way.",
      );
    },
  );
});
