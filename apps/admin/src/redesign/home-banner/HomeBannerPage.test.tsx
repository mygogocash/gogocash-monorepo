// @vitest-environment happy-dom
/**
 * Home page banner redesign (#4241): one render test per drawn state 1A–1D,
 * plus the viewer permission gate.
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

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { BannerData } from "@/types/banner";

import {
  FIXTURE_HOME_BANNER_1A,
  HOME_BANNER_FIXTURE_NOW,
} from "./homeBannerFixtures";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

const nav = vi.hoisted(() => ({
  replace: vi.fn(),
  pathname: "/banner",
  search: "",
}));

const perms = vi.hoisted(() => ({
  manage: true,
  global: true,
  role: "admin" as string,
}));

vi.mock("@/lib/axios/client", () => ({
  default: { post: api.post },
  fetcher: (path: string) => api.get(path),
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

vi.mock("@/utils/helper", () => ({
  pathImage: (src: string) => `/media/${src}`,
}));

import HomeBannerPage from "./HomeBannerPage";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <HomeBannerPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.manage = true;
  perms.global = true;
  perms.role = "admin";
  nav.search = "";
  api.get.mockResolvedValue(FIXTURE_HOME_BANNER_1A);
  api.post.mockResolvedValue({ ok: true });
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(HOME_BANNER_FIXTURE_NOW);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("HomeBannerPage: drawn states", () => {
  it("1A Home page banner: five slots, status words, phone outlines", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Home page banner",
      }),
    ).toBeTruthy();
    expect(screen.getByText("Top carousel slide No. 1")).toBeTruthy();
    expect(screen.getByText("Showing")).toBeTruthy();
    expect(screen.getByText("Starts later")).toBeTruthy();
    expect(screen.getByText("Empty slot")).toBeTruthy();
    expect(screen.getByText("Needs a picture")).toBeTruthy();
    expect(screen.getByText("Off")).toBeTruthy();
    expect(screen.getByLabelText("Home screen preview, TH")).toBeTruthy();
    const outlined = document.querySelectorAll('[data-outlined="true"]');
    expect(outlined).toHaveLength(3);
    expect(screen.getAllByRole("button", { name: /^Edit / })).toHaveLength(5);
  });

  it("1B A slot on edit mode: picture, opens, dates, On, Clear slot", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByText("Top carousel slide No. 1");
    await user.click(
      screen.getByRole("button", { name: "Edit Top carousel slide No. 1" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Top carousel slide No. 1",
    });
    expect(within(panel).getByText("Banner picture")).toBeTruthy();
    expect(within(panel).getByLabelText("Opens")).toBeTruthy();
    expect(within(panel).getByLabelText("Start")).toBeTruthy();
    expect(within(panel).getByLabelText("On")).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Clear slot" }),
    ).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Save" })).toBeTruthy();
  });

  it("1C Clear a slot: asks first, then clears", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByText("Top carousel slide No. 1");
    await user.click(
      screen.getByRole("button", { name: "Edit Top carousel slide No. 1" }),
    );
    await screen.findByRole("dialog", { name: "Top carousel slide No. 1" });
    await user.click(screen.getByRole("button", { name: "Clear slot" }));
    const ask = await screen.findByRole("dialog", {
      name: /Clear Top carousel slide No\. 1/,
    });
    expect(
      within(ask).getByText(
        /removes the picture, where it opens, and the dates/,
      ),
    ).toBeTruthy();
    await user.click(within(ask).getByRole("button", { name: "Clear slot" }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalled();
    });
    const body = api.post.mock.calls[0]?.[1] as FormData;
    expect(body.get("clear_image_1")).toBe("true");
    expect(await screen.findByText("Slot cleared")).toBeTruthy();
  });

  it("1D Saved: save keeps words and shows Saved", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    api.get
      .mockResolvedValueOnce(FIXTURE_HOME_BANNER_1A)
      .mockResolvedValueOnce({
        ...FIXTURE_HOME_BANNER_1A,
        link_1: "https://www.bananastore.com/th?saved=1",
      } satisfies BannerData);
    renderPage();
    await screen.findByText("Top carousel slide No. 1");
    await user.click(
      screen.getByRole("button", { name: "Edit Top carousel slide No. 1" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Top carousel slide No. 1",
    });
    await user.click(within(panel).getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalled();
    });
    expect(await screen.findByText("Saved")).toBeTruthy();
  });
});

describe("HomeBannerPage: permissions", () => {
  it("viewer (analyst@gogocash.co) loads with no Edit control", async () => {
    perms.manage = false;
    perms.role = "viewer";
    renderPage();
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Home page banner",
      }),
    ).toBeTruthy();
    expect(screen.getByText("Showing")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
  });

  it("a refused save keeps the edit open and shows the API's words by the field", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    api.post.mockRejectedValueOnce({
      message: "Partner tracking links are not allowed here.",
      status: 400,
    });
    renderPage();
    await screen.findByText("Top carousel slide No. 1");
    await user.click(
      screen.getByRole("button", { name: "Edit Top carousel slide No. 1" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Top carousel slide No. 1",
    });
    await user.click(within(panel).getByRole("button", { name: "Save" }));
    expect(
      await within(panel).findByText(
        "Partner tracking links are not allowed here.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("dialog", { name: "Top carousel slide No. 1" }),
    ).toBeTruthy();
  });
});

describe("HomeBannerPage: Escape", () => {
  it("Escape closes the edit panel", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByText("Top carousel slide No. 1");
    await user.click(
      screen.getByRole("button", { name: "Edit Top carousel slide No. 1" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Top carousel slide No. 1" }),
    ).toBeTruthy();
    await act(async () => {
      await user.keyboard("{Escape}");
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Top carousel slide No. 1" }),
      ).toBeNull();
    });
  });
});
