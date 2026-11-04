import { describe, expect, it } from "vitest";

import {
  FIREBASE_NOT_CONFIGURED_CODE,
  NATIVE_FIREBASE_AUTH_UNAVAILABLE_CODE,
  isOtpCodeError,
  isOtpCodeExpiredError,
  isOtpInvalidCodeError,
  isUserCancelledAuthError,
  nativeFirebaseAuthUnavailableContext,
  nativeFirebaseAuthUnavailableReason,
  phoneAuthExceptionFingerprint,
  sendErrorCopy,
  toExpectedPhoneAuthOutcome,
  toSendErrorKind,
  type PhoneAuthOperationStep,
} from "@mobile/auth/authSendErrorKind";
import { FirebaseLoginExchangeError } from "@mobile/auth/firebaseLogin";
import { authSendErrorMessages } from "@mobile/i18n/toastMessages";

function firebaseError(code: string) {
  return Object.assign(new Error(code), { code });
}

describe("toSendErrorKind", () => {
  it("given auth/too-many-requests > then maps to rate-limit", () => {
    expect(toSendErrorKind(firebaseError("auth/too-many-requests"))).toBe("rate-limit");
    expect(sendErrorCopy["rate-limit"]).toBe(authSendErrorMessages.rateLimit);
  });

  // #1187 — "Firebase: Error (auth/error-code:-39)." is Firebase's SMS
  // anti-abuse / regional-suspension status, which the web SDK has no message
  // template for. It reached users as the generic request-failed toast.
  it("given Firebase SMS quota / carrier suspension > then maps to sms-unavailable", () => {
    expect(toSendErrorKind(firebaseError("auth/error-code:-39"))).toBe(
      "sms-unavailable",
    );
    expect(toSendErrorKind(firebaseError("auth/quota-exceeded"))).toBe(
      "sms-unavailable",
    );
    // Native SDKs carry the same status in the message instead of the code.
    expect(
      toSendErrorKind(
        new Error("An internal error has occurred. [ Error Code: 39 ]"),
      ),
    ).toBe("sms-unavailable");
    expect(
      toSendErrorKind(new Error("Firebase: Error (auth/error-code:-39).")),
    ).toBe("sms-unavailable");
    expect(sendErrorCopy["sms-unavailable"]).toBe(
      authSendErrorMessages.smsUnavailable,
    );
  });

  it("given an explicit rate limit > then it stays rate-limit, not sms-unavailable", () => {
    expect(toSendErrorKind(firebaseError("auth/too-many-requests"))).toBe(
      "rate-limit",
    );
  });

  it("given reCAPTCHA, Play Integrity, and domain failures > then maps to security-check", () => {
    for (const code of [
      "auth/invalid-app-credential",
      "auth/captcha-check-failed",
      "auth/missing-recaptcha-token",
      "auth/unauthorized-domain",
      // Sideloaded / Seeker DICE attestation failures surface as these codes.
      "auth/app-not-authorized",
      "auth/missing-client-identifier",
      // Browser-key referrer lockdown rejecting native JS SDK (empty Referer).
      "auth/requests-from-referer-<empty>-are-blocked",
    ]) {
      expect(toSendErrorKind(firebaseError(code))).toBe("security-check");
    }
    expect(
      toSendErrorKind(
        new Error(
          "This app is not authorized to use Firebase Authentication. [ Invalid app info in play_integrity_token ]"
        )
      )
    ).toBe("security-check");
    expect(
      toSendErrorKind(
        new Error(
          "Firebase: Error (auth/requests-from-referer-<empty>-are-blocked.).",
        ),
      ),
    ).toBe("security-check");
    expect(sendErrorCopy["security-check"]).toBe(authSendErrorMessages.securityCheck);
  });

  it("given auth/invalid-phone-number > then maps to invalid-phone", () => {
    expect(toSendErrorKind(firebaseError("auth/invalid-phone-number"))).toBe("invalid-phone");
    expect(sendErrorCopy["invalid-phone"]).toBe(authSendErrorMessages.invalidPhone);
  });

  it("uses actionable copy for an unlinked phone", () => {
    expect(sendErrorCopy["unlinked-phone"]).toBe(authSendErrorMessages.unlinkedPhone);
  });

  it("given Firebase is not configured > then maps to not-configured", () => {
    expect(toSendErrorKind(firebaseError(FIREBASE_NOT_CONFIGURED_CODE))).toBe("not-configured");
    expect(
      toSendErrorKind(new Error("Firebase is not configured — set the EXPO_PUBLIC_FIREBASE_* env values."))
    ).toBe("not-configured");
    expect(sendErrorCopy["not-configured"]).toBe(authSendErrorMessages.notConfigured);
  });

  it("given missing initial state / partitioned storage > then maps to redirect-state (#990)", () => {
    expect(
      toSendErrorKind(new Error("Unable to process request due to missing initial state.")),
    ).toBe("redirect-state");
    expect(toSendErrorKind(new Error("storage-partitioned helper page"))).toBe(
      "redirect-state",
    );
    expect(sendErrorCopy["redirect-state"]).toBe(authSendErrorMessages.redirectStateLost);
  });

  it("given an unknown error > then maps to generic request-failed copy", () => {
    expect(toSendErrorKind(new Error("network"))).toBe("generic");
    expect(sendErrorCopy.generic).toBe(authSendErrorMessages.generic);
  });

  /*
   * #1782 — this used to fall through to `generic` ("Could not complete the
   * request. Please try again."), which is the one instruction that cannot work:
   * the native module is absent from this binary, there is no web-SDK fallback on
   * native, and no amount of retrying changes either fact. Distinct from
   * `not-configured`, which IS a transient.
   */
  it("given the native phone-auth module is unavailable > then maps to native-sdk-unavailable", () => {
    expect(
      toSendErrorKind(firebaseError(NATIVE_FIREBASE_AUTH_UNAVAILABLE_CODE)),
    ).toBe("native-sdk-unavailable");
    expect(sendErrorCopy["native-sdk-unavailable"]).toBe(
      authSendErrorMessages.nativePhoneUnavailable,
    );
    /*
     * The copy must name a remedy that can actually work. An earlier version
     * said "Sign in with Google" — false, because native Google mints its
     * credential through the same RNFB lookup (nativeGoogleAuth) and dies on the
     * same binary, after the member has completed the account picker. On an
     * affected build no native method works, so an app update is the only honest
     * remedy, and the Google button is hidden rather than left to contradict it.
     */
    expect(sendErrorCopy["native-sdk-unavailable"]).toMatch(/update/i);
    expect(sendErrorCopy["native-sdk-unavailable"]).not.toMatch(/Google/);
    // Distinct from `not-configured`, which IS a transient worth waiting out.
    expect(sendErrorCopy["native-sdk-unavailable"]).not.toBe(
      sendErrorCopy["not-configured"],
    );
  });
});

/*
 * #1782 — the capture sites passed only feature/step, so an absent native module,
 * a blocked reCAPTCHA domain and a dead token exchange all grouped on the same
 * minified frame and PostHog titled the issue "Error". These names are what make
 * each one separately resolvable.
 */
describe("phoneAuthExceptionFingerprint", () => {
  it("names the step and the classified kind", () => {
    expect(
      phoneAuthExceptionFingerprint(
        "send",
        toSendErrorKind(firebaseError(NATIVE_FIREBASE_AUTH_UNAVAILABLE_CODE)),
      ),
    ).toBe("phone_otp_send_failed:native-sdk-unavailable");
    expect(
      phoneAuthExceptionFingerprint(
        "exchange",
        toSendErrorKind(new Error("exchange died")),
      ),
    ).toBe("phone_otp_exchange_failed:generic");
  });

  it("stays inside the exception-key safe-token budget for every step and kind", () => {
    // exceptionIdentityKey drops a fingerprint that fails this pattern, which
    // would silently restore the minified-frame grouping this fixes.
    const safeToken = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/;
    const steps: PhoneAuthOperationStep[] = [
      "send",
      "confirm",
      "exchange",
      "persist",
    ];
    for (const step of steps) {
      for (const kind of Object.keys(sendErrorCopy)) {
        expect(`phone_otp_${step}_failed:${kind}`).toMatch(safeToken);
      }
    }
  });
});

describe("nativeFirebaseAuthUnavailableReason", () => {
  it("reads a known reason and rejects anything else", () => {
    expect(
      nativeFirebaseAuthUnavailableReason(
        Object.assign(new Error("x"), { reason: "module-missing" }),
      ),
    ).toBe("module-missing");
    expect(
      nativeFirebaseAuthUnavailableReason(
        Object.assign(new Error("x"), { reason: "default-app-missing" }),
      ),
    ).toBe("default-app-missing");
    // Never let caller-supplied text become an Error Tracking property.
    expect(
      nativeFirebaseAuthUnavailableReason(
        Object.assign(new Error("x"), { reason: "whatever the provider said" }),
      ),
    ).toBeNull();
    expect(nativeFirebaseAuthUnavailableReason(new Error("x"))).toBeNull();
    expect(nativeFirebaseAuthUnavailableReason(null)).toBeNull();
  });

  // Spread unconditionally at every capture site, so the empty case has to be
  // an empty object and not `{ reason: undefined }` — a null property would
  // reach PostHog as a real breakdown value.
  it("contributes a property only when the reason is ours", () => {
    expect(
      nativeFirebaseAuthUnavailableContext(
        Object.assign(new Error("x"), { reason: "default-app-missing" }),
      ),
    ).toEqual({ reason: "default-app-missing" });
    expect(nativeFirebaseAuthUnavailableContext(new Error("x"))).toEqual({});
    expect(
      Object.hasOwn(nativeFirebaseAuthUnavailableContext(new Error("x")), "reason"),
    ).toBe(false);
  });
});

describe("toExpectedPhoneAuthOutcome", () => {
  it("classifies invalid phone send and invalid/expired OTP confirmation as expected outcomes", () => {
    expect(
      toExpectedPhoneAuthOutcome(
        firebaseError("auth/invalid-phone-number"),
        "send",
      ),
    ).toBe("invalid-phone");
    expect(
      toExpectedPhoneAuthOutcome(
        firebaseError("auth/invalid-verification-code"),
        "confirm",
      ),
    ).toBe("code");
    expect(
      toExpectedPhoneAuthOutcome(
        firebaseError("auth/code-expired"),
        "confirm",
      ),
    ).toBe("code-expired");
  });

  // #1283 — Firebase throws `auth/session-expired` (not only the documented
  // `auth/code-expired`) when the ConfirmationResult's verification session
  // outlives its window. Both carry "The sms code has expired. Please re-send
  // the verification code to try again."; recognising only one of them filed a
  // production Error Tracking issue for an ordinary slow-typing member.
  it.each(["auth/code-expired", "auth/session-expired"])(
    "treats %s as the expired-SMS outcome, not an exception",
    (code) => {
      expect(isOtpCodeExpiredError(firebaseError(code))).toBe(true);
      expect(isOtpInvalidCodeError(firebaseError(code))).toBe(false);
      expect(toExpectedPhoneAuthOutcome(firebaseError(code), "confirm")).toBe(
        "code-expired",
      );
    },
  );

  // The expired pair must stay distinct from a wrong/missing code: expired means
  // Resend, invalid means retype. Collapsing them would show the wrong remedy.
  it("keeps session-expired out of the invalid-code bucket while staying an OTP error", () => {
    expect(isOtpCodeError(firebaseError("auth/session-expired"))).toBe(true);
    expect(
      toExpectedPhoneAuthOutcome(
        firebaseError("auth/invalid-verification-code"),
        "confirm",
      ),
    ).toBe("code");
  });

  // A session that expired anywhere other than code confirmation is still a
  // real exception — the guard above must not widen into the exchange/persist
  // steps, where an expired session means our own token handling failed.
  it("leaves session-expired on the exception path outside the confirm step", () => {
    for (const step of ["send", "exchange", "persist"] as const) {
      expect(
        toExpectedPhoneAuthOutcome(firebaseError("auth/session-expired"), step),
      ).toBeNull();
    }
  });

  // #1187 — provider-side SMS refusals must leave Error Tracking (there is no
  // defect to fix) while still emitting login_failed for funnel monitoring.
  it("classifies a send-step SMS quota refusal as an expected outcome", () => {
    expect(
      toExpectedPhoneAuthOutcome(firebaseError("auth/error-code:-39"), "send"),
    ).toBe("sms-unavailable");
  });

  it("keeps the same code on the exception path outside the send step", () => {
    expect(
      toExpectedPhoneAuthOutcome(
        firebaseError("auth/error-code:-39"),
        "confirm",
      ),
    ).toBeNull();
    expect(
      toExpectedPhoneAuthOutcome(
        firebaseError("auth/error-code:-39"),
        "exchange",
      ),
    ).toBeNull();
  });

  it("treats Play Integrity and SMS rate-limit refusals as expected on send", () => {
    expect(
      toExpectedPhoneAuthOutcome(
        firebaseError("auth/missing-client-identifier"),
        "send",
      ),
    ).toBe("security-check");
    expect(
      toExpectedPhoneAuthOutcome(firebaseError("auth/too-many-requests"), "send"),
    ).toBe("rate-limit");
  });

    it("keeps unexpected Firebase and downstream failures on the exception path", () => {
    expect(
      toExpectedPhoneAuthOutcome(firebaseError("auth/internal-error"), "send"),
    ).toBeNull();
    expect(
      toExpectedPhoneAuthOutcome(
        firebaseError("auth/invalid-verification-code"),
        "exchange",
      ),
    ).toBeNull();
    expect(
      toExpectedPhoneAuthOutcome(new Error("storage unavailable"), "persist"),
    ).toBeNull();
  });
});

// Founder decision (2026-10-23, option B): a phone that lost its connection
// mid sign-in is not a defect to fix, so it leaves Error Tracking. login_failed
// still counts it. A server that answered with an error stays an exception.
describe("toExpectedPhoneAuthOutcome — the member's connection dropped", () => {
  it.each(["send", "confirm", "exchange"] as const)(
    "given Firebase could not reach its servers at %s > then it is an expected network outcome",
    (step) => {
      expect(
        toExpectedPhoneAuthOutcome(
          firebaseError("auth/network-request-failed"),
          step,
        ),
      ).toBe("network");
    },
  );

  it("given the sign-in exchange never reached the API (status 0) > then it is an expected network outcome", () => {
    const transport = new FirebaseLoginExchangeError("service-unavailable", 0, {
      cause: new TypeError("Network request failed"),
    });
    expect(toExpectedPhoneAuthOutcome(transport, "exchange")).toBe("network");
  });

  it.each([429, 500, 503])(
    "given the API answered the exchange with %i > then it stays an exception",
    (status) => {
      expect(
        toExpectedPhoneAuthOutcome(
          new FirebaseLoginExchangeError("service-unavailable", status),
          "exchange",
        ),
      ).toBeNull();
    },
  );

  it("given a network code while saving the session on the phone > then it stays an exception", () => {
    expect(
      toExpectedPhoneAuthOutcome(
        firebaseError("auth/network-request-failed"),
        "persist",
      ),
    ).toBeNull();
  });
});

describe("isUserCancelledAuthError", () => {
  it("given a popup-closed-by-user code object > then true", () => {
    expect(isUserCancelledAuthError({ code: "auth/popup-closed-by-user" })).toBe(
      true,
    );
  });

  it("given a cancelled-popup-request code object > then true", () => {
    expect(
      isUserCancelledAuthError({ code: "auth/cancelled-popup-request" }),
    ).toBe(true);
  });

  it("given the code embedded in the message only > then true", () => {
    expect(isUserCancelledAuthError(new Error("auth/popup-closed-by-user"))).toBe(
      true,
    );
    expect(
      isUserCancelledAuthError(new Error("auth/cancelled-popup-request")),
    ).toBe(true);
  });

  it("given an unrelated auth code > then false", () => {
    expect(isUserCancelledAuthError({ code: "auth/wrong-password" })).toBe(false);
  });

  it("given null > then false", () => {
    expect(isUserCancelledAuthError(null)).toBe(false);
  });
});
