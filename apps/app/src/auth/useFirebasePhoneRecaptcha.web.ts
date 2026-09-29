import { useCallback, useEffect, useRef } from "react";

import type {
  PhoneOtpConfirmation,
  PhoneOtpRecaptchaOwner,
} from "@mobile/auth/firebasePhoneAuth";
import {
  loadFirebasePhoneAuth,
  type FirebasePhoneAuthModule,
} from "@mobile/auth/loadFirebaseAuth";

// firebasePhoneAuth pulls in the Firebase JS SDK, so it loads on mount instead
// of through a static import (which would put the SDK in the web entry chunk).
// The resolved module is kept so send and unmount stay synchronous afterwards.
let loadedPhoneAuth: FirebasePhoneAuthModule | null = null;

async function ensureFirebasePhoneAuth(): Promise<FirebasePhoneAuthModule> {
  if (!loadedPhoneAuth) {
    loadedPhoneAuth = await loadFirebasePhoneAuth();
  }
  return loadedPhoneAuth;
}

/** Web passthrough — invisible DOM reCAPTCHA lives in firebasePhoneAuth. */
export function useFirebasePhoneRecaptcha() {
  const recaptchaOwner = useRef<PhoneOtpRecaptchaOwner>({}).current;
  const sendPhoneOtpWithRecaptcha = useCallback(
    (phoneE164: string): Promise<PhoneOtpConfirmation> => {
      // Once the mount warm has loaded the module, send starts synchronously
      // inside the tap handler, exactly as it did with a static import.
      if (loadedPhoneAuth) {
        return loadedPhoneAuth.sendPhoneOtp(phoneE164, undefined, recaptchaOwner);
      }
      return ensureFirebasePhoneAuth().then(({ sendPhoneOtp }) =>
        sendPhoneOtp(phoneE164, undefined, recaptchaOwner),
      );
    },
    [recaptchaOwner],
  );

  useEffect(() => {
    let mounted = true;
    void ensureFirebasePhoneAuth().then(
      (phoneAuth) => {
        if (mounted) {
          phoneAuth.warmPhoneOtpRecaptcha(recaptchaOwner);
        }
      },
      () => {
        // Warm is best effort; send loads the module again and reports errors.
      },
    );
    return () => {
      mounted = false;
      if (loadedPhoneAuth) {
        loadedPhoneAuth.clearPhoneOtpRecaptcha(recaptchaOwner);
        return;
      }
      // Unmounted before the module resolved: a send may still be in flight,
      // so clear whatever this owner created once the module is available.
      void ensureFirebasePhoneAuth().then(
        (phoneAuth) => phoneAuth.clearPhoneOtpRecaptcha(recaptchaOwner),
        () => undefined,
      );
    };
  }, [recaptchaOwner]);

  return { sendPhoneOtpWithRecaptcha, recaptchaModal: null };
}
