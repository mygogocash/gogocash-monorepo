import { describe, expect, it } from "vitest";

import {
  OTP_RATE_LIMIT_COOLDOWN_SECONDS,
  OTP_SECURITY_CHECK_COOLDOWN_SECONDS,
  canAttemptPhoneOtpSend,
  nextOtpSendCooldownSeconds,
} from "@mobile/auth/otpSendCooldown";

describe("otpSendCooldown", () => {
  it("nextOtpSendCooldownSeconds > given rate-limit > then applies 5 minute client gate", () => {
    expect(nextOtpSendCooldownSeconds("rate-limit", 0)).toBe(OTP_RATE_LIMIT_COOLDOWN_SECONDS);
    expect(OTP_RATE_LIMIT_COOLDOWN_SECONDS).toBe(5 * 60);
  });

  // #1187 — Firebase's SMS quota clears on its own clock, so retries only burn
  // more abuse budget; gate it as hard as an explicit rate limit.
  it("nextOtpSendCooldownSeconds > given sms-unavailable > then applies the 5 minute gate", () => {
    expect(nextOtpSendCooldownSeconds("sms-unavailable", 0)).toBe(
      OTP_RATE_LIMIT_COOLDOWN_SECONDS,
    );
    expect(nextOtpSendCooldownSeconds("sms-unavailable", 600)).toBe(600);
  });

  it("nextOtpSendCooldownSeconds > given security-check > then applies a short retry gate", () => {
    expect(nextOtpSendCooldownSeconds("security-check", 0)).toBe(
      OTP_SECURITY_CHECK_COOLDOWN_SECONDS,
    );
    expect(OTP_SECURITY_CHECK_COOLDOWN_SECONDS).toBe(15);
    expect(nextOtpSendCooldownSeconds("security-check", 30)).toBe(30);
  });

  it("nextOtpSendCooldownSeconds > given other errors > then keeps current cooldown", () => {
    expect(nextOtpSendCooldownSeconds("invalid-phone", 12)).toBe(12);
    expect(nextOtpSendCooldownSeconds(null, 0)).toBe(0);
  });

  it("canAttemptPhoneOtpSend > given active cooldown > then false", () => {
    expect(
      canAttemptPhoneOtpSend({
        cooldownSecondsRemaining: 10,
        phoneIsValid: true,
        privacyAccepted: true,
      }),
    ).toBe(false);
  });

  it("canAttemptPhoneOtpSend > given ready phone + consent + no cooldown > then true", () => {
    expect(
      canAttemptPhoneOtpSend({
        cooldownSecondsRemaining: 0,
        phoneIsValid: true,
        privacyAccepted: true,
      }),
    ).toBe(true);
  });

  it("canAttemptPhoneOtpSend > given register without age attestation > then false", () => {
    expect(
      canAttemptPhoneOtpSend({
        ageAttested: false,
        cooldownSecondsRemaining: 0,
        phoneIsValid: true,
        privacyAccepted: true,
      }),
    ).toBe(false);
  });

  it("canAttemptPhoneOtpSend > given register with age attestation > then true", () => {
    expect(
      canAttemptPhoneOtpSend({
        ageAttested: true,
        cooldownSecondsRemaining: 0,
        phoneIsValid: true,
        privacyAccepted: true,
      }),
    ).toBe(true);
  });

  it("canAttemptPhoneOtpSend > given an invalid country-aware phone > then false", () => {
    expect(
      canAttemptPhoneOtpSend({
        cooldownSecondsRemaining: 0,
        phoneIsValid: false,
        privacyAccepted: true,
      }),
    ).toBe(false);
  });

  it("canAttemptPhoneOtpSend > given privacy not accepted > then false", () => {
    expect(
      canAttemptPhoneOtpSend({
        cooldownSecondsRemaining: 0,
        phoneIsValid: true,
        privacyAccepted: false,
      }),
    ).toBe(false);
  });
});
