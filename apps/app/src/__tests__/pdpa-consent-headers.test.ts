import { describe, expect, it, vi } from "vitest";

import { exchangeFirebaseIdToken } from "@mobile/auth/firebaseLogin";
import {
  PDPA_CONSENT_ID_HEADER,
  readPdpaConsentHeaders,
} from "@mobile/pdpa/consentHeaders";

/*
 * The whole point of this file is the DEFAULT PARAMETER on
 * `readPdpaConsentHeaders(getConsentId = getOrCreateConsentId)`.
 *
 * Mocked here because the real reader needs SecureStore, which the node lane
 * does not have. The mock is deliberately file-scoped: the existing consent
 * cases in `firebase-login-session.test.ts` all pass their own reader, and
 * mocking storage over there would change what those tests exercise.
 */
vi.mock("@mobile/pdpa/cookieConsentStorage", () => ({
  getOrCreateConsentId: async () => "install-default-reader",
}));

describe("readPdpaConsentHeaders default reader (#1496)", () => {
  /*
   * Every caller in the tree passes `getConsentId` explicitly, which makes the
   * default look like dead code a cleanup would delete. It is not: the five auth
   * transports (firebaseLogin, lineLogin, telegramLogin, telegramMiniApp,
   * minipaySiwe) all forward an OPTIONAL parameter into this helper, so an
   * omitted reader arrives here as `undefined` and the default is what actually
   * resolves the id.
   *
   * Delete the default and all five silently stop sending X-PDPA-Consent-ID —
   * which is exactly the "no ACCOUNT_LINK row, every later money event denied
   * with missing_row" symptom #1496 was filed for. That failure is invisible:
   * authentication still succeeds, because this helper fails closed on purpose.
   */
  it("resolves the per-install id when called with no reader at all", async () => {
    await expect(readPdpaConsentHeaders()).resolves.toEqual({
      [PDPA_CONSENT_ID_HEADER]: "install-default-reader",
    });
  });

  // An explicitly-passed `undefined` is the shape the transports actually
  // produce — they destructure an optional field and hand it straight over. JS
  // applies a default parameter to `undefined`, not only to a missing argument,
  // so this must behave identically to the call above.
  it("treats an explicit undefined the same as an omitted argument", async () => {
    await expect(readPdpaConsentHeaders(undefined)).resolves.toEqual({
      [PDPA_CONSENT_ID_HEADER]: "install-default-reader",
    });
  });

  it("still lets a caller override the default with its own reader", async () => {
    await expect(
      readPdpaConsentHeaders(async () => "install-explicit"),
    ).resolves.toEqual({ [PDPA_CONSENT_ID_HEADER]: "install-explicit" });
  });

  /*
   * The 200-character cap (consentHeaders.ts:4, enforced at :34) had no test
   * anywhere, even though the module comment states the API validates the same
   * boundary before Mongo. Moving it in either direction reproduces #1496's
   * symptom rather than a visible failure: widen it and the API rejects a header
   * the app happily sends, narrow it and the app drops a header the API would
   * have accepted. Both end at a member with a consent decision and no
   * ACCOUNT_LINK row.
   */
  it("accepts an id at exactly the 200-character limit", async () => {
    const atLimit = `c${"a".repeat(199)}`;
    expect(atLimit).toHaveLength(200);
    await expect(readPdpaConsentHeaders(async () => atLimit)).resolves.toEqual({
      [PDPA_CONSENT_ID_HEADER]: atLimit,
    });
  });

  it("drops an id one character over the limit rather than sending it", async () => {
    const overLimit = `c${"a".repeat(200)}`;
    expect(overLimit).toHaveLength(201);
    await expect(
      readPdpaConsentHeaders(async () => overLimit),
    ).resolves.toEqual({});
  });

  /*
   * The concrete claim about the four `exchangeFirebaseIdToken` call sites in
   * CustomerAuthScreen (phone, email, social, resumed redirect). None of them
   * passes `getConsentId`, and #1496 read that as consent never being linked for
   * Firebase sign-ins. It is not: the header goes out regardless, via the
   * default above. Recorded as a test so the next reader of those call sites
   * does not "fix" a path that already works.
   */
  it("sends the consent header for an exchange that passes no reader", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      json: () => Promise.resolve({ token: "backend-jwt" }),
      ok: true,
      status: 200,
    } as unknown as Response);

    await exchangeFirebaseIdToken({
      apiUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      idToken: "firebase-id-token",
    });

    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(
      (init.headers as Record<string, string>)[PDPA_CONSENT_ID_HEADER],
    ).toBe("install-default-reader");
  });
});
