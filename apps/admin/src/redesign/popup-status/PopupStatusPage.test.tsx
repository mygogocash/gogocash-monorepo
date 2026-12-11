// @vitest-environment happy-dom
/**
 * Pop-up status redesign (#4244): one render test per drawn state 1A–1D,
 * plus the viewer permission gate.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  expectOnCardFace,
  stubViewport,
} from "@/redesign/testing/stackedCards";
import type { BannerData } from "@/types/banner";

import {
  FIXTURE_HOME_1A,
  FIXTURE_HOME_ALL_SHOWING,
  FIXTURE_PAGE_ALL_SHOWING,
  FIXTURE_POPUPS_1A,
  FIXTURE_POPUPS_1B,
  FIXTURE_POPUPS_1C,
  POPUP_STATUS_FIXTURE_NOW,
} from "./popupStatusFixtures";

const api = vi.hoisted(() => ({
  fetchAdminAppOpenPopups: vi.fn(),
  fetcher: vi.fn(),
}));

const nav = vi.hoisted(() => ({
  replace: vi.fn(),
  pathname: "/banner/popup-history",
  search: "",
}));

const perms = vi.hoisted(() => ({
  manage: true,
  global: true as boolean | undefined,
  role: "admin" as string,
}));

vi.mock("@/lib/appOpenPopupApi", () => ({
  fetchAdminAppOpenPopups: api.fetchAdminAppOpenPopups,
}));

vi.mock("@/lib/axios/client", () => ({
  fetcher: api.fetcher,
  default: { get: vi.fn(), put: vi.fn(), post: vi.fn() },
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

import PopupStatusPage from "./PopupStatusPage";

function bannerForPath(path: string): BannerData {
  if (path.startsWith("/admin/banner-home")) return FIXTURE_HOME_1A;
  return FIXTURE_PAGE_ALL_SHOWING;
}

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <PopupStatusPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.manage = true;
  perms.global = true;
  perms.role = "admin";
  nav.search = "";
  api.fetchAdminAppOpenPopups.mockResolvedValue([...FIXTURE_POPUPS_1A]);
  api.fetcher.mockImplementation(async (path: string) => bannerForPath(path));
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(POPUP_STATUS_FIXTURE_NOW);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("PopupStatusPage: drawn states", () => {
  it("1A Pop-up status: Not showing list, reasons, fix buttons, phone art", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Pop-up status" }),
    ).toBeTruthy();
    expect(
      await screen.findByRole("heading", { level: 2, name: "Not showing" }),
    ).toBeTruthy();
    expect(await screen.findByText("Pop-up 2")).toBeTruthy();
    const table = screen.getByRole("table", { name: "Not showing" });
    expect(
      within(table).getByRole("columnheader", { name: "Reason" }),
    ).toBeTruthy();
    expect(screen.getAllByText("Starts later").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Needs a picture").length).toBeGreaterThan(0);
    expect(screen.getByText("Empty slot")).toBeTruthy();
    expect(screen.getByText("Switched off")).toBeTruthy();
    expect(screen.getByLabelText("App open preview, TH")).toBeTruthy();
    expect(screen.getByText("App open")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: /Add a picture · Pop-up 3/ }),
    ).toHaveAttribute("href", "/banner/modal-popups");
    expect(screen.getByRole("link", { name: /Add a banner · / })).toBeTruthy();
    expect(
      screen.getAllByRole("link", { name: /^Edit · / }).length,
    ).toBeGreaterThan(0);
  });

  it("1B Nothing broken: empty Not showing, phone still shows today", async () => {
    api.fetchAdminAppOpenPopups.mockResolvedValue([...FIXTURE_POPUPS_1B]);
    api.fetcher.mockImplementation(async (path: string) => {
      if (path.startsWith("/admin/banner-home"))
        return FIXTURE_HOME_ALL_SHOWING;
      return FIXTURE_PAGE_ALL_SHOWING;
    });
    renderPage();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Pop-up status" }),
    ).toBeTruthy();
    expect(await screen.findByText("Nothing broken")).toBeTruthy();
    expect(
      screen.getByText("Every place with content is live right now."),
    ).toBeTruthy();
    expect(screen.getByText("App open")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /^Edit · / })).toBeNull();
  });

  it("1C No pop-up today: phone empty copy, Starts later still listed", async () => {
    api.fetchAdminAppOpenPopups.mockResolvedValue([...FIXTURE_POPUPS_1C]);
    api.fetcher.mockImplementation(async (path: string) => {
      if (path.startsWith("/admin/banner-home"))
        return FIXTURE_HOME_ALL_SHOWING;
      return FIXTURE_PAGE_ALL_SHOWING;
    });
    renderPage();
    expect(await screen.findByText("No pop-up today")).toBeTruthy();
    expect(screen.getByText("Members open straight to the home.")).toBeTruthy();
    expect(await screen.findByText("Pop-up 1")).toBeTruthy();
    expect(screen.getByText("Starts later")).toBeTruthy();
  });

  it("1D Could not load: error state with retry", async () => {
    api.fetchAdminAppOpenPopups.mockRejectedValueOnce({
      response: {
        status: 500,
        data: { message: "Popup set unavailable for this market." },
      },
    });
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Could not load pop-up status/);
    expect(alert.textContent).toMatch(/Popup set unavailable/);
    expect(
      screen.getByRole("button", { name: /Try again|Retry/i }),
    ).toBeTruthy();
  });
});

describe("PopupStatusPage: permissions", () => {
  it("viewer (analyst@gogocash.co) loads with no fix controls", async () => {
    perms.manage = false;
    perms.role = "viewer";
    renderPage();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Pop-up status" }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText("Pop-up 2")).toBeTruthy();
    });
    expect(screen.queryByRole("link", { name: /Add a picture/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Add a banner/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /^Edit · / })).toBeNull();
  });
});

describe("PopupStatusPage: on a phone, below 768px (#5707)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("Not showing is cards with the reason pill and the fix link, and no table", async () => {
    stubViewport(390);
    renderPage();
    const list = await screen.findByRole("list", { name: "Not showing" });
    expect(screen.queryByRole("table")).toBeNull();
    const items = within(list).getAllByRole("listitem");
    expect(items.length).toBeGreaterThan(2);
    const withPicture = items.find((item) =>
      within(item).queryByText("Needs a picture"),
    );
    expect(withPicture).toBeTruthy();
    expect(
      within(withPicture as HTMLElement)
        .getByText("Needs a picture")
        .closest("details"),
    ).toBeNull();
    // Every fact on the card's face, never under More details (#5707 review
    // round 1, L1).
    expectOnCardFace(withPicture as HTMLElement, {
      why: "Needs a picture",
      place: /Pop-up 3/,
      opens: /\S/,
    });
    const fix = within(withPicture as HTMLElement).getByRole("link", {
      name: /Add a picture · Pop-up 3/,
    });
    expect(fix).toHaveAttribute("href", "/banner/modal-popups");
    expect(fix.closest("details")).toBeNull();
  });

  it("a viewer's cards carry no fix link", async () => {
    stubViewport(390);
    perms.manage = false;
    perms.role = "viewer";
    renderPage();
    const list = await screen.findByRole("list", { name: "Not showing" });
    expect(within(list).queryAllByRole("link")).toHaveLength(0);
  });

  it("drops unsafe javascript: popup image URLs in the phone preview", async () => {
    const unsafe = FIXTURE_POPUPS_1A.map((popup, index) =>
      index === 0
        ? {
            ...popup,
            imageDesktop: "javascript:alert(1)",
            imageMobile: "javascript:alert(1)",
          }
        : popup,
    );
    api.fetchAdminAppOpenPopups.mockResolvedValue(unsafe);
    const { container } = renderPage();
    await screen.findByText("Pop-up 1");
    expect(container.querySelector("img")).toBeNull();
  });
});
