// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import MissingOrdersManagement from "./MissingOrdersManagement";
import type { Offer } from "@/types/api";

const api = vi.hoisted(() => ({
  getMissingOrderDetail: vi.fn(),
  getMissingOrders: vi.fn(),
  getMissingOrderStats: vi.fn(),
  postMissingOrderNote: vi.fn(),
  putMissingOrderAssign: vi.fn(),
  putMissingOrderReject: vi.fn(),
  putMissingOrderSubmit: vi.fn(),
  putMissingOrderUnsubmit: vi.fn(),
}));

const permissionMocks = vi.hoisted(() => ({
  countrySet: "all" as "all" | readonly string[],
}));

const fetchOffersListMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/adminModulesApi", () => api);
const featureStatus = vi.hoisted(() => ({ evidenceEnabled: true }));
vi.mock("@/lib/api/featureStatusApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/featureStatusApi")>()),
  useFeatureStatus: () => ({
    data: [
      {
        key: "missing_order_evidence",
        label: "Customer proof on missing-order claims",
        enabled: featureStatus.evidenceEnabled,
        whenOff: "Customers cannot attach proof yet.",
      },
    ],
  }),
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    countrySet: permissionMocks.countrySet,
    can: () => true,
    isHq: permissionMocks.countrySet === "all",
  }),
}));
vi.mock("@/lib/query/offersQueries", () => ({
  fetchOffersList: fetchOffersListMock,
  offersListQueryKey: (query: {
    search?: string;
    page?: number;
    limit?: number;
    country?: string;
    market?: string;
  }) => [
    "offers",
    "list",
    query.search ?? "",
    query.page ?? 1,
    query.limit ?? 10,
    query.country ?? "",
    "",
    "",
    "",
    query.market ?? "",
  ],
}));
vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

const shopeeOffer = {
  _id: "507f1f77bcf86cd799439012",
  disabled: false,
  extra_store: false,
  logo_circle: "",
  logo_desktop: "",
  logo_mobile: "",
  offer_id: 2001,
  offer_name: "Shopee TH - CPS",
  offer_name_display: "Shopee",
  commission_store: 5.6,
  countries: "TH",
} as Offer;

const claim = {
  id: "claim-1",
  userId: "user-1",
  userName: "Claim Seeker",
  email: "seeker@example.com",
  phone: "+66812345678",
  merchantId: "offer-1",
  merchantName: "Example Store",
  offerSource: "involve",
  providerOfferId: 5031,
  orderId: "ORDER-9",
  orderAmount: 100,
  currency: "THB",
  purchaseDate: "2026-07-01T00:00:00.000Z",
  expectedCashback: null,
  overrideCashback: null,
  submittedDate: "2026-07-02T00:00:00.000Z",
  remarks: "Missing conversion",
  status: "pending" as const,
  assignedTo: null,
  evidence: [],
  notes: [],
  resolutionNote: null,
  rejectionReason: null,
  resolvedAt: null,
  schemaVersion: 2,
};

const tracking = {
  found: true,
  partnerFrom: "last_tap" as const,
  partner: "Involve Asia",
  partnerSource: "involve",
  programme: "Shopee TH - CPS",
  providerOfferId: 5031,
  lastTapAt: "2026-07-01T07:03:00.000Z",
  tapCount: 1,
  programmeTaps: [
    {
      partner: "Involve Asia",
      programme: "Shopee TH - CPS",
      lastTapAt: "2026-07-01T07:03:00.000Z",
    },
  ],
};

// No tap, so partner and programme come from the programme the customer picked.
const noTap = {
  found: false,
  partnerFrom: "customer_pick" as const,
  partner: "Involve Asia",
  partnerSource: "involve",
  programme: "Shopee TH - CPS",
  providerOfferId: 5031,
  lastTapAt: null,
  tapCount: 0,
  programmeTaps: [],
};

// Neither a tap nor a picked programme — nothing names the partner.
const nothingKnown = {
  ...noTap,
  partnerFrom: null,
  partner: null,
  partnerSource: null,
  programme: null,
  providerOfferId: null,
};

function renderManagement() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <ThemeProvider theme={createTheme()}>
      <QueryClientProvider client={queryClient}>
        <MissingOrdersManagement />
      </QueryClientProvider>
    </ThemeProvider>,
  );
}

describe("MissingOrdersManagement real API states", () => {
  beforeEach(() => {
    api.getMissingOrderStats.mockResolvedValue({
      pendingReview: 1,
      approvedWeek: 0,
      rejectedWeek: 0,
      avgResolutionHours: 6.5,
    });
    api.getMissingOrders.mockResolvedValue({
      data: [claim],
      page: 1,
      limit: 10,
      total: 1,
      totalPages: 1,
    });
    api.getMissingOrderDetail.mockResolvedValue(claim);
    api.putMissingOrderReject.mockResolvedValue({
      ...claim,
      status: "rejected",
      rejectionReason: "Provider did not confirm order",
    });
    fetchOffersListMock.mockResolvedValue({ data: [shopeeOffer], total: 1 });
  });

  afterEach(() => {
    cleanup();
    permissionMocks.countrySet = "all";
    vi.clearAllMocks();
  });

  it("renders a customer-submitted canonical claim from the API", async () => {
    renderManagement();

    expect(await screen.findByText("ORDER-9")).toBeInTheDocument();
    expect(screen.getByText("Example Store")).toBeInTheDocument();
    expect(screen.getByText("Claim Seeker")).toBeInTheDocument();
    expect(api.getMissingOrders).toHaveBeenCalledWith({
      page: 1,
      limit: 10,
      from: undefined,
      to: undefined,
      offerId: undefined,
    });
  });

  it("filters the claim list by the selected brand offer id", async () => {
    const user = userEvent.setup();
    renderManagement();

    expect(await screen.findByText("ORDER-9")).toBeInTheDocument();
    const picker = screen.getByLabelText("Filter missing conversions by brand");
    await user.click(picker);
    await user.type(picker, "Shopee");
    await user.click(await screen.findByRole("option", { name: /Shopee/i }));

    await waitFor(() => {
      expect(api.getMissingOrders).toHaveBeenCalledWith({
        page: 1,
        limit: 10,
        from: undefined,
        to: undefined,
        offerId: "507f1f77bcf86cd799439012",
      });
    });
    expect(fetchOffersListMock).toHaveBeenCalledWith(
      expect.objectContaining({
        country: "",
        market: "",
      }),
    );
  });

  it("#379 table > shows Username + copyable User ID and Brand + Order ID + purchase date", async () => {
    renderManagement();

    expect(
      await screen.findByRole("columnheader", { name: "User" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "Brand" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("columnheader", { name: "ID" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("columnheader", { name: "Merchant" }),
    ).not.toBeInTheDocument();

    expect(screen.getByText("Claim Seeker")).toBeInTheDocument();
    expect(screen.getByText("user-1")).toBeInTheDocument();
    expect(screen.getByTitle("Copy user ID")).toBeInTheDocument();
    expect(screen.getByText("Example Store")).toBeInTheDocument();
    expect(screen.getByText("ORDER-9")).toBeInTheDocument();
    expect(screen.getByTitle("Copy order ID")).toBeInTheDocument();
    // Email/phone move to claim detail — not list columns (#379).
    expect(screen.queryByText("seeker@example.com")).not.toBeInTheDocument();
    expect(screen.queryByText("+66812345678")).not.toBeInTheDocument();
    expect(screen.queryByTitle("Copy email")).not.toBeInTheDocument();
  });

  it("#379 table > given phone-only customer > still shows username and user id without inventing email", async () => {
    const phoneOnlyClaim = {
      ...claim,
      userName: "Customer",
      email: null,
      phone: "+66812345678",
    };
    api.getMissingOrders.mockResolvedValue({
      data: [phoneOnlyClaim],
      page: 1,
      limit: 10,
      total: 1,
      totalPages: 1,
    });
    api.getMissingOrderDetail.mockResolvedValue(phoneOnlyClaim);

    renderManagement();

    expect(await screen.findByText("Customer")).toBeInTheDocument();
    expect(screen.getByText("user-1")).toBeInTheDocument();
    expect(screen.getByTitle("Copy user ID")).toBeInTheDocument();
    expect(screen.queryByTitle("Copy email")).not.toBeInTheDocument();
  });

  it("detail > groups fields into Partner tracking, User info, and the note box", async () => {
    api.getMissingOrderDetail.mockResolvedValue({
      ...claim,
      partnerTracking: tracking,
      evidence: ["https://public.example.com/missing-orders/receipt.png"],
      notes: [
        {
          adminId: "admin-1",
          adminName: "Ops",
          note: "Looking into provider",
          timestamp: "2026-07-02T12:00:00.000Z",
        },
      ],
    });
    renderManagement();

    fireEvent.click(await screen.findByRole("button", { name: /actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));

    const partnerFrame = await screen.findByRole("region", {
      name: "Partner tracking",
    });
    expect(
      screen.queryByRole("heading", { name: "Order info" }),
    ).not.toBeInTheDocument();
    expect(partnerFrame).toHaveTextContent("Proof of purchase");
    expect(partnerFrame).toHaveTextContent("Note from customer");
    expect(partnerFrame).toHaveTextContent("Missing conversion");

    const userFrame = screen.getByRole("heading", {
      name: "User info",
    }).parentElement;
    expect(userFrame).toHaveTextContent("Claim Seeker");
    expect(userFrame).toHaveTextContent("seeker@example.com");
    expect(userFrame).toHaveTextContent("+66812345678");
    expect(userFrame).toHaveTextContent("user-1");

    // Admin notes history sits in the bottom note box, with the add controls.
    const history = screen.getByRole("heading", {
      name: "Admin notes",
    }).parentElement!;
    expect(history).toHaveTextContent("Note from admin · Ops");
    expect(history).toHaveTextContent("Looking into provider");
    const noteBox = history.parentElement!;
    expect(noteBox).toContainElement(
      screen.getByRole("button", { name: "Add note" }),
    );
    expect(partnerFrame).not.toHaveTextContent("Looking into provider");
  });

  it("list > names statuses New and Submitted and counts only New claims", async () => {
    api.getMissingOrderStats.mockResolvedValue({
      byStatus: { pending: 4, under_review: 3 },
      pendingReview: 7,
      approvedWeek: 0,
      rejectedWeek: 0,
      avgResolutionHours: 6.5,
    });
    api.getMissingOrders.mockResolvedValue({
      data: [
        claim,
        {
          ...claim,
          id: "claim-2",
          orderId: "ORDER-10",
          status: "under_review",
        },
      ],
      page: 1,
      limit: 10,
      total: 2,
      totalPages: 1,
    });
    renderManagement();

    expect(await screen.findByText("ORDER-10")).toBeInTheDocument();
    expect(screen.getByText("new")).toBeInTheDocument();
    expect(screen.getByText("submitted")).toBeInTheDocument();
    const newCard = screen.getByText("New").parentElement!;
    expect(newCard).toHaveTextContent("4");
    expect(screen.queryByText("Pending review")).not.toBeInTheDocument();
  });

  it("stats > shows Approved and Rejected as a share of the claims submitted to the partner", async () => {
    api.getMissingOrderStats.mockResolvedValue({
      byStatus: { pending: 1 },
      pendingReview: 1,
      approvedWeek: 0,
      rejectedWeek: 0,
      avgResolutionHours: null,
      partnerOutcome: { submitted: 4, approved: 2, rejected: 1 },
    });
    renderManagement();

    expect(await screen.findByText("50%")).toBeInTheDocument();
    expect(screen.getByText("Approved").parentElement).toHaveTextContent("50%");
    expect(screen.getByText("Rejected").parentElement).toHaveTextContent("25%");
    expect(screen.queryByText("Approved (week)")).not.toBeInTheDocument();
    expect(screen.queryByText("Rejected (week)")).not.toBeInTheDocument();
  });

  it("stats > given nothing submitted in the dates picked > shows a dash, not 0%", async () => {
    api.getMissingOrderStats.mockResolvedValue({
      byStatus: {},
      pendingReview: 0,
      approvedWeek: 0,
      rejectedWeek: 0,
      avgResolutionHours: null,
      avgHoursToSubmit: null,
      partnerOutcome: { submitted: 0, approved: 0, rejected: 0 },
    });
    renderManagement();

    await screen.findByText("ORDER-9");
    expect(screen.getByText("Approved").parentElement).toHaveTextContent("—");
    expect(screen.getByText("Rejected").parentElement).toHaveTextContent("—");
    expect(
      screen.getByText("Avg time to submit (h)").parentElement,
    ).toHaveTextContent("—");
  });

  it("stats > shows the average hours from filing a claim to Submit, not the old resolution time", async () => {
    api.getMissingOrderStats.mockResolvedValue({
      byStatus: { pending: 1 },
      pendingReview: 1,
      approvedWeek: 0,
      rejectedWeek: 0,
      avgResolutionHours: 99,
      avgHoursToSubmit: 3.5,
      partnerOutcome: { submitted: 2, approved: 1, rejected: 0 },
    });
    renderManagement();

    expect(
      await screen.findByText("Avg time to submit (h)"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Avg time to submit (h)").parentElement,
    ).toHaveTextContent("3.5");
    expect(screen.queryByText("Avg resolution (h)")).not.toBeInTheDocument();
    expect(screen.queryByText("99")).not.toBeInTheDocument();
  });

  it("stats > follows the page's date buttons, like the list", async () => {
    renderManagement();
    await screen.findByText("ORDER-9");
    expect(api.getMissingOrderStats).toHaveBeenLastCalledWith({
      from: undefined,
      to: undefined,
    });

    fireEvent.click(screen.getByRole("button", { name: "30d" }));

    await waitFor(() => {
      const listCall = api.getMissingOrders.mock.lastCall?.[0];
      expect(listCall?.from).toEqual(expect.any(String));
      expect(api.getMissingOrderStats).toHaveBeenLastCalledWith({
        from: listCall?.from,
        to: listCall?.to,
      });
    });
  });

  it("list > names the partner and programme for every claim, tap or no tap", async () => {
    api.getMissingOrders.mockResolvedValue({
      data: [
        { ...claim, partnerTracking: tracking },
        {
          ...claim,
          id: "claim-2",
          orderId: "ORDER-10",
          partnerTracking: noTap,
        },
        {
          ...claim,
          id: "claim-3",
          orderId: "ORDER-11",
          partnerTracking: nothingKnown,
        },
      ],
      page: 1,
      limit: 10,
      total: 3,
      totalPages: 1,
    });
    renderManagement();

    expect(await screen.findByText("ORDER-11")).toBeInTheDocument();
    expect(screen.getAllByText("Involve Asia · Shopee TH - CPS")).toHaveLength(
      2,
    );
    expect(screen.getAllByText("No tracking found")).toHaveLength(1);
  });

  it("detail > given a traced claim > shows the partner, programme and the pack to send", async () => {
    api.getMissingOrderDetail.mockResolvedValue({
      ...claim,
      merchantName: "Shopee",
      partnerTracking: tracking,
    });
    renderManagement();

    fireEvent.click(await screen.findByRole("button", { name: /actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));

    const frame = await screen.findByRole("region", {
      name: "Partner tracking",
    });
    expect(frame).toHaveTextContent("Involve Asia");
    expect(frame).toHaveTextContent("Involve offer 5031");
    expect(frame).toHaveTextContent("Last Shopee tap");
    expect(frame).toHaveTextContent("Same day as purchase");
    expect(frame).toHaveTextContent("1 tap");
    expect(frame).toHaveTextContent(
      "For Involve Asia · Missing Conversion Tool",
    );
    expect(
      screen.getByRole("button", { name: "Copy all" }),
    ).toBeInTheDocument();
  });

  it("detail > given taps on two programmes > shows only the last tap's programme, with no list to choose from", async () => {
    api.getMissingOrderDetail.mockResolvedValue({
      ...claim,
      merchantName: "Shopee",
      partnerTracking: {
        ...tracking,
        tapCount: 2,
        programmeTaps: [
          {
            partner: "Involve Asia",
            programme: "Shopee TH (KOL) - CPS",
            lastTapAt: "2026-06-30T13:41:00.000Z",
          },
          tracking.programmeTaps[0],
        ],
      },
    });
    renderManagement();

    fireEvent.click(await screen.findByRole("button", { name: /actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));

    const frame = await screen.findByRole("region", {
      name: "Partner tracking",
    });
    expect(frame).not.toHaveTextContent("Taps on 2 Shopee programmes");
    expect(frame).not.toHaveTextContent("Shopee TH (KOL) - CPS");
    expect(frame).toHaveTextContent("2 taps · 2 programmes");
    expect(frame).toHaveTextContent(
      "For Involve Asia · Missing Conversion Tool",
    );
  });

  it("detail > given no tap > fills everything to send from the customer's pick and Submit works", async () => {
    api.getMissingOrderDetail.mockResolvedValue({
      ...claim,
      merchantName: "Shopee",
      partnerTracking: noTap,
    });
    renderManagement();

    fireEvent.click(await screen.findByRole("button", { name: /actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));

    const frame = await screen.findByRole("region", {
      name: "Partner tracking",
    });
    expect(frame).toHaveTextContent("no tracking found");
    expect(frame).toHaveTextContent("None found");
    expect(frame).toHaveTextContent("Involve Asia");
    expect(frame).toHaveTextContent("From the customer's pick");
    expect(frame).toHaveTextContent("Involve offer 5031");
    expect(frame).toHaveTextContent(
      "For Involve Asia · Missing Conversion Tool",
    );
    expect(frame).not.toHaveTextContent("nothing to send");
    expect(screen.getByRole("button", { name: "Submit" })).toBeEnabled();
  });

  it("detail > given no tap and no picked programme > blocks Submit", async () => {
    api.getMissingOrderDetail.mockResolvedValue({
      ...claim,
      merchantName: "Shopee",
      partnerTracking: nothingKnown,
    });
    renderManagement();

    fireEvent.click(await screen.findByRole("button", { name: /actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));

    const frame = await screen.findByRole("region", {
      name: "Partner tracking",
    });
    expect(frame).not.toHaveTextContent("Missing Conversion Tool");
    expect(frame).toHaveTextContent("No Shopee tracking found");
    expect(frame).not.toHaveTextContent(/tap found/i);
    expect(screen.getByRole("button", { name: "Submit" })).toBeDisabled();
  });

  it("#3094 detail > given the order is already tracked > warns with the conversion and blocks Submit with a reason", async () => {
    api.getMissingOrderDetail.mockResolvedValue({
      ...claim,
      partnerTracking: tracking,
      trackedConversions: [
        {
          conversionId: "676970821",
          status: "approved",
          offerName: "Shopee TH - CPS",
          convertedAt: "2026-06-24T10:00:00.000Z",
        },
      ],
    });
    renderManagement();

    fireEvent.click(await screen.findByRole("button", { name: /actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));

    const warning = await screen.findByRole("region", {
      name: "Already tracked",
    });
    expect(warning).toHaveTextContent("676970821");
    expect(warning).toHaveTextContent("approved");
    expect(warning).toHaveTextContent("Shopee TH - CPS");
    const submit = screen.getByRole("button", { name: "Submit" });
    expect(submit).toBeDisabled();
    expect(submit).toHaveAccessibleDescription(
      "Submit is off: the partner already reported this order, so it would reject a repeat claim.",
    );
  });

  it.each(["under_review", "approved", "rejected"] as const)(
    "#3094 detail > given a %s claim whose order the partner reported > names the conversion without talking about Submit",
    async (status) => {
      api.getMissingOrderDetail.mockResolvedValue({
        ...claim,
        status,
        partnerTracking: tracking,
        trackedConversions: [
          {
            conversionId: "765569554",
            status: "rejected",
            offerName: "Shopee TH - CPS",
            convertedAt: "2026-06-25T10:00:00.000Z",
          },
        ],
      });
      renderManagement();

      fireEvent.click(await screen.findByRole("button", { name: /actions/i }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));

      const warning = await screen.findByRole("region", {
        name: "Already tracked",
      });
      expect(warning).toHaveTextContent(
        "Partner reported this order as conversion 765569554 (rejected).",
      );
      expect(warning).not.toHaveTextContent(/Submit is off/);
    },
  );

  it("#3094 detail > given no tracked conversion > shows no warning and Submit works", async () => {
    api.getMissingOrderDetail.mockResolvedValue({
      ...claim,
      partnerTracking: tracking,
      trackedConversions: [],
    });
    renderManagement();

    fireEvent.click(await screen.findByRole("button", { name: /actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));

    expect(await screen.findByRole("button", { name: "Submit" })).toBeEnabled();
    expect(
      screen.queryByRole("region", { name: "Already tracked" }),
    ).not.toBeInTheDocument();
  });

  it("detail > Submit records the claim as sent to the partner", async () => {
    api.getMissingOrderDetail.mockResolvedValue({
      ...claim,
      partnerTracking: tracking,
    });
    api.putMissingOrderSubmit.mockResolvedValue({
      ...claim,
      status: "under_review",
    });
    renderManagement();

    fireEvent.click(await screen.findByRole("button", { name: /actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));
    fireEvent.click(await screen.findByRole("button", { name: "Submit" }));

    await waitFor(() => {
      expect(api.putMissingOrderSubmit).toHaveBeenCalledWith("claim-1");
    });
  });

  it("detail > Submit is the solid brand-blue button", async () => {
    api.getMissingOrderDetail.mockResolvedValue({
      ...claim,
      partnerTracking: tracking,
    });
    renderManagement();

    fireEvent.click(await screen.findByRole("button", { name: /actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));

    expect(await screen.findByRole("button", { name: "Submit" })).toHaveClass(
      "bg-brand-500",
      "text-white",
    );
  });

  it("detail > given a submitted claim > shows who sent it, hides Submit and offers Undo", async () => {
    api.getMissingOrderDetail.mockResolvedValue({
      ...claim,
      status: "under_review",
      partnerTracking: tracking,
      partnerSubmittedTo: "Involve Asia",
      partnerSubmittedAt: "2026-07-02T03:20:00.000Z",
      partnerSubmittedByName: "Ploy",
    });
    api.putMissingOrderUnsubmit.mockResolvedValue({ ...claim });
    renderManagement();

    fireEvent.click(await screen.findByRole("button", { name: /actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));

    const frame = await screen.findByRole("region", {
      name: "Partner tracking",
    });
    expect(frame).toHaveTextContent("Submitted to Involve Asia");
    expect(frame).toHaveTextContent("by Ploy");
    expect(
      screen.queryByRole("button", { name: "Submit" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => {
      expect(api.putMissingOrderUnsubmit).toHaveBeenCalledWith("claim-1");
    });
  });

  it("does not fetch when the country assignment is empty", async () => {
    permissionMocks.countrySet = [];
    renderManagement();

    expect(
      await screen.findByText("No missing conversions."),
    ).toBeInTheDocument();
    expect(api.getMissingOrders).not.toHaveBeenCalled();
    expect(api.getMissingOrderStats).not.toHaveBeenCalled();
    expect(fetchOffersListMock).not.toHaveBeenCalled();
  });

  it("still fetches for a country assignment and does not send market", async () => {
    permissionMocks.countrySet = ["TH"];
    renderManagement();

    expect(await screen.findByText("ORDER-9")).toBeInTheDocument();
    expect(api.getMissingOrders).toHaveBeenCalledWith({
      page: 1,
      limit: 10,
      from: undefined,
      to: undefined,
      offerId: undefined,
    });
    expect(api.getMissingOrders.mock.calls[0]?.[0]).not.toHaveProperty(
      "market",
    );
  });

  it("keeps an empty result distinct from an API failure", async () => {
    api.getMissingOrders.mockResolvedValue({
      data: [],
      page: 1,
      limit: 10,
      total: 0,
      totalPages: 0,
    });

    renderManagement();

    expect(
      await screen.findByText("No missing conversions."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("surfaces the exact API status and details without fake fallback rows", async () => {
    const failure = {
      status: 503,
      data: { message: "MissionOrder index unavailable" },
    };
    api.getMissingOrderStats.mockRejectedValue(failure);
    api.getMissingOrders.mockRejectedValue(failure);

    renderManagement();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("HTTP 503");
    expect(alert).toHaveTextContent("MissionOrder index unavailable");
    expect(screen.queryByText("ORDER-9")).not.toBeInTheDocument();
  });

  it("detail > has no Approve or Reject, because the partner decides the outcome", async () => {
    api.getMissingOrderDetail.mockResolvedValue({
      ...claim,
      partnerTracking: tracking,
    });
    renderManagement();

    fireEvent.click(await screen.findByRole("button", { name: /actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));

    expect(
      await screen.findByRole("button", { name: "Submit" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Approve" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Reject" }),
    ).not.toBeInTheDocument();
  });

  it("list > the Actions menu offers Open and Assign me only", async () => {
    renderManagement();

    fireEvent.click(await screen.findByRole("button", { name: /actions/i }));

    const items = screen
      .getAllByRole("menuitem")
      .map((item) => item.textContent?.trim());
    expect(items).toEqual(["Open", "Assign me"]);
  });

  it("says customers cannot attach proof yet while evidence uploads are off (#2886)", async () => {
    featureStatus.evidenceEnabled = false;
    api.getMissingOrderDetail.mockResolvedValue({ ...claim, evidence: [] });
    renderManagement();

    fireEvent.click(await screen.findByRole("button", { name: /actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));

    expect(
      await screen.findByText(/Customers can't attach proof yet/),
    ).toBeTruthy();
    expect(screen.queryByText("No proof attached.")).toBeNull();
    featureStatus.evidenceEnabled = true;
  });

  it("keeps 'No proof attached' when uploads are on and the customer sent none", async () => {
    api.getMissingOrderDetail.mockResolvedValue({ ...claim, evidence: [] });
    renderManagement();

    fireEvent.click(await screen.findByRole("button", { name: /actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));

    expect(await screen.findByText("No proof attached.")).toBeTruthy();
  });

  it("renders evidence only through the authenticated Admin stream", async () => {
    api.getMissingOrderDetail.mockResolvedValue({
      ...claim,
      evidence: ["https://public.example.com/missing-orders/receipt.png"],
    });
    const view = renderManagement();

    fireEvent.click(await screen.findByRole("button", { name: /actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));
    await screen.findByText("Proof of purchase");

    const image = view.container.querySelector("img");
    expect(image).not.toBeNull();
    expect(image?.getAttribute("src")).toBe(
      "/api/backend/admin/stored-media/stream?ref=https%3A%2F%2Fpublic.example.com%2Fmissing-orders%2Freceipt.png",
    );
  });
});
