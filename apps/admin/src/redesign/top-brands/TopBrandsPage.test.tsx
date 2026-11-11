// @vitest-environment happy-dom
/**
 * Top brands redesign (#4218): one render test per drawn state 1A–1F,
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FIXTURE_OFFERS,
  FIXTURE_TOP_BRANDS_1A,
  FIXTURE_TOP_BRANDS_EMPTY,
  FIXTURE_TOP_BRANDS_FULL,
} from "./topBrandsFixtures";

const api = vi.hoisted(() => ({
  getTopBrands: vi.fn(),
  saveTopBrands: vi.fn(),
}));

const fetchOffersListMock = vi.hoisted(() => vi.fn());

const perms = vi.hoisted(() => ({
  manage: true,
  role: "admin" as string,
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    getTopBrands: api.getTopBrands,
    saveTopBrands: api.saveTopBrands,
  },
}));

vi.mock("@/lib/query/offersQueries", () => ({
  offersListQueryKey: (query: { search?: string; market?: string }) => [
    "offers",
    "list",
    query.search ?? "",
    query.market ?? "",
  ],
  fetchOffersList: fetchOffersListMock,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) =>
      permission === "brands:manage" ? perms.manage : true,
    role: perms.role,
  }),
}));

// ErrorLine draws "Report this problem", which reads SessionContext (#5790).
vi.mock("next-auth/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-auth/react")>()),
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

import TopBrandsPage from "./TopBrandsPage";
import { TOP_BRANDS_QUERY_KEY } from "./topBrandsModel";

import { httpFailure } from "@/redesign/testing/errorKit";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

const REF_ID = "11111111-1111-4111-8111-111111111111";
const ABOUT = "Could not load top brands.";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <TopBrandsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.manage = true;
  perms.role = "admin";
  api.getTopBrands.mockResolvedValue({ ...FIXTURE_TOP_BRANDS_1A });
  api.saveTopBrands.mockResolvedValue({ ...FIXTURE_TOP_BRANDS_1A });
  fetchOffersListMock.mockResolvedValue({
    data: FIXTURE_OFFERS,
    page: 1,
    limit: 24,
    total: FIXTURE_OFFERS.length,
    totalPages: 1,
  });
});

afterEach(() => {
  cleanup();
  document
    .querySelectorAll("button[data-hold-focus]")
    .forEach((node) => node.remove());
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

/**
 * A read still in flight. The kit line is already on the page, so a wait's
 * status region can be caught before the failure arrives.
 */
function pendingRead() {
  let rejectRead: (error: unknown) => void = () => {};
  api.getTopBrands.mockImplementation(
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

/** The kit's status region, already on the page while the list loads. The loading block is also a status, and the toast portals one onto document.body. */
function loadStatusRegion(): HTMLElement {
  const page = document.querySelector("[data-page-width]");
  if (!(page instanceof HTMLElement)) {
    throw new Error("top brands is not on the page");
  }
  const region = within(page)
    .getAllByRole("status")
    .find((node) => !node.textContent?.includes("Loading top brands"));
  if (!region) throw new Error("the load status region is missing");
  return region;
}

describe("TopBrandsPage: drawn states", () => {
  it("1A Top brands: count, device toggle, ordered list, phone preview", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Top brands" }),
    ).toBeTruthy();
    expect((await screen.findAllByText("Shopee TH")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Lazada TH").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Banana Store").length).toBeGreaterThan(0);
    expect(screen.getByText("3 of 30")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Phone" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Computer" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a brand" })).toBeTruthy();
    expect(screen.getByLabelText("Home preview, TH")).toBeTruthy();
    expect(
      screen.getByRole("list", { name: "Top brands in show order" }),
    ).toBeTruthy();
  });

  it("1B Add a brand: matches with logo, Added, switched-off greyed", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByText("Shopee TH");
    await user.click(screen.getByRole("button", { name: "Add a brand" }));
    const panel = await screen.findByRole("dialog", { name: "Add a brand" });
    expect(panel.className).toContain("w-[440px]");
    await user.type(within(panel).getByLabelText("Brand name"), "a");
    const matches = await within(panel).findByLabelText("Brand matches");
    expect(
      within(matches).getByRole("button", { name: "Shopee TH, Added" }),
    ).toBeDisabled();
    expect(
      within(matches).getByRole("button", {
        name: "Quiet Brand, switched off",
      }),
    ).toBeDisabled();
    expect(
      within(matches).getByRole("button", { name: "Add Extra Mart" }),
    ).toBeEnabled();
  });

  it("1C Unsaved changes: bar after remove, Discard restores", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByText("Banana Store");
    await user.click(
      screen.getByRole("button", { name: "Remove Banana Store" }),
    );
    expect(
      await screen.findByRole("region", { name: "Unsaved changes" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Save top brands for Thailand" }),
    ).toBeTruthy();
    expect(screen.queryAllByText("Banana Store")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("region", { name: "Unsaved changes" }),
      ).toBeNull();
    });
    expect(screen.getAllByText("Banana Store").length).toBeGreaterThan(0);
  });

  it("1D The list is full: Add disabled at 30", async () => {
    api.getTopBrands.mockResolvedValueOnce({ ...FIXTURE_TOP_BRANDS_FULL });
    renderPage();
    expect(await screen.findByText("30 of 30")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a brand" })).toBeDisabled();
    expect(screen.getByText(/The list is full \(30 brands\)/)).toBeTruthy();
  });

  it("1E Saved: toast after save writes the same order to both lists", async () => {
    const user = userEvent.setup();
    api.saveTopBrands.mockResolvedValueOnce({
      ...FIXTURE_TOP_BRANDS_1A,
      order: ["o-shopee", "o-lazada"],
      orderDesktop: ["o-shopee", "o-lazada"],
      orderMobile: ["o-shopee", "o-lazada"],
      brands: FIXTURE_TOP_BRANDS_1A.brands!.slice(0, 2),
      brandsDesktop: FIXTURE_TOP_BRANDS_1A.brandsDesktop!.slice(0, 2),
      brandsMobile: FIXTURE_TOP_BRANDS_1A.brandsMobile!.slice(0, 2),
      items: FIXTURE_TOP_BRANDS_1A.items!.slice(0, 2),
    });
    renderPage();
    await screen.findAllByText("Banana Store");
    await user.click(
      screen.getByRole("button", { name: "Remove Banana Store" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Save top brands for Thailand" }),
    );
    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(screen.getByText("Top brands for Thailand")).toBeTruthy();
    await waitFor(() => {
      expect(api.saveTopBrands).toHaveBeenCalled();
    });
    const [payload, market] = api.saveTopBrands.mock.calls[0]!;
    expect(market).toBeUndefined();
    expect(
      payload.brandsDesktop.map((row: { offerId: string }) => row.offerId),
    ).toEqual(["o-shopee", "o-lazada"]);
    expect(
      payload.brandsMobile.map((row: { offerId: string }) => row.offerId),
    ).toEqual(["o-shopee", "o-lazada"]);
  });

  it("1F None yet in this country", async () => {
    api.getTopBrands.mockResolvedValueOnce({ ...FIXTURE_TOP_BRANDS_EMPTY });
    renderPage();
    expect(await screen.findByText("None yet in this country")).toBeTruthy();
    expect(
      screen.getByText(
        /Add a brand to choose what members see first on the app home/,
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a brand" })).toBeTruthy();
    expect(screen.getByText("No brands yet")).toBeTruthy();
  });
});

describe("TopBrandsPage: permissions", () => {
  it("viewer analyst@gogocash.co sees no edit controls", async () => {
    perms.manage = false;
    perms.role = "viewer";
    renderPage();
    expect((await screen.findAllByText("Shopee TH")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Add a brand" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
    expect(screen.queryByRole("button", { name: /Move Shopee TH/ })).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Unsaved changes" }),
    ).toBeNull();
  });

  it("a server refusal shows its words", async () => {
    const user = userEvent.setup();
    api.saveTopBrands.mockRejectedValueOnce({
      response: {
        status: 403,
        data: { message: "You cannot edit top brands in this market." },
      },
    });
    renderPage();
    await screen.findAllByText("Banana Store");
    await user.click(
      screen.getByRole("button", { name: "Remove Banana Store" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Save top brands for Thailand" }),
    );
    expect(
      await screen.findByText("You cannot edit top brands in this market."),
    ).toBeTruthy();
  });

  it("Escape closes the add panel", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByText("Shopee TH");
    await user.click(screen.getByRole("button", { name: "Add a brand" }));
    expect(
      await screen.findByRole("dialog", { name: "Add a brand" }),
    ).toBeTruthy();
    await act(async () => {
      await user.keyboard("{Escape}");
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add a brand" })).toBeNull();
    });
  });
});

describe("TopBrandsPage: a failed read uses the error kit", () => {
  it("a failed refetch keeps the list that is already on the page", async () => {
    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <TopBrandsPage />
      </QueryClientProvider>,
    );
    expect((await screen.findAllByText("Shopee TH")).length).toBeGreaterThan(0);

    api.getTopBrands.mockRejectedValue(
      httpFailure(500, "Internal server error"),
    );
    await act(async () => {
      await client.refetchQueries();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(client.getQueryState([...TOP_BRANDS_QUERY_KEY, "TH"])?.status).toBe(
      "error",
    );

    expect(screen.getAllByText("Shopee TH").length).toBeGreaterThan(0);
    const alert = screen.getByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
  });

  it("a failed refetch after the list loaded keeps the list and shows the error", async () => {
    let resolveRead: (value: unknown) => void = () => {};
    api.getTopBrands.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRead = resolve;
        }),
    );
    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <TopBrandsPage />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Loading top brands")).toBeTruthy();
    const region = loadStatusRegion();
    const hold = holdFocus();
    await act(async () => {
      resolveRead({ ...FIXTURE_TOP_BRANDS_1A });
    });
    expect((await screen.findAllByText("Shopee TH")).length).toBeGreaterThan(0);

    api.getTopBrands.mockRejectedValue(
      httpFailure(429, "Slow down.", { "retry-after": "3" }),
    );
    await act(async () => {
      await client
        .refetchQueries({ queryKey: [...TOP_BRANDS_QUERY_KEY, "TH"] })
        .catch(() => undefined);
    });

    expect(region.isConnected).toBe(true);
    await waitFor(() => {
      expect(region).toHaveTextContent("Too many requests right now.");
    });
    expect(region).toHaveTextContent(ABOUT);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(document.activeElement).toBe(hold);
    expect(screen.getAllByText("Shopee TH").length).toBeGreaterThan(0);
  });

  it("a save followed by a failed refetch does not present the stale order as saved", async () => {
    const user = userEvent.setup();
    let reads = 0;
    api.getTopBrands.mockImplementation(() => {
      reads += 1;
      if (reads === 1) return Promise.resolve({ ...FIXTURE_TOP_BRANDS_1A });
      return Promise.reject(httpFailure(500, "Internal server error"));
    });
    renderPage();
    await screen.findAllByText("Banana Store");
    await user.click(
      screen.getByRole("button", { name: "Remove Banana Store" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Save top brands for Thailand" }),
    );
    await waitFor(() => {
      expect(api.saveTopBrands).toHaveBeenCalledTimes(1);
    });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(screen.queryByText("Saved")).toBeNull();
    expect(screen.getAllByText("Shopee TH").length).toBeGreaterThan(0);
    expect(screen.queryByText("Banana Store")).toBeNull();

    const removeStale = screen.queryByRole("button", {
      name: "Remove Shopee TH",
    });
    if (removeStale) await user.click(removeStale);
    const saveAgain = screen.queryByRole("button", {
      name: "Save top brands for Thailand",
    });
    if (saveAgain && !saveAgain.hasAttribute("disabled")) {
      await user.click(saveAgain);
    }
    expect(api.saveTopBrands).toHaveBeenCalledTimes(1);
  });

  it("a 403 shows the server's words, offers no Try again, and keeps focus off the page body", async () => {
    api.getTopBrands.mockRejectedValue(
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
    api.getTopBrands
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
    api.getTopBrands
      .mockRejectedValueOnce(httpFailure(500, "Internal server error"))
      .mockResolvedValue({ ...FIXTURE_TOP_BRANDS_1A });
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(screen.queryByText("Internal server error")).toBeNull();
    const region = loadStatusRegion();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect((await screen.findAllByText("Shopee TH")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("alert")).toBeNull();
    // The kit line stays mounted after the successful read, so the next
    // failure reuses this status region instead of mounting a new one.
    expect(region.isConnected).toBe(true);
    expect(loadStatusRegion()).toBe(region);
  });

  it("offline says you are offline in the status region that was there while it loaded", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    const fail = pendingRead();
    renderPage();
    expect(await screen.findByText("Loading top brands")).toBeTruthy();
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
    api.getTopBrands.mockRejectedValue(
      httpFailure(401, "Sign in again to continue."),
    );
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent("Your session ended.");
    expect(alert).toHaveTextContent("Sign in again.");
    expect(screen.getByRole("link", { name: /Sign in/ })).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("404 says it was moved or removed, offers Back to the list, and no Try again", async () => {
    api.getTopBrands.mockRejectedValue(
      httpFailure(404, "No such top brands list."),
    );
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent("It was moved or removed.");
    expect(alert).toHaveTextContent("No such top brands list.");
    const back = screen.getByRole("link", { name: "Back to the list" });
    expect(back.getAttribute("href")).toBe("/brands?tab=top-brands");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("409 says someone changed it and offers Reload, not Try again", async () => {
    api.getTopBrands.mockRejectedValue(
      httpFailure(409, "The brand order changed."),
    );
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent("Someone changed it since you opened it.");
    expect(alert).toHaveTextContent("The brand order changed.");
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => {
      expect(api.getTopBrands.mock.calls.length).toBeGreaterThan(1);
    });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("422 says the server did not accept the request and shows the server's words", async () => {
    api.getTopBrands.mockRejectedValue(
      httpFailure(422, "The date range is not valid."),
    );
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
    expect(await screen.findByText("Loading top brands")).toBeTruthy();
    const region = loadStatusRegion();
    holdFocus();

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
  });

  it("a 503 with a request id shows Ref under the line, not inside the alert", async () => {
    api.getTopBrands.mockRejectedValue(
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
    api.getTopBrands.mockRejectedValue({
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
