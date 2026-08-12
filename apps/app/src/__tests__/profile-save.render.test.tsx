import { createElement } from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MobileSession } from "@mobile/auth/session";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const put = vi.fn();
let activeSession: MobileSession | null = null;
const getSession = vi.fn(async () => activeSession);
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get: vi.fn(), post: vi.fn(), put }),
  resetSharedMobileApiClientForTests: () => {},
}));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({ getSession }),
}));

import { ToastProvider } from "@mobile/components/Toast";
import { ProfileInfoPanel } from "@mobile/components/ProfileInfoPanel";
const session = {
  _id: "user-1",
  access_token: "token",
  email: "member@example.test",
  username: "Member",
} as unknown as MobileSession;
const otherSession = {
  _id: "user-2",
  access_token: "other-token",
  email: "other@example.test",
  username: "Other",
} as unknown as MobileSession;

const panelTree = (panelSession: MobileSession) =>
  createElement(
    ToastProvider,
    {},
    createElement(ProfileInfoPanel, { session: panelSession }),
  );
const renderPanel = (panelSession = session) => render(panelTree(panelSession));
const switchSession = (
  view: RenderResult,
  panelSession: MobileSession,
) => {
  activeSession = panelSession;
  view.rerender(panelTree(panelSession));
};

const edit = () => fireEvent.click(screen.getByText("Edit"));
const save = () => fireEvent.click(screen.getByText("Save"));
const type = (placeholder: string, value: string) =>
  fireEvent.change(screen.getByPlaceholderText(placeholder), {
    target: { value },
  });

beforeEach(() => {
  activeSession = session;
  getSession.mockClear();
  put.mockReset();
  put.mockResolvedValue({});
  vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "fixtures");
});

/**
 * Before this, Save validated and then printed "Personal information updated
 * successfully!" without ever calling the API — every edit was silently lost on
 * reload. These cases pin that the message now follows a real 2xx, and that a
 * failure is reported instead of being dressed up as success.
 */
describe("Personal Information — Save actually persists", () => {
  it("given an edited field > then it PUTs /user/profile", async () => {
    renderPanel();
    edit();
    type("Legal Address", "12 Sukhumvit");
    save();

    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    const [path, body] = put.mock.calls[0];
    expect(path).toBe("/user/profile");
    expect(body).toEqual({ legal_address: "12 Sukhumvit" });
    expect(put.mock.calls[0][3]).toEqual({
      expectedSessionIdentity: {
        accessToken: "token",
        accountId: "user-1",
      },
    });
  });

  it("sends the region fields the postcode derived", async () => {
    renderPanel();
    edit();
    fireEvent.click(screen.getByLabelText("Country"));
    fireEvent.click(await screen.findByText("Thailand"));
    await waitFor(() => {
      expect(screen.getByLabelText("Country").textContent).toContain("Thailand");
    });
    type("Zip Code", "50000");
    await waitFor(() => {
      expect(screen.getByLabelText("State").textContent).toContain(
        "Chiang Mai",
      );
    });
    save();

    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put.mock.calls[0][1]).toMatchObject({
      city: "Mueang Chiang Mai",
      state: "Chiang Mai",
      zip: "50000",
    });
  });

  it("freezes the submitted snapshot until a delayed request resolves", async () => {
    let release: () => void = () => undefined;
    put.mockImplementation(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    renderPanel();
    edit();
    type("Legal Address", "12 Sukhumvit");
    save();

    await waitFor(() => expect(put).toHaveBeenCalled());
    expect(screen.queryByText(/updated successfully/i)).toBeNull();
    const address = screen.getByPlaceholderText(
      "Legal Address",
    ) as HTMLInputElement;
    expect(address.readOnly).toBe(true);
    // A disabled native/web input cannot accept value B while payload A is in
    // flight, so the displayed value remains the exact submitted snapshot.
    expect(address.value).toBe("12 Sukhumvit");

    release();
    expect(await screen.findByText(/updated successfully/i)).toBeTruthy();
    expect(screen.getByText("12 Sukhumvit")).toBeTruthy();
    expect(screen.queryByText("99 Changed Too Late")).toBeNull();
  });

  it("rejects stale edits when the account switches before Save", async () => {
    const view = renderPanel();
    edit();
    type("Legal Address", "12 Sukhumvit");

    switchSession(view, otherSession);

    expect(
      await screen.findByText(/account changed while Personal Information was open/i),
    ).toBeTruthy();
    expect(screen.queryByText("Save")).toBeNull();
    expect(screen.queryByText("12 Sukhumvit")).toBeNull();
    expect(put).not.toHaveBeenCalled();
  });

  it("never reports success when the account switches in flight", async () => {
    let release: () => void = () => undefined;
    put.mockImplementation(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const view = renderPanel();
    edit();
    type("Legal Address", "12 Sukhumvit");
    save();
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));

    switchSession(view, otherSession);
    release();

    expect(
      await screen.findByText(/account changed while Personal Information was open/i),
    ).toBeTruthy();
    expect(screen.queryByText(/updated successfully/i)).toBeNull();
    expect(screen.queryByText("12 Sukhumvit")).toBeNull();
  });

  it("given the request fails > then it says so and stays in edit mode", async () => {
    put.mockRejectedValue(new Error("network down"));
    renderPanel();
    edit();
    type("Legal Address", "12 Sukhumvit");
    save();

    expect(
      await screen.findByText(/could not save|couldn't save/i),
    ).toBeTruthy();
    expect(screen.queryByText(/updated successfully/i)).toBeNull();
    // the member keeps their typing and can retry
    expect(screen.getByText("Save")).toBeTruthy();
  });

  it("given nothing was changed > then Save is inert and Cancel is the exit", async () => {
    // Save is disabled while the form matches what was opened (see
    // profile-save-dirty-state.render.test.tsx), so pressing it must do
    // nothing at all — and Cancel is what returns to view mode.
    renderPanel();
    edit();
    save();

    expect(put).not.toHaveBeenCalled();
    expect(screen.getByText("Save")).toBeTruthy();

    fireEvent.click(screen.getByText("Cancel"));
    await waitFor(() => expect(screen.getByText("Edit")).toBeTruthy());
    expect(put).not.toHaveBeenCalled();
  });
});
