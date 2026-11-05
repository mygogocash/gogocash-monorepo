// @vitest-environment happy-dom
/**
 * Modal pop-ups redesign (#4243): one render test per drawn state 1A–1E,
 * plus the viewer permission gate and Escape.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FIXTURE_POPUPS_1A, POPUPS_FIXTURE_NOW } from "./popupFixtures";

const api = vi.hoisted(() => ({
  fetchAdminAppOpenPopups: vi.fn(),
  saveAdminAppOpenPopups: vi.fn(),
  uploadAppOpenPopupMedia: vi.fn(),
}));

const nav = vi.hoisted(() => ({
  replace: vi.fn(),
  pathname: "/banner/modal-popups",
  search: "",
}));

const perms = vi.hoisted(() => ({
  manage: true,
  global: true as boolean | undefined,
  role: "admin" as string,
}));

vi.mock("@/lib/appOpenPopupApi", () => ({
  fetchAdminAppOpenPopups: api.fetchAdminAppOpenPopups,
  saveAdminAppOpenPopups: api.saveAdminAppOpenPopups,
  uploadAppOpenPopupMedia: api.uploadAppOpenPopupMedia,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) =>
      permission === "banner:manage" ? perms.manage : true,
    canMutateGlobal: perms.global,
    role: perms.role,
  }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: {
        email:
          perms.role === "viewer" ? "analyst@gogocash.co" : "admin@gogocash.co",
        role: perms.role,
      },
    },
  }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ replace: nav.replace }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import PopupsPage from "./PopupsPage";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <PopupsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.manage = true;
  perms.global = true;
  perms.role = "admin";
  nav.search = "";
  api.fetchAdminAppOpenPopups.mockResolvedValue([...FIXTURE_POPUPS_1A]);
  api.saveAdminAppOpenPopups.mockResolvedValue([...FIXTURE_POPUPS_1A]);
  api.uploadAppOpenPopupMedia.mockResolvedValue(
    "https://cdn.example/uploaded.png",
  );
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(POPUPS_FIXTURE_NOW);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("PopupsPage: drawn states", () => {
  it("1A Modal pop-ups: three rows, status words, set full", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Modal pop-ups",
      }),
    ).toBeTruthy();
    expect(await screen.findByText("Pop-up 1")).toBeTruthy();
    expect(screen.getByText("Pop-up 2")).toBeTruthy();
    expect(screen.getByText("Pop-up 3")).toBeTruthy();
    expect(screen.getByText("Showing")).toBeTruthy();
    expect(screen.getByText("Starts later")).toBeTruthy();
    expect(screen.getByText("Needs a picture")).toBeTruthy();
    expect(screen.getByLabelText("App open preview, TH")).toBeTruthy();
    expect(screen.getByText(/The set is full \(3 pop-ups\)/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a pop-up" })).toBeDisabled();
    expect(screen.getAllByRole("button", { name: /^Edit / })).toHaveLength(3);
  });

  it("1B A pop-up on edit mode: pictures, opens, stays, dates, On, Remove", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByText("Pop-up 1");
    await user.click(screen.getByRole("button", { name: "Edit Pop-up 1" }));
    const panel = await screen.findByRole("dialog", { name: "Pop-up 1" });
    expect(panel.className).toContain("w-[440px]");
    expect(
      within(panel).getAllByText(/Keep the top-right corner clear/).length,
    ).toBeGreaterThan(0);
    expect(within(panel).getAllByText("Phone picture").length).toBeGreaterThan(
      0,
    );
    expect(
      within(panel).getAllByText("Computer picture").length,
    ).toBeGreaterThan(0);
    expect(within(panel).getByLabelText("Outside link")).toHaveValue(
      "https://www.bananastore.com/th",
    );
    expect(within(panel).getByLabelText("How long it stays")).toHaveValue("5");
    expect(within(panel).getByLabelText("Start")).toHaveValue("2026-10-01");
    expect(within(panel).getByLabelText("On")).toBeChecked();
    expect(within(panel).getByRole("button", { name: "Remove" })).toBeTruthy();
  });

  it("1C Remove a pop-up: asks first, then drops the row", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByText("Pop-up 1");
    await user.click(screen.getByRole("button", { name: "Edit Pop-up 1" }));
    await screen.findByRole("dialog", { name: "Pop-up 1" });
    await user.click(screen.getByRole("button", { name: "Remove" }));
    const ask = await screen.findByRole("dialog", {
      name: /Remove Pop-up 1/,
    });
    expect(
      within(ask).getByText(/takes the pop-up out of the set/),
    ).toBeTruthy();
    await user.click(
      within(ask).getByRole("button", { name: "Remove pop-up" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Pop-up 1" })).toBeNull();
    });
    // Labels renumber after remove; the set drops from 3 → 2.
    expect(screen.getAllByRole("button", { name: /^Edit / })).toHaveLength(2);
    expect(
      screen.getByRole("region", { name: "Unsaved changes" }),
    ).toBeTruthy();
  });

  it("1D Unsaved changes: bar appears after an edit", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByText("Pop-up 1");
    await user.click(screen.getByRole("button", { name: "Edit Pop-up 1" }));
    const panel = await screen.findByRole("dialog", { name: "Pop-up 1" });
    const link = within(panel).getByLabelText("Outside link");
    await user.clear(link);
    await user.type(link, "https://www.bananastore.com/th?edited=1");
    expect(
      await screen.findByRole("region", { name: "Unsaved changes" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Save pop-ups for Thailand" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Discard" })).toBeTruthy();
  });

  it("1E Could not save: shows the API's words", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    api.saveAdminAppOpenPopups.mockRejectedValueOnce({
      response: {
        status: 400,
        data: {
          message: "A picture did not finish uploading. Try again.",
        },
      },
    });
    renderPage();
    await screen.findByText("Pop-up 1");
    await user.click(screen.getByRole("button", { name: "Edit Pop-up 1" }));
    const panel = await screen.findByRole("dialog", { name: "Pop-up 1" });
    const link = within(panel).getByLabelText("Outside link");
    await user.clear(link);
    await user.type(link, "https://www.bananastore.com/th?fail=1");
    await user.click(
      screen.getByRole("button", { name: "Save pop-ups for Thailand" }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Could not save/);
    expect(alert.textContent).toMatch(/picture did not finish uploading/);
  });
});

// #5117: a web-only popup reached the iOS app and App Review rejected it.
describe("PopupsPage: platforms (#5117)", () => {
  it("names each pop-up's platforms, ticks them in the panel, and saves the choice", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByText("Pop-up 1");
    expect(screen.getAllByText("Shows on: Web, iOS, Android")).toHaveLength(3);

    await user.click(screen.getByRole("button", { name: "Edit Pop-up 1" }));
    const panel = await screen.findByRole("dialog", { name: "Pop-up 1" });
    const box = (name: string) => within(panel).getByRole("checkbox", { name });
    expect(box("Web")).toBeChecked();
    expect(box("iOS")).toBeChecked();
    expect(box("Android")).toBeChecked();

    await user.click(box("iOS"));
    await user.click(box("Android"));
    expect(await screen.findByText("Shows on: Web")).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "Save pop-ups for Thailand" }),
    );

    await waitFor(() =>
      expect(api.saveAdminAppOpenPopups).toHaveBeenCalledTimes(1),
    );
    const [sent] = api.saveAdminAppOpenPopups.mock.calls[0] as [
      { platforms: string[] }[],
    ];
    expect(sent.map((popup) => popup.platforms)).toEqual([
      ["web"],
      ["web", "ios", "android"],
      ["web", "ios", "android"],
    ]);
  });

  it("groups the platform checkboxes under a Shows on group, so screen readers announce it", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByText("Pop-up 1");
    await user.click(screen.getByRole("button", { name: "Edit Pop-up 1" }));
    const panel = await screen.findByRole("dialog", { name: "Pop-up 1" });

    const group = within(panel).getByRole("group", { name: "Shows on" });
    expect(
      within(group)
        .getAllByRole("checkbox")
        .map((box) => box.closest("label")?.textContent),
    ).toEqual(["Web", "iOS", "Android"]);
  });

  it("warns that older app versions show every pop-up, so store campaigns stay off until they are retired", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByText("Pop-up 1");
    await user.click(screen.getByRole("button", { name: "Edit Pop-up 1" }));
    const panel = await screen.findByRole("dialog", { name: "Pop-up 1" });

    const hint = within(panel).getByText(
      /App versions released before this setting ignore it and show every pop-up/,
    );
    expect(hint.textContent).toMatch(
      /keep App Store, Google Play and download-the-app pop-ups switched off until those versions are retired/,
    );
    expect(within(panel).queryByText(/tick Web only/i)).toBeNull();
  });

  it("blocks Save when a pop-up has no platform, and says which one", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByText("Pop-up 1");
    await user.click(screen.getByRole("button", { name: "Edit Pop-up 1" }));
    const panel = await screen.findByRole("dialog", { name: "Pop-up 1" });
    for (const name of ["Web", "iOS", "Android"]) {
      await user.click(within(panel).getByRole("checkbox", { name }));
    }
    expect(await screen.findByText("Shows on: none")).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "Save pop-ups for Thailand" }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Pop-up 1: choose at least one platform/);
    expect(api.saveAdminAppOpenPopups).not.toHaveBeenCalled();
  });
});

describe("PopupsPage: permissions", () => {
  it("viewer (analyst@gogocash.co) loads with no Edit control", async () => {
    perms.manage = false;
    perms.role = "viewer";
    renderPage();
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Modal pop-ups",
      }),
    ).toBeTruthy();
    expect(await screen.findByText("Showing")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
    expect(screen.getByRole("button", { name: "Add a pop-up" })).toBeDisabled();
    expect(
      screen.queryByRole("region", { name: "Unsaved changes" }),
    ).toBeNull();
  });

  it("country team sees the worldwide rule and no edit controls", async () => {
    perms.global = false;
    renderPage();
    expect(
      await screen.findByText(
        /Country teams cannot change worldwide app-open popups/,
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
  });
});

describe("PopupsPage: Escape", () => {
  it("Escape closes the edit panel", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByText("Pop-up 1");
    await user.click(screen.getByRole("button", { name: "Edit Pop-up 1" }));
    expect(
      await screen.findByRole("dialog", { name: "Pop-up 1" }),
    ).toBeTruthy();
    await act(async () => {
      await user.keyboard("{Escape}");
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Pop-up 1" })).toBeNull();
    });
  });
});
