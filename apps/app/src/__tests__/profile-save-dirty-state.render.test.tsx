import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const put = vi.fn();
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get: vi.fn(), post: vi.fn(), put }),
  resetSharedMobileApiClientForTests: () => {},
}));

import { ToastProvider } from "@mobile/components/Toast";
import { ProfileInfoPanel } from "@mobile/components/ProfileInfoPanel";
import type { MobileSession } from "@mobile/auth/session";

const session = {
  _id: "user-1",
  access_token: "token",
  email: "member@example.test",
  username: "Member",
} as unknown as MobileSession;

const renderPanel = () =>
  render(
    createElement(ToastProvider, {}, createElement(ProfileInfoPanel, { session })),
  );

const edit = () => fireEvent.click(screen.getByText("Edit"));
const saveButton = () => screen.getByLabelText("Save");
// react-native-web omits aria-disabled entirely when the control is enabled,
// so absence means enabled — not the string "false".
const saveDisabled = () => saveButton().getAttribute("aria-disabled") === "true";
const type = (placeholder: string, value: string) =>
  fireEvent.change(screen.getByPlaceholderText(placeholder), {
    target: { value },
  });

beforeEach(() => {
  put.mockReset();
  put.mockResolvedValue({});
  vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "fixtures");
});

/**
 * Owner call 2026-08-12: "nothing changes = Save disable".
 *
 * Disabling Save removed the only way out of edit mode — one control toggles
 * Edit/Save and there was no Cancel — so Cancel ships alongside it. A disabled
 * primary action is only safe when another exit exists.
 */
describe("Save is disabled until something actually changes", () => {
  it("given edit mode with no edits > then Save is disabled", () => {
    renderPanel();
    edit();
    expect(saveDisabled()).toBe(true);
  });

  it("given a real edit > then Save becomes available", async () => {
    renderPanel();
    edit();
    type("Legal Address", "12 Sukhumvit");

    await waitFor(() => {
      expect(saveDisabled()).toBe(false);
    });
  });

  it("given an edit that is reverted > then Save goes back to disabled", async () => {
    renderPanel();
    edit();
    type("Legal Address", "12 Sukhumvit");
    await waitFor(() => {
      expect(saveDisabled()).toBe(false);
    });

    type("Legal Address", "");
    await waitFor(() => {
      expect(saveDisabled()).toBe(true);
    });
  });

  it("whitespace alone is not a change", async () => {
    renderPanel();
    edit();
    type("Legal Address", "   ");

    await waitFor(() => {
      expect(saveDisabled()).toBe(true);
    });
  });

  it("pressing a disabled Save sends nothing", async () => {
    renderPanel();
    edit();
    fireEvent.click(saveButton());

    await waitFor(() => expect(screen.getByText("Cancel")).toBeTruthy());
    expect(put).not.toHaveBeenCalled();
  });
});

describe("Cancel is the way out of edit mode", () => {
  it("only exists while editing", () => {
    renderPanel();
    expect(screen.queryByText("Cancel")).toBeNull();
    edit();
    expect(screen.getByText("Cancel")).toBeTruthy();
  });

  it("returns to view mode without saving", async () => {
    renderPanel();
    edit();
    type("Legal Address", "12 Sukhumvit");

    fireEvent.click(screen.getByText("Cancel"));

    await waitFor(() => expect(screen.getByText("Edit")).toBeTruthy());
    expect(put).not.toHaveBeenCalled();
  });

  it("discards the typing, so re-entering edit does not show the abandoned value", async () => {
    renderPanel();
    edit();
    type("Legal Address", "12 Sukhumvit");
    fireEvent.click(screen.getByText("Cancel"));
    await waitFor(() => expect(screen.getByText("Edit")).toBeTruthy());

    edit();
    expect(
      (screen.getByPlaceholderText("Legal Address") as HTMLInputElement).value,
    ).toBe("");
  });
});
