// @vitest-environment happy-dom
/**
 * MyCashback contested, page 14 (#4197), slice 2: the server search. It goes
 * to the server only when Search is pressed, matches exactly, and a server
 * that ignores it never has its full list shown as results. The list hook is
 * mocked per test; the search runs the real typed client against a mocked
 * axios client, so the "search not applied" check really runs. The pop-up's
 * API module and switch read are mocked for the one test that links.
 */
import {
  ADMIN_V2_STRANDED_ACCOUNTS_PATH,
  type AdminV2StrandedAccountsResponse,
} from "@gogocash/contracts";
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

import { makeQueryClient } from "@/lib/query/queryClient";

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

/** What GET .../stranded answers for any request, as the axios client resolves it. */
function serve(body: AdminV2StrandedAccountsResponse) {
  h.get.mockResolvedValue({ data: body });
}

function renderPage() {
  return render(
    <QueryClientProvider client={makeQueryClient()}>
      <ContestedPage />
    </QueryClientProvider>,
  );
}

function searchBox() {
  return screen.getByRole("searchbox", { name: "Search MyCashback accounts" });
}

function searchButton() {
  return screen.getByRole("button", { name: "Search" });
}

beforeEach(() => {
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
