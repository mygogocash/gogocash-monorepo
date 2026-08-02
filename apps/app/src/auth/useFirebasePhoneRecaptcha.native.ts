import { useCallback } from "react";

import type { PhoneOtpConfirmation } from "@mobile/auth/firebasePhoneAuth";
import { sendNativePhoneOtp } from "@mobile/auth/nativePhoneAuth";

/**
 * Native phone OTP goes through @react-native-firebase/auth. Play Integrity is
 * preferred; sendNativePhoneOtp falls back to the browser reCAPTCHA flow when
 * attestation fails (sideloaded APKs / Seeker). recaptchaModal stays null —
 * RNFB owns the browser challenge, unlike the web DOM verifier.
 */
export function useFirebasePhoneRecaptcha() {
  const sendPhoneOtpWithRecaptcha = useCallback(
    async (phoneE164: string): Promise<PhoneOtpConfirmation> => sendNativePhoneOtp(phoneE164),
    []
  );

  return { sendPhoneOtpWithRecaptcha, recaptchaModal: null };
}
