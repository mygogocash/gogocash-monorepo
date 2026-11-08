// @vitest-environment happy-dom
/**
 * Store banners redesign (#4257): one render test per drawn state 1A–1F,
 * plus viewer and country-team permission gates.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { cardParts, stackedCard } from "@/redesign/testing/stackedCards";
import type { CatalogBanner } from "@/types/catalog";

const api = vi.hoisted(() => ({
  listStoreBanners: vi.fn(),
  createStoreBanner: vi.fn(),
  updateStoreBanner: vi.fn(),
  archiveStoreBanner: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  role: "admin" as string,
  canMutateGlobal: true,
  denied: new Set<string>(),
}));

vi.mock("./bannerApi", () => ({
  listStoreBanners: api.listStoreBanners,
  createStoreBanner: api.createStoreBanner,
  updateStoreBanner: api.updateStoreBanner,
  archiveStoreBanner: api.archiveStoreBanner,
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: {
        email:
          perms.role === "viewer" ? "analyst@gogocash.co" : "admin@gogocash.co",
        role: perms.role,
        apiRole: perms.role === "viewer" ? "viewer" : "approver",
      },
    },
  }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) => !perms.denied.has(permission),
    canMutateGlobal: perms.canMutateGlobal,
    apiRole: perms.role === "viewer" ? "viewer" : "approver",
    role: perms.role,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import StoreBannersPage from "./StoreBannersPage";
import StoreBannersPanel from "./StoreBannersPanel";
import { FIXTURE_COULD_NOT_SAVE, FIXTURE_LIST } from "./bannerFixtures";
import { draftFromBanner, emptyDraft } from "./bannerModel";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <StoreBannersPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.role = "admin";
  perms.canMutateGlobal = true;
  perms.denied.clear();
  api.listStoreBanners.mockResolvedValue([...FIXTURE_LIST]);
  api.createStoreBanner.mockResolvedValue(FIXTURE_LIST[0]);
  api.updateStoreBanner.mockResolvedValue(FIXTURE_LIST[0]);
  api.archiveStoreBanner.mockResolvedValue({
    ...FIXTURE_LIST[0],
    status: "archived",
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("StoreBannersPage: drawn states", () => {
  it("1A Store banners", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Songkran double cashback")).toBeTruthy();
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Store banners" }),
    ).toBeTruthy();
    expect(screen.getByText("New arrivals")).toBeTruthy();
    expect(screen.getByText("Home, top")).toBeTruthy();
    expect(screen.getByText("Live")).toBeTruthy();
    expect(screen.getByText("Draft")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a banner" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Edit Songkran double cashback" }),
    ).toBeTruthy();
  });

  it("1B A banner on edit mode", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Edit Songkran double cashback" }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", { name: "Edit Songkran double cashback" }),
    );
    const panel = screen.getByRole("dialog", {
      name: "Songkran double cashback",
    });
    expect(panel.className).toContain("w-[440px]");
    expect(within(panel).getByLabelText("Title")).toHaveValue(
      "Songkran double cashback",
    );
    expect(within(panel).getByLabelText("Place")).toHaveValue("home_hero");
    expect(within(panel).getByRole("switch", { name: "Live" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(within(panel).queryByText("Waiting on the server")).toBeNull();
    expect(within(panel).getByRole("button", { name: "Save" })).toBeTruthy();
  });

  it("1C Archive a banner", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", {
          name: "Archive Songkran double cashback",
        }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", {
        name: "Archive Songkran double cashback",
      }),
    );
    expect(
      screen.getByRole("heading", {
        name: "Archive Songkran double cashback?",
      }),
    ).toBeTruthy();
    expect(screen.getByText(/Members stop seeing this banner/i)).toBeTruthy();
    const confirmButtons = screen.getAllByRole("button", {
      name: "Archive Songkran double cashback",
    });
    await user.click(confirmButtons[confirmButtons.length - 1]!);
    await waitFor(() => {
      expect(api.archiveStoreBanner).toHaveBeenCalledWith("cb1");
    });
  });

  it("1D Country team view", async () => {
    perms.canMutateGlobal = false;
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Songkran double cashback")).toBeTruthy();
    });
    expect(
      screen.getByText(/Country teams cannot change worldwide store banners/i),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a banner" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit Songkran double cashback" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Archive Songkran double cashback",
      }),
    ).toBeNull();
  });

  it("1E No banners yet", async () => {
    api.listStoreBanners.mockResolvedValue([] as CatalogBanner[]);
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("No banners yet")).toBeTruthy();
    });
    expect(
      screen.getByText("Add a banner to place a picture in the store."),
    ).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "Add a banner" }).length,
    ).toBeGreaterThan(0);
  });

  it("1F Could not save", () => {
    render(
      <StoreBannersPanel
        open
        mode="edit"
        draft={draftFromBanner(FIXTURE_LIST[0]!)}
        onChange={() => {}}
        onClose={() => {}}
        onSave={() => {}}
        error={FIXTURE_COULD_NOT_SAVE}
        pictureWaiting={false}
      />,
    );
    expect(screen.getByText(FIXTURE_COULD_NOT_SAVE)).toBeTruthy();
    expect(screen.getAllByText(/up to 5 MB/i).length).toBeGreaterThan(0);
  });
});

describe("StoreBannersPage: permissions", () => {
  it("viewer analyst@gogocash.co sees no edit or decision control", async () => {
    perms.role = "viewer";
    perms.denied.add("catalog:manage");
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Songkran double cashback")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Add a banner" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit Songkran double cashback" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Archive Songkran double cashback",
      }),
    ).toBeNull();
  });

  it("a server refusal shows its words", async () => {
    const user = userEvent.setup();
    api.updateStoreBanner.mockRejectedValue({
      response: {
        data: { message: "Country scope cannot mutate global banners" },
      },
    });
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Edit Songkran double cashback" }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", { name: "Edit Songkran double cashback" }),
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(
        screen.getByText("Country scope cannot mutate global banners"),
      ).toBeTruthy();
    });
  });

  it("Esc closes the edit panel", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Edit New arrivals" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Edit New arrivals" }));
    expect(screen.getByRole("dialog", { name: "New arrivals" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "New arrivals" })).toBeNull();
    });
  });

  it("Add a banner opens an empty 440px panel", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Add a banner" })).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Add a banner" }));
    const panel = screen.getByRole("dialog", { name: "Add a banner" });
    expect(panel.className).toContain("w-[440px]");
    expect(within(panel).getByLabelText("Title")).toHaveValue("");
    // emptyDraft sanity for the form
    expect(emptyDraft().placement).toBe("home_hero");
  });
});

describe("StoreBannersPage below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("draws one card per banner under the page's h1, with its status, facts and Edit and Archive", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    renderPage();
    const list = await screen.findByRole("list", { name: "Store banners" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(
      FIXTURE_LIST.length,
    );

    const card = stackedCard(list, "Banner Songkran double cashback");
    expect(card.heading.tagName).toBe("H2");
    expect(within(card.status()).getByText("Live")).toBeTruthy();
    expect(card.fact("place").textContent).toBe("Home, top");
    expect(card.fact("device").textContent).toBeTruthy();
    expect(card.fact("priority").textContent).toBeTruthy();
    expect(card.fact("opens").textContent).toBeTruthy();
    expect(
      within(card.actions()).getByRole("button", {
        name: "Archive Songkran double cashback",
      }),
    ).toBeTruthy();

    await user.click(
      within(card.actions()).getByRole("button", {
        name: "Edit Songkran double cashback",
      }),
    );
    expect(
      screen.getByRole("dialog", { name: "Songkran double cashback" }),
    ).toBeTruthy();
  });

  it("gives a viewer cards with no action group", async () => {
    stubViewportWidth(PHONE_WIDTH);
    perms.denied.add("catalog:manage");
    renderPage();
    const list = await screen.findByRole("list", { name: "Store banners" });
    const card = stackedCard(list, "Banner Songkran double cashback");
    expect(() => card.actions()).toThrow();
    expect(within(list).queryByRole("button", { name: /^Edit / })).toBeNull();
  });

  it("tells two banners with one title apart by place, device and language, on the heading and its action group (review round 1, L1)", async () => {
    stubViewportWidth(PHONE_WIDTH);
    api.listStoreBanners.mockResolvedValue([
      { ...FIXTURE_LIST[0], _id: "cb1m", device: "mobile" },
      { ...FIXTURE_LIST[0], _id: "cb1d", device: "desktop" },
      { ...FIXTURE_LIST[0], _id: "cb1e", device: "desktop", locale: "en" },
      FIXTURE_LIST[1],
    ]);
    renderPage();
    const list = await screen.findByRole("list", { name: "Store banners" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => cardParts(item).heading.textContent),
    ).toEqual([
      "Banner Songkran double cashback, Home, top, Mobile, Thai",
      "Banner Songkran double cashback, Home, top, Desktop, Thai",
      "Banner Songkran double cashback, Home, top, Desktop, English",
      // A title no other banner has keeps its plain heading.
      "Banner New arrivals",
    ]);
    const desktop = stackedCard(
      list,
      "Banner Songkran double cashback, Home, top, Desktop, Thai",
    );
    expect(
      within(desktop.actions()).getByRole("button", {
        name: "Edit Songkran double cashback",
      }),
    ).toBeTruthy();
  });

  it("keeps the table from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Store banners" }),
    ).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Store banners" })).toBeNull();
  });
});
