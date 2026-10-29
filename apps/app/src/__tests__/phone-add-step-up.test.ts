import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import {
  linkVerifiedPhone,
  PHONE_CHANGE_ERROR_COPY,
} from "@mobile/auth/phoneLink";
import { translateCopy } from "@mobile/i18n/messages";

/* #3670: a first phone's step-up answers and the proof on the retry. */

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

const INPUT = {
  apiUrl: "https://api.test",
  backendAccessToken: "backend-jwt",
  firebaseIdToken: "phone-token",
};

describe("first phone: step-up answers (#3670)", () => {
  it("PIN: no proof > the body is exactly { idToken }", async () => {
    const api = fakeFetch([
      { body: { user: { mobile: "+66812346789" } }, status: 201 },
    ]);
    await linkVerifiedPhone({ ...INPUT, fetchImpl: api.fetchImpl });
    expect(api.bodies).toEqual([{ idToken: "phone-token" }]);
  });

  it("a proof > reauth_proof rides in the body", async () => {
    const api = fakeFetch([
      { body: { user: { mobile: "+66812346789" } }, status: 201 },
    ]);
    await linkVerifiedPhone({
      ...INPUT,
      fetchImpl: api.fetchImpl,
      reauthProof: "proof-1",
    });
    expect(api.bodies).toEqual([
      { idToken: "phone-token", reauth_proof: "proof-1" },
    ]);
  });

  it.each([["ADD_PHONE_PROOF_REQUIRED"], ["SUPPORT_REQUIRED"]])(
    "a 400 %s > PhoneLinkError with that code",
    async (code) => {
      const api = fakeFetch([
        { body: { code, message: "words" }, status: 400 },
      ]);
      await expect(
        linkVerifiedPhone({ ...INPUT, fetchImpl: api.fetchImpl }),
      ).rejects.toMatchObject({
        code,
        name: "PhoneLinkError",
      });
    },
  );

  it("PIN: a 409 with SUPPORT_REQUIRED stays today's PHONE_ALREADY_LINKED", async () => {
    const api = fakeFetch([
      { body: { code: "SUPPORT_REQUIRED" }, status: 409 },
    ]);
    await expect(
      linkVerifiedPhone({ ...INPUT, fetchImpl: api.fetchImpl }),
    ).rejects.toMatchObject({
      code: "PHONE_ALREADY_LINKED",
    });
  });

  it("PIN: CURRENT_PHONE_PROOF_REQUIRED keeps its code", async () => {
    const api = fakeFetch([
      { body: { code: "CURRENT_PHONE_PROOF_REQUIRED" }, status: 400 },
    ]);
    await expect(
      linkVerifiedPhone({ ...INPUT, fetchImpl: api.fetchImpl }),
    ).rejects.toMatchObject({
      code: "CURRENT_PHONE_PROOF_REQUIRED",
    });
  });

  it("the new change-phone lines read in Thai and Vietnamese", () => {
    for (const english of [
      PHONE_CHANGE_ERROR_COPY.ADD_PHONE_PROOF_REQUIRED,
      PHONE_CHANGE_ERROR_COPY.SUPPORT_REQUIRED,
    ]) {
      expect(english).toBeTruthy();
      expect(translateCopy(english, "th"), english).not.toBe(english);
      expect(translateCopy(english, "vi"), english).not.toBe(english);
    }
  });

  it("PIN: the code page asks through the hook's requestProof for phone_add and renders its sheet", () => {
    const source = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../screens/CustomerProfilePhoneScreen.tsx",
      ),
      "utf8",
    );
    expect(source).toMatch(/useAddSignInStepUp\(\)/);
    expect(source).toMatch(
      /stepUp\.requestProof\(\{[^}]*purpose:\s*"phone_add"/,
    );
    expect(source).toMatch(/\{stepUp\.sheet\}/);
    // The hook owns the per-opening resolver; the page never builds its own.
    expect(source).not.toMatch(
      /liveKey|resolveRef|new Promise<string \| null>/,
    );
    expect(source).not.toMatch(/\bconsole\./);
  });
});
