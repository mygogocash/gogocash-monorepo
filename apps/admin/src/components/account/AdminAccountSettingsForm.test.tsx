// @vitest-environment happy-dom
import React from "react";
import {
  act,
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

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { name: "info", email: "info@gogocash.co" } },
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

vi.mock("@/components/common/ThemeToggleButton", () => ({
  ThemeToggleButton: () => <button type="button">Toggle theme</button>,
}));

vi.mock("react-hot-toast", () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

import AdminAccountSettingsForm from "./AdminAccountSettingsForm";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

type ProfileAnswer = { _id: string; username: string; email: string };

/** Holds GET /admin/profile until the test answers it (#5147). */
function holdProfile() {
  let answer: (profile: ProfileAnswer) => void = () => {};
  getProfile.mockImplementationOnce(
    () =>
      new Promise<ProfileAnswer>((resolve) => {
        answer = resolve;
      }),
  );
  return (profile: ProfileAnswer) => answer(profile);
}

describe("AdminAccountSettingsForm", () => {
  beforeEach(() => {
    getProfile.mockResolvedValue({
      _id: "a1",
      username: "info",
      email: "info@gogocash.co",
    });
    updateProfile.mockResolvedValue({
      _id: "a1",
      username: "Kunanon",
      email: "info@gogocash.co",
    });
    changePassword.mockResolvedValue({
      message: "Password updated. Please sign in again.",
    });
    performAdminSignOut.mockResolvedValue(undefined);
  });

  it("PATCHes /admin/profile with the display name", async () => {
    render(<AdminAccountSettingsForm />);

    await waitFor(() => expect(getProfile).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText(/display name/i), {
      target: { value: "Kunanon" },
    });
    fireEvent.submit(
      screen
        .getByRole("button", { name: /save display name/i })
        .closest("form")!,
    );

    await waitFor(() => {
      expect(updateProfile).toHaveBeenCalledWith({ username: "Kunanon" });
    });
    expect(update).toHaveBeenCalledWith({ name: "Kunanon" });
  });

  it("POSTs change-password then signs out", async () => {
    render(<AdminAccountSettingsForm />);

    fireEvent.change(screen.getByLabelText(/current password/i), {
      target: { value: "old-secret" },
    });
    fireEvent.change(screen.getByLabelText(/^new password/i), {
      target: { value: "new-secret-1" },
    });
    fireEvent.change(screen.getByLabelText(/confirm new password/i), {
      target: { value: "new-secret-1" },
    });
    fireEvent.click(screen.getByRole("button", { name: /update password/i }));

    await waitFor(() => {
      expect(changePassword).toHaveBeenCalledWith({
        currentPassword: "old-secret",
        password: "new-secret-1",
      });
    });
    expect(performAdminSignOut).toHaveBeenCalled();
  });

  it("given the admin types before the profile answer lands > then the box keeps the typed name and Save sends it (#5147)", async () => {
    const answerProfile = holdProfile();
    render(<AdminAccountSettingsForm />);
    await waitFor(() => expect(getProfile).toHaveBeenCalled());
    const nameBox = screen.getByLabelText(/display name/i);

    fireEvent.change(nameBox, { target: { value: "Kunanon" } });
    await act(async () => {
      answerProfile({
        _id: "a1",
        username: "Somchai Ops",
        email: "info@gogocash.co",
      });
    });

    expect(nameBox).toHaveValue("Kunanon");
    fireEvent.submit(
      screen
        .getByRole("button", { name: /save display name/i })
        .closest("form")!,
    );
    await waitFor(() => expect(updateProfile).toHaveBeenCalledTimes(1));
    expect(updateProfile).toHaveBeenCalledWith({ username: "Kunanon" });
  });

  it("given nothing typed > then the box shows the session's name, then the API's once it lands (#5147)", async () => {
    const answerProfile = holdProfile();
    render(<AdminAccountSettingsForm />);
    await waitFor(() => expect(getProfile).toHaveBeenCalled());
    const nameBox = screen.getByLabelText(/display name/i);
    expect(nameBox).toHaveValue("info");

    await act(async () => {
      answerProfile({
        _id: "a1",
        username: "Somchai Ops",
        email: "info@gogocash.co",
      });
    });

    expect(nameBox).toHaveValue("Somchai Ops");
  });

  it("given a save lands before a stale profile answer > then the box keeps the saved name (#5147)", async () => {
    const answerProfile = holdProfile();
    render(<AdminAccountSettingsForm />);
    await waitFor(() => expect(getProfile).toHaveBeenCalled());
    const nameBox = screen.getByLabelText(/display name/i);

    fireEvent.change(nameBox, { target: { value: "Kunanon " } });
    fireEvent.submit(
      screen
        .getByRole("button", { name: /save display name/i })
        .closest("form")!,
    );
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({ name: "Kunanon" }),
    );
    expect(updateProfile).toHaveBeenCalledWith({ username: "Kunanon" });
    expect(nameBox).toHaveValue("Kunanon");

    await act(async () => {
      answerProfile({ _id: "a1", username: "info", email: "info@gogocash.co" });
    });

    expect(nameBox).toHaveValue("Kunanon");
  });
});
