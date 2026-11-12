// @vitest-environment happy-dom
/**
 * MyCashback contested, page 14 (#4197), slice 2: the server search. It goes
 * to the server only when Search is pressed, matches exactly, and a server
 * that ignores it never has its full list shown as results. The list hook is
 * mocked per test; the search runs the real typed client against a mocked
 * axios client, so the "search not applied" check really runs. The pop-up's
 * API module and switch read are mocked for the one test that links.
 *
 * #5309 (items 4 to 7) adds: a press after leaving the page and coming back
 * is its own request, and nothing of a search is kept once its results are
 * gone; the blank press, a failed or refused search, and Enter; a polite live
 * region for each answer, and focus kept on the search box after Clear and
 * Try again; and the 254-character check on the text sent, after trimming.
 * Round 2 pins that the live region is polite and kept for screen readers,
 * and that no answer is read again on its own: not on window focus, not on
 * reconnect, not when the money-operations reads are invalidated.
 */
import {
  ADMIN_V2_STRANDED_ACCOUNTS_PATH,
  type AdminV2StrandedAccountsResponse,
} from "@gogocash/contracts";
import {
  QueryClientProvider,
  focusManager,
  onlineManager,
} from "@tanstack/react-query";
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
  useStrandedAccounts: vi.fn(),
  get: vi.fn(),
  useFeatureStatus: vi.fn(),
  preview: vi.fn(),
  link: vi.fn(),
}));

vi.mock("./useContestedData", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./useContestedData")>()),
  useStrandedAccounts: h.useStrandedAccounts,
}));
vi.mock("@/lib/axios/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/axios/client")>()),
  default: { get: h.get },
}));
vi.mock("@/lib/api/featureStatusApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/featureStatusApi")>()),
  useFeatureStatus: h.useFeatureStatus,
}));
vi.mock("@/lib/api/moneyOperationsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/moneyOperationsApi")>()),
  previewMyCashbackAdjudication: h.preview,
  adjudicateMyCashback: h.link,
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: "superadmin",
    isHq: true,
    can: () => false,
  }),
}));
vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

import { makeQueryClient } from "@/lib/query/queryClient";
import { startAt } from "../testing/addressHistory";

import ContestedPage from "./ContestedPage";
import {
  B2,
  BOARD_LIST,
  previewAnswer,
  strandedRow,
} from "./contestedFixtures";

const NOT_APPLIED =
  "Search is not available on this server yet. Find the account in the full list.";
const TOO_LONG = "q must be shorter than or equal to 254 characters";
const HQ_ONLY = "Money and attribution decisions are HQ-only.";

/** The server's answer to a search for "0812345678": one exact match. */
const MATCH: AdminV2StrandedAccountsResponse = {
  rows: [strandedRow()],
  total: 1,
  truncated: false,
  total_thb: "1250.5",
  q: "0812345678",
};

/** What GET .../stranded answers for any request, as the axios client resolves it. */
function serve(body: AdminV2StrandedAccountsResponse) {
  h.get.mockResolvedValue({ data: body });
}

/** A failed or refused request, as the admin axios client rejects it: the response itself. */
function answered(status: number, message: string) {
  return { status, data: { statusCode: status, message } };
}

/** One visit to the page. Pass the same client to come back to it, as the app keeps one. */
function renderPage(client = makeQueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <ContestedPage />
    </QueryClientProvider>,
  );
}

/**
 * The page's polite live region for search answers (WCAG 4.1.3): the only
 * paragraph with role="status". Each account ID's copy button has a status
 * span of its own.
 */
function searchAnswer() {
  const regions = screen
    .getAllByRole("status")
    .filter((node) => node.tagName === "P");
  expect(regions).toHaveLength(1);
  return regions[0];
}

/** Lets any read TanStack Query starts by itself run before a count is checked. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

function searchBox() {
  return screen.getByRole("searchbox", { name: "Search MyCashback accounts" });
}

function searchButton() {
  return screen.getByRole("button", { name: "Search" });
}

beforeEach(() => {
  startAt("/users/mycashback/contested");
  h.useStrandedAccounts.mockReturnValue({
    data: BOARD_LIST,
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  // Focus and the connection are module-wide in TanStack Query: put them back.
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});

describe("MyCashback contested search (#4197, slice 2)", () => {
  it("asks the server only when Search is pressed, with the text trimmed, and shows its exact matches as the results", async () => {
    const user = userEvent.setup();
    serve({
      rows: [strandedRow()],
      total: 1,
      truncated: false,
      total_thb: "1250.5",
      q: "0812345678",
    });
    renderPage();
    await user.type(searchBox(), " 0812345678 ");
    expect(h.get).not.toHaveBeenCalled();
    await user.click(searchButton());
    expect(
      await screen.findByRole("table", { name: "Search results" }),
    ).toBeInTheDocument();
    expect(h.get).toHaveBeenCalledTimes(1);
    expect(h.get).toHaveBeenCalledWith(ADMIN_V2_STRANDED_ACCOUNTS_PATH, {
      params: { q: "0812345678" },
    });
    expect(
      screen.getByRole("heading", { name: "Search results" }),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: /^See who claims it, account / }),
    ).toHaveLength(1);
    expect(
      screen.queryByRole("table", { name: "MyCashback accounts" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("1,855.99")).toBeInTheDocument();
  });

  it("a server that ignores the search: the page says so, shows no results, and keeps the full list under its own heading", async () => {
    const user = userEvent.setup();
    serve(BOARD_LIST);
    renderPage();
    await user.type(searchBox(), "0812345678");
    await user.click(searchButton());
    expect(await screen.findByText(NOT_APPLIED)).toBeInTheDocument();
    expect(
      screen.queryByRole("table", { name: "Search results" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Search results" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("table", { name: "MyCashback accounts" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Accounts" }),
    ).toBeInTheDocument();
    expect(h.get).toHaveBeenCalledTimes(1);
  });

  it("more than 200 matches says so", async () => {
    const user = userEvent.setup();
    serve({
      rows: [strandedRow()],
      total: 230,
      truncated: true,
      total_thb: "99999.995",
      q: "somsak.k@example.com",
    });
    renderPage();
    await user.type(searchBox(), "somsak.k@example.com");
    await user.click(searchButton());
    expect(await screen.findByText("1 of 230 accounts")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Largest balance first. More than 200 accounts match this search, so only the first 200 by account ID are listed.",
      ),
    ).toBeInTheDocument();
  });

  it("a search longer than the API takes is never sent; the API's own words say why", async () => {
    const user = userEvent.setup();
    renderPage();
    fireEvent.change(searchBox(), { target: { value: "4".repeat(255) } });
    await user.click(searchButton());
    expect(screen.getByRole("alert")).toHaveTextContent(TOO_LONG);
    expect(h.get).not.toHaveBeenCalled();
    expect(
      screen.getByRole("table", { name: "MyCashback accounts" }),
    ).toBeInTheDocument();
  });

  it("each press is one search, Clear search brings back the full list, and the search never reaches the address bar", async () => {
    const user = userEvent.setup();
    serve({
      rows: [strandedRow()],
      total: 1,
      truncated: false,
      total_thb: "1250.5",
      q: "0812345678",
    });
    renderPage();
    await user.type(searchBox(), "0812345678");
    await user.click(searchButton());
    await screen.findByRole("table", { name: "Search results" });
    await user.click(searchButton());
    await waitFor(() => expect(h.get).toHaveBeenCalledTimes(2));
    expect(window.location.href).not.toContain("0812345678");
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(
      screen.getByRole("table", { name: "MyCashback accounts" }),
    ).toBeInTheDocument();
    expect(searchBox()).toHaveValue("");
    expect(
      screen.queryByRole("button", { name: "Clear search" }),
    ).not.toBeInTheDocument();
  });

  it("no match: one sentence and Clear filters back to the full list", async () => {
    const user = userEvent.setup();
    serve({
      rows: [],
      total: 0,
      truncated: false,
      total_thb: "0",
      q: "nobody@example.test",
    });
    renderPage();
    await user.type(searchBox(), "nobody@example.test");
    await user.click(searchButton());
    expect(
      await screen.findByText("No account matches this search"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(
      screen.getByRole("table", { name: "MyCashback accounts" }),
    ).toBeInTheDocument();
  });

  it("after a successful Link from the results the search clears, and no second logged search runs on its own", async () => {
    const user = userEvent.setup();
    h.useFeatureStatus.mockReturnValue({
      data: [
        {
          key: "mycashback_adjudication",
          label: "Link a MyCashback account to its owner",
          enabled: true,
          whenOff:
            "Link owner answers that it is switched off. The contested list still works.",
        },
      ],
      isPending: false,
      isError: false,
      error: null,
    });
    h.preview.mockImplementation(previewAnswer);
    h.link.mockImplementation(async (body: Record<string, unknown>) => ({
      linked: true,
      user_id: body.user_id,
      account_id: body.account_id,
      warnings: [],
      operation_status: "completed",
      idempotency_key: body.idempotency_key,
      replayed: false,
    }));
    serve({
      rows: [strandedRow()],
      total: 1,
      truncated: false,
      total_thb: "1250.5",
      q: "0812345678",
    });
    renderPage();
    await user.type(searchBox(), "0812345678");
    await user.click(searchButton());
    await screen.findByRole("table", { name: "Search results" });
    await user.click(
      screen.getByRole("button", {
        name: "See who claims it, account 4410023187",
      }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Who owns this account",
    });
    const link = () =>
      within(dialog).getByRole("button", {
        name: `Link to this member, ${B2}`,
      });
    await waitFor(() => expect(link()).toBeEnabled());
    await user.click(link());
    await user.type(
      within(dialog).getByRole("textbox", { name: "Reason" }),
      "Checked the MyCashback registration email",
    );
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: "I checked who owns this account",
      }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Link account" }),
    );
    expect(
      await screen.findByText(
        `You linked account 4410023187 to member ${B2}. Saved in Platform activity.`,
      ),
    ).toBeInTheDocument();
    expect(h.link).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("table", { name: "Search results" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("table", { name: "MyCashback accounts" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Clear search" }),
    ).not.toBeInTheDocument();
    expect(h.get).toHaveBeenCalledTimes(1);
  });
});

describe("MyCashback contested search follow-ups (#5309)", () => {
  it("a press after leaving the page and coming back is its own request, even while the last visit's search is still loading: one logged search per press", async () => {
    const user = userEvent.setup();
    // One client for both visits, as the app keeps one above its pages.
    const client = makeQueryClient();
    let answerFirst: (answer: {
      data: AdminV2StrandedAccountsResponse;
    }) => void = () => {};
    h.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerFirst = resolve;
        }),
    );
    serve(MATCH);
    const firstVisit = renderPage(client);
    await user.type(searchBox(), "0812345678");
    await user.click(searchButton());
    expect(
      screen.getByText("Searching MyCashback accounts"),
    ).toBeInTheDocument();
    expect(h.get).toHaveBeenCalledTimes(1);
    firstVisit.unmount();
    renderPage(client);
    await user.type(searchBox(), "0812345678");
    await user.click(searchButton());
    answerFirst({ data: MATCH });
    expect(
      await screen.findByRole("table", { name: "Search results" }),
    ).toBeInTheDocument();
    expect(h.get).toHaveBeenCalledTimes(2);
    expect(h.get).toHaveBeenLastCalledWith(ADMIN_V2_STRANDED_ACCOUNTS_PATH, {
      params: { q: "0812345678" },
    });
  });

  it("keeps nothing of a search once its results are gone: Clear search, and leaving the page, each drop it from the cache", async () => {
    const user = userEvent.setup();
    const client = makeQueryClient();
    const kept = () =>
      client.getQueryCache().findAll({
        predicate: (query) => query.queryKey.includes("0812345678"),
      });
    serve(MATCH);
    const page = renderPage(client);
    await user.type(searchBox(), "0812345678");
    await user.click(searchButton());
    await screen.findByRole("table", { name: "Search results" });
    expect(kept()).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    await waitFor(() => expect(kept()).toHaveLength(0));
    await user.type(searchBox(), "0812345678");
    await user.click(searchButton());
    await screen.findByRole("table", { name: "Search results" });
    expect(kept()).toHaveLength(1);
    page.unmount();
    await waitFor(() => expect(kept()).toHaveLength(0));
  });

  it("a blank press sends nothing and keeps the full list, never shown as Search results; after a search it brings the full list back", async () => {
    const user = userEvent.setup();
    serve(MATCH);
    renderPage();
    await user.type(searchBox(), "   ");
    await user.click(searchButton());
    expect(
      screen.getByRole("table", { name: "MyCashback accounts" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Search results" }),
    ).not.toBeInTheDocument();
    expect(h.get).not.toHaveBeenCalled();
    await user.clear(searchBox());
    await user.type(searchBox(), "0812345678");
    await user.click(searchButton());
    await screen.findByRole("table", { name: "Search results" });
    await user.clear(searchBox());
    await user.type(searchBox(), "  ");
    await user.click(searchButton());
    expect(
      screen.getByRole("table", { name: "MyCashback accounts" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("table", { name: "Search results" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Clear search" }),
    ).not.toBeInTheDocument();
    expect(h.get).toHaveBeenCalledTimes(1);
  });

  it("a failed search says Could not load search results in the server's words, and Try again sends it once more", async () => {
    const user = userEvent.setup();
    h.get.mockRejectedValueOnce(answered(500, "Internal server error"));
    serve(MATCH);
    renderPage();
    await user.type(searchBox(), "0812345678");
    await user.click(searchButton());
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText("Could not load search results"),
    ).toBeInTheDocument();
    expect(
      within(alert).getByText("Internal server error"),
    ).toBeInTheDocument();
    expect(h.get).toHaveBeenCalledTimes(1);
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("table", { name: "Search results" }),
    ).toBeInTheDocument();
    expect(h.get).toHaveBeenCalledTimes(2);
    expect(h.get).toHaveBeenLastCalledWith(ADMIN_V2_STRANDED_ACCOUNTS_PATH, {
      params: { q: "0812345678" },
    });
  });

  it("a refused search shows the server's words with no Try again, since trying again cannot change a refusal", async () => {
    const user = userEvent.setup();
    h.get.mockRejectedValueOnce(answered(403, HQ_ONLY));
    renderPage();
    await user.type(searchBox(), "0812345678");
    await user.click(searchButton());
    expect(await screen.findByText(HQ_ONLY)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Try again" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("table", { name: "Search results" }),
    ).not.toBeInTheDocument();
    expect(h.get).toHaveBeenCalledTimes(1);
  });

  it("Enter in the search box sends the search once, trimmed, as Search does", async () => {
    const user = userEvent.setup();
    serve(MATCH);
    renderPage();
    await user.type(searchBox(), " 0812345678 {Enter}");
    expect(
      await screen.findByRole("table", { name: "Search results" }),
    ).toBeInTheDocument();
    expect(h.get).toHaveBeenCalledTimes(1);
    expect(h.get).toHaveBeenCalledWith(ADMIN_V2_STRANDED_ACCOUNTS_PATH, {
      params: { q: "0812345678" },
    });
  });

  it("a screen reader hears each search's answer from a polite live region that is on the page before the first search: the count, none, not available, the refusal, and nothing over a failure's alert (WCAG 4.1.3)", async () => {
    const user = userEvent.setup();
    h.get
      .mockResolvedValueOnce({ data: MATCH })
      .mockResolvedValueOnce({
        data: {
          rows: [],
          total: 0,
          truncated: false,
          total_thb: "0",
          q: "nobody@example.test",
        },
      })
      .mockResolvedValueOnce({ data: BOARD_LIST })
      .mockRejectedValueOnce(answered(403, HQ_ONLY))
      .mockRejectedValueOnce(answered(500, "Internal server error"));
    renderPage();
    const region = searchAnswer();
    expect(region.textContent).toBe("");
    const press = async (text: string) => {
      await user.clear(searchBox());
      await user.type(searchBox(), text);
      await user.click(searchButton());
    };
    await press("0812345678");
    await screen.findByRole("table", { name: "Search results" });
    expect(searchAnswer()).toBe(region);
    expect(region.textContent).toBe("Search results: 1 account");
    await press("nobody@example.test");
    await screen.findByText("No account matches this search");
    expect(region.textContent).toBe("Search results: 0 accounts");
    await press("0899999999");
    await screen.findByText(NOT_APPLIED);
    expect(region.textContent).toBe(`No search results. ${NOT_APPLIED}`);
    await press("0811111111");
    await screen.findByText(HQ_ONLY);
    expect(region.textContent).toBe(`No search results. ${HQ_ONLY}`);
    await press("0822222222");
    await screen.findByText("Could not load search results");
    expect(region.textContent).toBe("");
    expect(searchAnswer()).toBe(region);
  });

  it("Clear search keeps focus on the search box, never the page body", async () => {
    const user = userEvent.setup();
    serve(MATCH);
    renderPage();
    await user.type(searchBox(), "0812345678");
    await user.click(searchButton());
    await screen.findByRole("table", { name: "Search results" });
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(
      screen.getByRole("table", { name: "MyCashback accounts" }),
    ).toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(searchBox());
  });

  it("Try again after a failed search keeps focus on the search box, never the page body", async () => {
    const user = userEvent.setup();
    h.get.mockRejectedValueOnce(answered(500, "Internal server error"));
    serve(MATCH);
    renderPage();
    await user.type(searchBox(), "0812345678");
    await user.click(searchButton());
    const alert = await screen.findByRole("alert");
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await screen.findByRole("table", { name: "Search results" });
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(searchBox());
  });

  it("Clear filters after no match keeps focus on the search box, never the page body", async () => {
    const user = userEvent.setup();
    serve({
      rows: [],
      total: 0,
      truncated: false,
      total_thb: "0",
      q: "nobody@example.test",
    });
    renderPage();
    await user.type(searchBox(), "nobody@example.test");
    await user.click(searchButton());
    await user.click(
      await screen.findByRole("button", { name: "Clear filters" }),
    );
    expect(
      screen.getByRole("table", { name: "MyCashback accounts" }),
    ).toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(searchBox());
  });

  it("counts the text it sends: 254 characters with spaces around them are sent, trimmed, never refused", async () => {
    const user = userEvent.setup();
    const longest = "4".repeat(254);
    serve({ ...MATCH, q: longest });
    renderPage();
    fireEvent.change(searchBox(), { target: { value: `  ${longest}  ` } });
    await user.click(searchButton());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(
      await screen.findByRole("table", { name: "Search results" }),
    ).toBeInTheDocument();
    expect(h.get).toHaveBeenCalledTimes(1);
    expect(h.get).toHaveBeenCalledWith(ADMIN_V2_STRANDED_ACCOUNTS_PATH, {
      params: { q: longest },
    });
  });

  it("keeps the live region polite and on the accessibility tree, before and after an answer: role status, polite or no aria-live, sr-only, never hidden", async () => {
    const user = userEvent.setup();
    serve(MATCH);
    renderPage();
    const politeAndShown = (region: HTMLElement) => {
      expect(region).toHaveAttribute("role", "status");
      expect(["polite", null]).toContain(region.getAttribute("aria-live"));
      expect(region).toHaveClass("sr-only");
      expect(region).not.toHaveClass("hidden");
      expect(region).not.toHaveAttribute("hidden");
      expect(region).not.toHaveAttribute("aria-hidden");
    };
    politeAndShown(searchAnswer());
    await user.type(searchBox(), "0812345678");
    await user.click(searchButton());
    await screen.findByRole("table", { name: "Search results" });
    expect(searchAnswer().textContent).toBe("Search results: 1 account");
    politeAndShown(searchAnswer());
  });

  it("never sends a search again on its own when the window gets focus back", async () => {
    const user = userEvent.setup();
    serve(MATCH);
    renderPage();
    await user.type(searchBox(), "0812345678");
    await user.click(searchButton());
    await screen.findByRole("table", { name: "Search results" });
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await settle();
    expect(h.get).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("table", { name: "Search results" }),
    ).toBeInTheDocument();
  });

  it("never sends a search again on its own when the connection comes back", async () => {
    const user = userEvent.setup();
    serve(MATCH);
    renderPage();
    await user.type(searchBox(), "0812345678");
    await user.click(searchButton());
    await screen.findByRole("table", { name: "Search results" });
    await act(async () => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await settle();
    expect(h.get).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("table", { name: "Search results" }),
    ).toBeInTheDocument();
  });

  it("never sends a search again when the money-operations reads are invalidated, as a write on another money page may do", async () => {
    const user = userEvent.setup();
    const client = makeQueryClient();
    serve(MATCH);
    renderPage(client);
    await user.type(searchBox(), "0812345678");
    await user.click(searchButton());
    await screen.findByRole("table", { name: "Search results" });
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["money-operations"] });
    });
    await settle();
    expect(h.get).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("table", { name: "Search results" }),
    ).toBeInTheDocument();
  });
});
