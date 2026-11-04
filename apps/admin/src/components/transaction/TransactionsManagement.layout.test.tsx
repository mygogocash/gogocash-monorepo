// @vitest-environment happy-dom
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import toast from "react-hot-toast";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getTransactions: vi.fn(),
  getTransactionDetail: vi.fn(),
  getTransactionExport: vi.fn(),
  putTransactionFlag: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  apiRole: "superadmin" as string | undefined,
}));

vi.mock("@/lib/api/adminModulesApi", () => api);
vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: perms.apiRole,
    role: perms.apiRole ?? "viewer",
    countrySet: "all",
    isHq: true,
    can: () => true,
  }),
}));

import TransactionsManagement from "./TransactionsManagement";

function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(TransactionsManagement),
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
  cleanup();
  perms.apiRole = "superadmin";
  api.getTransactions.mockReset().mockResolvedValue({
    data: [
      {
        id: "tx-1",
        userName: "Somchai",
        merchantName: "Shop A",
        amount: 120,
        cashbackEarned: 5,
        type: "purchase",
        status: "completed",
      },
    ],
    page: 1,
    totalPages: 1,
    total: 1,
    limit: 12,
  });
});

afterEach(() => {
  setViewport(1280);
  cleanup();
});

describe("TransactionsManagement list layout", () => {
  it("given a phone-width container > then each transaction is a card, not a table row", async () => {
    setViewport(800);
    renderTable();
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText("Somchai")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given a desktop-width container > then the table is still shown", async () => {
    setViewport(1280);
    renderTable();
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "User" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });
});

describe("TransactionsManagement withdrawal status (#3473)", () => {
  it("given an ended withdrawal > then it reads Expired, and another rejection still reads rejected", async () => {
    setViewport(1280);
    api.getTransactions.mockResolvedValue({
      data: [
        {
          id: "w-expired",
          userName: "Somchai",
          merchantName: "",
          amount: 500,
          cashbackEarned: 0,
          type: "withdrawal",
          status: "rejected",
          rejection_code: "payout_details_expired",
        },
        {
          id: "w-rejected",
          userName: "Nok",
          merchantName: "",
          amount: 500,
          cashbackEarned: 0,
          type: "withdrawal",
          status: "rejected",
        },
      ],
      page: 1,
      totalPages: 1,
      total: 2,
      limit: 12,
    });
    renderTable();

    await waitFor(() => {
      expect(screen.getAllByText("Expired").length).toBeGreaterThan(0);
    });
    expect(screen.getAllByText("rejected").length).toBeGreaterThan(0);
  });
});

describe("TransactionsManagement amounts (#5304 review round 2, L4)", () => {
  /** A conversion and a token withdrawal, as `GET /admin/transactions` maps them. */
  function serveMoneyRows() {
    api.getTransactions.mockResolvedValue({
      data: [
        {
          id: "665f0c0ffee0000000000c01",
          userName: "Somchai",
          merchantName: "Shop A",
          amount: 1290.559,
          currency: "THB",
          type: "conversion",
          status: "pending",
        },
        {
          id: "665f0c0ffee0000000000d01",
          userName: "Nok",
          merchantName: "",
          amount: 10.5555559,
          currency: "USDT",
          type: "withdrawal",
          status: "pending",
        },
      ],
      page: 1,
      totalPages: 1,
      total: 2,
      limit: 12,
    });
  }

  it("given the table > then each amount is cut, never rounded, in its own currency, and no column is left that the API never fills", async () => {
    setViewport(1280);
    serveMoneyRows();
    renderTable();

    expect(await screen.findByText("1,290.55 THB")).toBeInTheDocument();
    expect(screen.getByText("10.555555 USDT")).toBeInTheDocument();
    expect(screen.queryByText("1290.559")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("columnheader", { name: "CB" }),
    ).not.toBeInTheDocument();
  });

  it("given the cards > then each amount is cut, never rounded, in its own currency", async () => {
    setViewport(800);
    serveMoneyRows();
    renderTable();

    expect(await screen.findByText("1,290.55 THB")).toBeInTheDocument();
    expect(screen.getByText("10.555555 USDT")).toBeInTheDocument();
    expect(screen.queryByText("10.5555559")).not.toBeInTheDocument();
  });
});

describe("TransactionsManagement Export (#5304)", () => {
  let saved: Blob[];
  let restore: () => void;

  beforeEach(() => {
    saved = [];
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.error).mockClear();
    const created = URL.createObjectURL;
    const revoked = URL.revokeObjectURL;
    URL.createObjectURL = (blob: Blob | MediaSource) => {
      saved.push(blob as Blob);
      return "blob:transactions";
    };
    URL.revokeObjectURL = () => {};
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    restore = () => {
      URL.createObjectURL = created;
      URL.revokeObjectURL = revoked;
      click.mockRestore();
    };
  });

  afterEach(() => restore());

  /** The saved file as written, a leading byte-order mark kept. */
  async function savedText(blob: Blob): Promise<string> {
    return new TextDecoder("utf-8", { ignoreBOM: true }).decode(
      await blob.arrayBuffer(),
    );
  }

  /** The list's answer with this many transactions in the admin's scope. */
  function listTotal(total: number) {
    api.getTransactions.mockResolvedValue({
      data: [
        {
          id: "tx-1",
          userName: "Somchai",
          merchantName: "Shop A",
          amount: 120,
          cashbackEarned: 5,
          type: "conversion",
          status: "pending",
        },
      ],
      page: 1,
      totalPages: Math.ceil(total / 12),
      total,
      limit: 12,
    });
  }

  it("given the API's text/csv answer > then the file holds that text after a byte-order mark, so a spreadsheet reads Thai", async () => {
    setViewport(1280);
    api.getTransactionExport
      .mockReset()
      .mockResolvedValue(
        "_id,type,offer_name\n665f0c0ffee0000000000c01,conversion,ช้อปปี้",
      );
    renderTable();

    fireEvent.click(await screen.findByRole("button", { name: "Export CSV" }));

    await waitFor(() => expect(saved).toHaveLength(1));
    const bytes = new Uint8Array(await saved[0].arrayBuffer());
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    expect(await savedText(saved[0])).toBe(
      "\uFEFF_id,type,offer_name\n665f0c0ffee0000000000c01,conversion,ช้อปปี้",
    );
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith("Exported");
    expect(
      screen.queryByText(/^Export holds only the newest/),
    ).not.toBeInTheDocument();
  });

  it("given more transactions than the export holds > then the page and the toast both say the file holds only the newest 100", async () => {
    setViewport(1280);
    listTotal(250);
    api.getTransactionExport
      .mockReset()
      .mockResolvedValue("_id,type\n665f0c0ffee0000000000c01,conversion");
    renderTable();

    expect(
      await screen.findByText(
        "Export holds only the newest 100 of 250 transactions.",
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));

    await waitFor(() =>
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
        "Exported the newest 100 of 250 transactions.",
      ),
    );
    expect(vi.mocked(toast.success)).not.toHaveBeenCalledWith("Exported");
  });

  it("given exactly as many transactions as the export holds > then no note, and the toast says only Exported", async () => {
    setViewport(1280);
    listTotal(100);
    api.getTransactionExport.mockReset().mockResolvedValue("_id,type");
    renderTable();

    fireEvent.click(await screen.findByRole("button", { name: "Export CSV" }));

    await waitFor(() =>
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith("Exported"),
    );
    expect(
      screen.queryByText(/^Export holds only the newest/),
    ).not.toBeInTheDocument();
  });

  it("given a viewer, whom the API refuses the export > then no Export, and no note about it", async () => {
    setViewport(1280);
    perms.apiRole = "viewer";
    listTotal(250);
    api.getTransactionExport.mockReset();
    renderTable();

    expect(
      await screen.findByRole("columnheader", { name: "User" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Export CSV" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/^Export holds only the newest/),
    ).not.toBeInTheDocument();
    expect(api.getTransactionExport).not.toHaveBeenCalled();
  });

  it("given support, the API's floor for the export > then Export is offered", async () => {
    setViewport(1280);
    perms.apiRole = "support";
    renderTable();

    expect(
      await screen.findByRole("button", { name: "Export CSV" }),
    ).toBeInTheDocument();
  });

  it("given the export fails > then the server's words, and no file", async () => {
    setViewport(1280);
    api.getTransactionExport
      .mockReset()
      .mockRejectedValue(new Error("The server sent no file."));
    renderTable();

    fireEvent.click(await screen.findByRole("button", { name: "Export CSV" }));

    await waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
        "The server sent no file.",
      ),
    );
    expect(saved).toHaveLength(0);
  });
});
