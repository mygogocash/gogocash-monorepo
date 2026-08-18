// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `Account created` / `Last updated` must describe the GOGOCASH account.
 *
 * These labels fall back to the linked MyCashback document when the GoGoCash
 * value is absent, so an unclaimed MyCashback account (which has no GoGoCash
 * row at all) still shows dates. The API used to return only
 * `{ email, mobile }`, so the GoGoCash timestamps were ALWAYS absent and the
 * fallback fired for linked users too — the page then displayed the MyCashback
 * account's creation date under a GoGoCash label, which reads as fact.
 *
 * Observed on a real support ticket: a GoGoCash row created 2025-12-29 (per its
 * own ObjectId) rendered as "Account created: 11/02/2025", the date its linked
 * MyCashback account was opened.
 */

const mocks = vi.hoisted(() => ({
  searchParams: new URLSearchParams("tab=info"),
  // The linked MyCashback account. Its dates must never surface under a
  // GoGoCash label.
  myCashbackRows: [] as Array<Record<string, unknown>>,
  detail: {} as Record<string, unknown>,
  fetcherPost: vi.fn(async (args: string | [string, unknown]) => {
    const url = Array.isArray(args) ? args[0] : args;
    if (String(url).includes("list-check-admin")) {
      return mocks.detail;
    }
    return {};
  }),
  fetcher: vi.fn(async (url?: unknown) => {
    if (String(url).includes("get-mycashback-user")) {
      return mocks.myCashbackRows;
    }
    return [];
  }),
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "u-1" }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("@/lib/axios/client", () => ({
  fetcher: mocks.fetcher,
  fetcherPost: mocks.fetcherPost,
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getMembershipUsers: vi.fn(async () => ({ data: [] })),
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

vi.mock("./UserActiveBenefits", () => ({ default: () => null }));
vi.mock("./MyCashbackProfileSection", () => ({ default: () => null }));
vi.mock("./ModalWithdraw", () => ({ default: () => null }));
vi.mock("./WithdrawDetailLazyGrids", () => ({ default: () => null }));
vi.mock("./WithdrawUserContactEditor", () => ({ default: () => null }));
vi.mock("@/components/wallet/UserWalletPanel", () => ({ default: () => null }));
vi.mock("@/components/wallet/CashbackApprovalNotice", () => ({
  default: () => null,
}));

import WithdrawDetail from "./WithdrawDetail";

/** The MyCashback account's own dates — the values that must not leak. */
const MYCASHBACK_CREATED = "2025-02-11T09:05:48.000Z";
const MYCASHBACK_UPDATED = "2025-12-16T06:24:23.000Z";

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

/**
 * Read the rendered value of one metadata row. Asserting on the row's text
 * rather than a formatted date keeps the test independent of the runner's
 * timezone — the point is WHOSE date appears, not how it is formatted.
 */
async function metadataRow(label: string): Promise<string> {
  const node = await screen.findByText(label);
  return node.closest("p")?.textContent ?? "";
}

beforeEach(() => {
  mocks.searchParams = new URLSearchParams("tab=info");
  mocks.fetcherPost.mockClear();
  mocks.fetcher.mockClear();
  mocks.myCashbackRows = [
    {
      _id: "mcb-1",
      buyerId: "tmn.10122861149",
      publisherId: "5fe00f25be6e4a4964398e02",
      createdAt: MYCASHBACK_CREATED,
      updatedAt: MYCASHBACK_UPDATED,
    },
  ];
});

afterEach(() => {
  cleanup();
});

describe("WithdrawDetail > account metadata", () => {
  it("given a GoGoCash user with NO timestamps but a linked MyCashback account > then the MyCashback dates are NOT shown as the GoGoCash account dates", async () => {
    mocks.detail = {
      user: { _id: "u-1", email: "member@example.com", mobile: "+66810000000" },
      withdrawList: [],
      withdrawMethods: [],
      allConversions: [],
    };

    renderDetail();

    const created = await metadataRow("Account created:");
    expect(created).toContain("—");
    expect(created).not.toContain("2025");

    const updated = await metadataRow("Last updated:");
    expect(updated).toContain("—");
    expect(updated).not.toContain("2025");
  });

  it("given a GoGoCash user WITH its own timestamps > then its own dates are shown", async () => {
    mocks.detail = {
      user: {
        _id: "u-1",
        email: "member@example.com",
        mobile: "+66810000000",
        createdAt: "2025-12-29T04:36:52.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
      withdrawList: [],
      withdrawMethods: [],
      allConversions: [],
    };

    renderDetail();

    await waitFor(async () => {
      expect(await metadataRow("Account created:")).toContain("2025");
    });
    expect(await metadataRow("Account created:")).not.toContain("—");
  });

  /**
   * The legitimate fallback: an UNCLAIMED MyCashback account has no GoGoCash
   * row, so its own dates are the only ones that exist and the page must still
   * show them rather than a row of em dashes.
   */
  it("given an unclaimed MyCashback account > then its dates still fill the metadata rows", async () => {
    mocks.detail = {
      myCashbackOnly: true,
      user: { _id: "mcb-1", email: "legacy@example.com", mobile: "0647903199" },
      withdrawList: [],
      withdrawMethods: [],
      allConversions: [],
    };

    renderDetail();

    await waitFor(async () => {
      expect(await metadataRow("Account created:")).toContain("2025");
    });
    expect(await metadataRow("Account created:")).not.toContain("—");
  });
});

/**
 * `email_mcb` is legacy migration data. Support may SEE it; the product may
 * never act on it. Account linking is permanently disabled, so the panel must
 * present the value as information only, never as an ownership claim and never
 * with an affordance that would create a link.
 */
describe("WithdrawDetail > legacy MyCashback email", () => {
  it("given a record carrying email_mcb > then it renders with an explicit not-a-link caveat", async () => {
    mocks.detail = {
      user: {
        _id: "u-1",
        email: "member@example.com",
        emailMcb: "legacy-mcb@example.com",
        mobile: "+66810000000",
      },
      withdrawList: [],
      withdrawMethods: [],
      allConversions: [],
    };

    renderDetail();

    expect(await screen.findByText("legacy-mcb@example.com")).toBeTruthy();
    const caveat = await screen.findByText(/Not a\s+link/i);
    expect(caveat.textContent).toMatch(/not proof/i);
    expect(caveat.textContent).toMatch(/verify identity/i);

    // No affordance that could create or imply a link.
    expect(screen.queryByRole("button", { name: /link/i })).toBeNull();
  });

  it("given a record with no email_mcb > then the legacy panel is absent entirely", async () => {
    mocks.detail = {
      user: { _id: "u-1", email: "member@example.com", mobile: "+66810000000" },
      withdrawList: [],
      withdrawMethods: [],
      allConversions: [],
    };

    renderDetail();

    await screen.findByText("Account created:");
    expect(screen.queryByText(/MyCashback email \(legacy record\)/i)).toBeNull();
  });
});
