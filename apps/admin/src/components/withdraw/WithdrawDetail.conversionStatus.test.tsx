// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #3107 follow-up 6: on a member's Conversions tab, an order the API marks as
 * waiting for the partner's payment reads "Approved, waiting for partner
 * payment" in the pending colour, never a green "approved".
 */

type CapturedColumn = {
  field: string;
  renderCell?: (params: {
    value?: unknown;
    row?: Record<string, unknown>;
  }) => ReactNode;
};

const mocks = vi.hoisted(() => ({
  columnSets: [] as CapturedColumn[][],
  rowSets: [] as Array<Array<Record<string, unknown>>>,
  getTrackingLinks: vi.fn(async () => ({
    data: [],
    page: 1,
    limit: 100,
    total: 0,
    totalPages: 0,
  })),
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "68bf99fed9667685c1637607" }),
  useSearchParams: () => new URLSearchParams("tab=conversion"),
}));

vi.mock("@/lib/axios/client", () => ({
  fetcher: vi.fn(async () => []),
  fetcherPost: vi.fn(async (args: string | [string, unknown]) => {
    const url = Array.isArray(args) ? args[0] : args;
    if (String(url).includes("list-check-admin")) {
      return {
        user: { _id: "68bf99fed9667685c1637607", email: "member@example.com" },
        allConversions: [
          {
            _id: "c-1",
            conversion_id: 1,
            conversion_status: "approved",
            awaiting_partner_payment: true,
            offer_name: "Shopee TH - CPS",
            payout: 40,
            currency: "THB",
          },
        ],
      };
    }
    return {};
  }),
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getMembershipUsers: vi.fn(async () => ({ data: [] })),
  getTrackingLinks: mocks.getTrackingLinks,
  resolveCashbackRequest: vi.fn(async () => ({})),
}));

vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/lib/api/withdrawUserContactApi", () => ({
  deleteWithdrawUserData: vi.fn(async () => undefined),
  sendWithdrawUserContactOtp: vi.fn(async () => ({})),
  updateWithdrawUserProfile: vi.fn(async () => undefined),
  verifyWithdrawUserContactOtp: vi.fn(async () => undefined),
}));

/** Records every column set and row set handed to the grid instead of rendering it. */
vi.mock("./WithdrawDetailLazyGrids", () => ({
  default: (props: { columns?: unknown; rows?: unknown }) => {
    if (Array.isArray(props?.columns)) {
      mocks.columnSets.push(props.columns as CapturedColumn[]);
      mocks.rowSets.push(
        Array.isArray(props.rows)
          ? (props.rows as Array<Record<string, unknown>>)
          : [],
      );
    }
    return null;
  },
}));
vi.mock("./UserActiveBenefits", () => ({ default: () => null }));
vi.mock("./MyCashbackProfileSection", () => ({ default: () => null }));
vi.mock("./ModalWithdraw", () => ({ default: () => null }));
vi.mock("./WithdrawUserContactEditor", () => ({ default: () => null }));
vi.mock("./AdminMyCashbackLinkCard", () => ({ default: () => null }));
vi.mock("@/components/wallet/UserWalletPanel", () => ({ default: () => null }));
vi.mock("@/components/wallet/CashbackApprovalNotice", () => ({
  default: () => null,
}));

// #4359: the page reads the signed-in admin's role; this file has no session.
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: "superadmin", can: () => true }),
}));

import WithdrawDetail from "./WithdrawDetail";

const LABEL = "Approved, waiting for partner payment";

function renderDetail() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <WithdrawDetail />
    </QueryClientProvider>,
  );
}

/** The conversions grid is the one carrying the Type column. */
async function statusColumn(): Promise<CapturedColumn> {
  renderDetail();
  const set = await waitFor(() => {
    const found = mocks.columnSets.find((columns) =>
      columns.some((column) => column.field === "conversion_type"),
    );
    if (!found) throw new Error("conversion column set not captured yet");
    return found;
  });
  const column = set.find(
    (candidate) => candidate.field === "conversion_status",
  );
  if (!column?.renderCell) {
    throw new Error('column "conversion_status" has no renderCell');
  }
  return column;
}

/** The single element one rendered cell produces. */
function cell(node: ReactNode): Element | null {
  const { container } = render(<>{node}</>);
  return container.firstElementChild;
}

beforeEach(() => {
  mocks.columnSets = [];
  mocks.rowSets = [];
});

afterEach(() => {
  cleanup();
});

describe("WithdrawDetail > conversions Status cell (#3107 follow-up 6)", () => {
  it("given a marked approved row > reads the waiting label in the pending colour with the label as its tooltip", async () => {
    const status = await statusColumn();
    const element = cell(
      status.renderCell?.({
        value: "approved",
        row: { conversion_status: "approved", awaiting_partner_payment: true },
      }),
    );

    expect({
      text: (element?.textContent ?? "").trim(),
      pending: (element?.className ?? "").includes("text-yellow-600"),
      approved: (element?.className ?? "").includes("text-green-600"),
      title: element?.getAttribute("title") ?? null,
    }).toEqual({ text: LABEL, pending: true, approved: false, title: LABEL });
  });

  it("given an approved row with no mark > reads approved in green with no tooltip, as today", async () => {
    const status = await statusColumn();
    const element = cell(
      status.renderCell?.({
        value: "approved",
        row: { conversion_status: "approved" },
      }),
    );

    expect({
      text: (element?.textContent ?? "").trim(),
      approved: (element?.className ?? "").includes("text-green-600"),
      title: element?.getAttribute("title") ?? null,
    }).toEqual({ text: "approved", approved: true, title: null });
  });

  it("given a pending or rejected row with no mark > keeps today's colours", async () => {
    const status = await statusColumn();
    const pending = cell(
      status.renderCell?.({
        value: "pending",
        row: { conversion_status: "pending" },
      }),
    );
    const rejected = cell(
      status.renderCell?.({
        value: "rejected",
        row: { conversion_status: "rejected" },
      }),
    );

    expect({
      pending: (pending?.className ?? "").includes("text-yellow-600"),
      rejected: (rejected?.className ?? "").includes("text-red-600"),
    }).toEqual({ pending: true, rejected: true });
  });

  it("given the API marks a row > the row the page hands the grid reads the waiting label", async () => {
    renderDetail();
    const { column, row } = await waitFor(() => {
      for (let i = mocks.columnSets.length - 1; i >= 0; i -= 1) {
        const columns = mocks.columnSets[i];
        const rows = mocks.rowSets[i] ?? [];
        if (
          columns.some((c) => c.field === "conversion_type") &&
          rows.length > 0
        ) {
          return {
            column: columns.find((c) => c.field === "conversion_status"),
            row: rows[0],
          };
        }
      }
      throw new Error("conversion grid rows not captured yet");
    });
    const element = cell(
      column?.renderCell?.({ value: row.conversion_status, row }),
    );

    expect({
      text: (element?.textContent ?? "").trim(),
      pending: (element?.className ?? "").includes("text-yellow-600"),
    }).toEqual({ text: LABEL, pending: true });
  });

  it("given a marked approved row > the label is one truncating line with its line height reset, so it cannot wrap over the rows below", async () => {
    const status = await statusColumn();
    const element = cell(
      status.renderCell?.({
        value: "approved",
        row: { conversion_status: "approved", awaiting_partner_payment: true },
      }),
    );
    const line = element?.querySelector(".truncate");

    expect({
      label: (line?.textContent ?? "").trim(),
      block: line?.classList.contains("block") ?? false,
      lineHeightReset: element?.classList.contains("leading-tight") ?? false,
      ariaLabel: element?.getAttribute("aria-label") ?? null,
      title: element?.getAttribute("title") ?? null,
    }).toEqual({
      label: LABEL,
      block: true,
      lineHeightReset: true,
      ariaLabel: LABEL,
      title: LABEL,
    });
  });
});

/** The grid's Type column, captured the same way as the Status column. */
async function typeColumn(): Promise<CapturedColumn> {
  renderDetail();
  const set = await waitFor(() => {
    const found = mocks.columnSets.find((columns) =>
      columns.some((column) => column.field === "conversion_type"),
    );
    if (!found) throw new Error("conversion column set not captured yet");
    return found;
  });
  const column = set.find((candidate) => candidate.field === "conversion_type");
  if (!column?.renderCell) {
    throw new Error('column "conversion_type" has no renderCell');
  }
  return column;
}

describe("WithdrawDetail > take-back and restore lines (#3107 D3-B follow-up 2)", () => {
  it("given an order with an open take-back > reads Taken back in red with it as its tooltip", async () => {
    const status = await statusColumn();
    const element = cell(
      status.renderCell?.({
        value: "approved",
        row: { conversion_status: "approved", partner_reversal_open: true },
      }),
    );

    expect({
      text: (element?.textContent ?? "").trim(),
      red: (element?.className ?? "").includes("text-red-600"),
      approved: (element?.className ?? "").includes("text-green-600"),
      title: element?.getAttribute("title") ?? null,
    }).toEqual({
      text: "Taken back",
      red: true,
      approved: false,
      title: "Taken back",
    });
  });

  it("given a take-back line > reads Taken back in red; a restore line reads Restored in green", async () => {
    const status = await statusColumn();
    const takeBack = cell(
      status.renderCell?.({
        value: "approved",
        row: {
          row_kind: "partner_reversal",
          partner_reversal_kind: "take_back",
          conversion_status: "approved",
        },
      }),
    );
    const restore = cell(
      status.renderCell?.({
        value: "approved",
        row: {
          row_kind: "partner_reversal",
          partner_reversal_kind: "restore",
          conversion_status: "approved",
        },
      }),
    );

    expect({
      takeBack: {
        text: (takeBack?.textContent ?? "").trim(),
        red: (takeBack?.className ?? "").includes("text-red-600"),
      },
      restore: {
        text: (restore?.textContent ?? "").trim(),
        green: (restore?.className ?? "").includes("text-green-600"),
      },
    }).toEqual({
      takeBack: { text: "Taken back", red: true },
      restore: { text: "Restored", green: true },
    });
  });

  it("the Type column reads Take-back and Restore for line rows", async () => {
    const type = await typeColumn();
    const takeBack = cell(
      type.renderCell?.({
        row: {
          row_kind: "partner_reversal",
          partner_reversal_kind: "take_back",
        },
      }),
    );
    const restore = cell(
      type.renderCell?.({
        row: {
          row_kind: "partner_reversal",
          partner_reversal_kind: "restore",
        },
      }),
    );

    expect([
      (takeBack?.textContent ?? "").trim(),
      (restore?.textContent ?? "").trim(),
    ]).toEqual(["Take-back", "Restore"]);
  });
});

/*
 * 18B (#4812, R119): an inviter's referral bonus take-back or give-back line
 * (`partner_reversal_subject: "referral_bonus"`) reads its own title in the
 * Type and Status columns, in the partner line's colours, and its description
 * is never "Partner notice". A partner's line is pinned above, unchanged.
 */
describe("WithdrawDetail > referral bonus take-back and give-back lines (18B #4812, R119)", () => {
  const referralLine = (kind: string) => ({
    row_kind: "partner_reversal",
    partner_reversal_kind: kind,
    partner_reversal_subject: "referral_bonus",
    conversion_status: "approved",
    offer_name: "Referral bonus",
  });

  it("the Type, Status and Offer name columns read the referral bonus's own words (R119)", async () => {
    renderDetail();
    const columns = await waitFor(() => {
      const found = mocks.columnSets.find((set) =>
        set.some((column) => column.field === "conversion_type"),
      );
      if (!found) throw new Error("conversion column set not captured yet");
      return found;
    });
    const read = (field: string, row: Record<string, unknown>) => {
      const column = columns.find((candidate) => candidate.field === field);
      if (!column?.renderCell) throw new Error(`no renderCell on ${field}`);
      const element = cell(
        column.renderCell({ value: row[field] ?? row.conversion_status, row }),
      );
      return {
        text: (element?.textContent ?? "").trim(),
        title: element?.getAttribute("title") ?? null,
        className: element?.className ?? "",
      };
    };
    const takeBack = referralLine("take_back");
    const restore = referralLine("restore");

    expect([
      read("conversion_type", takeBack).text,
      read("conversion_type", restore).text,
    ]).toEqual(["Referral bonus taken back", "Referral bonus given back"]);

    const takeBackStatus = read("conversion_status", takeBack);
    const restoreStatus = read("conversion_status", restore);
    expect({
      takeBack: [
        takeBackStatus.text,
        takeBackStatus.title,
        takeBackStatus.className.includes("text-red-600"),
      ],
      restore: [
        restoreStatus.text,
        restoreStatus.title,
        restoreStatus.className.includes("text-green-600"),
      ],
    }).toEqual({
      takeBack: [
        "Referral bonus taken back",
        "Referral bonus taken back",
        true,
      ],
      restore: ["Referral bonus given back", "Referral bonus given back", true],
    });

    // R119: the offer name is the API's label, and the line under it says what
    // the line did when the API sent no reason.
    expect(read("offer_name", takeBack).text).toBe(
      "Referral bonusReferral bonus taken back",
    );
    expect(read("offer_name", restore).text).not.toContain("Partner notice");
  });
});
