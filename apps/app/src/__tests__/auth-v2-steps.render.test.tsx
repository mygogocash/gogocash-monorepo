import { createRef } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { View } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { webAuthPage } from "@mobile/design/webDesignParity";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import {
  AuthConsentRowsV2,
  type AuthConsentRowsV2Props,
} from "@mobile/screens/v2/auth/AuthConsentRowsV2";
import {
  AuthCountrySheetV2,
  type AuthV2Country,
} from "@mobile/screens/v2/auth/AuthCountrySheetV2";
import {
  AuthEmailStepV2,
  type AuthEmailStepV2Props,
} from "@mobile/screens/v2/auth/AuthEmailStepV2";
import { AuthOtpStepV2, type AuthOtpStepV2Props } from "@mobile/screens/v2/auth/AuthOtpStepV2";
import {
  AuthPhoneStepV2,
  type AuthPhoneStepV2Props,
} from "@mobile/screens/v2/auth/AuthPhoneStepV2";
import { AuthPrimaryButtonV2 } from "@mobile/screens/v2/auth/AuthPrimaryButtonV2";
import { OtpCountdownRing } from "@mobile/screens/v2/auth/OtpCountdownRing";

vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: vi.fn(() => false),
}));

// The harness's reanimated stub has no useAnimatedProps (nothing else animated
// an Svg prop yet); the OTP ring does. Same semantics as the stub's
// useAnimatedStyle: the factory's first result.
vi.mock("react-native-reanimated", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAnimatedProps: (factory: () => unknown) => factory(),
}));

/*
 * v2 sign-in steps (Gojek pattern). Each component is pure presentation: these
 * tests hand in fake values and handlers and assert the accessible surface
 * (roles, names, states), the preserved test IDs, and that every press only
 * reports back through the handler it was given.
 */

const COMBINED_LEGAL_CONSENT_LABEL =
  "I have read and understand Privacy Notice and Terms of Service";
const AGE_LABEL = webAuthPage.ageAttestationLabel;
const THAILAND = webAuthPage.countries[0];
const SINGAPORE = webAuthPage.countries[1];

function consentProps(overrides: Partial<AuthConsentRowsV2Props> = {}): AuthConsentRowsV2Props {
  return {
    privacyAccepted: false,
    onTogglePrivacy: vi.fn(),
    privacyError: false,
    privacyAccessibilityLabel: COMBINED_LEGAL_CONSENT_LABEL,
    privacyFocused: false,
    onPrivacyFocus: vi.fn(),
    onPrivacyBlur: vi.fn(),
    privacyRowRef: createRef<View>(),
    showsAgeRow: true,
    ageAttested: false,
    onToggleAge: vi.fn(),
    ageError: false,
    rowAccessibilityHint: undefined,
    standingHintVisible: false,
    errorVisible: false,
    message: "Tick both boxes above to continue.",
    ...overrides,
  };
}

function phoneProps(overrides: Partial<AuthPhoneStepV2Props> = {}): AuthPhoneStepV2Props {
  return {
    label: "Sign in with Phone Number",
    country: THAILAND,
    countries: webAuthPage.countries,
    countryMenuOpen: false,
    onCountryPress: vi.fn(),
    onCountrySelect: vi.fn(),
    onCountryClose: vi.fn(),
    value: "",
    onChangeText: vi.fn(),
    focused: false,
    onFocus: vi.fn(),
    onBlur: vi.fn(),
    onSubmit: vi.fn(),
    disabled: false,
    errorText: null,
    cooldownLabel: null,
    invalidText: null,
    consent: consentProps(),
    submitLabel: "Sign in",
    canSubmit: false,
    busy: false,
    emailLinkLabel: "Use email instead",
    onEmailPress: vi.fn(),
    ...overrides,
  };
}

function otpProps(overrides: Partial<AuthOtpStepV2Props> = {}): AuthOtpStepV2Props {
  return {
    maskedPhone: "+66 ******6789",
    onChangePhone: vi.fn(),
    value: "",
    onChangeText: vi.fn(),
    disabled: false,
    failureText: null,
    sendErrorText: null,
    sendCooldownLabel: null,
    canResend: false,
    onResend: vi.fn(),
    resendSecondsRemaining: 43,
    resendTotalSeconds: 59,
    resendCountdownLabel: "00:43",
    submitLabel: "Next",
    canSubmit: false,
    busy: false,
    onSubmit: vi.fn(),
    autoFocus: false,
    ...overrides,
  };
}

function emailProps(overrides: Partial<AuthEmailStepV2Props> = {}): AuthEmailStepV2Props {
  return {
    emailMode: "signin",
    email: "",
    onEmailChange: vi.fn(),
    password: "",
    onPasswordChange: vi.fn(),
    disabled: false,
    errorText: null,
    onForgotPassword: vi.fn(),
    resetCooldownLabel: null,
    resetSentMask: null,
    consent: consentProps({ showsAgeRow: false }),
    canSubmit: false,
    busy: false,
    onSubmit: vi.fn(),
    onToggleMode: vi.fn(),
    onUsePhone: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.mocked(useReducedMotion).mockReturnValue(false);
});

describe("AuthPhoneStepV2", () => {
  it("given the phone step > then the field keeps the legacy name and autofill contract", () => {
    render(<AuthPhoneStepV2 {...phoneProps()} />);

    const input = screen.getByRole("textbox", { name: "Phone Number" });
    expect(input.getAttribute("autocomplete")).toBe("tel");
    expect(input.getAttribute("placeholder")).toBe("Phone Number");
    expect(screen.getByText("Sign in with Phone Number")).toBeTruthy();
  });

  it("given typing and focus > then it only reports through the screen's handlers", () => {
    const props = phoneProps();
    render(<AuthPhoneStepV2 {...props} />);
    const input = screen.getByRole("textbox", { name: "Phone Number" });

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "812345678" } });
    fireEvent.blur(input);

    expect(props.onFocus).toHaveBeenCalledTimes(1);
    expect(props.onChangeText).toHaveBeenCalledWith("812345678");
    expect(props.onBlur).toHaveBeenCalledTimes(1);
  });

  it("given the country chip > then it names the country and reports its expanded state", () => {
    const props = phoneProps();
    const view = render(<AuthPhoneStepV2 {...props} />);
    const chipName = `Select Country: ${THAILAND.label} ${THAILAND.dialCode}`;

    const chip = screen.getByRole("button", { name: chipName });
    expect(chip.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(chip);
    expect(props.onCountryPress).toHaveBeenCalledTimes(1);

    view.rerender(<AuthPhoneStepV2 {...props} countryMenuOpen />);
    expect(screen.getByRole("button", { name: chipName }).getAttribute("aria-expanded")).toBe(
      "true",
    );
    // The sheet opens with the same country list and selection.
    expect(screen.getByTestId("auth-v2-country-sheet")).toBeTruthy();
  });

  it("given a value > then the clear button appears and clears through onChangeText", () => {
    const empty = phoneProps();
    const view = render(<AuthPhoneStepV2 {...empty} />);
    expect(screen.queryByRole("button", { name: "Clear phone number" })).toBeNull();

    const filled = phoneProps({ value: "812345678" });
    view.rerender(<AuthPhoneStepV2 {...filled} />);
    fireEvent.click(screen.getByRole("button", { name: "Clear phone number" }));
    expect(filled.onChangeText).toHaveBeenCalledWith("");
  });

  it("given the clear button > then focus goes back to the phone box, ready for the new number", () => {
    const props = phoneProps({ value: "812345678" });
    render(<AuthPhoneStepV2 {...props} />);
    const input = screen.getByRole("textbox", { name: "Phone Number" });
    expect(document.activeElement).not.toBe(input);

    fireEvent.click(screen.getByRole("button", { name: "Clear phone number" }));

    expect(props.onChangeText).toHaveBeenCalledWith("");
    expect(document.activeElement).toBe(input);
    // Focus is reported like a tap on the box, so the underline darkens too.
    expect(props.onFocus).toHaveBeenCalledTimes(1);
  });

  it("given an operation in flight > then the clear button is gone and the field is read-only", () => {
    render(<AuthPhoneStepV2 {...phoneProps({ disabled: true, value: "812345678" })} />);

    expect(screen.queryByRole("button", { name: "Clear phone number" })).toBeNull();
    const input = screen.getByRole("textbox", { name: "Phone Number" }) as HTMLInputElement;
    expect(input.readOnly).toBe(true);
  });

  it("given a send error and a cooldown > then the error is an alert and the lock is a timer", () => {
    render(
      <AuthPhoneStepV2
        {...phoneProps({
          cooldownLabel: "00:30",
          errorText: "Too many attempts. Try again later.",
          invalidText: "Enter a valid phone number.",
        })}
      />,
    );

    expect(screen.getByRole("alert").textContent).toBe("Too many attempts. Try again later.");
    expect(screen.getByRole("timer").textContent).toBe("00:30");
    // The local "invalid number" hint yields to a real send error.
    expect(screen.queryByText("Enter a valid phone number.")).toBeNull();
  });

  it("given only a local validation error > then it shows as an alert", () => {
    render(<AuthPhoneStepV2 {...phoneProps({ invalidText: "Enter a valid phone number." })} />);
    expect(screen.getByRole("alert").textContent).toBe("Enter a valid phone number.");
  });

  it("given a cooldown hiding the invalid-number hint > then the underline is not red either", () => {
    const underline = (overrides: Partial<AuthPhoneStepV2Props>) => {
      const view = render(<AuthPhoneStepV2 {...phoneProps(overrides)} />);
      const field = screen.getByTestId("auth-v2-phone-field");
      const line = {
        color: field.style.borderBottomColor,
        width: field.style.borderBottomWidth,
      };
      view.unmount();
      return line;
    };
    const invalidOnly = underline({ invalidText: "Enter a valid phone number." });
    const cooldownOnly = underline({ cooldownLabel: "00:30" });
    const cooldownOverInvalid = underline({
      cooldownLabel: "00:30",
      invalidText: "Enter a valid phone number.",
    });

    // The hint is hidden behind the timer, so the field reads as the timer does.
    expect(cooldownOverInvalid).toEqual(cooldownOnly);
    // ...while the hint on its own still marks the field.
    expect(invalidOnly).not.toEqual(cooldownOnly);
    expect(invalidOnly.width).toBe("2px");
  });

  it("given large text > then the field and box grow instead of clipping the digits", () => {
    render(<AuthPhoneStepV2 {...phoneProps({ value: "812345678" })} />);
    const field = getComputedStyle(screen.getByTestId("auth-v2-phone-field"));
    const input = getComputedStyle(screen.getByRole("textbox", { name: "Phone Number" }));
    expect(field.minHeight).toBe("52px");
    expect(field.height).not.toBe("52px");
    expect(input.minHeight).toBe("48px");
    expect(input.height).not.toBe("48px");
  });

  it("given the CTA and email link > then each renders and reports its press, and there is no invite code field", () => {
    const props = phoneProps({ canSubmit: true });
    render(<AuthPhoneStepV2 {...props} />);

    // Owner 2026-09-29: no typed invite code on sign-in; it is asked after sign-up.
    expect(screen.queryByRole("textbox", { name: "Your friend's invite code" })).toBeNull();
    expect(screen.queryByText("Have an invite code?")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(props.onSubmit).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Use email instead" }));
    expect(props.onEmailPress).toHaveBeenCalledTimes(1);
  });
});

describe("AuthConsentRowsV2", () => {
  it("given the rows > then the legacy test IDs and one combined checkbox remain", () => {
    render(<AuthConsentRowsV2 {...consentProps()} />);

    expect(screen.getByTestId("legal-consent-row")).toBeTruthy();
    expect(screen.getByTestId("age-attestation-row")).toBeTruthy();
    expect(screen.getByTestId("legal-consent-checkbox-mark")).toBeTruthy();
    const privacy = screen.getByRole("checkbox", { name: COMBINED_LEGAL_CONSENT_LABEL });
    expect(privacy.getAttribute("aria-checked")).toBe("false");
    const age = screen.getByRole("checkbox", { name: AGE_LABEL });
    expect(age.getAttribute("aria-checked")).toBe("false");
  });

  it("given checked state > then aria-checked follows the props", () => {
    render(<AuthConsentRowsV2 {...consentProps({ ageAttested: true, privacyAccepted: true })} />);

    expect(
      screen
        .getByRole("checkbox", { name: COMBINED_LEGAL_CONSENT_LABEL })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.getByRole("checkbox", { name: AGE_LABEL }).getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("given a tap on the checkbox or the row > then consent toggles exactly once per tap", () => {
    const props = consentProps();
    render(<AuthConsentRowsV2 {...props} />);

    fireEvent.click(screen.getByRole("checkbox", { name: COMBINED_LEGAL_CONSENT_LABEL }));
    expect(props.onTogglePrivacy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("legal-consent-row"));
    expect(props.onTogglePrivacy).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("checkbox", { name: AGE_LABEL }));
    expect(props.onToggleAge).toHaveBeenCalledTimes(1);
  });

  it("given the document links > then they point at both notices and never toggle consent", () => {
    const props = consentProps();
    render(<AuthConsentRowsV2 {...props} />);

    const privacyLink = screen.getByRole("link", { name: "Privacy Notice" });
    const termsLink = screen.getByRole("link", { name: "Terms of Service" });
    expect(privacyLink.getAttribute("href")).toBe("/privacy-notice");
    expect(termsLink.getAttribute("href")).toBe("/terms-of-service");
    fireEvent.click(privacyLink);
    fireEvent.click(termsLink);
    expect(props.onTogglePrivacy).not.toHaveBeenCalled();
  });

  it("given focus on the checkbox > then it reports focus and blur to the screen", () => {
    const props = consentProps();
    render(<AuthConsentRowsV2 {...props} />);
    const privacy = screen.getByRole("checkbox", { name: COMBINED_LEGAL_CONSENT_LABEL });

    fireEvent.focus(privacy);
    fireEvent.blur(privacy);
    expect(props.onPrivacyFocus).toHaveBeenCalledTimes(1);
    expect(props.onPrivacyBlur).toHaveBeenCalledTimes(1);
  });

  it("given the standing hint > then it is plain text, not an alert", () => {
    render(<AuthConsentRowsV2 {...consentProps({ standingHintVisible: true })} />);

    const hint = screen.getByTestId("legal-consent-hint");
    expect(hint.textContent).toBe("Tick both boxes above to continue.");
    expect(hint.getAttribute("role")).not.toBe("alert");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("given a refused sign-in > then the message is an alert", () => {
    render(
      <AuthConsentRowsV2
        {...consentProps({ ageError: true, errorVisible: true, privacyError: true })}
      />,
    );

    const error = screen.getByTestId("legal-consent-error");
    expect(error.getAttribute("role")).toBe("alert");
    expect(error.textContent).toBe("Tick both boxes above to continue.");
    expect(screen.queryByTestId("legal-consent-hint")).toBeNull();
  });

  it("given a surface without the age row > then only the privacy row renders", () => {
    render(<AuthConsentRowsV2 {...consentProps({ showsAgeRow: false })} />);
    expect(screen.queryByTestId("age-attestation-row")).toBeNull();
    expect(screen.getByTestId("legal-consent-row")).toBeTruthy();
  });

  it("given the privacy row ref > then it is attached for the consent scroll", () => {
    const privacyRowRef = createRef<View>();
    render(<AuthConsentRowsV2 {...consentProps({ privacyRowRef })} />);
    expect(privacyRowRef.current).not.toBeNull();
  });
});

describe("AuthPrimaryButtonV2", () => {
  it("given it is disabled > then a press does nothing", () => {
    const onPress = vi.fn();
    render(<AuthPrimaryButtonV2 disabled label="Sign in" onPress={onPress} />);

    const button = screen.getByRole("button", { name: "Sign in" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(onPress).not.toHaveBeenCalled();
  });

  it("given it is enabled > then a press reports once", () => {
    const onPress = vi.fn();
    render(<AuthPrimaryButtonV2 disabled={false} label="Sign in" onPress={onPress} />);

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("given it is busy > then the spinner replaces the text and the name stays the label", () => {
    render(<AuthPrimaryButtonV2 busy disabled label="Sign in" onPress={vi.fn()} />);

    const button = screen.getByRole("button", { name: "Sign in" });
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByText("Sign in")).toBeNull();
  });
});

describe("AuthOtpStepV2", () => {
  it("given the OTP step > then the code field keeps the legacy name and one-time-code contract", () => {
    render(<AuthOtpStepV2 {...otpProps()} />);

    const input = screen.getByRole("textbox", { name: "Verification code" });
    expect(input.getAttribute("autocomplete")).toBe("one-time-code");
    expect(input.getAttribute("maxlength")).toBe("6");
    expect(screen.getByRole("heading", { name: "Enter the 6-digit code" })).toBeTruthy();
  });

  it("given a masked number > then it is shown exactly as handed in", () => {
    render(<AuthOtpStepV2 {...otpProps()} />);
    expect(screen.getByText("Sent by SMS to +66 ******6789")).toBeTruthy();
  });

  it("given digits typed > then they go to the screen's handler", () => {
    const props = otpProps();
    render(<AuthOtpStepV2 {...props} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Verification code" }), {
      target: { value: "123" },
    });
    expect(props.onChangeText).toHaveBeenCalledWith("123");
  });

  it("given the resend lock is running > then a hidden ring and a timer replace the resend chip", () => {
    render(<AuthOtpStepV2 {...otpProps()} />);

    const ring = screen.getByTestId("auth-v2-otp-ring");
    expect(ring.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByRole("timer").textContent).toContain("Resend code in 00:43");
    expect(screen.queryByRole("button", { name: "Resend code" })).toBeNull();
  });

  it("given the lock has run out > then the resend chip follows canResend", () => {
    const blocked = otpProps({ canResend: false, resendSecondsRemaining: 0 });
    const view = render(<AuthOtpStepV2 {...blocked} />);

    expect(screen.queryByTestId("auth-v2-otp-ring")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Resend code" }));
    expect(blocked.onResend).not.toHaveBeenCalled();

    const ready = otpProps({ canResend: true, resendSecondsRemaining: 0 });
    view.rerender(<AuthOtpStepV2 {...ready} />);
    fireEvent.click(screen.getByRole("button", { name: "Resend code" }));
    expect(ready.onResend).toHaveBeenCalledTimes(1);
  });

  it("given a wrong code > then the failure is an alert", () => {
    render(
      <AuthOtpStepV2
        {...otpProps({ failureText: "That code is wrong. Check the digits and try again.", value: "123456" })}
      />,
    );
    expect(screen.getByRole("alert").textContent).toBe(
      "That code is wrong. Check the digits and try again.",
    );
  });

  it("given change number and Next > then each reports through its handler", () => {
    const props = otpProps({ canSubmit: true, value: "123456" });
    render(<AuthOtpStepV2 {...props} />);

    fireEvent.click(screen.getByRole("button", { name: "Change phone number" }));
    expect(props.onChangePhone).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(props.onSubmit).toHaveBeenCalledTimes(1);
  });
});

describe("OtpCountdownRing", () => {
  it("given any count > then the ring stays hidden from assistive tech", () => {
    render(<OtpCountdownRing remaining={10} total={59} testID="ring" />);
    const ring = screen.getByTestId("ring");
    expect(ring.getAttribute("aria-hidden")).toBe("true");
  });
});

describe("AuthEmailStepV2", () => {
  it("given sign in > then both fields keep the legacy autofill attributes", () => {
    const props = emailProps();
    render(<AuthEmailStepV2 {...props} />);

    const email = screen.getByLabelText("Email address");
    const password = screen.getByLabelText("Password");
    expect(email.getAttribute("autocomplete")).toBe("email");
    expect(email.getAttribute("inputmode")).toBe("email");
    expect(password.getAttribute("autocomplete")).toBe("current-password");
    expect(password.getAttribute("type")).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: "Forgot password?" }));
    expect(props.onForgotPassword).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(screen.getByTestId("legal-consent-row")).toBeTruthy();
  });

  it("given sign up > then the password asks for a new password", () => {
    render(<AuthEmailStepV2 {...emailProps({ emailMode: "signup" })} />);

    expect(screen.getByLabelText("Password").getAttribute("autocomplete")).toBe("new-password");
    expect(screen.getByRole("button", { name: "Create account" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Forgot password?" })).toBeNull();
  });

  it("given reset with a cooldown and a sent notice > then the timer and panel keep their test IDs", () => {
    render(
      <AuthEmailStepV2
        {...emailProps({
          consent: null,
          emailMode: "reset",
          resetCooldownLabel: "00:42",
          resetSentMask: "k***@example.com",
        })}
      />,
    );

    const timer = screen.getByTestId("reset-email-cooldown-timer");
    expect(timer.getAttribute("role")).toBe("timer");
    expect(timer.textContent).toBe("00:42");
    const panel = screen.getByTestId("reset-email-sent-panel");
    expect(panel.getAttribute("role")).toBe("alert");
    expect(within(panel).getByText("k***@example.com")).toBeTruthy();
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(screen.queryByTestId("legal-consent-row")).toBeNull();
    expect(screen.getByRole("button", { name: "Send reset link" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use phone number instead" })).toBeNull();
  });

  it("given large text > then both fields grow instead of clipping", () => {
    render(<AuthEmailStepV2 {...emailProps()} />);
    for (const name of ["Email address", "Password"]) {
      const input = screen.getByLabelText(name);
      const box = getComputedStyle(input);
      expect(box.minHeight, name).toBe("48px");
      expect(box.height, name).not.toBe("48px");
      const row = getComputedStyle(input.parentElement as HTMLElement);
      expect(row.minHeight, name).toBe("52px");
      expect(row.height, name).not.toBe("52px");
    }
  });

  it("given an error > then it is an alert and the actions report through their handlers", () => {
    const props = emailProps({ canSubmit: true, errorText: "Wrong email or password." });
    render(<AuthEmailStepV2 {...props} />);

    expect(screen.getByRole("alert").textContent).toBe("Wrong email or password.");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(props.onSubmit).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "New to GoGoCash? Create an account" }));
    expect(props.onToggleMode).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Use phone number instead" }));
    expect(props.onUsePhone).toHaveBeenCalledTimes(1);
  });
});

describe("AuthCountrySheetV2", () => {
  function sheet(overrides: Partial<Parameters<typeof AuthCountrySheetV2>[0]> = {}) {
    const props = {
      countries: webAuthPage.countries,
      disabled: false,
      onClose: vi.fn(),
      onSelect: vi.fn<(country: AuthV2Country) => void>(),
      selectedCode: THAILAND.code,
      visible: true,
      ...overrides,
    };
    return { props, view: render(<AuthCountrySheetV2 {...props} />) };
  }

  it("given it is open > then rows are radios in one group, the chosen country checked", () => {
    sheet();

    const group = screen.getByRole("radiogroup", { name: "Select Country" });
    const radios = within(group).getAllByRole("radio");
    expect(radios).toHaveLength(webAuthPage.countries.length);
    const thailand = within(group).getByRole("radio", {
      name: `${THAILAND.label} ${THAILAND.dialCode}`,
    });
    expect(thailand.getAttribute("aria-checked")).toBe("true");
    const singapore = within(group).getByRole("radio", {
      name: `${SINGAPORE.label} ${SINGAPORE.dialCode}`,
    });
    expect(singapore.getAttribute("aria-checked")).toBe("false");
    // The old menu semantics are gone: no menu, no menu items.
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("menuitem")).toBeNull();
  });

  it("given an operation in flight > then every radio reads as disabled", () => {
    sheet({ disabled: true });
    for (const radio of screen.getAllByRole("radio")) {
      expect(radio.getAttribute("aria-disabled")).toBe("true");
    }
  });

  it("given a row press > then it reports that country", () => {
    const { props } = sheet();
    fireEvent.click(
      screen.getByRole("radio", { name: `${SINGAPORE.label} ${SINGAPORE.dialCode}` }),
    );
    expect(props.onSelect).toHaveBeenCalledWith(SINGAPORE);
  });

  it("given a scrim press > then it asks to close", () => {
    const { props } = sheet();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("given the screen's menu ref > then it lands on the panel", () => {
    const panelRef = createRef<View>();
    sheet({ panelRef });
    expect(panelRef.current).not.toBeNull();
  });

  it("given it is closed > then nothing renders", () => {
    sheet({ visible: false });
    expect(screen.queryByTestId("auth-v2-country-sheet")).toBeNull();
  });
});

describe("Reduce Motion", () => {
  it("given Reduce Motion > then every step renders and toggles without motion", () => {
    vi.mocked(useReducedMotion).mockReturnValue(true);
    const consent = consentProps();
    const view = render(<AuthPhoneStepV2 {...phoneProps({ consent, countryMenuOpen: true })} />);
    view.rerender(
      <AuthPhoneStepV2
        {...phoneProps({ consent: { ...consent, privacyAccepted: true }, countryMenuOpen: false })}
      />,
    );
    expect(
      screen
        .getByRole("checkbox", { name: COMBINED_LEGAL_CONSENT_LABEL })
        .getAttribute("aria-checked"),
    ).toBe("true");
    view.unmount();

    const otp = render(<AuthOtpStepV2 {...otpProps()} />);
    otp.rerender(<AuthOtpStepV2 {...otpProps({ resendSecondsRemaining: 42, value: "1" })} />);
    expect(screen.getByTestId("auth-v2-otp-ring")).toBeTruthy();
    otp.unmount();

    render(<AuthEmailStepV2 {...emailProps({ emailMode: "signup" })} />);
    expect(screen.getByLabelText("Email address")).toBeTruthy();
  });
});
