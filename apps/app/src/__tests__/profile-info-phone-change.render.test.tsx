import { createElement } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * #3665 change phone on Personal Information (design H): the three steps in
 * one pop-up, beside the change-email pop-up (#3664). Both switches are turned
 * on for this file only; the real switches stay off
 * (design-guide-profile-info-model.test.ts pins them, and
 * design-guide-profile-info.render.test.tsx pins the rows with them off).
 */

const recaptcha = vi.hoisted(() => ({ send: vi.fn() }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

// The sheet owns the phone-code sender; the render suite never loads Firebase.
vi.mock("@mobile/auth/useFirebasePhoneRecaptcha", () => ({
  useFirebasePhoneRecaptcha: () => ({
    recaptchaModal: null,
    sendPhoneOtpWithRecaptcha: recaptcha.send,
  }),
}));

vi.mock(
  "@mobile/screens/guide/profileInfo/profileInfoGuideModel",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@mobile/screens/guide/profileInfo/profileInfoGuideModel")
      >();
    return {
      ...actual,
      PROFILE_INFO_CHANGE_READY: { email: true, phone: true },
    };
  },
);

import type {
  PhoneChangeFlow,
  PhoneChangeOutcome,
} from "@mobile/screens/guide/profileInfo/phoneChangeFlow";
import {
  ProfileInfoGuide,
  type ProfileInfoGuideProps,
} from "@mobile/screens/guide/profileInfo/ProfileInfoGuide";
import type { ProfileInfoPhoneChangeActions } from "@mobile/screens/guide/profileInfo/ProfileInfoPhoneChangeSheet";

const OK: PhoneChangeOutcome = { ok: true };
const TRY_AGAIN =
  "We couldn't change your phone number right now. Please try again.";
/** The device's number was out of date and is now the account's (#3665). */
const REFRESHED: PhoneChangeOutcome = {
  backTo: null,
  message:
    "Your account's phone number was changed since you signed in on this device. This page now shows the current one. Check it, then try again.",
  ok: false,
  refreshed: true,
};

function fakeFlow(overrides: Partial<PhoneChangeFlow> = {}): PhoneChangeFlow {
  return {
    confirmCurrentCode: vi.fn(async () => OK),
    finish: vi.fn(async () => OK),
    sendCurrentCode: vi.fn(async () => OK),
    sendNewCode: vi.fn(async () => OK),
    sentTo: vi.fn(() => "+66 ••• ••• 6789"),
    ...overrides,
  };
}

function actionsWith(flow: PhoneChangeFlow): ProfileInfoPhoneChangeActions {
  return {
    currentPhone: "+66812346789",
    onChanged: vi.fn(),
    onRefreshed: vi.fn(),
    start: vi.fn(() => flow),
  };
}

function baseProps(): ProfileInfoGuideProps {
  return {
    address: {
      address: "99 Rama 1 Road",
      city: "Pathum Wan",
      country: "Thailand",
      state: "Bangkok",
      zip: "10330",
    },
    email: "",
    initial: "S",
    myInfo: { birthdate: "12-05-1994", gender: "", username: "Somchai Jaidee" },
    name: "Somchai Jaidee",
    onAddEmail: vi.fn(),
    onAddPhone: vi.fn(),
    onBack: vi.fn(),
    onCopyUserId: vi.fn(),
    onInvite: vi.fn(),
    onNeedPostcodeLookup: vi.fn(),
    onPrivacy: vi.fn(),
    onSaveAddress: vi.fn().mockResolvedValue(true),
    onSaveMyInfo: vi.fn().mockResolvedValue(true),
    onTerms: vi.fn(),
    onToggleSignIn: vi.fn(),
    password: null,
    phone: "+66812346789",
    photo: { busy: false, onPress: vi.fn(), url: null },
    postcodeLookup: null,
    saving: false,
    signIn: [],
    statusLabel: "GoGoCash User",
    userId: "6704e1b2c3d4e5f6a7b87a91",
  };
}

function renderPage(overrides: Partial<ProfileInfoGuideProps> = {}) {
  const props: ProfileInfoGuideProps = { ...baseProps(), ...overrides };
  render(createElement(ProfileInfoGuide, props));
  return props;
}

/** Settle first: a react-native-web button reads `disabled` from a passive effect (#2219). */
async function press(testID: string) {
  await act(async () => {});
  await act(async () => {
    fireEvent.click(screen.getByTestId(testID));
  });
}

function type(testID: string, value: string) {
  fireEvent.change(screen.getByTestId(testID), { target: { value } });
}

function openSheet() {
  fireEvent.click(
    within(screen.getByTestId("profile-info-phone-row")).getByRole("button", {
      name: "Change phone number",
    }),
  );
}

async function toStep3(flow: PhoneChangeFlow) {
  await press("profile-info-phone-change-send-current");
  type("profile-info-phone-change-current-code", "123456");
  await press("profile-info-phone-change-current-confirm");
  type("profile-info-phone-change-new-number", "063 412 9852");
  await press("profile-info-phone-change-send-new");
  expect(flow.sendNewCode).toHaveBeenCalledWith("063 412 9852");
}

/** Settle first, then read whether the step-1 Confirm button is disabled (#2219). */
async function confirmDisabled(): Promise<boolean> {
  await act(async () => {});
  const button = screen.getByTestId(
    "profile-info-phone-change-current-confirm",
  );
  return button.getAttribute("aria-disabled") === "true";
}

describe("Personal Information · change phone (#3665)", () => {
  it("row > given change actions > then the phone row offers Change and step 1 names the masked number, with this pop-up's code sender", () => {
    const actions = actionsWith(fakeFlow());
    renderPage({ phoneChange: actions });
    openSheet();
    expect(screen.getByTestId("profile-info-phone-change-sheet")).toBeTruthy();
    expect(
      screen.getByText("Step 1 of 3 · Code to your current number"),
    ).toBeTruthy();
    expect(
      screen.getByText("We'll send a code to +66 ••• ••• 6789."),
    ).toBeTruthy();
    expect(actions.start).toHaveBeenCalledWith(recaptcha.send);
  });

  it("PIN: row > given no change actions (test data, or no session) > then no Change button", () => {
    renderPage({ phoneChange: null });
    expect(
      within(screen.getByTestId("profile-info-phone-row")).queryByRole(
        "button",
      ),
    ).toBeNull();
  });

  it("rows > given both change actions > then the phone row opens only the phone pop-up, and the email row keeps its own Change (#3664)", () => {
    const emailStart = vi.fn();
    const phone = actionsWith(fakeFlow());
    renderPage({
      email: "somchai@example.com",
      emailChange: {
        canUsePassword: false,
        currentEmail: "somchai@example.com",
        onChanged: vi.fn(),
        onRefreshed: vi.fn(),
        start: emailStart,
      },
      phoneChange: phone,
    });
    expect(
      within(screen.getByTestId("profile-info-email-row")).getByRole("button", {
        name: "Change email",
      }),
    ).toBeTruthy();
    openSheet();
    expect(screen.getByTestId("profile-info-phone-change-sheet")).toBeTruthy();
    expect(screen.queryByTestId("profile-info-email-change-sheet")).toBeNull();
    expect(emailStart).not.toHaveBeenCalled();
    expect(phone.start).toHaveBeenCalledTimes(1);
  });

  it("step 1 > given the code to the current number > then it confirms and moves to the new number", async () => {
    const flow = fakeFlow();
    renderPage({ phoneChange: actionsWith(flow) });
    openSheet();
    await press("profile-info-phone-change-send-current");
    expect(flow.sendCurrentCode).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText("We sent a verification code to +66 ••• ••• 6789."),
    ).toBeTruthy();
    type("profile-info-phone-change-current-code", "12 34 56");
    await press("profile-info-phone-change-current-confirm");
    expect(flow.confirmCurrentCode).toHaveBeenCalledWith("123456");
    expect(screen.getByText("Step 2 of 3 · New phone number")).toBeTruthy();
  });

  it("step 1 > given a failure the server did not decide > then the step and the code stay, and Confirm tries again without a new code", async () => {
    const confirmCurrentCode = vi
      .fn<PhoneChangeFlow["confirmCurrentCode"]>()
      .mockResolvedValueOnce({ backTo: null, message: TRY_AGAIN, ok: false })
      .mockResolvedValueOnce(OK);
    const flow = fakeFlow({ confirmCurrentCode });
    renderPage({ phoneChange: actionsWith(flow) });
    openSheet();
    await press("profile-info-phone-change-send-current");
    type("profile-info-phone-change-current-code", "123456");
    await press("profile-info-phone-change-current-confirm");
    expect(screen.getByRole("alert").textContent).toBe(TRY_AGAIN);
    expect(
      (
        screen.getByTestId(
          "profile-info-phone-change-current-code",
        ) as HTMLInputElement
      ).value,
    ).toBe("123456");
    await press("profile-info-phone-change-current-confirm");
    expect(confirmCurrentCode).toHaveBeenCalledTimes(2);
    expect(flow.sendCurrentCode).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Step 2 of 3 · New phone number")).toBeTruthy();
  });

  it("step 1 > given no verified phone > then the alert, and Verify Phone opens today's page", async () => {
    const flow = fakeFlow({
      sendCurrentCode: vi.fn(async (): Promise<PhoneChangeOutcome> => ({
        backTo: null,
        message:
          "This account has no verified phone number yet. Verify a number instead.",
        ok: false,
        verifyInstead: true,
      })),
    });
    const props = renderPage({ phoneChange: actionsWith(flow) });
    openSheet();
    await press("profile-info-phone-change-send-current");
    expect(screen.getByRole("alert").textContent).toBe(
      "This account has no verified phone number yet. Verify a number instead.",
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Verify Phone" }));
    });
    expect(props.onAddPhone).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("profile-info-phone-change-sheet")).toBeNull();
  });

  it("steps 2 and 3 > given a new number and its code > then finish gets the code and the pop-up closes", async () => {
    const flow = fakeFlow({ sentTo: vi.fn(() => "+66 ••• ••• 9852") });
    const actions = actionsWith(flow);
    renderPage({ phoneChange: actions });
    openSheet();
    await toStep3(flow);
    expect(
      screen.getByText("Step 3 of 3 · Code to your new number"),
    ).toBeTruthy();
    expect(
      screen.getByText("We sent a verification code to +66 ••• ••• 9852."),
    ).toBeTruthy();
    type("profile-info-phone-change-new-code", "654321");
    await press("profile-info-phone-change-save");
    expect(flow.finish).toHaveBeenCalledWith("654321");
    expect(actions.onChanged).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("profile-info-phone-change-sheet")).toBeNull();
  });

  it("step 3 > given a wrong new number > then Use a different number goes back to step 2 without step 1 again, with the code and the alert cleared", async () => {
    const flow = fakeFlow({
      finish: vi.fn(async (): Promise<PhoneChangeOutcome> => ({
        backTo: null,
        message: TRY_AGAIN,
        ok: false,
      })),
    });
    renderPage({ phoneChange: actionsWith(flow) });
    openSheet();
    await toStep3(flow);
    type("profile-info-phone-change-new-code", "654321");
    await press("profile-info-phone-change-save");
    expect(screen.getByRole("alert").textContent).toBe(TRY_AGAIN);
    fireEvent.click(
      screen.getByRole("button", { name: "Use a different number" }),
    );
    expect(screen.getByText("Step 2 of 3 · New phone number")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(flow.sendCurrentCode).toHaveBeenCalledTimes(1);
    expect(flow.confirmCurrentCode).toHaveBeenCalledTimes(1);
    type("profile-info-phone-change-new-number", "089 123 4567");
    await press("profile-info-phone-change-send-new");
    expect(flow.sendNewCode).toHaveBeenLastCalledWith("089 123 4567");
    expect(
      (
        screen.getByTestId(
          "profile-info-phone-change-new-code",
        ) as HTMLInputElement
      ).value,
    ).toBe("");
  });

  it("step 3 > given a number another account holds > then back to step 2 with the alert", async () => {
    const flow = fakeFlow({
      finish: vi.fn(async (): Promise<PhoneChangeOutcome> => ({
        backTo: "newNumber",
        message:
          "This phone number is already linked to another account. Use a different number.",
        ok: false,
      })),
    });
    renderPage({ phoneChange: actionsWith(flow) });
    openSheet();
    await toStep3(flow);
    type("profile-info-phone-change-new-code", "654321");
    await press("profile-info-phone-change-save");
    expect(screen.getByText("Step 2 of 3 · New phone number")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(
      "This phone number is already linked to another account. Use a different number.",
    );
  });

  it("step 3 > given the step-1 proof ran out > then back to step 1 with the alert", async () => {
    const flow = fakeFlow({
      finish: vi.fn(async (): Promise<PhoneChangeOutcome> => ({
        backTo: "current",
        message:
          "For your security, confirm the code sent to your current number again.",
        ok: false,
      })),
    });
    renderPage({ phoneChange: actionsWith(flow) });
    openSheet();
    await toStep3(flow);
    type("profile-info-phone-change-new-code", "654321");
    await press("profile-info-phone-change-save");
    expect(
      screen.getByText("Step 1 of 3 · Code to your current number"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("profile-info-phone-change-send-current"),
    ).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(
      "For your security, confirm the code sent to your current number again.",
    );
  });

  it("step 1 > given the device's number is not the account's verified number > then Confirm waits for an edit, and the words go when the code is edited", async () => {
    const flow = fakeFlow({
      confirmCurrentCode: vi.fn(async (): Promise<PhoneChangeOutcome> => ({
        backTo: null,
        message:
          "This number is not the verified number on your account. Contact support to change it.",
        ok: false,
      })),
    });
    renderPage({ phoneChange: actionsWith(flow) });
    openSheet();
    await press("profile-info-phone-change-send-current");
    type("profile-info-phone-change-current-code", "123456");
    await press("profile-info-phone-change-current-confirm");
    expect(screen.getByRole("alert").textContent).toBe(
      "This number is not the verified number on your account. Contact support to change it.",
    );
    expect(await confirmDisabled()).toBe(true);
    type("profile-info-phone-change-current-code", "654321");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(await confirmDisabled()).toBe(false);
  });

  it("step 1 > given the device's number was out of date > then the member is told once and the pop-up closes", async () => {
    const actions = actionsWith(
      fakeFlow({ sendCurrentCode: vi.fn(async () => REFRESHED) }),
    );
    renderPage({ phoneChange: actions });
    openSheet();
    await press("profile-info-phone-change-send-current");
    expect(actions.onRefreshed).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("profile-info-phone-change-sheet")).toBeNull();
  });

  it("step 1 > given no verified phone on the account > then Confirm waits for an edit, Verify Phone stays, and editing the code clears both", async () => {
    const flow = fakeFlow({
      confirmCurrentCode: vi.fn(async (): Promise<PhoneChangeOutcome> => ({
        backTo: null,
        message:
          "This account has no verified phone number yet. Verify a number instead.",
        ok: false,
        verifyInstead: true,
      })),
    });
    renderPage({ phoneChange: actionsWith(flow) });
    openSheet();
    await press("profile-info-phone-change-send-current");
    type("profile-info-phone-change-current-code", "123456");
    await press("profile-info-phone-change-current-confirm");
    expect(screen.getByRole("alert").textContent).toBe(
      "This account has no verified phone number yet. Verify a number instead.",
    );
    expect(await confirmDisabled()).toBe(true);
    expect(screen.getByRole("button", { name: "Verify Phone" })).toBeTruthy();
    type("profile-info-phone-change-current-code", "654321");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Verify Phone" })).toBeNull();
    expect(await confirmDisabled()).toBe(false);
  });
});
