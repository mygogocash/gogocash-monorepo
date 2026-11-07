// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  signOut: vi.fn(),
  revokeBff: vi.fn(),
  revokeDirect: vi.fn(),
  pathname: "/withdraw",
}));
vi.mock("next/navigation", () => ({
  usePathname: () => h.pathname,
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { name: "Admin", email: "admin@gogocash.co" } },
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

import FrameProfileMenu from "./FrameProfileMenu";

const opener = () => screen.getByRole("button", { name: "Open account menu" });

beforeEach(() => {
  h.pathname = "/withdraw";
  h.signOut.mockResolvedValue(undefined);
  h.revokeBff.mockResolvedValue(undefined);
});

// vitest globals are off, so RTL's auto-cleanup never registers.
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("FrameProfileMenu, page 80 · 1D (owner, 28 Oct 2026; #4354)", () => {
  it("given the account button > then two initials, and the menu is closed", () => {
    render(<FrameProfileMenu />);
    expect(opener().textContent).toBe("AD");
    expect(opener().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("link", { name: "Profile" })).toBeNull();
  });

  it("given the menu opens > then the admin, then Admin guide, Profile, Account settings and Sign out, in that order", () => {
    render(<FrameProfileMenu />);
    fireEvent.click(opener());
    expect(opener().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("admin@gogocash.co")).toBeTruthy();
    expect(
      screen
        .getAllByRole("link")
        .map((a) => [a.textContent, a.getAttribute("href")]),
    ).toEqual([
      ["Admin guide", "/support"],
      ["Profile", "/profile"],
      ["Account settings", "/account-settings"],
    ]);
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /theme|dark|light/i }),
    ).toBeNull();
  });

  it.each([
    ["/account-settings", "Account settings"],
    ["/profile", "Profile"],
    ["/support", "Admin guide"],
  ])(
    "given %s > then only %s is the current page in the menu (#5705 P2-13)",
    (path, current) => {
      h.pathname = path;
      render(<FrameProfileMenu />);
      fireEvent.click(opener());
      const marked = screen
        .getAllByRole("link")
        .filter((a) => a.getAttribute("aria-current") === "page")
        .map((a) => a.textContent);
      expect(marked).toEqual([current]);
    },
  );

  // #5705 review round 1, L5: a sighted admin sees it too, drawn as the
  // section menu draws its current item.
  it("given /profile > then Profile is drawn as the current item and the others are not", () => {
    h.pathname = "/profile";
    render(<FrameProfileMenu />);
    fireEvent.click(opener());
    const look = (name: string) =>
      (screen.getByRole("link", { name }).getAttribute("class") ?? "").split(
        /\s+/,
      );
    expect(look("Profile")).toEqual(
      expect.arrayContaining([
        "bg-ggc-accent-soft",
        "text-ggc-accent-strong",
        "font-bold",
      ]),
    );
    expect(look("Account settings")).not.toContain("bg-ggc-accent-soft");
    expect(look("Account settings")).not.toContain("font-bold");
  });

  it("given a page that is none of its entries > then none is current", () => {
    h.pathname = "/withdraw";
    render(<FrameProfileMenu />);
    fireEvent.click(opener());
    expect(
      screen.getAllByRole("link").filter((a) => a.getAttribute("aria-current")),
    ).toEqual([]);
  });

  it("given Escape > then the menu closes and focus returns to the account button", () => {
    render(<FrameProfileMenu />);
    fireEvent.click(opener());
    screen.getByRole("link", { name: "Profile" }).focus();
    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(screen.queryByRole("link", { name: "Profile" })).toBeNull();
    expect(document.activeElement).toBe(opener());
  });

  it("given a press outside > then the menu closes", () => {
    render(
      <div>
        <p>outside</p>
        <FrameProfileMenu />
      </div>,
    );
    fireEvent.click(opener());
    fireEvent.mouseDown(screen.getByText("outside"));
    expect(screen.queryByRole("link", { name: "Profile" })).toBeNull();
  });

  it("given an entry > then following it closes the menu", () => {
    render(<FrameProfileMenu />);
    fireEvent.click(opener());
    fireEvent.click(screen.getByRole("link", { name: "Account settings" }));
    expect(screen.queryByRole("link", { name: "Account settings" })).toBeNull();
  });

  it.each([
    ["Cmd", { metaKey: true }],
    ["Ctrl", { ctrlKey: true }],
    ["Shift", { shiftKey: true }],
    ["Alt", { altKey: true }],
    ["the middle button", { button: 1 }],
  ])(
    "given an entry pressed with %s (open in a new tab or window) > then the menu stays open with focus on the entry, since this tab does not navigate (#5707 review round 2 L2, sibling)",
    (_, modifier) => {
      render(<FrameProfileMenu />);
      fireEvent.click(opener());
      const entry = screen.getByRole("link", { name: "Admin guide" });
      entry.focus();
      fireEvent.click(entry, modifier);
      expect(screen.getByRole("link", { name: "Admin guide" })).toBe(entry);
      expect(document.activeElement).toBe(entry);
    },
  );

  it("given Sign out > then the session is revoked and the admin goes to /signin", async () => {
    render(<FrameProfileMenu />);
    fireEvent.click(opener());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    });
    expect(h.revokeBff).toHaveBeenCalledTimes(1);
    expect(h.signOut).toHaveBeenCalledWith({ callbackUrl: "/signin" });
  });

  it("given the sign-out cannot be confirmed > then it says so and nothing signs out", async () => {
    h.revokeBff.mockRejectedValue(new Error("network"));
    render(<FrameProfileMenu />);
    fireEvent.click(opener());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Sign-out could not be confirmed. Your session is still active; try again.",
    );
    expect(h.signOut).not.toHaveBeenCalled();
  });
});
