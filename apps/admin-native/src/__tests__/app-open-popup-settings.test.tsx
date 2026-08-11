// @vitest-environment happy-dom
import { fireEvent, screen, waitFor } from "@testing-library/react";
// Themed components need a provider: useThemedStyles throws without one so
// that unstyled UI fails loudly rather than silently.
import { renderWithTheme as render } from "@admin/test-support/renderWithTheme";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AppOpenPopup } from "@gogocash/contracts";

const request = vi.fn();
vi.mock("@admin/api/sharedClient", () => ({
  getSharedAdminApiClient: async () => ({ request }),
}));
let writesEnabled = true;
vi.mock("@admin/auth/AdminSessionProvider", () => ({
  useSharedAdminSession: () => ({
    state: {
      status: "signed-in",
      identity: { _id: "a1", role: "superadmin", writesEnabled },
    },
    signIn: vi.fn(),
    signOut: vi.fn(),
  }),
}));

import {
  describePopupSetSave,
  saveAdminAppOpenPopups,
} from "@admin/api/appOpenPopupApi";
import { AppOpenPopupSettingsScreen } from "@admin/screens/AppOpenPopupSettingsScreen";
import { SCREEN_REGISTRY } from "@admin/migration/screenRegistry";

const NOW = new Date("2026-08-09T12:00:00+07:00");
const client = { request } as never;

function popup(over: Partial<AppOpenPopup> = {}): AppOpenPopup {
  return {
    id: "p1",
    order: 1,
    imageDesktop: "https://cdn.example/a.png",
    imageMobile: "https://cdn.example/a.png",
    link: "https://gogocash.co/a",
    duration: "3",
    startDate: "2026-08-01",
    endForever: false,
    endDate: "2026-12-31",
    enabled: true,
    ...over,
  };
}

beforeEach(() => request.mockReset());

describe("describePopupSetSave", () => {
  it("COUNTS what will be deleted — the part not on screen", () => {
    // The rows that vanish are by definition the ones not in front of the
    // operator. "Save popups" would be true and useless.
    const { effect, consequences } = describePopupSetSave(
      [popup({ id: "a" }), popup({ id: "b" }), popup({ id: "c" })],
      [popup({ id: "a" })],
    );
    expect(effect).toBe("Replace the app-open popup set with 1 popup");
    expect(consequences[0]).toBe("Deletes 2 popups that are saved now.");
  });

  it("says nothing about deletion when nothing is removed", () => {
    const { consequences } = describePopupSetSave([popup()], [popup()]);
    expect(consequences).toEqual([]);
  });

  it("names the empty set as a state, not just a count", () => {
    const { consequences } = describePopupSetSave([popup(), popup()], []);
    // Clearing the set is the outcome most easily reached by accident.
    expect(consequences).toContain("Deletes 2 popups that are saved now.");
    expect(consequences).toContain("No popup will be shown on app open.");
  });

  it("uses singular wording for one", () => {
    const { effect, consequences } = describePopupSetSave(
      [popup({ id: "a" }), popup({ id: "b" })],
      [popup({ id: "a" })],
    );
    expect(effect).toContain("with 1 popup");
    expect(consequences[0]).toBe("Deletes 1 popup that is saved now.");
  });
});

describe("saveAdminAppOpenPopups", () => {
  it("PUTs the whole set", async () => {
    request.mockResolvedValueOnce({ popups: [] });
    await saveAdminAppOpenPopups(client, []);

    const [url, init] = request.mock.calls[0];
    expect(url).toBe("/admin/app-open-popups");
    expect(init.method).toBe("PUT");
    // Sending [] is how the set is cleared — the API defines it that way.
    expect(JSON.parse(init.body)).toEqual({ popups: [] });
  });
});

describe("AppOpenPopupSettingsScreen", () => {
  const press = (label: string) =>
    fireEvent.click(
      screen.getAllByRole("button").find((b) => b.textContent === label)!,
    );

  it("is ported", () => {
    expect(
      SCREEN_REGISTRY.find((e) => e.route === "/banner/modal-popups")?.status,
    ).toBe("ported");
  });

  it("removing a row edits the DRAFT and sends nothing", async () => {
    request.mockResolvedValueOnce({
      popups: [popup({ id: "a" }), popup({ id: "b", order: 2 })],
    });
    render(<AppOpenPopupSettingsScreen now={() => NOW} />);
    await waitFor(() => expect(screen.getAllByText("Remove")).toHaveLength(2));

    request.mockClear();
    press("Remove");

    await waitFor(() => expect(screen.getAllByText("Remove")).toHaveLength(1));
    expect(request).not.toHaveBeenCalled();
  });

  it("states the deletion count in the confirmation", async () => {
    request.mockResolvedValueOnce({
      popups: [popup({ id: "a" }), popup({ id: "b", order: 2 })],
    });
    render(<AppOpenPopupSettingsScreen now={() => NOW} />);
    await waitFor(() => expect(screen.getAllByText("Remove")).toHaveLength(2));

    press("Remove");
    request.mockClear();
    press("Review changes");

    await waitFor(() =>
      expect(
        screen.getByText(/Deletes 1 popup that is saved now/),
      ).toBeTruthy(),
    );
    // Asserted as "no PUT", not "no calls": the initial load is a legitimate
    // GET on the same path, so a bare call count would hide a real regression.
    expect(request.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(
      false,
    );
  });

  it("adopts the SERVER's set after saving, not the draft", async () => {
    request.mockResolvedValueOnce({
      popups: [popup({ id: "a" }), popup({ id: "b", order: 2 })],
    });
    render(<AppOpenPopupSettingsScreen now={() => NOW} />);
    await waitFor(() => expect(screen.getAllByText("Remove")).toHaveLength(2));

    press("Remove");
    press("Review changes");
    await waitFor(() => expect(screen.getByText("Save")).toBeTruthy());

    // Order is server-assigned, so the draft is not what exists even on success.
    request.mockResolvedValueOnce({
      popups: [popup({ id: "b", order: 1, link: "https://gogocash.co/b" })],
    });
    press("Save");

    await waitFor(() =>
      expect(screen.getByText(/gogocash\.co\/b/)).toBeTruthy(),
    );
  });

  it("cannot save when nothing changed", async () => {
    request.mockResolvedValueOnce({ popups: [popup()] });
    render(<AppOpenPopupSettingsScreen now={() => NOW} />);
    await waitFor(() => expect(screen.getByText("Remove")).toBeTruthy());

    const save = screen
      .getAllByRole("button")
      .find((b) => b.textContent === "Review changes")!;
    expect((save as HTMLButtonElement).disabled).toBe(true);
  });
});
