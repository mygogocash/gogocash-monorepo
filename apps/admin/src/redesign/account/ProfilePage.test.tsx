// @vitest-environment happy-dom
/**
 * Page 83, board 1A · Profile (#4335).
 */
import type { ComponentProps } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getProfile = vi.hoisted(() => vi.fn());

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: {
      user: {
        name: "analyst",
        email: "analyst@gogocash.co",
        role: "viewer",
        apiRole: "viewer",
        scope: { kind: "hq" },
        countrySet: "all",
      },
    },
  }),
}));

vi.mock("@/lib/api", () => ({
  apiClient: { getProfile },
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: ComponentProps<"a"> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import ProfilePage from "./ProfilePage";

beforeEach(() => {
  getProfile.mockResolvedValue({
    _id: "a4",
    username: "analyst",
    email: "analyst@gogocash.co",
    role: "viewer",
    scope: { kind: "hq" },
    countrySet: "all",
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("1A · Profile (page 83, #4335)", () => {
  it("shows the signed-in admin's own profile and the Account settings link", async () => {
    render(<ProfilePage />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Profile" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Account settings" }),
    ).toHaveAttribute("href", "/account-settings");

    await waitFor(() => expect(getProfile).toHaveBeenCalled());
    expect(screen.getByText("analyst")).toBeInTheDocument();
    expect(screen.getByText("analyst@gogocash.co")).toBeInTheDocument();
    expect(screen.getByText("Viewer")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Email, role, and markets are assigned on Admin Users. Use Account settings to change your display name, password, or appearance.",
      ),
    ).toBeInTheDocument();
  });

  it("given a viewer > then role and markets stay read only, with no edit control", async () => {
    render(<ProfilePage />);
    await waitFor(() => expect(getProfile).toHaveBeenCalled());

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /save|edit|update/i }),
    ).toBeNull();
    expect(screen.getByRole("link", { name: "Account settings" })).toBeTruthy();
    // Every control has an accessible name (the only interactive control is the link).
    expect(
      screen.getByRole("link", { name: "Account settings" }),
    ).toHaveAccessibleName("Account settings");
  });

  it("given a server refusal > then it shows the server's words", async () => {
    getProfile.mockRejectedValueOnce({
      message: "Session expired. Sign in again.",
      status: 401,
    });
    render(<ProfilePage />);

    await waitFor(() => {
      expect(
        screen.getByText("Session expired. Sign in again."),
      ).toBeInTheDocument();
    });
  });
});
