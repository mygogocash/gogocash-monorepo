import { describe, expect, it } from "vitest";

import { resolveMobileSessionFirebaseIds } from "@mobile/auth/session";

/*
 * #3664: the Firebase logins a backend token names, for local correlation
 * only. `firebaseId` is the account's main login; `passwordLoginId` is its
 * current password login, which an email change moves to the new address.
 */

const jwt = (claims: Record<string, unknown>) =>
  `header.${globalThis.btoa(JSON.stringify(claims))}.signature`;

describe("resolveMobileSessionFirebaseIds (#3664)", () => {
  it("given a token with firebaseId and passwordLoginId > then both logins, main first", () => {
    const claims = { firebaseId: "pw-old", passwordLoginId: "pw-new" };
    expect(
      resolveMobileSessionFirebaseIds({ access_token: jwt(claims) }),
    ).toEqual(["pw-old", "pw-new"]);
    expect(
      resolveMobileSessionFirebaseIds({
        accessToken: jwt(claims),
        accountId: null,
      }),
    ).toEqual(["pw-old", "pw-new"]);
  });

  it("given no passwordLoginId, or an empty one > then only firebaseId", () => {
    expect(
      resolveMobileSessionFirebaseIds({
        access_token: jwt({ firebaseId: "fb-1" }),
      }),
    ).toEqual(["fb-1"]);
    expect(
      resolveMobileSessionFirebaseIds({
        access_token: jwt({ firebaseId: "fb-1", passwordLoginId: "" }),
      }),
    ).toEqual(["fb-1"]);
  });

  it("given the same login twice, one of them padded > then it appears once", () => {
    expect(
      resolveMobileSessionFirebaseIds({
        access_token: jwt({ firebaseId: "pw-1", passwordLoginId: " pw-1 " }),
      }),
    ).toEqual(["pw-1"]);
  });

  it("given no session, a token with no claims, or claims of the wrong type > then none", () => {
    expect(resolveMobileSessionFirebaseIds(null)).toEqual([]);
    expect(
      resolveMobileSessionFirebaseIds({ access_token: "backend-jwt" }),
    ).toEqual([]);
    expect(
      resolveMobileSessionFirebaseIds({
        access_token: jwt({ firebaseId: 42, passwordLoginId: null }),
      }),
    ).toEqual([]);
  });
});
