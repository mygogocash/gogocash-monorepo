// @vitest-environment happy-dom
/**
 * Page 83, boards 2A–2C · Account settings (#4335).
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const update = vi.hoisted(() => vi.fn());
const getProfile = vi.hoisted(() => vi.fn());
const updateProfile = vi.hoisted(() => vi.fn());
const changePassword = vi.hoisted(() => vi.fn());
const performAdminSignOut = vi.hoisted(() => vi.fn());
const theme = vi.hoisted(() => ({
  theme: "light" as "light" | "dark",
  hasExplicitPreference: false,
  toggleTheme: vi.fn(),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: {
      user: {
        name: "analyst",
        email: "analyst@gogocash.co",
        role: "viewer",
      },
    },
    update,
  }),
  signOut: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    getProfile,
    updateProfile,
    changePassword,
    logoutDirectAdminSession: vi.fn(),
    logoutBffAdminSession: vi.fn(),
  },
}));

vi.mock("@/lib/adminDirectApi", () => ({
  isAdminDirectApiEnabled: () => false,
}));

vi.mock("@/lib/adminSignOut", () => ({
  performAdminSignOut,
}));

vi.mock("@/context/ThemeContext", () => ({
  useTheme: () => theme,
}));

import AccountSettingsPage from "./AccountSettingsPage";
import { PASSWORD_CHANGED_HREF } from "./PasswordChangedNotice";

beforeEach(() => {
  getProfile.mockResolvedValue({
    _id: "a4",
    username: "analyst",
    email: "analyst@gogocash.co",
  });
  updateProfile.mockResolvedValue({
    _id: "a4",
    username: "Kunanon",
    email: "analyst@gogocash.co",
  });
  changePassword.mockResolvedValue({
    message: "Password updated. Please sign in again.",
  });
  performAdminSignOut.mockResolvedValue(undefined);
  theme.theme = "light";
  theme.hasExplicitPreference = false;
  theme.toggleTheme.mockReset();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("2A · Account settings (page 83, #4335)", () => {
  it("shows three parts and keeps each Save off until that part changes", async () => {
    render(<AccountSettingsPage />);
    await waitFor(() => expect(getProfile).toHaveBeenCalled());

    expect(
      screen.getByRole("heading", { level: 1, name: "Account settings" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Display name" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Password" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Appearance" }),
    ).toBeInTheDocument();

    expect(
      screen.getByRole("button", { name: "Save display name" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Update password" }),
    ).toBeDisabled();

    fireEvent.change(screen.getByRole("textbox", { name: "Display name" }), {
      target: { value: "Kunanon" },
    });
    expect(
      screen.getByRole("button", { name: "Save display name" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Update password" }),
    ).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "wrong" },
    });
    expect(
      screen.getByRole("button", { name: "Update password" }),
    ).toBeEnabled();

    expect(
      screen.getByText("Changing your password signs you out of this session."),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Light or dark. This is saved in this browser, not on the account.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "Appearance" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Light" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("radio", { name: "Dark" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("given a viewer > then the page loads with own-account edits only", async () => {
    render(<AccountSettingsPage />);
    await waitFor(() => expect(getProfile).toHaveBeenCalled());

    // Own display name and password only — no role/markets decision controls.
    expect(
      screen.getByRole("textbox", { name: "Display name" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: /^role$/i })).toBeNull();
    expect(screen.queryByRole("textbox", { name: /^markets$/i })).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Display name" }),
    ).toHaveAccessibleName("Display name");
    for (const name of [
      "Current password",
      "New password",
      "Confirm new password",
    ]) {
      expect(screen.getByLabelText(name)).toHaveAccessibleName(name);
    }
    expect(
      screen.getByRole("button", { name: "Save display name" }),
    ).toHaveAccessibleName("Save display name");
    expect(
      screen.getByRole("button", { name: "Update password" }),
    ).toHaveAccessibleName("Update password");
    expect(
      screen.getByRole("radiogroup", { name: "Appearance" }),
    ).toHaveAccessibleName("Appearance");
  });
});

describe("2B · Display name saved (page 83, #4335)", () => {
  it("shows the green confirmation after a successful save", async () => {
    render(<AccountSettingsPage />);
    await waitFor(() => expect(getProfile).toHaveBeenCalled());

    fireEvent.change(screen.getByRole("textbox", { name: "Display name" }), {
      target: { value: "Kunanon" },
    });
    fireEvent.submit(
      screen
        .getByRole("button", { name: "Save display name" })
        .closest("form")!,
    );

    await waitFor(() => {
      expect(updateProfile).toHaveBeenCalledWith({ username: "Kunanon" });
    });
    expect(update).toHaveBeenCalledWith({ name: "Kunanon" });
    expect(screen.getByRole("status")).toHaveTextContent("Display name saved.");
  });
});

describe("2C · Password not changed (page 83, #4335)", () => {
  it("shows the server's words and keeps the admin signed in", async () => {
    changePassword.mockRejectedValueOnce({
      message: "Current password is incorrect",
      status: 400,
    });
    render(<AccountSettingsPage />);
    await waitFor(() => expect(getProfile).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "wrong-secret" },
    });
    fireEvent.change(screen.getByLabelText("New password"), {
      target: { value: "new-secret1" },
    });
    fireEvent.change(screen.getByLabelText("Confirm new password"), {
      target: { value: "new-secret1" },
    });
    fireEvent.submit(
      screen.getByRole("button", { name: "Update password" }).closest("form")!,
    );

    await waitFor(() => {
      expect(
        screen.getByText("Current password is incorrect"),
      ).toBeInTheDocument();
    });
    expect(performAdminSignOut).not.toHaveBeenCalled();
  });

  it("on a successful password change > then it signs out to the agreed marker", async () => {
    render(<AccountSettingsPage />);
    await waitFor(() => expect(getProfile).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "1234" },
    });
    fireEvent.change(screen.getByLabelText("New password"), {
      target: { value: "new-secret1" },
    });
    fireEvent.change(screen.getByLabelText("Confirm new password"), {
      target: { value: "new-secret1" },
    });
    fireEvent.submit(
      screen.getByRole("button", { name: "Update password" }).closest("form")!,
    );

    await waitFor(() => {
      expect(changePassword).toHaveBeenCalledWith({
        currentPassword: "1234",
        password: "new-secret1",
      });
    });
    expect(performAdminSignOut).toHaveBeenCalled();
    const deps = performAdminSignOut.mock.calls[0]?.[0] as {
      redirectToSignIn: () => void;
    };
    const assign = vi.fn();
    const original = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...original, href: "" },
    });
    Object.defineProperty(window.location, "href", {
      configurable: true,
      set: assign,
      get: () => "",
    });
    deps.redirectToSignIn();
    expect(assign).toHaveBeenCalledWith(PASSWORD_CHANGED_HREF);
    Object.defineProperty(window, "location", {
      configurable: true,
      value: original,
    });
  });
});
