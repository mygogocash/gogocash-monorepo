import { describe, expect, it } from "vitest";

import {
  FIREBASE_NOT_CONFIGURED_CODE,
  isOtpCodeError,
  isOtpCodeExpiredError,
  isOtpInvalidCodeError,
  sendErrorCopy,
  toExpectedPhoneAuthOutcome,
  toSendErrorKind,
} from "@mobile/auth/authSendErrorKind";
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

  it("keeps unexpected Firebase and downstream failures on the exception path", () => {
    expect(
      toExpectedPhoneAuthOutcome(
        firebaseError("auth/network-request-failed"),
        "send",
      ),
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
