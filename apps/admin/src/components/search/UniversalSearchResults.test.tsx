// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const searchMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/universalSearchApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/universalSearchApi")>()),
  universalSearch: searchMock,
}));

import UniversalSearchResults from "./UniversalSearchResults";

const memberId = "652a3ed1d92d82000b8b5035";
const claimId = "652a3ed1d92d82000b8b5036";
const payoutId = "652a3ed1d92d82000b8b5037";

describe("UniversalSearchResults (#3132)", () => {
  afterEach(() => {
    cleanup();
    searchMock.mockReset();
  });

  it("shows the linked chain and opens each record on its own screen", async () => {
    searchMock.mockResolvedValue({
      query: "LZD-555",
      searched_as: ["order_number"],
      chains: [
        {
          member: {
            _id: memberId,
            username: "shopper",
            email: "s***@example.com",
            mobile: "***5678",
            market: "TH",
          },
          member_missing: false,
          matched_by: ["order_number"],
          conversions: [
            {
              conversion_id: "763322654",
              offer_name: "Lazada TH",
              status: "approved",
              order_number: "LZD-555",
            },
          ],
          claims: [{ _id: claimId, order_id: "LZD-555", status: "pending" }],
          taps: [{ _id: "652a3ed1d92d82000b8b5038", partner: "involve" }],
          payouts: [{ _id: payoutId, amount_net: 80, currency: "THB" }],
          compensations: [],
        },
      ],
      truncated: false,
      taps_unavailable: false,
      claims_unavailable: false,
      compensations_unavailable: false,
      compensations_hidden: false,
    });

    render(<UniversalSearchResults query=" LZD-555 " />);

    expect(await screen.findByText("shopper")).toBeInTheDocument();
    expect(searchMock).toHaveBeenCalledWith("LZD-555", { limit: 10 });
    expect(
      screen.getByText("Matched by order number on a claim"),
    ).toBeInTheDocument();
    expect(screen.getByText("· s***@example.com")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open member" })).toHaveAttribute(
      "href",
      `/users?search=${memberId}`,
    );
    expect(
      screen.getByRole("link", { name: "Lazada TH · 763322654" }),
    ).toHaveAttribute("href", "/conversion?key=conversion_id&search=763322654");
    expect(screen.getByRole("link", { name: "Order LZD-555" })).toHaveAttribute(
      "href",
      `/missing-orders?claim=${claimId}`,
    );
    expect(screen.getByRole("link", { name: "80 THB" })).toHaveAttribute(
      "href",
      `/withdraw/${payoutId}`,
    );
    expect(
      screen.getByText(
        /Order numbers are matched on partner records and on missing-order claims\. If an order does not show \(an older order, or one from a partner that sends no order number\), search its partner record \(conversion\) id or its member\./,
      ),
    ).toBeInTheDocument();
  });

  it("says order numbers match on claims only while the order index is not ready", async () => {
    searchMock.mockResolvedValue({
      query: "LZD-555",
      searched_as: ["order_number"],
      chains: [
        {
          member: {
            _id: memberId,
            username: "shopper",
            email: "s***@example.com",
            mobile: "***5678",
            market: "TH",
          },
          member_missing: false,
          matched_by: ["order_number"],
          conversions: [],
          claims: [{ _id: claimId, order_id: "LZD-555", status: "pending" }],
          taps: [],
          payouts: [],
          compensations: [],
        },
      ],
      truncated: false,
      taps_unavailable: false,
      claims_unavailable: false,
      compensations_unavailable: false,
      compensations_hidden: false,
      order_key_unavailable: true,
    });

    render(<UniversalSearchResults query=" LZD-555 " />);

    expect(
      await screen.findByText(
        /Order numbers are matched on missing-order claims/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/matched on partner records/),
    ).not.toBeInTheDocument();
  });

  it("labels a chain matched by an order key on a partner record", async () => {
    searchMock.mockResolvedValue({
      query: "LZD-555",
      searched_as: ["order_number"],
      chains: [
        {
          member: {
            _id: memberId,
            username: "shopper",
            email: "s***@example.com",
            mobile: "***5678",
            market: "TH",
          },
          member_missing: false,
          matched_by: ["order_key"],
          conversions: [
            {
              conversion_id: "763322654",
              offer_name: "Lazada TH",
              status: "approved",
              order_number: "LZD-555",
            },
          ],
          claims: [],
          taps: [],
          payouts: [],
          compensations: [],
        },
      ],
      truncated: false,
      taps_unavailable: false,
      claims_unavailable: false,
      compensations_unavailable: false,
      compensations_hidden: false,
    });

    render(<UniversalSearchResults query=" LZD-555 " />);

    expect(
      await screen.findByText("Matched by order number on a partner record"),
    ).toBeInTheDocument();
  });

  it("says Expired on a payout the expiry job ended, and never says rejected for it", async () => {
    searchMock.mockResolvedValue({
      query: "LZD-555",
      searched_as: ["order_number"],
      chains: [
        {
          member: {
            _id: memberId,
            username: "shopper",
            email: "s***@example.com",
            mobile: "***5678",
            market: "TH",
          },
          member_missing: false,
          matched_by: ["order_number"],
          conversions: [],
          claims: [],
          taps: [],
          payouts: [
            {
              _id: payoutId,
              status: "rejected",
              rejection_code: "payout_details_expired",
              amount_net: 80,
              currency: "THB",
            },
          ],
          compensations: [],
        },
      ],
      truncated: false,
      taps_unavailable: false,
      claims_unavailable: false,
      compensations_unavailable: false,
      compensations_hidden: false,
    });

    render(<UniversalSearchResults query=" LZD-555 " />);

    expect(await screen.findByText(/Expired/)).toBeInTheDocument();
    expect(screen.queryByText(/rejected/)).not.toBeInTheDocument();
  });

  it("explains what can be searched when nothing matched", async () => {
    searchMock.mockResolvedValue({
      query: "shopper",
      searched_as: [],
      chains: [],
      truncated: false,
      taps_unavailable: false,
      claims_unavailable: false,
      compensations_unavailable: false,
      compensations_hidden: false,
    });

    render(<UniversalSearchResults query="shopper" />);

    expect(
      await screen.findByText('No linked records for "shopper".'),
    ).toBeInTheDocument();
    expect(screen.getByText(/Matches are exact/)).toBeInTheDocument();
  });

  it("shows the API's reason when the search is refused", async () => {
    searchMock.mockRejectedValue({
      response: {
        status: 403,
        data: {
          message:
            "You don't have permission for this action. Ask an administrator if you need access.",
        },
      },
    });

    render(<UniversalSearchResults query="763322654" />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You don't have permission for this action.",
    );
  });

  it("lists each compensation as a plain row with its amount and its order (#3132)", async () => {
    searchMock.mockResolvedValue({
      query: "LZD-999",
      searched_as: ["order_number"],
      chains: [
        {
          member: {
            _id: memberId,
            username: "shopper",
            email: "s***@example.com",
            market: "TH",
          },
          member_missing: false,
          matched_by: ["order_number"],
          conversions: [],
          claims: [],
          taps: [],
          payouts: [],
          compensations: [
            {
              _id: "652a3ed1d92d82000b8b5039",
              amount: 50,
              currency: "THB",
              order_partner: "involve",
              shop_name: "Lazada TH",
              order_number: "LZD-999",
            },
          ],
        },
      ],
      truncated: false,
      taps_unavailable: false,
      claims_unavailable: false,
      compensations_unavailable: false,
      compensations_hidden: false,
    });

    render(<UniversalSearchResults query="LZD-999" />);

    expect(await screen.findByText("Compensations")).toBeInTheDocument();
    expect(screen.getByText("50 THB")).toBeInTheDocument();
    expect(
      screen.getByText(/order LZD-999 · Lazada TH · involve/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "50 THB" }),
    ).not.toBeInTheDocument();
  });

  it("says compensations are not shown when the caller's role cannot open the Rewards history (#3132)", async () => {
    searchMock.mockResolvedValue({
      query: "763322654",
      searched_as: ["partner_record"],
      chains: [
        {
          member: { _id: memberId, username: "shopper", market: "TH" },
          member_missing: false,
          matched_by: ["partner_record"],
          conversions: [
            { conversion_id: "763322654", offer_name: "Lazada TH" },
          ],
          claims: [],
          taps: [],
          payouts: [],
          compensations: [],
        },
      ],
      truncated: false,
      taps_unavailable: false,
      claims_unavailable: false,
      compensations_unavailable: false,
      compensations_hidden: true,
    });

    render(<UniversalSearchResults query="763322654" />);

    expect(
      await screen.findByText(
        "Compensations are not shown: your role cannot open the Rewards and compensation history.",
      ),
    ).toBeInTheDocument();
  });

  it("says compensations could not be read, not that there are none (#3132)", async () => {
    searchMock.mockResolvedValue({
      query: "763322654",
      searched_as: ["partner_record"],
      chains: [
        {
          member: { _id: memberId, username: "shopper", market: "TH" },
          member_missing: false,
          matched_by: ["partner_record"],
          conversions: [
            { conversion_id: "763322654", offer_name: "Lazada TH" },
          ],
          claims: [],
          taps: [],
          payouts: [],
          compensations: [],
        },
      ],
      truncated: false,
      taps_unavailable: false,
      claims_unavailable: false,
      compensations_unavailable: true,
      compensations_hidden: false,
    });

    render(<UniversalSearchResults query="763322654" />);

    expect(
      await screen.findByText(
        "Compensations could not be read just now; they are not shown. Try again in a moment.",
      ),
    ).toBeInTheDocument();
  });
});
