// @vitest-environment happy-dom
/**
 * The withdraw screen is two tables: a standalone Pending work queue (unpaged)
 * and everything already handled (paged) — the same list minus the queue.
 *
 * Both regressions pinned here actually happened while building it:
 *
 * 1. The handled table repeated every pending row, because the request went out
 *    without `excludeStatus`. On screen it looked like a rendering bug; the
 *    cause was a missing query param.
 * 2. The queue silently rendered 100 of 139 rows. The "showing the first N"
 *    notice was derived from the client's own page-size constant, but the API
 *    clamps `limit` server-side — so the client believed it had asked for, and
 *    received, everything. An operator would have read a short queue as done.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  clearError: vi.fn(),
  getWithdraws: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  searchParams: new URLSearchParams(),
  /** Props the table hands the modal, so the refresh callback can be invoked. */
  modalProps: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/hooks/useApi", () => ({
  useApi: () => ({
    loading: false,
    error: null,
    getWithdraws: mocks.getWithdraws,
    clearError: mocks.clearError,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace, push: mocks.push }),
  useSearchParams: () => mocks.searchParams,
}));

// Renders nothing, but records the props it was handed so the refresh callback
// the table passes down can be invoked directly.
vi.mock("./ModalWithdraw", () => ({
  default: (props: Record<string, unknown>) => {
    mocks.modalProps.push(props);
    return null;
  },
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    countrySet: "all",
    canMutateGlobal: true,
    isHq: true,
  }),
}));

import WithdrawTable from "./WithdrawTable";

type Query = { status?: string; excludeStatus?: string; limit?: number };

const row = (id: string, status: string) => ({
  _id: id,
  address: "",
  account_name: "Somchai",
  bank_name: "SCB",
  account_number: "1234567890",
  amount_total: 500,
  amount_net: 480,
  percent_fee: 4,
  status,
  method: "bank_transfer",
  tx_hash: "",
  tx_hash_record: "",
  currency: "THB",
  market: "TH",
  createdAt: "2026-08-11T13:30:55.000Z",
  user_id: {
    _id: "u_1",
    username: "somchai",
    email: "somchai@example.com",
    address: "",
  },
});

const page = (data: unknown[], total = data.length) => ({
  data,
  pagination: { page: 1, limit: 10, total, totalPages: 1 },
});

/** Serves each table the rows its own query would really return. */
function serve(pending: unknown[], handled: unknown[], pendingTotal?: number) {
  mocks.getWithdraws.mockImplementation((q?: Query) =>
    Promise.resolve(
      q?.status === "pending"
        ? page(pending, pendingTotal ?? pending.length)
        : page(handled),
    ),
  );
}

const pendingTable = () =>
  document.querySelector(
    'section[aria-labelledby="withdraw-pending-heading"]',
  ) as HTMLElement;
const handledTable = () =>
  document.querySelector(
    'section[aria-labelledby="withdraw-handled-heading"]',
  ) as HTMLElement;

beforeEach(() => {
  mocks.clearError.mockReset();
  mocks.replace.mockReset();
  mocks.push.mockReset();
  mocks.getWithdraws.mockReset();
  mocks.searchParams = new URLSearchParams();
  mocks.modalProps.length = 0;
});

afterEach(() => {
  cleanup();
});

describe("withdraw screen > the two tables", () => {
  it("asks for pending in one request and everything-but-pending in the other", async () => {
    serve([row("w_p", "pending")], [row("w_a", "approved")]);
    render(<WithdrawTable />);

    await waitFor(() => expect(mocks.getWithdraws).toHaveBeenCalledTimes(2));

    const queries = mocks.getWithdraws.mock.calls.map(([q]) => q as Query);
    const queue = queries.find((q) => q.status === "pending");
    const handled = queries.find((q) => q.status !== "pending");

    expect(queue).toBeDefined();
    // The regression: without this the handled table repeats the whole queue.
    expect(handled?.excludeStatus).toBe("pending");
  });

  it("keeps pending rows out of the handled table", async () => {
    serve([row("w_p", "pending")], [row("w_a", "approved")]);
    render(<WithdrawTable />);

    await waitFor(() => expect(pendingTable()).toBeTruthy());

    await waitFor(() =>
      expect(
        within(handledTable()).queryAllByRole("row").length,
      ).toBeGreaterThan(1),
    );
    expect(within(handledTable()).queryByText(/pending/i)).toBeNull();
    expect(
      within(pendingTable()).getAllByText(/pending/i).length,
    ).toBeGreaterThan(0);
  });

  it("shows an ended request as Expired in the handled table, and other rejections as rejected", async () => {
    serve(
      [],
      [
        { ...row("w_e", "rejected"), rejection_code: "payout_details_expired" },
        row("w_r", "rejected"),
      ],
    );
    render(<WithdrawTable />);

    await waitFor(() =>
      expect(
        within(handledTable()).getAllByText("Expired").length,
      ).toBeGreaterThan(0),
    );
    expect(
      within(handledTable()).getAllByText("rejected").length,
    ).toBeGreaterThan(0);
  });

  it("says so when the queue is longer than one page, instead of stopping short in silence", async () => {
    // 100 rows returned, 139 actually waiting — exactly what the API's clamped
    // `limit` produces. Derived from the response, never from a local constant.
    const rows = Array.from({ length: 100 }, (_, i) =>
      row(`w_${i}`, "pending"),
    );
    serve(rows, [], 139);
    render(<WithdrawTable />);

    expect(
      await screen.findByText(/Showing the first 100 of 139 pending requests/i),
    ).toBeInTheDocument();
  });

  // The case above cannot tell the right rule from the wrong one: with a
  // 100-row page size, "139 > rows returned" and "139 > 100" are both true.
  // Here the server returns short of its own cap — the only shape where the
  // two disagree, and the one a client-side constant gets wrong.
  it("detects truncation from the response even when the page is under the client's limit", async () => {
    const rows = Array.from({ length: 40 }, (_, i) => row(`w_${i}`, "pending"));
    serve(rows, [], 60);
    render(<WithdrawTable />);

    expect(
      await screen.findByText(/Showing the first 40 of 60 pending requests/i),
    ).toBeInTheDocument();
  });

  it("shows no truncation notice when the whole queue fits", async () => {
    serve([row("w_p", "pending")], [row("w_a", "approved")]);
    render(<WithdrawTable />);

    await waitFor(() => expect(pendingTable()).toBeTruthy());
    expect(screen.queryByText(/Showing the first/i)).toBeNull();
  });

  it("reassures rather than erroring when nothing is waiting", async () => {
    serve([], [row("w_a", "approved")]);
    render(<WithdrawTable />);

    expect(await screen.findByText(/Nothing waiting/i)).toBeInTheDocument();
  });

  // Reconciliation detail is read on a request already dealt with, not while
  // deciding one. Asserted per-table rather than globally: hiding it everywhere
  // would silently strip the handled table too, and the screen would still look
  // plausible.
  it("hides Currency / ORDER / Conversion IDs in the queue but keeps them once handled", async () => {
    serve([row("w_p", "pending")], [row("w_a", "approved")]);
    render(<WithdrawTable />);

    await waitFor(() =>
      expect(
        within(handledTable()).queryAllByRole("row").length,
      ).toBeGreaterThan(1),
    );

    const queue = within(pendingTable());
    expect(queue.queryByText(/^Currency:/)).toBeNull();
    expect(queue.queryByText(/^ORDER:/)).toBeNull();
    expect(queue.queryByText(/Conversion IDs:|No Conversion IDs/)).toBeNull();
    // Age is what the queue is triaged on, so it must survive the trim.
    expect(queue.getByText(/^Created At:/)).toBeInTheDocument();
    // Transfer sum = bank send amount (wallet − fee), not wallet deduction.
    expect(
      queue.getByText((_, el) =>
        Boolean(
          el?.tagName === "P" &&
          /To transfer:/.test(el.textContent ?? "") &&
          /480\.00 THB/.test(el.textContent ?? ""),
        ),
      ),
    ).toBeInTheDocument();

    const handled = within(handledTable());
    expect(handled.getByText(/^Currency:/)).toBeInTheDocument();
    expect(handled.getByText(/^ORDER:/)).toBeInTheDocument();
    expect(
      handled.getByText(/Conversion IDs:|No Conversion IDs/),
    ).toBeInTheDocument();
  });

  // #3106 owner call 3: a queue of USDC is totalled at six decimals, not 2.
  it("totals a pending USDC queue at six decimals in the To transfer line", async () => {
    serve(
      [
        {
          ...row("w_u", "pending"),
          method: "crypto",
          currency: "USDC",
          amount_total: 10.5555,
          withdraw_fee_final: 0.335,
        },
      ],
      [row("w_a", "approved")],
    );
    render(<WithdrawTable />);

    await waitFor(() =>
      expect(
        within(handledTable()).queryAllByRole("row").length,
      ).toBeGreaterThan(1),
    );

    expect(
      within(pendingTable()).getByText((_, el) =>
        Boolean(
          el?.tagName === "P" &&
          /To transfer:/.test(el.textContent ?? "") &&
          /10\.2205 USDC/.test(el.textContent ?? ""),
        ),
      ),
    ).toBeInTheDocument();
  });

  // Method = where the money goes (account + market). Detail = the request
  // itself (rail, age, reconciliation trail). Asserted by COLUMN POSITION, not
  // by "is this text on screen somewhere": both readings pass if the two cells
  // are swapped, and a table whose header count drifts from its cell count
  // silently shifts every value one column left.
  it("splits destination into Method and the request into Detail", async () => {
    serve([row("w_p", "pending")], [row("w_a", "approved")]);
    render(<WithdrawTable />);

    await waitFor(() =>
      expect(
        within(handledTable()).queryAllByRole("row").length,
      ).toBeGreaterThan(1),
    );

    const headers = within(pendingTable())
      .getAllByRole("columnheader")
      .map((h) => h.textContent?.trim());
    expect(headers).toEqual([
      "#",
      "Detail",
      "Method",
      "Amount / transfer",
      "User",
      "Status",
      "Actions",
    ]);

    const cells = within(pendingTable()).getAllByRole("row")[1].children;
    expect(cells).toHaveLength(headers.length); // misalignment guard

    // Read by the header's own index rather than a hard-coded number, so a
    // future reorder moves the assertion with it instead of silently checking
    // the wrong column.
    const detail =
      (cells[headers.indexOf("Detail")] as HTMLElement).textContent ?? "";
    const method =
      (cells[headers.indexOf("Method")] as HTMLElement).textContent ?? "";

    expect(method).toContain("Bank Name:");
    expect(method).toContain("Account Number:");
    expect(method).toContain("Account Name:");
    expect(method).toContain("Market:");
    expect(method).not.toContain("Created At:");

    expect(detail).toContain("Method:");
    expect(detail).toContain("Created At:");
    expect(detail).not.toContain("Account Number:");
  });

  it("splits a bilingual account_name so Thai and English copy separately", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    serve(
      [
        {
          ...row("w_p", "pending"),
          account_name: "สมชาย ใจดี | Somchai Jaidee",
        },
      ],
      [],
    );
    render(<WithdrawTable />);

    const method = await screen.findByText("Thai Name:", { exact: false });
    const cell = method.closest("td");
    expect(cell?.textContent).toContain("Thai Name: สมชาย ใจดี");
    expect(cell?.textContent).toContain("English Name: Somchai Jaidee");
    expect(cell?.textContent).not.toContain("สมชาย ใจดี | Somchai Jaidee");

    const englishCopy = cell?.querySelector(
      'button[title="Copy English name"]',
    );
    expect(englishCopy).toBeTruthy();
    fireEvent.click(englishCopy!);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("Somchai Jaidee");
    });
  });

  // The two tables sit one above the other, so an unequal Detail column reads as
  // a rendering fault. Left to size itself the column follows its content, and
  // the handled table's long "Conversion IDs" line made it ~100px wider than the
  // queue's. jsdom/happy-dom does no table layout, so this asserts the WIDTH
  // CONTRACT in the markup — the fixed class and the wrapping that lets a long
  // id list live inside it — rather than measured pixels, which would be a
  // fabricated number here.
  it("pins the Detail column to one width in both tables", async () => {
    serve([row("w_p", "pending")], [row("w_a", "approved")]);
    render(<WithdrawTable />);

    await waitFor(() =>
      expect(
        within(handledTable()).queryAllByRole("row").length,
      ).toBeGreaterThan(1),
    );

    const detailHeader = (table: HTMLElement) =>
      within(table)
        .getAllByRole("columnheader")
        .find((h) => h.textContent?.trim() === "Detail")!;
    const detailCell = (table: HTMLElement) => {
      const headers = within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent?.trim());
      return within(table).getAllByRole("row")[1].children[
        headers.indexOf("Detail")
      ] as HTMLElement;
    };

    for (const table of [pendingTable(), handledTable()]) {
      expect(detailHeader(table).className).toContain("w-56");
      expect(detailCell(table).className).toContain("w-56");
    }

    // A capped column is only safe if the longest line can wrap inside it; the
    // cell sets whitespace-nowrap, so the id list must opt out explicitly or it
    // becomes a per-cell horizontal scrollbar.
    const longLine = within(handledTable()).getByText(
      /Conversion IDs:|No Conversion IDs/,
    );
    expect(longLine.className).toContain("whitespace-normal");
    expect(longLine.className).not.toContain("max-w-[300px]");
  });

  // Handling a request moves it OUT of the queue, so a save has to refresh both
  // lists. Refreshing only the one the modal was opened from left the row
  // sitting in Pending as though nothing had happened — and the operator's next
  // move is to handle it again. Found by driving a real rejection in the
  // browser: the handled count went up while the queue count did not move.
  it("refreshes both tables after a request is handled, not just the handled one", async () => {
    serve([row("w_p", "pending")], [row("w_a", "approved")]);
    render(<WithdrawTable />);

    await waitFor(() => expect(mocks.getWithdraws).toHaveBeenCalledTimes(2));
    mocks.getWithdraws.mockClear();

    // The modal is mocked out at module level in the other suites; here we call
    // the callback the table hands it, which is the contract under test.
    const modalProps = mocks.modalProps.at(-1) as
      { fetchData?: () => void } | undefined;
    expect(modalProps?.fetchData).toBeTypeOf("function");
    modalProps!.fetchData!();

    await waitFor(() => expect(mocks.getWithdraws).toHaveBeenCalledTimes(2));
    const statuses = mocks.getWithdraws.mock.calls.map(
      ([q]) => (q as Query).status,
    );
    expect(statuses).toContain("pending"); // the queue
    expect(statuses.some((s) => s !== "pending")).toBe(true); // the handled list
  });

  it("drops the exclusion when an exact status is chosen, so the filter still works", async () => {
    mocks.searchParams = new URLSearchParams("status=paid");
    serve([], [row("w_paid", "paid")]);
    render(<WithdrawTable />);

    await waitFor(() => expect(mocks.getWithdraws).toHaveBeenCalledTimes(2));

    const handled = mocks.getWithdraws.mock.calls
      .map(([q]) => q as Query)
      .find((q) => q.status === "paid");
    expect(handled).toBeDefined();
    // The API ignores excludeStatus when status is set; sending both anyway
    // would just misrepresent what this table asked for.
    expect(handled?.excludeStatus).toBeUndefined();
  });
});
