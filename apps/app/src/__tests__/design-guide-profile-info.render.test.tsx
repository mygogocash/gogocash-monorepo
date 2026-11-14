import { createElement } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * Personal Information, design H (canvas v200, approved 2026-10-15/16) with
 * the Home band header, the sign-up photo badge and change password option 1:
 * three cards that open in place, the sign-in switches, the privacy line and
 * two other pages. Email change stays hidden until the server can do it
 * (#3664); phone change is on (#3665).
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import type { ThaiPostcodeLookup } from "@mobile/data/thaiPostalLookupLoader";
import { ProfileInfoGuide, type ProfileInfoGuideProps } from "@mobile/screens/guide/profileInfo/ProfileInfoGuide";

const lookup: ThaiPostcodeLookup = (input) =>
  input.trim() === "10330"
    ? {
        districts: [{ districtCode: 1, en: "Pathum Wan", provinceCode: 10, provinceEn: "Bangkok", provinceTh: "กรุงเทพมหานคร", th: "ปทุมวัน" }],
        province: { en: "Bangkok", th: "กรุงเทพมหานคร" },
        provinceAmbiguous: false,
      }
    : null;

function baseProps(): ProfileInfoGuideProps {
  return {
    address: { address: "99 Rama 1 Road", city: "Pathum Wan", country: "Thailand", state: "Bangkok", zip: "10330" },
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
    postcodeLookup: lookup,
    saving: false,
    signIn: [
      { brand: "google", busy: false, linked: true, locked: true, name: "Google", provider: "google" },
      { brand: "facebook", busy: false, linked: false, locked: false, name: "Facebook", provider: "facebook" },
    ],
    statusLabel: "GoGoCash User",
    userId: "6704e1b2c3d4e5f6a7b87a91",
  };
}

function renderPage(overrides: Partial<ProfileInfoGuideProps> = {}) {
  const props: ProfileInfoGuideProps = { ...baseProps(), ...overrides };
  render(createElement(ProfileInfoGuide, props));
  return props;
}

describe("Personal Information · design H · header", () => {
  it("band > given the owner's pick > then it holds only the back button, no page name", () => {
    const props = renderPage();
    const band = screen.getByTestId("profile-info-band");
    expect(within(band).getAllByRole("button")).toHaveLength(1);
    expect(band.textContent).toBe("");
    fireEvent.click(within(band).getByRole("button", { name: "Back" }));
    expect(props.onBack).toHaveBeenCalledTimes(1);
  });

  it("photo > given no picture > then the initial with a plus badge, and a tap starts the upload", () => {
    const props = renderPage();
    const photo = screen.getByRole("button", { name: "Add profile photo" });
    expect(photo.textContent).toBe("S");
    expect(screen.getByTestId("profile-info-photo-add")).toBeTruthy();
    fireEvent.click(photo);
    expect(props.photo.onPress).toHaveBeenCalledTimes(1);
  });

  it("photo > given a picture > then the pencil badge reads change", () => {
    renderPage({ photo: { busy: false, onPress: vi.fn(), url: "https://cdn.example.com/a.jpg" } });
    expect(screen.getByRole("button", { name: "Change profile photo" })).toBeTruthy();
    expect(screen.getByTestId("profile-info-photo-change")).toBeTruthy();
  });

  it("photo > given an upload in progress > then the photo dims under a spinner and cannot be tapped again", () => {
    const props = renderPage({ photo: { busy: true, onPress: vi.fn(), url: null } });
    expect(screen.getByTestId("profile-info-photo-busy")).toBeTruthy();
    fireEvent.click(screen.getByTestId("profile-info-photo"));
    expect(props.photo.onPress).not.toHaveBeenCalled();
  });

  it("identity > given the member > then name, status and the short user ID with a copy button", () => {
    const props = renderPage();
    expect(screen.getByRole("heading", { name: "Somchai Jaidee" })).toBeTruthy();
    expect(screen.getByText("GoGoCash User")).toBeTruthy();
    expect(screen.getByText("User ID 6704e1b2…7a91")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy user ID" }));
    expect(props.onCopyUserId).toHaveBeenCalledTimes(1);
  });
});

describe("Personal Information · design H · my information", () => {
  it("read > given saved details > then name, short birthday and a quiet not-specified gender", () => {
    renderPage();
    const card = screen.getByTestId("profile-info-my-info");
    expect(within(card).getByText("Somchai Jaidee")).toBeTruthy();
    expect(within(card).getByText("12 May 1994")).toBeTruthy();
    expect(within(screen.getByTestId("profile-info-gender-row")).getByText("Not specified")).toBeTruthy();
  });

  it("edit > given a gender picked in the pop-up > then Save sends it and the card closes", async () => {
    const props = renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Edit My information" }));
    expect(screen.getByText("Gender (optional)")).toBeTruthy();
    fireEvent.click(screen.getByTestId("profile-info-gender-box"));
    const sheet = screen.getByTestId("profile-info-gender-sheet");
    fireEvent.click(within(sheet).getByRole("radio", { name: "Male" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Save" }));
    await act(async () => {
      fireEvent.click(screen.getByTestId("profile-info-my-info-save"));
    });
    expect(props.onSaveMyInfo).toHaveBeenCalledWith({ birthdate: "12-05-1994", gender: "male", username: "Somchai Jaidee" });
    expect(screen.queryByTestId("profile-info-my-info-edit")).toBeNull();
  });

  it("edit > given the save fails > then the card stays open with the typing kept", async () => {
    renderPage({ onSaveMyInfo: vi.fn().mockResolvedValue(false) });
    fireEvent.click(screen.getByRole("button", { name: "Edit My information" }));
    fireEvent.change(screen.getByTestId("profile-info-name-input"), { target: { value: "Somchai J." } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("profile-info-my-info-save"));
    });
    expect(screen.getByTestId("profile-info-my-info-edit")).toBeTruthy();
    expect((screen.getByTestId("profile-info-name-input") as HTMLInputElement).value).toBe("Somchai J.");
  });

  it("edit > given Cancel > then nothing is sent and the card reads as before", () => {
    const props = renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Edit My information" }));
    fireEvent.change(screen.getByTestId("profile-info-name-input"), { target: { value: "Someone else" } });
    fireEvent.click(screen.getByTestId("profile-info-my-info-cancel"));
    expect(props.onSaveMyInfo).not.toHaveBeenCalled();
    expect(within(screen.getByTestId("profile-info-my-info")).getByText("Somchai Jaidee")).toBeTruthy();
  });

  it("birthday > given the wheel pop-up > then it opens from the birthday box", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Edit My information" }));
    fireEvent.click(screen.getByTestId("profile-info-birthday-box"));
    expect(screen.getByTestId("profile-info-birthday-sheet")).toBeTruthy();
  });
});

describe("Personal Information · design H · registered address", () => {
  it("read > given a saved Thai address > then the street, then district province postcode · country", () => {
    renderPage();
    expect(screen.getByTestId("profile-info-address-row").textContent).toContain("99 Rama 1 Road\nPathum Wan Bangkok 10330 · Thailand");
  });

  it("edit > given a postcode the list does not know > then the box turns red with the line under it", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Edit Registered address" }));
    fireEvent.change(screen.getByTestId("profile-info-zip-input"), { target: { value: "10999" } });
    expect(screen.getByRole("alert").textContent).toBe("We can't find this postcode. Please check it again.");
    expect(screen.getByText("Select province")).toBeTruthy();
    expect(screen.getByText("Select district")).toBeTruthy();
  });

  it("edit > given a known postcode > then province and district fill and Save sends them", async () => {
    const props = renderPage({ address: { address: "99 Rama 1 Road", city: "", country: "Thailand", state: "", zip: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Edit Registered address" }));
    fireEvent.change(screen.getByTestId("profile-info-zip-input"), { target: { value: "10330" } });
    expect(within(screen.getByTestId("profile-info-state-box")).getByText("Bangkok")).toBeTruthy();
    expect(within(screen.getByTestId("profile-info-city-box")).getByText("Pathum Wan")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByTestId("profile-info-address-save"));
    });
    expect(props.onSaveAddress).toHaveBeenCalledWith({ address: "99 Rama 1 Road", city: "Pathum Wan", country: "Thailand", state: "Bangkok", zip: "10330" });
  });
});

describe("Personal Information · design H · contact details", () => {
  it("email > given a linked email > then no Change button until the server can change it (#3518)", () => {
    renderPage();
    const row = screen.getByTestId("profile-info-email-row");
    expect(within(row).getByText("somchai@example.com")).toBeTruthy();
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("email > given change actions while PROFILE_INFO_CHANGE_READY.email is off > then no Change button and nothing starts (#3664)", () => {
    const start = vi.fn();
    renderPage({ emailChange: { canUsePassword: true, currentEmail: "somchai@example.com", onChanged: vi.fn(), onRefreshed: vi.fn(), start } });
    const row = screen.getByTestId("profile-info-email-row");
    expect(within(row).queryByRole("button")).toBeNull();
    expect(start).not.toHaveBeenCalled();
  });

  it("phone > given none yet > then a quiet not-added line and Add opens today's phone flow", () => {
    const props = renderPage();
    const row = screen.getByTestId("profile-info-phone-row");
    expect(within(row).getByText("Not added yet")).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Add" }));
    expect(props.onAddPhone).toHaveBeenCalledTimes(1);
  });

  it("email > given none yet > then Add opens today's link-email flow", () => {
    const props = renderPage({ email: "" });
    fireEvent.click(within(screen.getByTestId("profile-info-email-row")).getByRole("button", { name: "Add" }));
    expect(props.onAddEmail).toHaveBeenCalledTimes(1);
  });

  it("phone > given a linked phone and no change actions wired > then no Change button (#3665)", () => {
    renderPage({ phone: "+66812345678" });
    expect(within(screen.getByTestId("profile-info-phone-row")).queryByRole("button")).toBeNull();
  });

  it("phone > given change actions while PROFILE_INFO_CHANGE_READY.phone is on > then the row offers Change phone number and nothing starts (#3665)", () => {
    const start = vi.fn();
    renderPage({ phone: "+66812345678", phoneChange: { currentPhone: "+66812345678", onChanged: vi.fn(), onRefreshed: vi.fn(), start } });
    expect(within(screen.getByTestId("profile-info-phone-row")).getByRole("button", { name: "Change phone number" })).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
  });

  it("password > given no email password on the account > then no password row", () => {
    renderPage();
    expect(screen.queryByTestId("profile-info-password-row")).toBeNull();
  });
});

describe("Personal Information · design H · change password", () => {
  function passwordActions(confirm: "ok" | "wrong" = "ok") {
    return { change: vi.fn().mockResolvedValue(true), confirmCurrent: vi.fn().mockResolvedValue(confirm), onForgot: vi.fn() };
  }

  it("step 1 > given a wrong current password > then the box turns red with the alert", async () => {
    const actions = passwordActions("wrong");
    renderPage({ password: actions });
    fireEvent.click(within(screen.getByTestId("profile-info-password-row")).getByRole("button", { name: "Change password" }));
    expect(screen.getByText("Step 1 of 2 · Confirm it's you")).toBeTruthy();
    fireEvent.change(screen.getByTestId("profile-info-password-current"), { target: { value: "nope" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("profile-info-password-confirm"));
    });
    expect(actions.confirmCurrent).toHaveBeenCalledWith("nope");
    expect(screen.getByRole("alert").textContent).toBe("Incorrect password");
  });

  it("step 1 > given Forgot password > then today's reset runs", () => {
    const actions = passwordActions();
    renderPage({ password: actions });
    fireEvent.click(within(screen.getByTestId("profile-info-password-row")).getByRole("button", { name: "Change password" }));
    fireEvent.click(screen.getByTestId("profile-info-password-forgot"));
    expect(actions.onForgot).toHaveBeenCalledTimes(1);
  });

  it("step 2 > given passwords that differ > then nothing is saved and the mismatch shows", async () => {
    const actions = passwordActions();
    renderPage({ password: actions });
    fireEvent.click(within(screen.getByTestId("profile-info-password-row")).getByRole("button", { name: "Change password" }));
    fireEvent.change(screen.getByTestId("profile-info-password-current"), { target: { value: "old-secret" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("profile-info-password-confirm"));
    });
    expect(screen.getByText("Step 2 of 2 · New password")).toBeTruthy();
    fireEvent.change(screen.getByTestId("profile-info-password-new"), { target: { value: "secret12" } });
    fireEvent.change(screen.getByTestId("profile-info-password-again"), { target: { value: "secret13" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("profile-info-password-save"));
    });
    expect(actions.change).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("Passwords don't match");
  });

  it("step 2 > given a matching new password > then it is saved and the pop-up closes", async () => {
    const actions = passwordActions();
    renderPage({ password: actions });
    fireEvent.click(within(screen.getByTestId("profile-info-password-row")).getByRole("button", { name: "Change password" }));
    fireEvent.change(screen.getByTestId("profile-info-password-current"), { target: { value: "old-secret" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("profile-info-password-confirm"));
    });
    fireEvent.change(screen.getByTestId("profile-info-password-new"), { target: { value: "secret12" } });
    fireEvent.change(screen.getByTestId("profile-info-password-again"), { target: { value: "secret12" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("profile-info-password-save"));
    });
    expect(actions.change).toHaveBeenCalledWith("secret12");
    expect(screen.queryByTestId("profile-info-password-sheet")).toBeNull();
  });
});

describe("Personal Information · design H · sign-in, privacy and other pages", () => {
  it("sign-in > given a linked only way in > then its switch is on and cannot be turned off", () => {
    const props = renderPage();
    const google = screen.getByTestId("profile-info-signin-google");
    expect(google.getAttribute("aria-checked")).toBe("true");
    expect(within(google).getByText("Linked")).toBeTruthy();
    fireEvent.click(google);
    expect(props.onToggleSignIn).not.toHaveBeenCalled();
  });

  it("sign-in > given an unlinked provider > then it reads not linked and a tap links it", () => {
    const props = renderPage();
    const facebook = screen.getByTestId("profile-info-signin-facebook");
    expect(within(facebook).getByText("Not linked")).toBeTruthy();
    fireEvent.click(facebook);
    expect(props.onToggleSignIn).toHaveBeenCalledWith("facebook");
  });

  it("links > given the privacy line and the two rows > then each opens its page", () => {
    const props = renderPage();
    fireEvent.click(screen.getByTestId("profile-info-privacy-link"));
    fireEvent.click(screen.getByRole("link", { name: "Terms of Service" }));
    fireEvent.click(screen.getByRole("link", { name: "Invite friends" }));
    expect(props.onPrivacy).toHaveBeenCalledTimes(1);
    expect(props.onTerms).toHaveBeenCalledTimes(1);
    expect(props.onInvite).toHaveBeenCalledTimes(1);
  });

  it("notice > given the LINE app's setup card > then it sits above the cards", () => {
    renderPage({ notice: createElement("span", { "data-testid": "line-card" }, "LINE setup") });
    expect(screen.getByTestId("line-card")).toBeTruthy();
  });
});
