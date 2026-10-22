import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement, type ReactElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Save now awaits `PUT /user/profile` before it reports success (it used to
// print "updated successfully!" without contacting the API at all). These
// post-save assertions therefore need the request to resolve.
const testSession = {
  _id: "mock-user-0001",
  access_token: "profile-render-test-token",
  email: "mock.user@gogocash.test",
  mobile: "+66123456789",
  username: "Mock User",
};
const getSession = async () => testSession;

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn().mockImplementation(
      (_path: string, body: Record<string, unknown>) =>
        Promise.resolve({
          _id: "mock-user-0001",
          ...body,
          provider: "phone",
          username:
            typeof body.username === "string" ? body.username : "Mock User",
        }),
    ),
  }),
  resetSharedMobileApiClientForTests: () => {},
}));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({ getSession }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => testSession,
}));

import { ToastProvider } from "@mobile/components/Toast";
import { haptics } from "@mobile/lib/haptics";
import {
  CustomerProfileDetailScreen,
  isValidBirthdate,
} from "@mobile/screens/CustomerProfileDetailScreen";

// Wave 3: the info screen now mounts the shared ProfileInfoPanel -> ProfileHeroCard,
// whose copy buttons call useToast() and therefore need a ToastProvider in the tree
// (same provider AppProviders supplies in the real app). Wrap every mount here.
function renderInfoScreen(element: ReactElement) {
  return render(createElement(ToastProvider, {}, element));
}

// Bug-hunt fix #7 for CustomerProfileDetailScreen: birthdate was format-only
// (accepted "2026-13-45" and future dates).
//
// The sibling passport-validator suite (#6) went with the field itself —
// collection of `id_card` / `passport` was withdrawn because nothing read them.

describe("isValidBirthdate", () => {
  const now = new Date("2026-06-02T00:00:00Z");

  it("accepts a real past date in DD-MM-YYYY", () => {
    expect(isValidBirthdate("01-01-1990", now)).toBe(true);
  });

  it("rejects malformed format", () => {
    expect(isValidBirthdate("not-a-date", now)).toBe(false);
    expect(isValidBirthdate("1-1-1990", now)).toBe(false);
    // ISO order (YYYY-MM-DD) is no longer accepted — the input format is DD-MM-YYYY.
    expect(isValidBirthdate("1990-01-01", now)).toBe(false);
  });

  it("rejects impossible calendar dates", () => {
    expect(isValidBirthdate("45-13-2026", now)).toBe(false);
    expect(isValidBirthdate("30-02-2000", now)).toBe(false);
  });

  it("rejects future dates", () => {
    expect(isValidBirthdate("01-01-2999", now)).toBe(false);
  });
});

// Wave B (B2) — per-screen UX adoption for the profile-EDIT form. These cover the
// native-mobile affordances added on top of the existing validators (no new visible
// copy): the form is wrapped in KeyboardAwareScreen so the keyboard never covers the
// focused field, and a clean save fires the success haptic. A validation rejection is
// silent (haptic language, 2026-10-22): nothing was sent, and the form already says what
// to fix.
describe("CustomerProfileDetailScreen (info edit form) — UX adoption", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("wraps the edit form in KeyboardAwareScreen (keyboard-aware scroll present)", () => {
    renderInfoScreen(
      createElement(CustomerProfileDetailScreen, { mode: "info" }),
    );
    // KeyboardAwareScreen tags its inner ScrollView with this stable testID;
    // under the render harness react-native -> react-native-web, so the testID
    // surfaces as a data-testid on the rendered node.
    expect(screen.getByTestId("keyboard-aware-scroll")).toBeTruthy();
  });

  // Helper for a full-form save. #958 allows single-field saves; this path still
  // exercises filling address + zip + birthdate together. Username defaults to
  // the session value ("Mock User", already >= 3 chars). The identity-document
  // input is gone — collection of `id_card` / `passport` was withdrawn.
  function enterEditAndFillValid() {
    fireEvent.click(screen.getByText("Edit"));
    fireEvent.change(screen.getByPlaceholderText("Legal Address"), {
      target: { value: "123 Example Road, Bangkok" },
    });
    fireEvent.change(screen.getByPlaceholderText("Zip Code"), {
      target: { value: "10110" },
    });
    fireEvent.change(screen.getByLabelText("Birthdate"), {
      target: { value: "1990-01-01" },
    });
  }

  // #1339 — Personal Information defaults to a read-only view. Input-box chrome
  // before tapping Edit made the section look editable and confused members,
  // even though the controls were already non-editable.
  describe("#1339 > view mode before Edit", () => {
    it("renders no editable inputs before Edit is tapped", () => {
      renderInfoScreen(
        createElement(CustomerProfileDetailScreen, { mode: "info" }),
      );

      expect(screen.getByTestId("personal-information-view")).toBeTruthy();
      // The form fields must not exist at all — disabling them was the previous
      // behaviour and is exactly what read as "ready to edit".
      expect(
        screen.queryByPlaceholderText("Citizen or Passport ID"),
      ).toBeNull();
      expect(screen.queryByPlaceholderText("Legal Address")).toBeNull();
      expect(screen.queryByPlaceholderText("Zip Code")).toBeNull();
    });

    it("swaps to the editable form when Edit is tapped", () => {
      renderInfoScreen(
        createElement(CustomerProfileDetailScreen, { mode: "info" }),
      );

      fireEvent.click(screen.getByText("Edit"));

      expect(screen.queryByTestId("personal-information-view")).toBeNull();
      expect(screen.getByPlaceholderText("Legal Address")).toBeTruthy();
      // The identity-document input must not come back — collection of
      // `id_card` / `passport` was withdrawn, so a reintroduced field would be
      // collecting a national ID again.
      expect(
        screen.queryByPlaceholderText("Citizen or Passport ID"),
      ).toBeNull();
    });

    it("returns to view mode after a successful Save, showing the new value", async () => {
      renderInfoScreen(
        createElement(CustomerProfileDetailScreen, { mode: "info" }),
      );

      enterEditAndFillValid();
      fireEvent.click(screen.getByText("Save"));

      // Back to read-only, and the edited value is presented as plain text.
      expect(
        await screen.findByTestId("personal-information-view"),
      ).toBeTruthy();
      expect(screen.queryByPlaceholderText("Legal Address")).toBeNull();
      expect(screen.getByText("123 Example Road, Bangkok")).toBeTruthy();
    });
  });

  it("fires haptics.success on a clean save (all required fields valid)", async () => {
    const successSpy = vi.spyOn(haptics, "success").mockResolvedValue();
    const errorSpy = vi.spyOn(haptics, "error").mockResolvedValue();
    renderInfoScreen(
      createElement(CustomerProfileDetailScreen, { mode: "info" }),
    );

    enterEditAndFillValid();
    fireEvent.click(screen.getByText("Save"));

    await waitFor(() => expect(successSpy).toHaveBeenCalledTimes(1));
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("a validation rejection is silent (cleared username, all else valid)", () => {
    const successSpy = vi.spyOn(haptics, "success").mockResolvedValue();
    const errorSpy = vi.spyOn(haptics, "error").mockResolvedValue();
    const momentSpy = vi.spyOn(haptics, "moment").mockResolvedValue();
    renderInfoScreen(
      createElement(CustomerProfileDetailScreen, { mode: "info" }),
    );

    enterEditAndFillValid();
    // Clear the name field (defaults to the session "Mock User") -> trips the
    // "at least 3 characters" rejection while every other field stays valid.
    fireEvent.change(screen.getByDisplayValue("Mock User"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByText("Save"));

    expect(screen.getByText((content) => content.includes("at least 3 characters"))).toBeTruthy();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(momentSpy).not.toHaveBeenCalled();
    expect(successSpy).not.toHaveBeenCalled();
  });

  // #958 — name-only edit with empty address / zip / birthdate / id must succeed.
  it("#958 > saves a name-only change without requiring address, zip, birthdate, or id", async () => {
    const successSpy = vi.spyOn(haptics, "success").mockResolvedValue();
    const errorSpy = vi.spyOn(haptics, "error").mockResolvedValue();
    renderInfoScreen(
      createElement(CustomerProfileDetailScreen, { mode: "info" }),
    );

    fireEvent.click(screen.getByText("Edit"));
    fireEvent.change(screen.getByDisplayValue("Mock User"), {
      target: { value: "Kirsah" },
    });
    fireEvent.click(screen.getByText("Save"));

    await waitFor(() => expect(successSpy).toHaveBeenCalledTimes(1));
    expect(errorSpy).not.toHaveBeenCalled();
    expect(
      screen.queryByText("Address must be at least 10 characters."),
    ).toBeNull();
    expect(screen.queryByText("Zip Code must be exactly 5 digits.")).toBeNull();
    expect(
      screen.queryByText("Birthdate must be in DD-MM-YYYY format."),
    ).toBeNull();
    expect(
      screen.queryByText("National ID must be exactly 13 digits."),
    ).toBeNull();
    expect(
      screen.getByText("Personal information updated successfully!"),
    ).toBeTruthy();
  });

  it("#958 > dirty invalid zip blocks save with zip error only, silently", () => {
    const successSpy = vi.spyOn(haptics, "success").mockResolvedValue();
    const errorSpy = vi.spyOn(haptics, "error").mockResolvedValue();
    renderInfoScreen(
      createElement(CustomerProfileDetailScreen, { mode: "info" }),
    );

    fireEvent.click(screen.getByText("Edit"));
    fireEvent.change(screen.getByDisplayValue("Mock User"), {
      target: { value: "Kirsah" },
    });
    fireEvent.change(screen.getByPlaceholderText("Zip Code"), {
      target: { value: "123" },
    });
    fireEvent.click(screen.getByText("Save"));

    expect(errorSpy).not.toHaveBeenCalled();
    expect(successSpy).not.toHaveBeenCalled();
    // Banner prefixes each line with "- " (see ProfileInfoPanel error list).
    expect(
      screen.getByText((content) =>
        content.includes("Zip Code must be exactly 5 digits."),
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText((content) =>
        content.includes("Address must be at least 10 characters."),
      ),
    ).toBeNull();
    expect(
      screen.queryByText((content) =>
        content.includes("Birthdate must be in DD-MM-YYYY format."),
      ),
    ).toBeNull();
  });
});

// The design-guide Personal Information page saves through useProfileInfoSave,
// which shares one toast helper between the on-device checks and a failed save.
describe("Personal Information look A save (useProfileInfoSave) — haptics", () => {
  it("a validation rejection toasts without a haptic; a failed save still buzzes", () => {
    const source = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../screens/guide/profileInfo/useProfileInfoSave.ts"),
      "utf8",
    );
    expect(source).toContain("if (errors.length > 0) return refuse(errors[0]);");
    const refuse = source.match(/const refuse = \(message: string\) => \{[\s\S]*?\n  \};/)?.[0];
    expect(refuse).toBeTruthy();
    expect(refuse).not.toContain("haptics.");
    expect(source).toMatch(/const fail = \(message: string\) => \{\s*refuse\(message\);\s*void haptics\.error\(\);/);
  });
});
