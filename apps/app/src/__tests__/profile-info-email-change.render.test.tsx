import { createElement } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * #3664 change email on Personal Information (design H): the three steps in
 * one pop-up. The switch is turned on for this file only; the real switch
 * stays off (design-guide-profile-info-model.test.ts pins it).
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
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
      PROFILE_INFO_CHANGE_READY: { email: true, phone: false },
    };
  },
);

import type {
  EmailChangeFlow,
  EmailChangeOutcome,
} from "@mobile/screens/guide/profileInfo/emailChangeFlow";
import {
  ProfileInfoGuide,
  type ProfileInfoGuideProps,
} from "@mobile/screens/guide/profileInfo/ProfileInfoGuide";
import type { ProfileInfoEmailChangeActions } from "@mobile/screens/guide/profileInfo/ProfileInfoEmailChangeSheet";

const OK: EmailChangeOutcome = { ok: true };

function fakeFlow(overrides: Partial<EmailChangeFlow> = {}): EmailChangeFlow {
  return {
    confirmWithCode: vi.fn(async () => OK),
    confirmWithPassword: vi.fn(async () => OK),
    finish: vi.fn(async () => OK),
    hasPassword: vi.fn(() => false),
    sendCurrentCode: vi.fn(async () => OK),
    sendNewCode: vi.fn(async () => OK),
    ...overrides,
  };
}

function actionsWith(
  flow: EmailChangeFlow,
  canUsePassword = true,
): ProfileInfoEmailChangeActions {
  return {
    canUsePassword,
    currentEmail: "somchai@example.com",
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
    email: "somchai@example.com",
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
    phone: "",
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
    within(screen.getByTestId("profile-info-email-row")).getByRole("button", {
      name: "Change email",
    }),
  );
}

async function toStep3(flow: EmailChangeFlow) {
  await press("profile-info-email-change-send-current");
  type("profile-info-email-change-current-code", "123456");
  await press("profile-info-email-change-current-confirm");
  type("profile-info-email-change-new-email", "new@example.com");
  await press("profile-info-email-change-send-new");
  expect(flow.sendNewCode).toHaveBeenCalledWith("new@example.com");
}

describe("Personal Information · change email (#3664)", () => {
  it("row > given change actions > then the email row offers Change and it opens step 1", () => {
    const actions = actionsWith(fakeFlow());
    renderPage({ emailChange: actions });
    openSheet();
    expect(screen.getByTestId("profile-info-email-change-sheet")).toBeTruthy();
    expect(screen.getByText("Step 1 of 3 · Confirm it's you")).toBeTruthy();
    expect(actions.start).toHaveBeenCalled();
  });

  it("PIN: row > given no change actions (test data, or no session) > then no Change button", () => {
    renderPage({ emailChange: null });
    expect(
      within(screen.getByTestId("profile-info-email-row")).queryByRole(
        "button",
      ),
    ).toBeNull();
  });

  it("step 1 > given the password > then it confirms with it and moves to the new email", async () => {
    const flow = fakeFlow();
    renderPage({ emailChange: actionsWith(flow) });
    openSheet();
    type("profile-info-email-change-password", "secret12");
    await press("profile-info-email-change-password-confirm");
    expect(flow.confirmWithPassword).toHaveBeenCalledWith("secret12");
    expect(screen.getByText("Step 2 of 3 · New email")).toBeTruthy();
  });

  it("step 1 > given a wrong password > then it stays on step 1 with the alert", async () => {
    const flow = fakeFlow({
      confirmWithPassword: vi.fn(async (): Promise<EmailChangeOutcome> => ({
        backTo: null,
        message: "Incorrect password",
        ok: false,
        wrongPassword: true,
      })),
    });
    renderPage({ emailChange: actionsWith(flow) });
    openSheet();
    type("profile-info-email-change-password", "nope");
    await press("profile-info-email-change-password-confirm");
    expect(screen.getByRole("alert").textContent).toBe("Incorrect password");
    expect(screen.getByText("Step 1 of 3 · Confirm it's you")).toBeTruthy();
  });

  it("step 1 > given no password on the account > then only the code to the current email, masked", async () => {
    const flow = fakeFlow();
    renderPage({ emailChange: actionsWith(flow, false) });
    openSheet();
    expect(
      screen.queryByTestId("profile-info-email-change-password"),
    ).toBeNull();
    await press("profile-info-email-change-send-current");
    expect(flow.sendCurrentCode).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText("We sent a 6-digit code to s***@example.com."),
    ).toBeTruthy();
    type("profile-info-email-change-current-code", "12 34 56");
    await press("profile-info-email-change-current-confirm");
    expect(flow.confirmWithCode).toHaveBeenCalledWith("123456");
    expect(screen.getByText("Step 2 of 3 · New email")).toBeTruthy();
  });

  it("step 1 > given a code sent moments ago > then the code box shows with the wait and no alert", async () => {
    const flow = fakeFlow({
      sendCurrentCode: vi.fn(async (): Promise<EmailChangeOutcome> => ({
        backTo: null,
        message:
          "A code was just sent. Wait a moment before asking for another one.",
        ok: false,
        retryAfterSeconds: 42,
      })),
    });
    renderPage({ emailChange: actionsWith(flow, false) });
    openSheet();
    await press("profile-info-email-change-send-current");
    expect(
      screen.getByTestId("profile-info-email-change-current-code"),
    ).toBeTruthy();
    expect(screen.getByText(/Send again in 4[12]s/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("steps 2 and 3 > given a new email and its code > then finish gets the code, the step-1 password stays hidden, and the pop-up closes", async () => {
    const flow = fakeFlow({ hasPassword: vi.fn(() => true) });
    const actions = actionsWith(flow);
    renderPage({ emailChange: actions });
    openSheet();
    type("profile-info-email-change-password", "secret12");
    await press("profile-info-email-change-password-confirm");
    type("profile-info-email-change-new-email", "new@example.com");
    await press("profile-info-email-change-send-new");
    expect(flow.sendNewCode).toHaveBeenCalledWith("new@example.com");
    expect(
      screen.getByText("Step 3 of 3 · Code to your new email"),
    ).toBeTruthy();
    expect(
      screen.getByText("We sent a 6-digit code to n***@example.com."),
    ).toBeTruthy();
    expect(
      screen.queryByTestId("profile-info-email-change-new-password"),
    ).toBeNull();
    type("profile-info-email-change-new-code", "654321");
    await press("profile-info-email-change-save");
    expect(flow.finish).toHaveBeenCalledWith("654321", "");
    expect(actions.onChanged).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("profile-info-email-change-sheet")).toBeNull();
  });

  it("steps 2 and 3 > given step 1 used the password > then step 3 still says the password carries over, with no password box", async () => {
    const flow = fakeFlow({ hasPassword: vi.fn(() => true) });
    renderPage({ emailChange: actionsWith(flow) });
    openSheet();
    type("profile-info-email-change-password", "secret12");
    await press("profile-info-email-change-password-confirm");
    type("profile-info-email-change-new-email", "new@example.com");
    await press("profile-info-email-change-send-new");
    expect(
      screen.getByText("Step 3 of 3 · Code to your new email"),
    ).toBeTruthy();
    expect(
      screen.queryByTestId("profile-info-email-change-new-password"),
    ).toBeNull();
    expect(
      screen.getByText("You'll sign in with your new email and this password."),
    ).toBeTruthy();
  });

  it("step 3 > given a wrong new address > then back to step 2 without step 1 again, with the code and the alert cleared", async () => {
    const flow = fakeFlow({
      finish: vi.fn(async (): Promise<EmailChangeOutcome> => ({
        backTo: null,
        message:
          "That code has expired. Send a new code to your current email.",
        ok: false,
      })),
      hasPassword: vi.fn(() => true),
    });
    renderPage({ emailChange: actionsWith(flow) });
    openSheet();
    type("profile-info-email-change-password", "secret12");
    await press("profile-info-email-change-password-confirm");
    type("profile-info-email-change-new-email", "typo@example.com");
    await press("profile-info-email-change-send-new");
    type("profile-info-email-change-new-code", "654321");
    await press("profile-info-email-change-save");
    expect(screen.getByRole("alert").textContent).toBe(
      "That code has expired. Send a new code to your current email.",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Use a different email" }),
    );
    expect(screen.getByText("Step 2 of 3 · New email")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(flow.sendCurrentCode).not.toHaveBeenCalled();
    expect(flow.confirmWithPassword).toHaveBeenCalledTimes(1);
    type("profile-info-email-change-new-email", "new@example.com");
    await press("profile-info-email-change-send-new");
    expect(flow.sendNewCode).toHaveBeenLastCalledWith("new@example.com");
    expect(
      screen.getByText("Step 3 of 3 · Code to your new email"),
    ).toBeTruthy();
    expect(
      (
        screen.getByTestId(
          "profile-info-email-change-new-code",
        ) as HTMLInputElement
      ).value,
    ).toBe("");
  });

  it("step 3 > given the server needs a password for the new address > then the box appears and finish sends it", async () => {
    const finish = vi
      .fn<EmailChangeFlow["finish"]>()
      .mockResolvedValueOnce({
        backTo: null,
        message:
          "Enter your password again so you can sign in with your new email.",
        needsPassword: true,
        ok: false,
      })
      .mockResolvedValueOnce(OK);
    const flow = fakeFlow({ finish });
    renderPage({ emailChange: actionsWith(flow, false) });
    openSheet();
    await toStep3(flow);
    expect(
      screen.queryByTestId("profile-info-email-change-new-password"),
    ).toBeNull();
    type("profile-info-email-change-new-code", "654321");
    await press("profile-info-email-change-save");
    expect(screen.getByRole("alert").textContent).toBe(
      "Enter your password again so you can sign in with your new email.",
    );
    type("profile-info-email-change-new-password", "secret12");
    await press("profile-info-email-change-save");
    expect(finish).toHaveBeenLastCalledWith("654321", "secret12");
  });

  it("step 3 > given the step-1 proof ran out > then it goes back to step 1 with the alert", async () => {
    const flow = fakeFlow({
      finish: vi.fn(async (): Promise<EmailChangeOutcome> => ({
        backTo: "confirm",
        message:
          "For your security, confirm it's you again with your password or a code to your current email.",
        ok: false,
      })),
    });
    renderPage({ emailChange: actionsWith(flow, false) });
    openSheet();
    await toStep3(flow);
    type("profile-info-email-change-new-code", "654321");
    await press("profile-info-email-change-save");
    expect(screen.getByText("Step 1 of 3 · Confirm it's you")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(
      "For your security, confirm it's you again with your password or a code to your current email.",
    );
  });

  it("step 3 > given an address another account holds > then back to step 2 with the alert", async () => {
    const flow = fakeFlow({
      finish: vi.fn(async (): Promise<EmailChangeOutcome> => ({
        backTo: "newEmail",
        message:
          "This email is already linked to another account. Use a different email.",
        ok: false,
      })),
    });
    renderPage({ emailChange: actionsWith(flow, false) });
    openSheet();
    await toStep3(flow);
    type("profile-info-email-change-new-code", "654321");
    await press("profile-info-email-change-save");
    expect(screen.getByText("Step 2 of 3 · New email")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(
      "This email is already linked to another account. Use a different email.",
    );
  });
});

describe("Personal Information · change email, out of date (#3664)", () => {
  it("step 1 > given the account's email changed since sign-in > then onRefreshed says so and the sheet closes", async () => {
    const flow = fakeFlow({
      confirmWithPassword: vi.fn(
        async (): Promise<EmailChangeOutcome> => ({
          backTo: null,
          message:
            "Your account's email was changed since you signed in on this device. This page now shows the current one. Check it, then try again.",
          ok: false,
          refreshed: true,
        }),
      ),
    });
    const actions = actionsWith(flow);
    renderPage({ emailChange: actions });
    openSheet();
    type("profile-info-email-change-password", "secret12");
    await press("profile-info-email-change-password-confirm");
    expect(actions.onRefreshed).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("profile-info-email-change-sheet")).toBeNull();
  });
});
