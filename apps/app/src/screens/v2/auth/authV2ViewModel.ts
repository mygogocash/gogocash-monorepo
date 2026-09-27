import type { ReactNode, RefObject } from "react";
import type { ScrollView } from "react-native";

import type { webAuthPage } from "@mobile/design/webDesignParity";

import type { AuthEmailStepV2Props } from "./AuthEmailStepV2";
import type { AuthOtpStepV2Props } from "./AuthOtpStepV2";
import type { AuthPhoneStepV2Props } from "./AuthPhoneStepV2";

/*
 * The one contract between CustomerAuthScreen and the v2 sign-in view.
 *
 * Types only. CustomerAuthScreen fills this from values and handlers it
 * already owns (state, derived flags, handlers, the same display expressions
 * its legacy JSX uses) and hands it to CustomerAuthV2View in a single gated
 * early return. The view never decides whether anything is enabled, never
 * talks to an auth provider, and never navigates: every rule stays in the
 * screen, so sign-in behaves identically in both presentations.
 */

export type AuthV2Provider = (typeof webAuthPage.socialProviders)[number];

export type AuthV2Phase = "phone" | "otp" | "email";

export type CustomerAuthV2ViewModel = {
  mode: "login" | "register";
  /** Translated screen title ("Sign in" / "Sign up"); names the form landmark. */
  title: string;
  phase: AuthV2Phase;
  isMobileShell: boolean;
  /** The page scroll the native consent focus measures the privacy row against. */
  pageScrollRef: RefObject<ScrollView | null>;
  banners: {
    /** English catalogue keys; the view translates them. */
    lineNotice: { title: string; body: string } | null;
    /** English catalogue keys; the view translates them. */
    providerError: { title: string; body: string } | null;
    onDismissProviderError(): void;
    mockSignIn: { available: boolean; busy: boolean; onPress(): void };
  };
  phone: AuthPhoneStepV2Props;
  /** The view decides keyboard focus (it opens the keypad on the code step). */
  otp: Omit<AuthOtpStepV2Props, "autoFocus">;
  email: AuthEmailStepV2Props;
  providers: {
    /** Already resolved and ordered by the screen (iOS puts Apple first). */
    list: readonly AuthV2Provider[];
    /** Translated divider label ("Other ways to sign in"). */
    dividerText: string;
    onPress(provider: AuthV2Provider): void;
    /** Refused until consent is given: still pressable, so the tap can explain. */
    blocked: boolean;
    blockedHint: string | undefined;
    /** Inert: an auth call is in flight. */
    disabled: boolean;
    busyProviderId: string | null;
    renderIcon(provider: AuthV2Provider): ReactNode;
  } | null;
  shell: {
    showLegacyBottomNav: boolean;
    bottomInset: number;
    /** Must render: native phone sign-in presents its reCAPTCHA through it. */
    recaptchaModal: ReactNode;
  };
};
