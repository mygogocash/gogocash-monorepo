// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * MyCashback-only accounts have NO row in the GoGoCash `users` collection, so
 * `withdrawDetail.user` comes back without identifiers or timestamps and the
 * General information summary rendered "—" for everything — indistinguishable
 * from a failed Atlas read.
 *
 * Buyer ID, Publisher ID and both timestamps DO exist on the MyCashback document,
 * so the summary must fall back to it. Credit score / tier / membership /
 * subscription are GoGoCash-only (credit score is computed from the users
 * collection + conversions), so they must read as not-applicable, not missing.
 *
 * MyCashbackProfileSection is stubbed to null below, so any MyCashback value that
 * appears is proof the SUMMARY resolved it — not the lower profile block.
 */
const mocks = vi.hoisted(() => ({
  searchParams: new URLSearchParams("from=mycashback"),
  // What POST /withdraw/check-my-cashback-admin/:id answers with. Per-test so
  // the unclaimed-account case can be exercised (#810).
  mcbDetail: {} as Record<string, unknown>,
  // Hold that request open, to see what the modal says before it answers.
  mcbPending: false,
  // Make that request fail the way a 5xx or network error does.
  mcbFails: false,
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "mcb-1" }),
  useSearchParams: () => mocks.searchParams,
}));

// A MyCashback-only user: phone-only, no identifiers, no standing metrics.
const GOGOCASH_USER = {
  _id: "mcb-1",
  mobile: "0638701924",
  mobiles: ["0638701924"],
};

const MYCASHBACK_DOC = {
  buyerId: "tmn.10088661888",
  createdAt: "2025-12-30T23:54:47.000Z",
  publisherId: "5fe00f25be6e4a4964398e02",
  updatedAt: "2025-12-30T23:55:34.000Z",
};

vi.mock("@/lib/axios/client", () => ({
  fetcher: vi.fn(async (url: string) =>
    String(url).includes("get-mycashback-user") ? [MYCASHBACK_DOC] : [],
  ),
  fetcherPost: vi.fn(async (args: string | [string, unknown]) => {
    const url = Array.isArray(args) ? args[0] : args;
    if (String(url).includes("list-check-admin")) {
      return { user: GOGOCASH_USER, allConversions: [] };
    }
    if (String(url).includes("check-my-cashback-admin")) {
      if (mocks.mcbPending) return new Promise(() => {});
      if (mocks.mcbFails) throw new Error("Request failed with status 503");
      return mocks.mcbDetail;
    }
    return {};
  }),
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

// Neutralise sibling surfaces — especially the MyCashback profile block, so the
// assertions below can only be satisfied by the summary's own fallback.
vi.mock("./UserActiveBenefits", () => ({ default: () => null }));
vi.mock("./MyCashbackProfileSection", () => ({ default: () => null }));
vi.mock("./ModalWithdraw", () => ({ default: () => null }));
vi.mock("./WithdrawDetailLazyGrids", () => ({ default: () => null }));
vi.mock("./WithdrawUserContactEditor", () => ({ default: () => null }));
vi.mock("./AdminMyCashbackLinkCard", () => ({ default: () => null }));
vi.mock("@/components/wallet/UserWalletPanel", () => ({ default: () => null }));
vi.mock("@/components/wallet/CashbackApprovalNotice", () => ({
  default: () => null,
}));

import { fetcherPost } from "@/lib/axios/client";
// #4359: the page reads the signed-in admin's role; this file has no session.
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: "superadmin", can: () => true }),
}));

import WithdrawDetail from "./WithdrawDetail";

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

afterEach(() => {
  cleanup();
  mocks.mcbDetail = {};
  mocks.mcbPending = false;
  mocks.mcbFails = false;
  mocks.searchParams = new URLSearchParams("from=mycashback");
});

/** The MyCashback Wallet tile lives on the Conversions tab. */
function openConversionsTab() {
  mocks.searchParams = new URLSearchParams("from=mycashback&tab=conversion");
}

describe("WithdrawDetail — MyCashback account summary", () => {
  it("falls back to the MyCashback document for Buyer ID and Publisher ID", async () => {
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText(MYCASHBACK_DOC.buyerId)).toBeInTheDocument();
    });
    expect(screen.getByText(MYCASHBACK_DOC.publisherId)).toBeInTheDocument();
  });

  it("labels GoGoCash-only standing metrics as not applicable instead of missing", async () => {
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText("Buyer ID:")).toBeInTheDocument();
    });

    // Credit Score / Credit Tier / Membership / Subscription all resolve to the
    // explicit not-applicable copy for a MyCashback-only account.
    const notApplicable = screen.getAllByText(
      /Not applicable \(MyCashback account\)/,
    );
    expect(notApplicable.length).toBeGreaterThan(0);
  });

  // #810 — the MyCashback Wallet tile is the figure an operator reads before
  // adjudicating contested account ownership and releasing a payout. An account
  // no user is linked to has nobody authorised to withdraw it, so it must read as
  // unclaimed rather than as an available balance.
  it("shows an unclaimed MyCashback account as unclaimed, not as an available balance", async () => {
    openConversionsTab();
    mocks.mcbDetail = {
      totalMyCashbackTHB: 0,
      totalMyCashbackUSD: 0,
      availableUSD: 0,
      availableTHB: 0,
      conversionIdMyCashback: [],
      myCashbackAccountUnlinked: true,
    };

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText("Unclaimed")).toBeInTheDocument();
    });
    // Not a currency figure either: "0.00 THB" would read as "already withdrawn"
    // rather than "nobody is authorised to withdraw this".
    expect(
      screen.getByTitle("View MyCashback Wallet").textContent,
    ).not.toContain("THB");
  });

  /*
   * #1468 — the reporter was on the USER route, where an unlinked member
   * rendered a plain "0.00 THB". That is the same glyph a linked member who has
   * spent everything gets, so an operator could not tell "nothing left" from
   * "nobody authorised". The account-route flag above never fires there.
   */
  it("shows an unlinked member as not linked, not as a zero balance", async () => {
    openConversionsTab();
    mocks.mcbDetail = {
      totalMyCashbackTHB: 0,
      totalMyCashbackUSD: 0,
      availableUSD: 0,
      availableTHB: 0,
      conversionIdMyCashback: [],
      myCashbackUserUnlinked: true,
    };

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText("Not linked")).toBeInTheDocument();
    });
    expect(
      screen.getByTitle("View MyCashback Wallet").textContent,
    ).not.toContain("THB");
  });

  it("still shows a LINKED member with an empty balance as a figure", async () => {
    // Over-correction guard: if the new state fired for every zero it would
    // destroy the very distinction it adds.
    openConversionsTab();
    mocks.mcbDetail = {
      totalMyCashbackTHB: 0,
      totalMyCashbackUSD: 0,
      availableUSD: 0,
      availableTHB: 0,
      conversionIdMyCashback: [],
    };

    renderDetail();

    await waitFor(() => {
      expect(screen.getByTitle("View MyCashback Wallet").textContent).toContain(
        "THB",
      );
    });
    expect(screen.queryByText("Not linked")).not.toBeInTheDocument();
  });

  it("shows a linked account's available balance as a figure", async () => {
    openConversionsTab();
    mocks.mcbDetail = {
      totalMyCashbackTHB: 8000,
      totalMyCashbackUSD: 228.57,
      availableUSD: 85.71,
      availableTHB: 3000,
      conversionIdMyCashback: ["mcb-1"],
    };

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText("3000.00 THB")).toBeInTheDocument();
    });
    expect(screen.queryByText("Unclaimed")).not.toBeInTheDocument();
  });

  /*
   * The tile used to publish the available figure ALONE, and the total only
   * behind a click. So when a member's MyCashback balance fell from 565.09 to
   * 165.09 the moment a withdrawal was requested, the one number on screen had
   * moved by 400 with nothing to explain it, and support read it as a payout
   * that had already been sent. All four figures are on the tile now, and the
   * two kinds of "gone" are named apart.
   */
  it("states total, paid, on hold and what is left on the tile itself, with no click", async () => {
    openConversionsTab();
    mocks.mcbDetail = {
      totalMyCashbackTHB: 565.09,
      totalMyCashbackUSD: 16.15,
      availableUSD: 4.72,
      availableTHB: 165.09,
      withdrawnTHB: 0,
      pendingTHB: 400,
      conversionIdMyCashback: ["mcb-1"],
    };

    renderDetail();

    const tile = await waitFor(() =>
      screen.getByTitle("View MyCashback Wallet"),
    );
    await waitFor(() => expect(tile.textContent).toContain("565.09 THB"));

    // Read off the tile, not out of a modal: nothing was clicked.
    expect(tile.textContent).toContain("165.09 THB");
    expect(tile.textContent).toContain("400.00 THB");
    expect(tile.textContent).toContain("Total");
    expect(tile.textContent).toContain("On hold (pending)");
    // The hold is NOT reported as withdrawn. That conflation is the misread.
    expect(tile.textContent).toContain("Withdrawn (paid)");
    expect(tile.textContent).toContain("0.00 THB");
    expect(tile.textContent).toContain("left to withdraw");
  });

  it("given a failed MyCashback read > then the tile says unavailable instead of zero", async () => {
    // "0 THB" asserted an empty wallet to an operator about to refuse a payout.
    openConversionsTab();
    mocks.mcbDetail = {};

    renderDetail();

    const tile = await waitFor(() =>
      screen.getByTitle("View MyCashback Wallet"),
    );
    await waitFor(() => expect(tile.textContent).toContain("Unavailable"));
    expect(tile.textContent).not.toContain("THB");
  });
});

/*
 * The modal behind the tile is the surface an operator opens to confirm the
 * tile before releasing a payout. It printed each figure as run-on prose
 * ("Total 565.09 THB") with no column to read down, said "could not be read"
 * while the first read was still in flight, and told the operator to retry
 * without offering a way to.
 */
describe("WithdrawDetail — MyCashback Wallet modal", () => {
  const mcbReads = () =>
    vi
      .mocked(fetcherPost)
      .mock.calls.filter(([args]) =>
        String(Array.isArray(args) ? args[0] : args).includes(
          "check-my-cashback-admin",
        ),
      ).length;

  const openModal = async () => {
    fireEvent.click(
      await waitFor(() => screen.getByTitle("View MyCashback Wallet")),
    );
    return screen.findByRole("dialog", { name: "MyCashback Wallet" });
  };

  it("given a linked balance > then each figure sits against its label, Available last with its caption", async () => {
    openConversionsTab();
    mocks.mcbDetail = {
      totalMyCashbackTHB: 565.09,
      totalMyCashbackUSD: 16.15,
      availableUSD: 4.72,
      availableTHB: 165.09,
      withdrawnTHB: 0,
      pendingTHB: 400,
      conversionIdMyCashback: ["mcb-1"],
    };

    renderDetail();
    await waitFor(() =>
      expect(screen.getByTitle("View MyCashback Wallet").textContent).toContain(
        "565.09 THB",
      ),
    );
    const dialog = await openModal();

    const rows = within(dialog)
      .getAllByRole("term")
      .map((term) => [term.textContent, term.nextElementSibling?.textContent]);
    expect(rows.slice(0, 3)).toEqual([
      ["Total", "565.09 THB"],
      ["Withdrawn (paid)", "0.00 THB"],
      ["On hold (pending)", "400.00 THB"],
    ]);
    const [label, value] = rows[3];
    expect(label).toBe("Available");
    expect(value).toContain("165.09 THB");
    expect(value).toContain("left to withdraw");
    expect(rows).toHaveLength(4);
  });

  it("given the first read is still in flight > then the modal says it is loading, not unreadable", async () => {
    openConversionsTab();
    mocks.mcbPending = true;

    renderDetail();
    const dialog = await openModal();

    // Inside a live region that is already mounted when the figures replace
    // it, so a screen reader hears them arrive.
    expect(
      within(dialog)
        .getByText(/Loading/)
        .closest("[aria-live]"),
    ).not.toBeNull();
    expect(within(dialog).queryByText(/could not be read/)).toBeNull();
    expect(dialog.textContent).not.toContain("THB");
  });

  it("given an unreadable balance > then the modal offers Retry, and Retry reads it again", async () => {
    openConversionsTab();
    mocks.mcbDetail = {};

    renderDetail();
    await waitFor(() =>
      expect(screen.getByTitle("View MyCashback Wallet").textContent).toContain(
        "Unavailable",
      ),
    );
    const dialog = await openModal();
    // Never a figure: a failed read is not an empty wallet.
    expect(dialog.textContent).not.toContain("THB");

    const before = mcbReads();
    fireEvent.click(within(dialog).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(mcbReads()).toBe(before + 1));
  });

  it("given a failed read > then Retry stays on screen and focused while the retry is in flight", async () => {
    openConversionsTab();
    mocks.mcbFails = true;

    renderDetail();
    const dialog = await openModal();
    const retry = await within(dialog).findByRole("button", { name: "Retry" });
    expect(dialog.textContent).not.toContain("THB");

    // With no data to keep, a refetch drops the query back to "pending". That
    // must not swap the Retry control for the first-load message: the button
    // the operator just pressed would vanish and take keyboard focus with it.
    mocks.mcbFails = false;
    mocks.mcbPending = true;
    retry.focus();
    fireEvent.click(retry);

    const retrying = await within(dialog).findByRole("button", {
      name: "Retrying…",
    });
    expect(retrying).toBe(retry);
    expect(document.activeElement).toBe(retry);
    // Announced as unavailable without `disabled`: a real browser blurs a
    // button the moment it becomes disabled (happy-dom does not, so the focus
    // assertion above cannot see that on its own).
    expect(retrying).toHaveAttribute("aria-disabled", "true");
    expect(retrying).not.toBeDisabled();
    expect(within(dialog).queryByText(/Loading/)).toBeNull();
  });

  it("given a retry that succeeds > then focus moves to the dialog heading, not <body>", async () => {
    openConversionsTab();
    mocks.mcbFails = true;

    renderDetail();
    const dialog = await openModal();
    const retry = await within(dialog).findByRole("button", { name: "Retry" });

    mocks.mcbFails = false;
    mocks.mcbDetail = {
      totalMyCashbackTHB: 565.09,
      availableTHB: 165.09,
      withdrawnTHB: 0,
      pendingTHB: 400,
    };
    retry.focus();
    fireEvent.click(retry);

    await within(dialog).findByText("165.09 THB");
    const heading = within(dialog).getByRole("heading", {
      name: "MyCashback Wallet",
    });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });
});
