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
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createContext } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import { httpFailure } from "@/redesign/testing/errorKit";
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
  // The error kit reads SessionContext, not useSession. A mock that omits it
  // makes useContext throw once a failed read draws Report this problem.
  SessionContext: createContext(undefined),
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
  const view = render(
    <QueryClientProvider client={client}>
      <HomeBannerPage />
    </QueryClientProvider>,
  );
  return { ...view, client };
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

const REF_ID = "11111111-1111-4111-8111-111111111111";
const ABOUT = "Could not load home page banners.";

afterEach(() => {
  cleanup();
  document
    .querySelectorAll("button[data-hold-focus]")
    .forEach((node) => node.remove());
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/**
 * A read still in flight. The kit line is already on the page, so a wait's
 * status region can be caught before the failure arrives.
 */
function pendingRead() {
  let rejectRead: (error: unknown) => void = () => {};
  api.get.mockImplementation(
    () =>
      new Promise((_, reject) => {
        rejectRead = reject;
      }),
  );
  return (error: unknown) => {
    rejectRead(error);
  };
}

/**
 * Park focus on a real control before a wait arrives. The heading is not
 * focusable, so the test holds a button that stays outside the page.
 */
function holdFocus(): HTMLButtonElement {
  const hold = document.createElement("button");
  hold.type = "button";
  hold.dataset.holdFocus = "";
  hold.textContent = "Keep place";
  document.body.append(hold);
  hold.focus();
  return hold;
}

/** The kit's status region, already on the page while the slots load. The loading block is also a status, and the toast portals one onto document.body. */
function loadStatusRegion(): HTMLElement {
  const page = document.querySelector("[data-page-width]");
  if (!(page instanceof HTMLElement)) {
    throw new Error("home page banner is not on the page");
  }
  const region = within(page)
    .getAllByRole("status")
    .find((node) => !node.textContent?.includes("Loading home page banners"));
  if (!region) throw new Error("the load status region is missing");
  return region;
}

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

describe("HomeBannerPage: a failed read uses the error kit", () => {
  it("a 403 shows the server's words, offers no Try again, and keeps focus off the page body", async () => {
    api.get.mockRejectedValue(
      httpFailure(403, "This record is outside your assigned markets."),
    );
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent(
      "This record is outside your assigned markets.",
    );
    expect(screen.getByText("HTTP 403")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Report this problem" }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).not.toBe(document.body);
    });
  });

  it("a 500 then a 403 moves focus from the gone Try again onto the server's words", async () => {
    api.get
      .mockRejectedValueOnce(httpFailure(500, "Internal server error"))
      .mockRejectedValue(
        httpFailure(403, "This record is outside your assigned markets."),
      );
    renderPage();
    const tryAgain = await screen.findByRole("button", { name: "Try again" });
    fireEvent.click(tryAgain);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "This record is outside your assigned markets.",
      );
    });
    const alert = screen.getByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveAttribute("tabindex", "-1");
    await waitFor(() => {
      expect(document.activeElement).toBe(alert);
    });
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a 500 the server wrote says the server had a problem, and Try again asks for the list again", async () => {
    api.get
      .mockRejectedValueOnce(httpFailure(500, "Internal server error"))
      .mockResolvedValue(FIXTURE_HOME_BANNER_1A);
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(screen.queryByText("Internal server error")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Top carousel slide No. 1")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offline says you are offline in the status region that was there while it loaded", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    const fail = pendingRead();
    renderPage();
    expect(await screen.findByText("Loading home page banners")).toBeTruthy();
    const region = loadStatusRegion();
    holdFocus();

    await act(async () => {
      fail(new Error("Network Error"));
    });

    await waitFor(() => {
      expect(region).toHaveTextContent("You are offline.");
    });
    expect(region.isConnected).toBe(true);
    expect(region.textContent?.startsWith(ABOUT)).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("401 says the session ended and offers Sign in", async () => {
    api.get.mockRejectedValue(httpFailure(401, "Sign in again to continue."));
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent("Your session ended.");
    expect(alert).toHaveTextContent("Sign in again.");
    expect(screen.getByRole("link", { name: /Sign in/ })).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("404 says it was moved or removed, shows the server's words, and offers no list link", async () => {
    api.get.mockRejectedValue(httpFailure(404, "No such home page banner."));
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent("It was moved or removed.");
    expect(alert).toHaveTextContent("No such home page banner.");
    // /banner is this page. Sibling banner tools are not a parent list.
    expect(screen.queryByRole("link", { name: "Back to the list" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("409 says someone changed it and offers Reload, not Try again", async () => {
    api.get.mockRejectedValue(httpFailure(409, "The banner slots changed."));
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent("Someone changed it since you opened it.");
    expect(alert).toHaveTextContent("The banner slots changed.");
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => {
      expect(api.get.mock.calls.length).toBeGreaterThan(1);
    });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("422 says the server did not accept the request and shows the server's words", async () => {
    api.get.mockRejectedValue(httpFailure(422, "The date range is not valid."));
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent(
      "Could not load. The server did not accept the request.",
    );
    expect(alert).toHaveTextContent("The date range is not valid.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("429 counts down in the status region that was there while it loaded, with no alert", async () => {
    const fail = pendingRead();
    renderPage();
    expect(await screen.findByText("Loading home page banners")).toBeTruthy();
    const region = loadStatusRegion();
    const hold = holdFocus();

    await act(async () => {
      fail(httpFailure(429, "Slow down.", { "retry-after": "3" }));
    });

    await waitFor(() => {
      expect(region).toHaveTextContent("Too many requests right now.");
    });
    expect(region.isConnected).toBe(true);
    expect(region.textContent?.startsWith(ABOUT)).toBe(true);
    expect(region).toHaveTextContent(/Trying again in \d+ s/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(document.activeElement).toBe(hold);
  });

  it("a failed refetch after the slots loaded keeps the slots and shows the error in the same status region", async () => {
    const { client } = renderPage();
    await screen.findByText("Top carousel slide No. 1");
    const region = loadStatusRegion();
    const hold = holdFocus();
    api.get.mockRejectedValue(
      httpFailure(429, "Slow down.", { "retry-after": "3" }),
    );
    await act(async () => {
      await client
        .refetchQueries({ queryKey: ["getBannerHome", "TH"] })
        .catch(() => undefined);
    });

    await waitFor(() => {
      expect(region).toHaveTextContent("Too many requests right now.");
    });
    expect(region.isConnected).toBe(true);
    expect(loadStatusRegion()).toBe(region);
    expect(region.textContent?.startsWith(ABOUT)).toBe(true);
    expect(region).toHaveTextContent(/Trying again in \d+ s/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(document.activeElement).toBe(hold);
    expect(screen.getByText("Top carousel slide No. 1")).toBeTruthy();
  });

  it("a save followed by a failed refetch does not present the stale slots as saved", async () => {
    const user = userEvent.setup();
    api.get
      .mockResolvedValueOnce(FIXTURE_HOME_BANNER_1A)
      .mockRejectedValueOnce(httpFailure(500, "Internal server error"));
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
      expect(api.post).toHaveBeenCalledTimes(1);
    });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(screen.queryByText("Saved")).toBeNull();
    expect(screen.getByText("Top carousel slide No. 1")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Edit Top carousel slide No. 1" }),
    ).toBeNull();
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it("a 503 with a request id shows Ref under the line, not inside the alert", async () => {
    api.get.mockRejectedValue(
      httpFailure(503, "Counting timed out", { "x-request-id": REF_ID }),
    );
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Counting timed out");
    expect(screen.getByText(`Ref: ${REF_ID}`)).toBeTruthy();
    expect(alert.textContent).not.toContain(REF_ID);
  });

  it("a timed-out read says no answer came back, and never that it may have been saved", async () => {
    api.get.mockRejectedValue({
      code: "ECONNABORTED",
      message: "timeout of 15000ms exceeded",
    });
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent("Could not load. No answer came back.");
    expect(screen.getByText("No answer · timed out")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText(/may have been saved/)).toBeNull();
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
    const saveRegion = within(panel).getByRole("status");
    await user.click(within(panel).getByRole("button", { name: "Save" }));
    const alert = await within(panel).findByRole("alert");
    expect(
      alert.textContent?.startsWith("Could not save this banner slot."),
    ).toBe(true);
    expect(alert).toHaveTextContent(
      "Partner tracking links are not allowed here.",
    );
    expect(saveRegion.isConnected).toBe(true);
    expect(within(panel).getByRole("status")).toBe(saveRegion);
    expect(
      screen.getByRole("dialog", { name: "Top carousel slide No. 1" }),
    ).toBeTruthy();
  });

  it("a refused clear keeps the question open and uses the kit line that was already there", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    api.post.mockRejectedValueOnce(httpFailure(500, "Internal server error"));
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
    const region = within(ask).getByRole("status");
    await user.click(within(ask).getByRole("button", { name: "Clear slot" }));
    const alert = await within(ask).findByRole("alert");
    expect(
      alert.textContent?.startsWith("Could not clear this banner slot."),
    ).toBe(true);
    expect(alert).toHaveTextContent(
      "The server had a problem. It may have been saved.",
    );
    expect(region.isConnected).toBe(true);
    expect(within(ask).getByRole("status")).toBe(region);
    expect(
      screen.getByRole("dialog", { name: /Clear Top carousel slide No\. 1/ }),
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
