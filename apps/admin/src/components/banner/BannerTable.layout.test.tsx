// @vitest-environment happy-dom
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetcher: vi.fn(), post: vi.fn() }));

vi.mock("@/lib/axios/client", () => ({
  fetcher: mocks.fetcher,
  default: { post: mocks.post },
}));
vi.mock("./FormUpdate", () => ({ default: () => null }));
vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: () => null,
}));
vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    canMutateGlobal: true,
  }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/banner",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import BannerTable from "./BannerTable";

function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(BannerTable),
    ),
  );
}

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

beforeEach(() => {
  mocks.fetcher.mockReset().mockResolvedValue({});
  mocks.post.mockReset().mockResolvedValue({});
  window.confirm = vi.fn(() => true);
});

afterEach(() => {
  setViewport(1280);
  cleanup();
});

describe("BannerTable list layout", () => {
  it("given a phone-width container > then each slot is a card, not a table row", async () => {
    setViewport(800);
    renderTable();
    expect((await screen.findAllByRole("article")).length).toBeGreaterThan(0);
    expect(screen.getByText("Top carousel slide No. 1")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given a desktop-width container > then the table is still shown", async () => {
    setViewport(1280);
    renderTable();
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "Placement" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("given a filled slot on a phone > then the card Actions menu has Edit and Clear", async () => {
    const user = userEvent.setup();
    mocks.fetcher.mockResolvedValue({ image_1: "slot-1-img" });
    setViewport(800);
    renderTable();
    await user.click(await screen.findByRole("button", { name: "Actions" }));
    expect(screen.getByRole("menuitem", { name: "Edit" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Clear" })).toBeInTheDocument();
  });

  it("given a filled slot on a phone > when Clear is confirmed > then the slot is cleared", async () => {
    const user = userEvent.setup();
    mocks.fetcher.mockResolvedValue({ image_1: "slot-1-img" });
    setViewport(800);
    renderTable();
    await user.click(await screen.findByRole("button", { name: "Actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Clear" }));
    await waitFor(() => {
      expect(mocks.post).toHaveBeenCalled();
    });
  });
});
