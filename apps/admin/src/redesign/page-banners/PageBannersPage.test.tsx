// @vitest-environment happy-dom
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
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  expectOnCardFace,
  stubViewport,
} from "@/redesign/testing/stackedViewport";
import type { BannerData } from "@/types/banner";

const fetchMock = vi.hoisted(() => ({
  fetcher: vi.fn(),
  post: vi.fn(),
}));

const navMock = vi.hoisted(() => ({
  search: new URLSearchParams(),
  push: vi.fn(),
}));

const perms = vi.hoisted(() => ({ manage: true, global: true }));

vi.mock("@/lib/axios/client", () => ({
  fetcher: (...args: unknown[]) => fetchMock.fetcher(...args),
  default: { post: (...args: unknown[]) => fetchMock.post(...args) },
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) =>
      permission === "banner:manage" ? perms.manage : true,
    canMutateGlobal: perms.global,
  }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/banner/all-brand-page",
  useRouter: () => ({ push: navMock.push }),
  useSearchParams: () => navMock.search,
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
  } & Record<string, unknown>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import PageBannersPage from "./PageBannersPage";

function emptyBanner(): BannerData {
  return {} as BannerData;
}

function filledBanner(): BannerData {
  return {
    image_1: "uploads/page-banner.png",
    link_1: "https://gogocash.co/brand",
    link_kind_1: "external",
    enabled_1: true,
    start_date_1: "2026-01-01T00:00:00.000Z",
    end_date_1: "",
  } as BannerData;
}

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <PageBannersPage />
    </QueryClientProvider>,
  );
}

describe("PageBannersPage board states", () => {
  beforeEach(() => {
    perms.manage = true;
    perms.global = true;
    navMock.search = new URLSearchParams();
    fetchMock.fetcher.mockImplementation(async (path: string) => {
      if (String(path).includes("all-brands")) return filledBanner();
      return emptyBanner();
    });
    fetchMock.post.mockResolvedValue({ data: {} });
  });

  afterEach(() => {
    cleanup();
    fetchMock.fetcher.mockReset();
    fetchMock.post.mockReset();
    navMock.push.mockReset();
  });

  it("loading > skeleton rows with a status label, not a bare line (#5710 UX 17)", async () => {
    fetchMock.fetcher.mockImplementation(() => new Promise(() => {}));
    let view!: ReturnType<typeof renderPage>;
    await act(async () => {
      view = renderPage();
    });
    expect(screen.getByText("Loading page banners")).toBeInTheDocument();
    expect(view.container.querySelectorAll('[data-block="row"]').length).toBe(
      5,
    );
    expect(screen.queryByText("Loading page banners…")).toBeNull();
  });

  it("failed > one error block in place of the table, not an alert above an empty one (#5710 UX 17)", async () => {
    fetchMock.fetcher.mockRejectedValue({
      status: 503,
      data: { message: "Banners are down." },
      headers: {},
    });
    await act(async () => {
      renderPage();
    });
    expect(
      await screen.findByText("Could not load page banners"),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("alert").length).toBe(1);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("failed, then Try again > reads the failed targets again and draws the table once they answer (#5710 review L1)", async () => {
    fetchMock.fetcher.mockRejectedValue({
      status: 503,
      data: { message: "Banners are down." },
      headers: {},
    });
    await act(async () => {
      renderPage();
    });
    await screen.findByText("Could not load page banners");
    const reads = fetchMock.fetcher.mock.calls.length;
    fetchMock.fetcher.mockImplementation(async (path: string) => {
      if (String(path).includes("all-brands")) return filledBanner();
      return emptyBanner();
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(await screen.findByRole("table")).toBeInTheDocument();
    expect(fetchMock.fetcher.mock.calls.length).toBeGreaterThan(reads);
    expect(screen.queryByText("Could not load page banners")).toBeNull();
  });

  it("1A Page banners > lists the three pages' slides with Edit", async () => {
    await act(async () => {
      renderPage();
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Page banners" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("All Brands").length).toBeGreaterThan(0);
    expect(screen.getAllByText("All Shops").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Product Discovery").length).toBeGreaterThan(0);
    expect(screen.getByText("Showing")).toBeInTheDocument();
    expect(screen.getAllByText("Empty slot").length).toBeGreaterThan(0);
    expect(
      screen.getAllByRole("button", { name: "Edit" }).length,
    ).toBeGreaterThan(0);
  });

  it("1B A banner on edit mode > Edit opens the side panel with Save and Clear", async () => {
    const user = userEvent.setup();
    await act(async () => {
      renderPage();
    });
    const editButtons = await screen.findAllByRole("button", { name: "Edit" });
    await user.click(editButtons[0]!);
    const panel = await screen.findByRole("dialog", {
      name: /All Brands · Slide No\. 1/i,
    });
    expect(
      within(panel).getByRole("button", { name: "Save" }),
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole("button", { name: "Clear slot" }),
    ).toBeInTheDocument();
    expect(within(panel).getByText("Picture")).toBeInTheDocument();
    expect(within(panel).getByText("On")).toBeInTheDocument();
  });

  it("1C Saved > Save posts, closes the panel, and shows Saved", async () => {
    const user = userEvent.setup();
    await act(async () => {
      renderPage();
    });
    const editButtons = await screen.findAllByRole("button", { name: "Edit" });
    await user.click(editButtons[0]!);
    await user.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(fetchMock.post).toHaveBeenCalledWith(
        expect.stringContaining("/admin/banner-specific-page/all-brands"),
        expect.any(FormData),
        expect.anything(),
      ),
    );
    expect(await screen.findByRole("status")).toHaveTextContent("Saved");
    expect(
      screen.queryByRole("dialog", { name: /All Brands · Slide No\. 1/i }),
    ).toBeNull();
  });

  it("Clear asks first, then clears the slot", async () => {
    const user = userEvent.setup();
    await act(async () => {
      renderPage();
    });
    await user.click(
      (await screen.findAllByRole("button", { name: "Edit" }))[0]!,
    );
    await user.click(await screen.findByRole("button", { name: "Clear slot" }));
    const confirm = await screen.findByRole("dialog", {
      name: /Clear this banner slot\?/i,
    });
    await user.click(
      within(confirm).getByRole("button", { name: "Clear slot" }),
    );
    await waitFor(() => expect(fetchMock.post).toHaveBeenCalled());
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Banner slot cleared",
    );
  });

  it("permission > a viewer sees no Edit control and the page still loads", async () => {
    perms.manage = false;
    await act(async () => {
      renderPage();
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Page banners" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("a refused save keeps the edit open and shows the API's words", async () => {
    const user = userEvent.setup();
    fetchMock.post.mockRejectedValue({
      response: {
        data: { message: "Partner tracking links are not allowed here." },
      },
    });
    await act(async () => {
      renderPage();
    });
    await user.click(
      (await screen.findAllByRole("button", { name: "Edit" }))[0]!,
    );
    await user.click(await screen.findByRole("button", { name: "Save" }));
    expect(
      await screen.findByText("Partner tracking links are not allowed here."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: /All Brands · Slide No\. 1/i }),
    ).toBeInTheDocument();
  });
});

describe("PageBannersPage on a phone, below 768px (#5707)", () => {
  beforeEach(() => {
    perms.manage = true;
    perms.global = true;
    navMock.search = new URLSearchParams();
    fetchMock.fetcher.mockImplementation(async (path: string) => {
      if (String(path).includes("all-brands")) return filledBanner();
      return emptyBanner();
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    fetchMock.fetcher.mockReset();
    navMock.push.mockReset();
  });

  it("each slide is a card with its status and an Edit that opens the panel", async () => {
    stubViewport(390);
    const user = userEvent.setup();
    await act(async () => {
      renderPage();
    });
    const list = await screen.findByRole("list", { name: "Page banners" });
    expect(screen.queryByRole("table")).toBeNull();
    const items = within(list).getAllByRole("listitem");
    expect(items.length).toBeGreaterThan(2);
    const first = items[0];
    // Only the page's h1 is above the list, so each card is an h2 (#5707
    // review round 1, L3).
    expect(
      within(first).getByRole("heading", { level: 2, name: /^All Brands, / }),
    ).toBeInTheDocument();
    expect(within(first).getByText("Showing").closest("details")).toBeNull();
    // Every fact on the card's face, the picture included (L1).
    expectOnCardFace(first, {
      status: "Showing",
      page: "All Brands",
      picture: true,
      opens: "https://gogocash.co/brand",
    });
    expect(
      first.querySelector('[data-column-key="picture"] img'),
    ).not.toBeNull();
    const edit = within(first).getByRole("button", { name: "Edit" });
    expect(edit.closest("details")).toBeNull();
    await user.click(edit);
    expect(
      await screen.findByRole("dialog", { name: /All Brands · Slide No\. 1/i }),
    ).toBeInTheDocument();
  });

  it("a viewer's cards carry no Edit", async () => {
    stubViewport(390);
    perms.manage = false;
    await act(async () => {
      renderPage();
    });
    const list = await screen.findByRole("list", { name: "Page banners" });
    expect(
      within(list).queryAllByRole("button", { name: "Edit" }),
    ).toHaveLength(0);
  });
});
