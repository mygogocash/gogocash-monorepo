// @vitest-environment happy-dom
/**
 * Admin guide (tab 80, #4272): one render check per drawn board. Content is
 * app-local — no server call, so every role sees the same read-only UI.
 */
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  signOut: vi.fn(),
  revokeBff: vi.fn(),
  revokeDirect: vi.fn(),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: {
        name: "Analyst",
        email: "analyst@gogocash.co",
        role: "analyst",
      },
    },
  }),
  signOut: h.signOut,
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    logoutBffAdminSession: h.revokeBff,
    logoutDirectAdminSession: h.revokeDirect,
  },
}));

vi.mock("@/lib/adminDirectApi", () => ({
  isAdminDirectApiEnabled: () => false,
}));

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

import { address, startAt } from "../testing/addressHistory";
import FrameProfileMenu from "../frame/FrameProfileMenu";
import AdminGuidePage from "./AdminGuidePage";
import { GUIDE_GROUPS, GUIDE_HOW_TOS } from "./guideHowTos";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

beforeEach(() => {
  startAt("/support");
  h.signOut.mockResolvedValue(undefined);
  h.revokeBff.mockResolvedValue(undefined);
});

describe("AdminGuidePage boards", () => {
  it("1A Admin guide > search, six groups, three how-tos each, no edit controls", () => {
    render(<AdminGuidePage />);

    expect(screen.getByRole("heading", { name: "Admin guide" })).toBeTruthy();
    expect(
      screen.getByRole("searchbox", { name: "Search how-tos" }),
    ).toBeTruthy();

    for (const group of GUIDE_GROUPS) {
      expect(screen.getByRole("heading", { name: group.label })).toBeTruthy();
    }

    for (const howTo of GUIDE_HOW_TOS) {
      expect(
        screen.getByRole("button", { name: new RegExp(howTo.title) }),
      ).toBeTruthy();
    }

    expect(screen.queryByRole("switch")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /save|edit|undo|delete/i }),
    ).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("1B A how-to opened > numbered steps, page link, updated date; Esc closes", async () => {
    const user = userEvent.setup();
    render(<AdminGuidePage />);

    await user.click(
      screen.getByRole("button", { name: /Approve a withdraw request/ }),
    );

    const panel = screen.getByRole("dialog", {
      name: "Approve a withdraw request",
    });
    expect(within(panel).getByText(/Updated /)).toBeTruthy();
    expect(
      within(panel)
        .getByRole("link", { name: "Open Withdraw requests" })
        .getAttribute("href"),
    ).toBe("/withdraw");

    const steps = within(panel).getByRole("list", {
      name: "Approve a withdraw request, steps",
    });
    expect(within(steps).getAllByRole("listitem")).toHaveLength(3);
    expect(
      within(steps).getByText(/Open Money › Withdraw requests/),
    ).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("dialog", { name: "Approve a withdraw request" }),
    ).toBeNull();
  });

  it("1C No results > empty state and Clear filters", async () => {
    const user = userEvent.setup();
    render(<AdminGuidePage />);

    await user.type(
      screen.getByRole("searchbox", { name: "Search how-tos" }),
      "zzzz-no-match-xyz",
    );

    expect(
      await screen.findByText("No how-tos match that search"),
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Money" })).toBeNull();

    await user.click(screen.getByRole("button", { name: /clear filters/i }));
    expect(screen.getByRole("heading", { name: "Money" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Approve a withdraw request/ }),
    ).toBeTruthy();
  });

  it("1D The guide in the profile menu > Admin guide first, href /support", () => {
    render(<FrameProfileMenu />);
    fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
    const links = screen.getAllByRole("link");
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Admin guide", "/support"],
      ["Profile", "/profile"],
      ["Account settings", "/account-settings"],
    ]);
  });

  it("viewer (analyst@gogocash.co) loads with no edit or decision control", () => {
    render(<AdminGuidePage />);
    expect(screen.getByRole("heading", { name: "Admin guide" })).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Save$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit$/i })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    // Session email is only on the profile menu; the guide itself has no role gate.
    expect(screen.queryByText("analyst@gogocash.co")).toBeNull();
  });
});

describe("Admin guide keeps its view in the address (#5707)", () => {
  it("a copied link opens that how-to", async () => {
    startAt("/support?open=approve-withdraw");
    render(<AdminGuidePage />);
    expect(
      await screen.findByRole("dialog", { name: "Approve a withdraw request" }),
    ).toBeTruthy();
    expect(address()).toBe("/support?open=approve-withdraw");
  });

  it("opening a how-to adds one entry, and Back closes the panel", async () => {
    const user = userEvent.setup();
    render(<AdminGuidePage />);
    const before = window.history.length;
    await user.click(
      screen.getByRole("button", { name: /Approve a withdraw request/ }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Approve a withdraw request" }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(address()).toBe("/support?open=approve-withdraw"),
    );
    expect(window.history.length).toBe(before + 1);
    await act(async () => {
      window.history.back();
    });
    await waitFor(() => {
      expect(address()).toBe("/support");
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("keeps a well-formed id until the catalog is read, then drops one the guide does not have", async () => {
    startAt("/support?open=missing_how_to");
    render(<AdminGuidePage />);
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(address()).toBe("/support"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("strips an open value that is not a how-to id and leaves the other keys", async () => {
    startAt("/support?open=ada%40example.com&kept=1");
    render(<AdminGuidePage />);
    await screen.findByRole("heading", { level: 1, name: "Admin guide" });
    await waitFor(() => expect(address()).toBe("/support?kept=1"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps a search on the page and out of the address", async () => {
    const user = userEvent.setup();
    render(<AdminGuidePage />);
    await user.type(
      screen.getByRole("searchbox", { name: "Search how-tos" }),
      "withdraw",
    );
    expect(address()).toBe("/support");
    expect(
      screen.getByRole("button", { name: /Approve a withdraw request/ }),
    ).toBeTruthy();
  });
});
