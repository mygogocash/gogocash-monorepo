// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Offer } from "@/types/api";

const mocks = vi.hoisted(() => ({ patch: vi.fn() }));

vi.mock("@/lib/axios/client", () => ({
  default: { patch: mocks.patch, get: vi.fn() },
  fetcher: vi.fn(),
}));

import CashbackSection from "./CashbackSection";

/*
 * #5525, item 1: the partner rate a Manual program's Auto box starts from.
 * The page read the partner's rows with its own parser
 * (`singlePartnerPercent`) and cut that rate to 2 decimals before taking the
 * fee off, so "Up to 12%" gave members 8.4 where the member-rate limit has no
 * percent, and 1.4286% gave 0.99 against a limit of 1.00. It now reads the
 * rows as Get best rate and the limit read them (#5491,
 * `bestPartnerRawFromCommissions`, on the program's network) and takes the
 * fee off the exact rate once. At a 30% fee:
 * [4.2857%, "Up to 12%"] gives 2.99 and 1.4286% gives 1.00, each the limit.
 */

const OFFER_ID = "66f1c2a9e4b07d3a1c5e8f20";

function program(commissions: unknown[], over: Partial<Offer> = {}): Offer {
  return {
    _id: OFFER_ID,
    offer_id: 4883,
    offer_name: "Agoda - CPS",
    offer_name_display: "Agoda",
    tracking_link: "https://invl.me/cl000002",
    lookup_value: "agoda_th",
    countries: "Thailand",
    countries_iso: ["TH"],
    currency: "THB",
    categories: "Travel",
    commissions,
    disabled: false,
    status: "approved",
    fee_mode: "manual",
    commission_store: 0.9,
    max_cap: null,
    all_product_types: true,
    product_types: [],
    competitor_rates: [],
    cashback_allowed: true,
    brand_id: "brand-1",
    source: "involve",
    logo: "",
    logo_desktop: "",
    ...over,
  } as unknown as Offer;
}

function renderSection(offer: Offer) {
  render(
    <CashbackSection
      offer={offer}
      feePercent={30}
      feeIsFallback={false}
      feePending={false}
      edit={{
        canEdit: true,
        open: true,
        blocked: false,
        onEdit: vi.fn(),
        onClose: vi.fn(),
        onSaved: vi.fn(),
      }}
      upsizeOpen={false}
      onEditUpsize={vi.fn()}
    />,
  );
}

/** The Manual draft switched to Auto: the box now holds the partner rate. */
async function switchToAuto() {
  await userEvent.selectOptions(screen.getByLabelText("GoGoCash fee"), "auto");
}

async function save() {
  await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
}

async function savedBody(): Promise<FormData> {
  await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
  expect(mocks.patch.mock.calls[0]?.[0]).toBe(
    `/admin/update-offer/${OFFER_ID}`,
  );
  return mocks.patch.mock.calls[0]?.[1] as FormData;
}

describe("CashbackSection > the partner rate Auto starts from (#5525)", () => {
  beforeEach(() => {
    mocks.patch.mockReset().mockResolvedValue({ data: {} });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('given rows [4.2857%, "Up to 12%"] at a 30% fee > then Auto starts from 4.2857 and saves 2.99, the limit', async () => {
    renderSection(
      program([{ Commission: "4.2857%" }, { "New users": "Up to 12%" }]),
    );

    await switchToAuto();
    expect(screen.getByLabelText("Partner rate")).toHaveValue("4.2857");
    expect(screen.getByText("Members get 2.99%.")).toBeInTheDocument();
    await save();

    const body = await savedBody();
    expect(body.get("fee_mode")).toBe("auto");
    expect(body.get("commission_store")).toBe("2.99");
  });

  it("given a partner rate of 1.4286% at a 30% fee > then Auto takes the fee off it once and saves 1, the limit, not 0.99", async () => {
    renderSection(program([{ Commission: "1.4286%" }]));

    await switchToAuto();
    // Not cut to 1.42 first: 1.42 x 0.7 is 0.99.
    expect(screen.getByLabelText("Partner rate")).toHaveValue("1.4286");
    expect(screen.getByText("Members get 1%.")).toBeInTheDocument();
    await save();

    const body = await savedBody();
    expect(body.get("fee_mode")).toBe("auto");
    expect(body.get("commission_store")).toBe("1");
  });

  it('given "Up to 12%" alone > then it is no partner rate: the box is empty and the save asks for one, never 8.4', async () => {
    renderSection(program([{ Commission: "Up to 12%" }]));

    await switchToAuto();
    expect(screen.getByLabelText("Partner rate")).toHaveValue("");
    await save();

    expect(
      await screen.findByText(
        "Type the partner rate. Auto takes the fee off it.",
      ),
    ).toBeInTheDocument();
    expect(mocks.patch).not.toHaveBeenCalled();
  });

  it("given a partner with two rates, 2% and 8% > then Auto starts from the top one, as Get best rate answers, and saves 5.6", async () => {
    renderSection(program([{ Commission: "2%" }, { Commission: "8%" }]));

    await switchToAuto();
    expect(screen.getByLabelText("Partner rate")).toHaveValue("8");
    await save();

    const body = await savedBody();
    expect(body.get("commission_store")).toBe("5.6");
  });

  // #5491 review: AccessTrade stores a per-click reward as a bare number.
  // Read on the program's network, it is no percent.
  it("given the AccessTrade live row [5%, CPC 100] > then Auto starts from 5, never 100, and saves 3.5", async () => {
    renderSection(
      program([{ CPA_SALES: "5%" }, { CPC: "100" }], {
        source: "accesstrade",
      }),
    );

    await switchToAuto();
    expect(screen.getByLabelText("Partner rate")).toHaveValue("5");
    await save();

    const body = await savedBody();
    expect(body.get("commission_store")).toBe("3.5");
  });

  // #5491 review round 2: before #5176 the Impact import stored a flat
  // amount bare. On Impact a value without % is no partner rate.
  it("given an Impact row with a flat amount stored bare [5] > then it is no partner rate and the box is empty", async () => {
    renderSection(program([{ Commission: "5" }], { source: "impact" }));

    await switchToAuto();
    expect(screen.getByLabelText("Partner rate")).toHaveValue("");
  });

  it("given a partner rate typed with the partner's own decimals > then Auto takes it, and the box asks for a number above 0, up to 100", async () => {
    renderSection(program([], { fee_mode: "auto", commission_store: 0 }));
    const partner = screen.getByLabelText("Partner rate");

    await userEvent.type(partner, "4.2857");
    expect(screen.getByText("Members get 2.99%.")).toBeInTheDocument();
    await userEvent.clear(partner);
    await userEvent.type(partner, "4.2.8");
    expect(partner).toHaveAccessibleDescription("Above 0, up to 100.");
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Above 0, up to 100.",
    );
    expect(mocks.patch).not.toHaveBeenCalled();
  });

  // #5525 review, L4: a product type added in Auto takes a partner rate
  // too, with the same words, and the fee off it once.
  it("given a product type added in Auto > then its partner rate takes the partner's decimals, and the box asks for a number above 0, up to 100", async () => {
    renderSection(
      program([{ Commission: "4.2857%" }], {
        fee_mode: "auto",
        commission_store: 0,
        all_product_types: false,
        product_types: [],
      }),
    );
    await userEvent.type(screen.getByLabelText("Product type name"), "Hotels");
    const partner = screen.getByLabelText("Partner rate");
    expect(partner).toHaveAccessibleDescription("Above 0, up to 100.");

    await userEvent.type(partner, "4.2.8");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /^Above 0, up to 100\.$/,
    );
    await userEvent.clear(partner);
    await userEvent.type(partner, "4.2857");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await save();

    const body = await savedBody();
    const rows = JSON.parse(String(body.get("product_types"))) as Array<{
      name: string;
      commission_info: string;
    }>;
    expect(rows.map((row) => [row.name, row.commission_info])).toEqual([
      ["Hotels", "2.99"],
    ]);
    expect(body.get("commission_store")).toBe("2.99");
  });

  it("given a member rate typed in Manual with 3 decimals > then it is refused: members get at most 2 decimals", async () => {
    renderSection(program([{ Commission: "4%" }]));
    const members = screen.getByLabelText("Members get");

    await userEvent.clear(members);
    await userEvent.type(members, "2.999");
    expect(members).toHaveAccessibleDescription(
      "Above 0, up to 100, up to 2 decimals.",
    );
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Above 0, up to 100, up to 2 decimals.",
    );
    expect(mocks.patch).not.toHaveBeenCalled();
  });
});
