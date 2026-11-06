// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Offer } from "@/types/api";

const mocks = vi.hoisted(() => ({
  fetcher: vi.fn(),
  patch: vi.fn(),
}));

vi.mock("@/lib/axios/client", () => ({
  default: { patch: mocks.patch, get: vi.fn() },
  fetcher: mocks.fetcher,
}));

import CashbackSection from "./CashbackSection";

/*
 * #5466 (the rest of #4969, founder decision A, 1 Nov 2026): the program
 * page's GoGoCash fee. The Cashback section opens with the program's stored
 * `fee_mode` (a program that never saved one is Auto) and sends `fee_mode`
 * only when the admin changed it, so every other save leaves the stored mode
 * and the brand history alone. Manual saves exactly the member rate typed;
 * Auto keeps partner x (1 - fee).
 */

const OFFER_ID = "66f1c2a9e4b07d3a1c5e8f20";

function offer(over: Partial<Offer> = {}): Offer {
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
    commissions: [{ Commission: "4.2%" }],
    disabled: false,
    status: "approved",
    commission_store: 2.94,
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

function renderSection(
  program: Offer,
  {
    open = true,
    upsizeOpen = false,
    feePercent = 30,
    feeIsFallback = false,
    feePending = false,
    feeReadFailed = false,
  } = {},
) {
  const onSaved = vi.fn();
  const edit = {
    canEdit: true,
    open,
    blocked: false,
    onEdit: vi.fn(),
    onClose: vi.fn(),
    onSaved,
  };
  let shown = program;
  let fee = { feePercent, feeIsFallback, feePending, feeReadFailed };
  const section = () => (
    <CashbackSection
      offer={shown}
      feePercent={fee.feePercent}
      feeIsFallback={fee.feeIsFallback}
      feePending={fee.feePending}
      feeReadFailed={fee.feeReadFailed}
      edit={edit}
      upsizeOpen={upsizeOpen}
      onEditUpsize={vi.fn()}
    />
  );
  const view = render(section());
  /** The page's read of the program lands again with the draft still open. */
  const programReadAgain = (next: Offer) => {
    shown = next;
    view.rerender(section());
  };
  /** #5525: Fee Structure's read fails with the draft still open. */
  const feeStructureFails = () => {
    fee = {
      feePercent: 30,
      feeIsFallback: true,
      feePending: false,
      feeReadFailed: true,
    };
    view.rerender(section());
  };
  /** Fee Structure answers with the draft still open (#5512). */
  const feeStructureLands = (next: number) => {
    fee = {
      feePercent: next,
      feeIsFallback: false,
      feePending: false,
      feeReadFailed: false,
    };
    view.rerender(section());
  };
  return { onSaved, programReadAgain, feeStructureLands, feeStructureFails };
}

/** The value next to a label in the section's read view. */
function shown(label: string): string {
  const term = screen
    .getAllByText(label)
    .find((node) => node.tagName.toLowerCase() === "dt");
  expect(term).toBeTruthy();
  return term?.nextElementSibling?.textContent?.trim() ?? "";
}

/** The multipart body of the one save. */
async function savedBody(): Promise<FormData> {
  await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
  expect(mocks.patch.mock.calls[0]?.[0]).toBe(
    `/admin/update-offer/${OFFER_ID}`,
  );
  return mocks.patch.mock.calls[0]?.[1] as FormData;
}

/** The saved product types as [name, member rate] pairs. */
function savedLines(body: FormData) {
  return (
    JSON.parse(String(body.get("product_types"))) as Array<{
      name: string;
      commission_info: string;
    }>
  ).map(({ name, commission_info }) => [name, commission_info]);
}

async function save() {
  await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
}

describe("CashbackSection > the GoGoCash fee mode (#5466)", () => {
  beforeEach(() => {
    mocks.fetcher.mockReset();
    mocks.patch.mockReset().mockResolvedValue({ data: {} });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  describe("opening", () => {
    it("given a Manual program > then the read view shows Manual and the member rate the admin typed", () => {
      renderSection(offer({ fee_mode: "manual", commission_store: 3 }), {
        open: false,
      });

      expect(shown("GoGoCash fee")).toBe("Manual");
      // Typed by an admin: never worked back through the fee.
      expect(shown("Default rate")).toBe("3%");
    });

    it("given a program that never saved a mode > then the read view shows Auto with the fee", () => {
      renderSection(offer(), { open: false });

      expect(shown("GoGoCash fee")).toBe("Auto · 30%");
      // What the partner pays, worked back from 2.94 at 30%.
      expect(shown("Default rate")).toBe("4.2%");
    });

    it("given a Manual program > then Edit opens on Manual with the stored member rate in Members get", () => {
      renderSection(offer({ fee_mode: "manual", commission_store: 3 }));

      expect(screen.getByLabelText("GoGoCash fee")).toHaveValue("manual");
      expect(screen.getByLabelText("Members get")).toHaveValue("3");
      expect(screen.queryByLabelText("Partner rate")).toBeNull();
    });

    it("given a program that never saved a mode > then Edit opens on Auto with the partner rate", () => {
      renderSection(offer());

      expect(screen.getByLabelText("GoGoCash fee")).toHaveValue("auto");
      expect(screen.getByLabelText("Partner rate")).toHaveValue("4.2");
    });
  });

  describe("saving", () => {
    it("given an Auto program switched to Manual > then the save sends fee_mode manual and exactly the member rate typed", async () => {
      renderSection(offer());

      await userEvent.selectOptions(
        screen.getByLabelText("GoGoCash fee"),
        "manual",
      );
      const membersGet = screen.getByLabelText("Members get");
      expect(membersGet).toHaveValue("2.94");
      await userEvent.clear(membersGet);
      await userEvent.type(membersGet, "3.57");
      await save();

      const body = await savedBody();
      expect(body.get("fee_mode")).toBe("manual");
      expect(body.get("commission_store")).toBe("3.57");
    });

    it("given Auto to Manual and back to Auto > then the box is the partner rate again and the save sends no fee_mode, with partner x (1 - fee)", async () => {
      renderSection(offer());
      const fee = screen.getByLabelText("GoGoCash fee");

      await userEvent.selectOptions(fee, "manual");
      await userEvent.selectOptions(fee, "auto");
      const partner = screen.getByLabelText("Partner rate");
      expect(partner).toHaveValue("4.2");
      await save();

      const body = await savedBody();
      expect(body.has("fee_mode")).toBe(false);
      // 4.2 x 0.7 = 2.94: the member rate is what it was.
      expect(body.get("commission_store")).toBe("2.94");
    });

    // A partner rate up to the partner's 4.2%: one above it is refused in
    // Auto (#5512 review round 2, "Product types in Auto" below).
    it("given a Manual program switched to Auto > then the save sends fee_mode auto and partner x (1 - fee)", async () => {
      renderSection(offer({ fee_mode: "manual", commission_store: 3 }));

      await userEvent.selectOptions(
        screen.getByLabelText("GoGoCash fee"),
        "auto",
      );
      const partner = screen.getByLabelText("Partner rate");
      await userEvent.clear(partner);
      await userEvent.type(partner, "4");
      await save();

      const body = await savedBody();
      expect(body.get("fee_mode")).toBe("auto");
      expect(body.get("commission_store")).toBe("2.8");
    });

    it("given a Manual program saved as it is > then no fee_mode is sent and the typed member rate is kept, with no fee taken off", async () => {
      renderSection(offer({ fee_mode: "manual", commission_store: 3 }));

      await userEvent.type(screen.getByLabelText("Max cap"), "250");
      await save();

      const body = await savedBody();
      expect(body.has("fee_mode")).toBe(false);
      expect(body.get("commission_store")).toBe("3");
      expect(body.get("max_cap")).toBe("250");
    });

    // #5525 review, L6: the Competitor rate section saves the competitor
    // rates on its own. The Cashback save left them in its body, so it wrote
    // back the rates its page read over another admin's ShopBack save.
    it("given a Cashback save > then it sends no competitor_rates, so the stored ones are kept", async () => {
      renderSection(
        offer({
          competitor_rates: [
            {
              platform: "shopback",
              net_rate_percent: 4,
              as_of: "2026-10-01",
              caveat: "none",
            },
          ],
        }),
      );

      await save();

      const body = await savedBody();
      expect(body.get("commission_store")).toBe("2.94");
      expect(body.has("competitor_rates")).toBe(false);
    });

    it("given a Manual program with a new member rate typed > then exactly that rate is saved and the mode is not sent again", async () => {
      renderSection(offer({ fee_mode: "manual", commission_store: 3 }));

      const membersGet = screen.getByLabelText("Members get");
      await userEvent.clear(membersGet);
      await userEvent.type(membersGet, "3.25");
      await save();

      const body = await savedBody();
      expect(body.has("fee_mode")).toBe(false);
      expect(body.get("commission_store")).toBe("3.25");
    });

    it("given the upsize event saved on a Manual program > then no fee_mode is sent", async () => {
      renderSection(offer({ fee_mode: "manual", commission_store: 3 }), {
        open: false,
        upsizeOpen: true,
      });

      await save();

      const body = await savedBody();
      expect(body.has("fee_mode")).toBe(false);
    });

    // Review round 1, M1: the draft opened on Auto, then the page's read of
    // the program landed with Manual (the admin's own save a moment before).
    // The admin left the mode alone, so the save sends none: comparing with
    // the live program instead of the mode the draft opened on sent
    // fee_mode=auto and logged a false "manual → auto".
    it("given the program read again as Manual under a draft opened on Auto > then a save that leaves the mode sends no fee_mode", async () => {
      const { programReadAgain } = renderSection(offer());

      programReadAgain(offer({ fee_mode: "manual", commission_store: 3.57 }));
      expect(screen.getByLabelText("GoGoCash fee")).toHaveValue("auto");
      await userEvent.type(screen.getByLabelText("Max cap"), "250");
      await save();

      const body = await savedBody();
      expect(body.has("fee_mode")).toBe(false);
      expect(body.get("max_cap")).toBe("250");
    });
  });

  describe("switching the mode", () => {
    // Review round 1, L1: a program with no member rate yet. The partner
    // rate typed in Auto becomes what members get, not the same number
    // under the other meaning (5 saved as the members' rate, above 3.5).
    it("given no stored member rate and a partner rate typed in Auto > then Manual shows what members get and saves it", async () => {
      renderSection(offer({ commission_store: 0, status: "pending_review" }));

      await userEvent.type(screen.getByLabelText("Partner rate"), "5");
      expect(screen.getByText("Members get 3.5%.")).toBeTruthy();
      await userEvent.selectOptions(
        screen.getByLabelText("GoGoCash fee"),
        "manual",
      );
      expect(screen.getByLabelText("Members get")).toHaveValue("3.5");
      await save();

      const body = await savedBody();
      expect(body.get("fee_mode")).toBe("manual");
      expect(body.get("commission_store")).toBe("3.5");
    });

    it("given no stored member rate and a member rate typed in Manual > then back in Auto the box is not that number as a partner rate", async () => {
      renderSection(offer({ commission_store: 0, status: "pending_review" }));
      const fee = screen.getByLabelText("GoGoCash fee");

      await userEvent.selectOptions(fee, "manual");
      await userEvent.type(screen.getByLabelText("Members get"), "3");
      await userEvent.selectOptions(fee, "auto");
      expect(screen.getByLabelText("Partner rate")).toHaveValue("");
      await save();

      // 3 read as a partner rate would have saved 2.1.
      const body = await savedBody();
      expect(body.has("fee_mode")).toBe(false);
      expect(body.get("commission_store")).toBe("0");
    });

    // Review round 1, L2: Auto is partner x (1 - fee). A Manual member rate
    // worked back through the fee is a partner rate the partner does not pay
    // (3 gave 4.29 while the partner pays 4%).
    it("given a Manual program switched to Auto > then Partner rate is the partner's own rate and the save keeps partner x (1 - fee)", async () => {
      renderSection(
        offer({
          fee_mode: "manual",
          commission_store: 3,
          commissions: [{ Commission: "4%" }],
        }),
      );

      await userEvent.selectOptions(
        screen.getByLabelText("GoGoCash fee"),
        "auto",
      );
      expect(screen.getByLabelText("Partner rate")).toHaveValue("4");
      await save();

      const body = await savedBody();
      expect(body.get("fee_mode")).toBe("auto");
      // 4 x 0.7, not the Manual 3, which is above the partner's limit.
      expect(body.get("commission_store")).toBe("2.8");
    });

    it("given a Manual program switched to Auto and back with no partner rate typed > then Members get is its member rate again", async () => {
      renderSection(
        offer({
          fee_mode: "manual",
          commission_store: 3,
          commissions: [{ Commission: "4%" }],
        }),
      );
      const fee = screen.getByLabelText("GoGoCash fee");

      await userEvent.selectOptions(fee, "auto");
      await userEvent.selectOptions(fee, "manual");
      // Not 2.8 (the partner's 4% with the fee taken off).
      expect(screen.getByLabelText("Members get")).toHaveValue("3");
      await save();

      const body = await savedBody();
      expect(body.has("fee_mode")).toBe(false);
      expect(body.get("commission_store")).toBe("3");
    });

    // #5525: the partner rate is read as Get best rate reads it, so two
    // rates start Auto from the top one (CashbackSection.autoPrefill.test.tsx).
    // "Up to 12%" is no partner rate at all.
    it("given a Manual program switched to Auto with no partner percent > then the box is empty and the save asks for the partner rate", async () => {
      renderSection(
        offer({
          fee_mode: "manual",
          commission_store: 3,
          commissions: [{ Commission: "Up to 12%" }],
        }),
      );

      await userEvent.selectOptions(
        screen.getByLabelText("GoGoCash fee"),
        "auto",
      );
      expect(screen.getByLabelText("Partner rate")).toHaveValue("");
      await save();

      expect(
        await screen.findByText(
          "Type the partner rate. Auto takes the fee off it.",
        ),
      ).toBeTruthy();
      expect(mocks.patch).not.toHaveBeenCalled();
    });

    // #5512, item 3: what each mode's box remembers across a switch. Each
    // test kills one mutant of `withFeeMode` that the tests above let live.
    it("given a member rate typed in Manual, then Auto and back > then Members get is the typed rate, not the stored one", async () => {
      renderSection(
        offer({
          fee_mode: "manual",
          commission_store: 3,
          commissions: [{ Commission: "4%" }],
        }),
      );
      const fee = screen.getByLabelText("GoGoCash fee");

      const membersGet = screen.getByLabelText("Members get");
      await userEvent.clear(membersGet);
      await userEvent.type(membersGet, "3.25");
      await userEvent.selectOptions(fee, "auto");
      await userEvent.selectOptions(fee, "manual");
      expect(screen.getByLabelText("Members get")).toHaveValue("3.25");
      await save();

      const body = await savedBody();
      expect(body.has("fee_mode")).toBe(false);
      expect(body.get("commission_store")).toBe("3.25");
    });

    it("given a Manual program, Auto, a partner rate typed and back to Manual > then Members get is what members get from that partner rate", async () => {
      renderSection(
        offer({
          fee_mode: "manual",
          commission_store: 3,
          commissions: [{ Commission: "4%" }],
        }),
      );
      const fee = screen.getByLabelText("GoGoCash fee");

      await userEvent.selectOptions(fee, "auto");
      const partner = screen.getByLabelText("Partner rate");
      await userEvent.clear(partner);
      await userEvent.type(partner, "5");
      await userEvent.selectOptions(fee, "manual");
      // 5 x 0.7, not the Manual 3 the box held before.
      expect(screen.getByLabelText("Members get")).toHaveValue("3.5");
      await save();

      const body = await savedBody();
      expect(body.has("fee_mode")).toBe(false);
      expect(body.get("commission_store")).toBe("3.5");
    });

    it("given a partner rate typed in Auto, then Manual and back > then Partner rate is the typed rate, not the one the draft opened with", async () => {
      renderSection(offer());
      const fee = screen.getByLabelText("GoGoCash fee");

      const partner = screen.getByLabelText("Partner rate");
      await userEvent.clear(partner);
      await userEvent.type(partner, "4");
      await userEvent.selectOptions(fee, "manual");
      expect(screen.getByLabelText("Members get")).toHaveValue("2.8");
      await userEvent.selectOptions(fee, "auto");
      // Not the 4.2 the draft opened with.
      expect(screen.getByLabelText("Partner rate")).toHaveValue("4");
      await save();

      const body = await savedBody();
      expect(body.has("fee_mode")).toBe(false);
      expect(body.get("commission_store")).toBe("2.8");
    });
  });

  // #5512, item 1: a draft opened while Fee Structure was loading shows the
  // stored rate through the 30% fallback. When the real fee then lands, the
  // draft must not work that number back with the other fee: a stored 2.94
  // came back as 4.2 at 30%, and 4.2 at a 5% fee saved 3.99 with nothing
  // typed. The draft keeps the fee it opened with.
  describe("Fee Structure lands with the draft open (#5512)", () => {
    it("given an Auto program saved with nothing typed > then the stored member rate is saved unchanged", async () => {
      const { feeStructureLands } = renderSection(offer(), {
        feeIsFallback: true,
        feePending: true,
      });
      expect(screen.getByLabelText("Partner rate")).toHaveValue("4.2");

      feeStructureLands(5);
      // The draft still reads its rate with the fee it opened with, and its
      // help still says that fee is the fallback (#5512 review round 2, L1:
      // the live 5%, or the live "loaded", would not be what it saves with).
      expect(
        screen.getByRole("option", { name: "Auto · 30%" }),
      ).toBeInTheDocument();
      expect(screen.getByLabelText("GoGoCash fee")).toHaveAccessibleDescription(
        "Fee structure has not loaded, so 30% is used.",
      );
      expect(screen.getByText("Members get 2.94%.")).toBeInTheDocument();
      await save();

      const body = await savedBody();
      expect(body.has("fee_mode")).toBe(false);
      // 4.2 at 5% would be 3.99.
      expect(body.get("commission_store")).toBe("2.94");
    });

    it("given an Auto program switched to Manual with nothing typed > then Manual saves the stored member rate", async () => {
      const { feeStructureLands } = renderSection(offer(), {
        feeIsFallback: true,
      });

      feeStructureLands(5);
      await userEvent.selectOptions(
        screen.getByLabelText("GoGoCash fee"),
        "manual",
      );
      expect(screen.getByLabelText("Members get")).toHaveValue("2.94");
      await save();

      const body = await savedBody();
      expect(body.get("fee_mode")).toBe("manual");
      expect(body.get("commission_store")).toBe("2.94");
    });

    it("given a Manual program saved with nothing typed > then the stored member rate is saved unchanged", async () => {
      const { feeStructureLands } = renderSection(
        offer({ fee_mode: "manual", commission_store: 3 }),
        { feeIsFallback: true },
      );

      feeStructureLands(5);
      await save();

      const body = await savedBody();
      expect(body.has("fee_mode")).toBe(false);
      expect(body.get("commission_store")).toBe("3");
    });

    it("given a partner rate typed after the fee landed > then the save takes the fee the draft shows off it", async () => {
      const { feeStructureLands } = renderSection(offer(), {
        feeIsFallback: true,
        feePending: true,
      });

      feeStructureLands(5);
      const partner = screen.getByLabelText("Partner rate");
      await userEvent.clear(partner);
      await userEvent.type(partner, "4");
      // What the draft says is what the save sends. 4 at 5% would be 3.8.
      expect(screen.getByText("Members get 2.8%.")).toBeInTheDocument();
      expect(screen.getByLabelText("GoGoCash fee")).toHaveAccessibleDescription(
        "Fee structure has not loaded, so 30% is used.",
      );
      await save();

      const body = await savedBody();
      expect(body.get("commission_store")).toBe("2.8");
    });

    // #5512 review round 1, L1: a product type added in Auto takes the
    // draft's fee off its partner rate as well. 4 at the 5% that landed
    // would be 3.8. The cash field names the draft's fee too.
    it("given a product type added in Auto after the fee landed > then its member rate takes the draft's fee off", async () => {
      const { feeStructureLands } = renderSection(
        offer({
          commission_store: 1,
          all_product_types: false,
          product_types: [
            {
              name: "Flights",
              pay_in: "cashback",
              commission_info: "1",
              description: "",
            },
          ],
        }),
        { feeIsFallback: true },
      );

      feeStructureLands(5);
      await userEvent.type(
        screen.getByLabelText("Product type name"),
        "Hotels",
      );
      await userEvent.type(screen.getByLabelText("Partner rate"), "4");
      await userEvent.click(screen.getByRole("button", { name: "Add" }));
      await save();

      const body = await savedBody();
      // 4 x 0.7.
      expect(savedLines(body)).toEqual([
        ["Flights", "1"],
        ["Hotels", "2.8"],
      ]);
      expect(body.get("commission_store")).toBe("2.8");
    });

    it("given a cash product type after the fee landed > then the member amount field names the draft's fee", async () => {
      const { feeStructureLands } = renderSection(
        offer({ all_product_types: false, product_types: [] }),
        { feeIsFallback: true },
      );

      feeStructureLands(5);
      await userEvent.selectOptions(screen.getByLabelText("Pays in"), "cash");

      expect(
        screen.getByLabelText("Member amount (after 30% fee)"),
      ).toHaveAccessibleDescription(
        "Members see this amount exactly as typed. Enter what the member receives after the 30% fee, cut to 2 decimals (partner USD 9.10 → USD 6.37). In THB.",
      );
    });
  });

  // #5512, item 2: Auto is partner x (1 - fee). So a save that leaves the
  // program on Auto sends no member rate above the member-rate limit: the
  // partner's one percent with the fee taken off, cut. Here 4% at 30% is
  // 2.8. Review round 2 made it one rule on the body the save sends, for
  // every rate in it, however it got there (`CashbackSection.autoLimit`
  // drives every mode and Rates combination). With no one partner percent
  // there is no limit, and only a rate typed in Manual is refused.
  describe("Product types in Auto (#5512)", () => {
    const LIMIT_REFUSAL =
      "In Auto, members get at most 2.8%: the partner's 4% after the 30% fee. Above it: Hotels at 3%. Remove each one and add it again with its partner rate, or set GoGoCash fee to Manual.";

    function productTypes(
      ...rows: Array<[name: string, rate: string]>
    ): Partial<Offer> {
      return {
        all_product_types: false,
        product_types: rows.map(([name, rate]) => ({
          name,
          pay_in: "cashback" as const,
          commission_info: rate,
          description: "",
        })),
      };
    }

    it("given a Manual program with a product type above the limit switched to Auto > then the save is refused and nothing is sent", async () => {
      renderSection(
        offer({
          fee_mode: "manual",
          commission_store: 3,
          commissions: [{ Commission: "4%" }],
          ...productTypes(["Hotels", "3"], ["Flights", "1"]),
        }),
      );

      await userEvent.selectOptions(
        screen.getByLabelText("GoGoCash fee"),
        "auto",
      );
      await save();

      expect(await screen.findByText(LIMIT_REFUSAL)).toBeInTheDocument();
      expect(mocks.patch).not.toHaveBeenCalled();
    });

    it("given every product type at or below the limit > then the switch to Auto is saved with the rates as they are", async () => {
      renderSection(
        offer({
          fee_mode: "manual",
          commission_store: 2.8,
          commissions: [{ Commission: "4%" }],
          ...productTypes(["Hotels", "2.8"], ["Flights", "1"]),
        }),
      );

      await userEvent.selectOptions(
        screen.getByLabelText("GoGoCash fee"),
        "auto",
      );
      await save();

      const body = await savedBody();
      expect(body.get("fee_mode")).toBe("auto");
      expect(body.get("commission_store")).toBe("2.8");
      expect(savedLines(body)).toEqual([
        ["Hotels", "2.8"],
        ["Flights", "1"],
      ]);
    });

    it("given a partner with no single rate > then a product type typed in Manual cannot be kept in Auto", async () => {
      renderSection(
        offer({
          fee_mode: "manual",
          commission_store: 1,
          commissions: [{ Commission: "2%" }, { Commission: "8%" }],
          ...productTypes(["Flights", "1"]),
        }),
      );

      await userEvent.selectOptions(
        screen.getByLabelText("GoGoCash fee"),
        "auto",
      );
      await save();

      expect(
        await screen.findByText(
          "In Auto, members get the partner's rate after the fee, and the partner has no single rate. Typed in Manual: Flights at 1%. Remove each one and add it again with its partner rate, or set GoGoCash fee to Manual.",
        ),
      ).toBeInTheDocument();
      expect(mocks.patch).not.toHaveBeenCalled();
    });

    // With no limit, a rate with a partner rate behind it is kept.
    it("given the product type removed and added again with its partner rate in Auto > then the switch is saved with what members get from it", async () => {
      renderSection(
        offer({
          fee_mode: "manual",
          commission_store: 3,
          commissions: [{ Commission: "2%" }, { Commission: "8%" }],
          ...productTypes(["Hotels", "3"]),
        }),
      );

      await userEvent.selectOptions(
        screen.getByLabelText("GoGoCash fee"),
        "auto",
      );
      await userEvent.click(screen.getByRole("button", { name: "Remove" }));
      await userEvent.type(
        screen.getByLabelText("Product type name"),
        "Hotels",
      );
      await userEvent.type(screen.getByLabelText("Partner rate"), "5");
      await userEvent.click(screen.getByRole("button", { name: "Add" }));
      await save();

      const body = await savedBody();
      expect(body.get("fee_mode")).toBe("auto");
      // 5 x 0.7.
      expect(body.get("commission_store")).toBe("3.5");
      expect(savedLines(body)).toEqual([["Hotels", "3.5"]]);
    });

    it("given an Auto program with a product type added in Manual and saved back in Auto > then that rate is held to the limit too", async () => {
      renderSection(
        offer({
          commission_store: 2.8,
          commissions: [{ Commission: "4%" }],
          ...productTypes(["Flights", "2.8"]),
        }),
      );
      const fee = screen.getByLabelText("GoGoCash fee");

      await userEvent.selectOptions(fee, "manual");
      await userEvent.type(
        screen.getByLabelText("Product type name"),
        "Hotels",
      );
      await userEvent.type(screen.getByLabelText("Members get"), "3");
      await userEvent.click(screen.getByRole("button", { name: "Add" }));
      await userEvent.selectOptions(fee, "auto");
      await save();

      expect(await screen.findByText(LIMIT_REFUSAL)).toBeInTheDocument();
      expect(mocks.patch).not.toHaveBeenCalled();
    });

    // With no limit, a product type added in Manual is a member rate with no
    // partner rate behind it, so it is refused in Auto, while the stored one
    // of this Auto program is kept.
    it("given an Auto program, a partner with no single rate and a product type added in Manual, saved back in Auto > then the save is refused", async () => {
      renderSection(
        offer({
          commission_store: 2,
          commissions: [{ Commission: "2%" }, { Commission: "8%" }],
          ...productTypes(["Flights", "2"]),
        }),
      );
      const fee = screen.getByLabelText("GoGoCash fee");

      await userEvent.selectOptions(fee, "manual");
      await userEvent.type(
        screen.getByLabelText("Product type name"),
        "Hotels",
      );
      await userEvent.type(screen.getByLabelText("Members get"), "3");
      await userEvent.click(screen.getByRole("button", { name: "Add" }));
      await userEvent.selectOptions(fee, "auto");
      await save();

      expect(
        await screen.findByText(
          "In Auto, members get the partner's rate after the fee, and the partner has no single rate. Typed in Manual: Hotels at 3%. Remove each one and add it again with its partner rate, or set GoGoCash fee to Manual.",
        ),
      ).toBeInTheDocument();
      expect(mocks.patch).not.toHaveBeenCalled();
    });

    // A stored rate that is not one number ("3-5%") cannot be checked
    // against the limit, so it is not kept under Auto either.
    it("given a Manual product type whose rate is not a number > then the switch to Auto is refused too", async () => {
      renderSection(
        offer({
          fee_mode: "manual",
          commission_store: 1,
          commissions: [{ Commission: "4%" }],
          ...productTypes(["Hotels", "3-5%"], ["Flights", "1"]),
        }),
      );

      await userEvent.selectOptions(
        screen.getByLabelText("GoGoCash fee"),
        "auto",
      );
      await save();

      expect(
        await screen.findByText(
          "In Auto, members get at most 2.8%: the partner's 4% after the 30% fee. Not one number: Hotels at 3-5%. Remove each one and add it again with its partner rate, or set GoGoCash fee to Manual.",
        ),
      ).toBeInTheDocument();
      expect(mocks.patch).not.toHaveBeenCalled();
    });

    // #5512 review round 2, L1: a stored rate keeps its "%" ("2.5%"). It is
    // read as 2.5, under the limit, not refused as not one number.
    it("given a Manual product type stored with a % sign at or under the limit > then the switch to Auto is saved with it", async () => {
      renderSection(
        offer({
          fee_mode: "manual",
          commission_store: 2.5,
          commissions: [{ Commission: "4%" }],
          ...productTypes(["Hotels", "2.5%"]),
        }),
      );

      await userEvent.selectOptions(
        screen.getByLabelText("GoGoCash fee"),
        "auto",
      );
      await save();

      const body = await savedBody();
      expect(body.get("fee_mode")).toBe("auto");
      expect(body.get("commission_store")).toBe("2.5");
      expect(savedLines(body)).toEqual([["Hotels", "2.5%"]]);
    });

    it("given a Manual program with a product type above the limit kept on Manual > then it is saved as typed", async () => {
      renderSection(
        offer({
          fee_mode: "manual",
          commission_store: 3,
          commissions: [{ Commission: "4%" }],
          ...productTypes(["Hotels", "3"]),
        }),
      );

      await save();

      const body = await savedBody();
      expect(body.has("fee_mode")).toBe(false);
      expect(body.get("commission_store")).toBe("3");
      expect(savedLines(body)).toEqual([["Hotels", "3"]]);
    });

    // #5512 review round 2, M1: an Auto program's stored rates are held as
    // well. They need not have come from partner rates typed in Auto: All
    // product types carried Manual product types into Auto (below), and a
    // partner's rate can drop after a save. Rounds 1 and 2 let such a save
    // through, so the next save could show 3 against a 2.8 limit.
    it("given an Auto program whose stored product type is above the limit > then a save that changes another field is refused, and nothing is sent", async () => {
      renderSection(
        offer({
          commission_store: 3,
          commissions: [{ Commission: "4%" }],
          ...productTypes(["Hotels", "3"]),
        }),
      );

      await userEvent.type(screen.getByLabelText("Max cap"), "250");
      await save();

      expect(await screen.findByText(LIMIT_REFUSAL)).toBeInTheDocument();
      expect(mocks.patch).not.toHaveBeenCalled();
    });

    // #5512 review round 2: a partner rate typed in Auto is what the
    // partner pays, so its member rate is held too. 5 x 0.7 is 3.5, above
    // the partner's 4.2% after the fee.
    it("given a partner rate typed in Auto above the partner's one percent > then the save is refused, and nothing is sent", async () => {
      renderSection(offer());

      const partner = screen.getByLabelText("Partner rate");
      await userEvent.clear(partner);
      await userEvent.type(partner, "5");
      await save();

      expect(
        await screen.findByText(
          "In Auto, members get at most 2.94%: the partner's 4.2% after the 30% fee. Above it: the GoGoCash rate at 3.5%. Type the partner rate, or set GoGoCash fee to Manual.",
        ),
      ).toBeInTheDocument();
      expect(mocks.patch).not.toHaveBeenCalled();
    });

    it("given a product type added in Auto with a partner rate above the partner's one percent > then the save is refused, and nothing is sent", async () => {
      renderSection(
        offer({
          commission_store: 1,
          commissions: [{ Commission: "4%" }],
          ...productTypes(["Flights", "1"]),
        }),
      );

      await userEvent.type(
        screen.getByLabelText("Product type name"),
        "Hotels",
      );
      await userEvent.type(screen.getByLabelText("Partner rate"), "5");
      await userEvent.click(screen.getByRole("button", { name: "Add" }));
      await save();

      expect(
        await screen.findByText(
          "In Auto, members get at most 2.8%: the partner's 4% after the 30% fee. Above it: Hotels at 3.5%. Remove each one and add it again with its partner rate, or set GoGoCash fee to Manual.",
        ),
      ).toBeInTheDocument();
      expect(mocks.patch).not.toHaveBeenCalled();
    });

    // #5512 review round 2: the program the save lands on decides, not the
    // draft. The draft opened on Manual and leaves the mode, so it sends no
    // fee_mode, but the program was read again as Auto (another save). The
    // save would keep Auto with the draft's Manual 3.
    it("given the program read again as Auto under a Manual draft > then a save that would keep a rate above the limit under Auto is refused", async () => {
      const { programReadAgain } = renderSection(
        offer({
          fee_mode: "manual",
          commission_store: 3,
          commissions: [{ Commission: "4%" }],
          ...productTypes(["Hotels", "3"]),
        }),
      );

      programReadAgain(
        offer({
          commission_store: 2.8,
          commissions: [{ Commission: "4%" }],
          ...productTypes(["Hotels", "2.8"]),
        }),
      );
      expect(screen.getByLabelText("GoGoCash fee")).toHaveValue("manual");
      await save();

      expect(
        await screen.findByText(
          "In Auto, members get at most 2.8%: the partner's 4% after the 30% fee. Above it: Hotels at 3%. This program was saved as Auto after you opened Edit. Cancel, then open Edit again.",
        ),
      ).toBeInTheDocument();
      expect(mocks.patch).not.toHaveBeenCalled();
    });

    // #5512 review round 1, L1: the limit takes off the fee the draft shows,
    // not a fee that landed after Edit opened. At 5% the limit would be 3.8.
    it("given Fee Structure landing after the draft opened on the fallback > then the limit takes the draft's fee off", async () => {
      const { feeStructureLands } = renderSection(
        offer({
          fee_mode: "manual",
          commission_store: 3,
          commissions: [{ Commission: "4%" }],
          ...productTypes(["Hotels", "3"]),
        }),
        { feeIsFallback: true },
      );

      feeStructureLands(5);
      await userEvent.selectOptions(
        screen.getByLabelText("GoGoCash fee"),
        "auto",
      );
      await save();

      expect(await screen.findByText(LIMIT_REFUSAL)).toBeInTheDocument();
      expect(mocks.patch).not.toHaveBeenCalled();
    });

    // The limit is cut, never rounded (#3106): 1.05 x 0.7 is 0.735, so 0.73.
    it("given a limit with a third decimal > then it is cut, not rounded up", async () => {
      renderSection(
        offer({
          fee_mode: "manual",
          commission_store: 0.74,
          commissions: [{ Commission: "1.05%" }],
          ...productTypes(["Hotels", "0.74"]),
        }),
      );

      await userEvent.selectOptions(
        screen.getByLabelText("GoGoCash fee"),
        "auto",
      );
      await save();

      expect(
        await screen.findByText(
          "In Auto, members get at most 0.73%: the partner's 1.05% after the 30% fee. Above it: Hotels at 0.74%. Remove each one and add it again with its partner rate, or set GoGoCash fee to Manual.",
        ),
      ).toBeInTheDocument();
      expect(mocks.patch).not.toHaveBeenCalled();
    });

    // A rate is named as saved, not cut: cut, 2.805 would read as the 2.8
    // limit it is above.
    it("given a rate less than a hundredth above the limit > then the refusal names it as saved", async () => {
      renderSection(
        offer({
          commission_store: 2.805,
          commissions: [{ Commission: "4%" }],
          ...productTypes(["Hotels", "2.805"]),
        }),
      );

      await save();

      expect(
        await screen.findByText(
          "In Auto, members get at most 2.8%: the partner's 4% after the 30% fee. Above it: Hotels at 2.805%. Remove each one and add it again with its partner rate, or set GoGoCash fee to Manual.",
        ),
      ).toBeInTheDocument();
      expect(mocks.patch).not.toHaveBeenCalled();
    });

    // #5525 (#5512 review round 3, Low 1): 2.805 rounds up to 2.81, so a
    // rounded compare, or one with a tolerance under half a hundredth, still
    // refused it. 2.803 rounds to 2.8, the limit itself.
    it("given a product type 0.003 above the limit > then the refusal names it as saved, so the compare is never rounded", async () => {
      renderSection(
        offer({
          commission_store: 2.803,
          commissions: [{ Commission: "4%" }],
          ...productTypes(["Hotels", "2.803"]),
        }),
      );

      await save();

      expect(
        await screen.findByText(
          "In Auto, members get at most 2.8%: the partner's 4% after the 30% fee. Above it: Hotels at 2.803%. Remove each one and add it again with its partner rate, or set GoGoCash fee to Manual.",
        ),
      ).toBeInTheDocument();
      expect(mocks.patch).not.toHaveBeenCalled();
    });

    it("given a GoGoCash rate 0.003 above the limit > then the refusal names it as saved, so the compare is never rounded", async () => {
      renderSection(
        offer({
          commission_store: 2.803,
          commissions: [{ Commission: "4%" }],
          all_product_types: false,
          product_types: [],
        }),
      );

      await save();

      expect(
        await screen.findByText(
          "In Auto, members get at most 2.8%: the partner's 4% after the 30% fee. Above it: the GoGoCash rate at 2.803%. Add a product type with its partner rate, or set GoGoCash fee to Manual.",
        ),
      ).toBeInTheDocument();
      expect(mocks.patch).not.toHaveBeenCalled();
    });

    it("given a GoGoCash rate less than a hundredth above the limit > then the refusal names it as saved", async () => {
      renderSection(
        offer({
          commission_store: 2.805,
          commissions: [{ Commission: "4%" }],
          all_product_types: false,
          product_types: [],
        }),
      );

      await save();

      expect(
        await screen.findByText(
          "In Auto, members get at most 2.8%: the partner's 4% after the 30% fee. Above it: the GoGoCash rate at 2.805%. Add a product type with its partner rate, or set GoGoCash fee to Manual.",
        ),
      ).toBeInTheDocument();
      expect(mocks.patch).not.toHaveBeenCalled();
    });

    // #5512 review round 2, L1: 1.05 x 0.7 is 0.73499... as a double, so a
    // rounded limit gave 0.73 too. 1.07 x 0.7 is 0.749: cut it is 0.74,
    // rounded (toFixed or Math.round) it would be 0.75, and keep 0.75.
    it("given a limit that rounding would raise > then a rate at the rounded figure is still refused", async () => {
      renderSection(
        offer({
          fee_mode: "manual",
          commission_store: 0.75,
          commissions: [{ Commission: "1.07%" }],
          ...productTypes(["Hotels", "0.75"]),
        }),
      );

      await userEvent.selectOptions(
        screen.getByLabelText("GoGoCash fee"),
        "auto",
      );
      await save();

      expect(
        await screen.findByText(
          "In Auto, members get at most 0.74%: the partner's 1.07% after the 30% fee. Above it: Hotels at 0.75%. Remove each one and add it again with its partner rate, or set GoGoCash fee to Manual.",
        ),
      ).toBeInTheDocument();
      expect(mocks.patch).not.toHaveBeenCalled();
    });

    // #5512 review round 2, M1: All product types shows members one rate and
    // hides the product types (#465), but the save still sends them, and a
    // later switch to Product types shows them. Rounds 1 and 2 did not hold
    // them here: step 1 saved fee_mode=auto with Hotels at 3, and step 2,
    // with nothing typed, saved commission_store=3 against a 2.8 limit.
    describe("the product types All product types hides", () => {
      it("given a Manual product type above the limit and the switch to Auto under All product types (step 1) > then the save is refused, and nothing is sent", async () => {
        renderSection(
          offer({
            fee_mode: "manual",
            commission_store: 3,
            commissions: [{ Commission: "4%" }],
            ...productTypes(["Hotels", "3"]),
          }),
        );

        await userEvent.selectOptions(screen.getByLabelText("Rates"), "all");
        await userEvent.selectOptions(
          screen.getByLabelText("GoGoCash fee"),
          "auto",
        );
        await save();

        expect(
          await screen.findByText(
            "In Auto, members get at most 2.8%: the partner's 4% after the 30% fee. Above it: Hotels at 3%. Set Rates to Product types and remove each product type listed, or set GoGoCash fee to Manual.",
          ),
        ).toBeInTheDocument();
        expect(mocks.patch).not.toHaveBeenCalled();
      });

      it("given an Auto program as step 1 stored it, set to Product types with nothing typed (step 2) > then the save is refused, and 3 is not sent", async () => {
        renderSection(
          offer({
            commission_store: 2.8,
            commissions: [{ Commission: "4%" }],
            ...productTypes(["Hotels", "3"]),
            all_product_types: true,
          }),
        );

        await userEvent.selectOptions(screen.getByLabelText("Rates"), "types");
        await save();

        expect(await screen.findByText(LIMIT_REFUSAL)).toBeInTheDocument();
        expect(mocks.patch).not.toHaveBeenCalled();
      });

      it("given a hidden product type at the limit > then the switch to Auto under All product types is saved from the partner rate", async () => {
        renderSection(
          offer({
            fee_mode: "manual",
            commission_store: 2.8,
            commissions: [{ Commission: "4%" }],
            ...productTypes(["Hotels", "2.8"]),
            all_product_types: true,
          }),
        );

        await userEvent.selectOptions(
          screen.getByLabelText("GoGoCash fee"),
          "auto",
        );
        await save();

        const body = await savedBody();
        expect(body.get("fee_mode")).toBe("auto");
        expect(body.get("all_product_types")).toBe("true");
        // 4 x 0.7.
        expect(body.get("commission_store")).toBe("2.8");
        expect(savedLines(body)).toEqual([["Hotels", "2.8"]]);
      });

      it("given an Auto program with the box and a hidden product type both above the limit > then the refusal names both and how to fix each", async () => {
        renderSection(
          offer({
            commission_store: 3,
            commissions: [{ Commission: "4%" }],
            ...productTypes(["Hotels", "3.5"]),
            all_product_types: true,
          }),
        );

        await save();

        expect(
          await screen.findByText(
            "In Auto, members get at most 2.8%: the partner's 4% after the 30% fee. Above it: the GoGoCash rate at 3%, Hotels at 3.5%. Type the partner rate, set Rates to Product types and remove each product type listed, or set GoGoCash fee to Manual.",
          ),
        ).toBeInTheDocument();
        expect(mocks.patch).not.toHaveBeenCalled();
      });

      it("given a partner with no single rate and a hidden product type typed in Manual > then the switch to Auto is refused", async () => {
        renderSection(
          offer({
            fee_mode: "manual",
            commission_store: 3,
            commissions: [{ Commission: "2%" }, { Commission: "8%" }],
            ...productTypes(["Hotels", "3"]),
            all_product_types: true,
          }),
        );

        await userEvent.selectOptions(
          screen.getByLabelText("GoGoCash fee"),
          "auto",
        );
        await userEvent.type(screen.getByLabelText("Partner rate"), "4");
        await save();

        expect(
          await screen.findByText(
            "In Auto, members get the partner's rate after the fee, and the partner has no single rate. Typed in Manual: Hotels at 3%. Set Rates to Product types and remove each product type listed, or set GoGoCash fee to Manual.",
          ),
        ).toBeInTheDocument();
        expect(mocks.patch).not.toHaveBeenCalled();
      });
    });

    // #5512 review round 1, M1: with no cashback % product type left, the
    // save keeps the program's stored member rate (`commission_store`), and
    // members are shown it, so in Auto it is held to the limit as well. The
    // first three cases saved fee_mode=auto with 3 above the 2.8 limit.
    describe("the GoGoCash rate with no cashback % product type", () => {
      const KEPT_REFUSAL =
        "In Auto, members get at most 2.8%: the partner's 4% after the 30% fee. Above it: the GoGoCash rate at 3%. Add a product type with its partner rate, or set GoGoCash fee to Manual.";

      const VOUCHER = {
        name: "Voucher",
        pay_in: "cash" as const,
        commission_info: "",
        amount: 100,
        currency: "THB",
        description: "",
      };

      it("given the only product type removed, as the limit refusal says > then the save in Auto is still refused", async () => {
        renderSection(
          offer({
            fee_mode: "manual",
            commission_store: 3,
            commissions: [{ Commission: "4%" }],
            ...productTypes(["Hotels", "3"]),
          }),
        );

        await userEvent.selectOptions(
          screen.getByLabelText("GoGoCash fee"),
          "auto",
        );
        await save();
        expect(await screen.findByText(LIMIT_REFUSAL)).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Remove" }));
        await save();

        expect(await screen.findByText(KEPT_REFUSAL)).toBeInTheDocument();
        expect(mocks.patch).not.toHaveBeenCalled();
      });

      it("given only a cash product type > then the switch to Auto is refused", async () => {
        renderSection(
          offer({
            fee_mode: "manual",
            commission_store: 3,
            commissions: [{ Commission: "4%" }],
            all_product_types: false,
            product_types: [VOUCHER],
          }),
        );

        await userEvent.selectOptions(
          screen.getByLabelText("GoGoCash fee"),
          "auto",
        );
        await save();

        expect(await screen.findByText(KEPT_REFUSAL)).toBeInTheDocument();
        expect(mocks.patch).not.toHaveBeenCalled();
      });

      it("given All product types set to Product types with none added > then the switch to Auto is refused", async () => {
        renderSection(
          offer({
            fee_mode: "manual",
            commission_store: 3,
            commissions: [{ Commission: "4%" }],
          }),
        );

        await userEvent.selectOptions(screen.getByLabelText("Rates"), "types");
        await userEvent.selectOptions(
          screen.getByLabelText("GoGoCash fee"),
          "auto",
        );
        await save();

        expect(await screen.findByText(KEPT_REFUSAL)).toBeInTheDocument();
        expect(mocks.patch).not.toHaveBeenCalled();
      });

      it("given a partner with no single rate > then a GoGoCash rate typed in Manual cannot be kept in Auto", async () => {
        renderSection(
          offer({
            fee_mode: "manual",
            commission_store: 1,
            commissions: [{ Commission: "2%" }, { Commission: "8%" }],
            all_product_types: false,
            product_types: [
              {
                name: "Travel",
                pay_in: "cashback",
                commission_info: "",
                is_tagline: true,
                description: "",
              },
              VOUCHER,
            ],
          }),
        );

        await userEvent.selectOptions(
          screen.getByLabelText("GoGoCash fee"),
          "auto",
        );
        await save();

        expect(
          await screen.findByText(
            "In Auto, members get the partner's rate after the fee, and the partner has no single rate. Typed in Manual: the GoGoCash rate at 1%. Add a product type with its partner rate, or set GoGoCash fee to Manual.",
          ),
        ).toBeInTheDocument();
        expect(mocks.patch).not.toHaveBeenCalled();
      });

      it("given a GoGoCash rate at the limit > then the switch to Auto is saved with it", async () => {
        renderSection(
          offer({
            fee_mode: "manual",
            commission_store: 2.8,
            commissions: [{ Commission: "4%" }],
            all_product_types: false,
            product_types: [VOUCHER],
          }),
        );

        await userEvent.selectOptions(
          screen.getByLabelText("GoGoCash fee"),
          "auto",
        );
        await save();

        const body = await savedBody();
        expect(body.get("fee_mode")).toBe("auto");
        expect(body.get("commission_store")).toBe("2.8");
      });

      // No member rate is stored, so there is none to hold, even with no
      // partner limit to hold one to. Members are shown the cash amount.
      it("given no GoGoCash rate stored > then the switch to Auto is saved", async () => {
        renderSection(
          offer({
            fee_mode: "manual",
            commission_store: 0,
            commissions: [{ Commission: "2%" }, { Commission: "8%" }],
            all_product_types: false,
            product_types: [VOUCHER],
          }),
        );

        await userEvent.selectOptions(
          screen.getByLabelText("GoGoCash fee"),
          "auto",
        );
        await save();

        const body = await savedBody();
        expect(body.get("fee_mode")).toBe("auto");
        expect(body.get("commission_store")).toBe("0");
      });

      // #5512 review round 2: the stored rate of an Auto program is held like
      // its stored product types. Round 2 sent it back unchanged.
      it("given an Auto program with only a cash product type and a GoGoCash rate above the limit > then a save that changes another field is refused, and nothing is sent", async () => {
        renderSection(
          offer({
            commission_store: 3,
            commissions: [{ Commission: "4%" }],
            all_product_types: false,
            product_types: [VOUCHER],
          }),
        );

        await userEvent.type(screen.getByLabelText("Max cap"), "250");
        await save();

        expect(await screen.findByText(KEPT_REFUSAL)).toBeInTheDocument();
        expect(mocks.patch).not.toHaveBeenCalled();
      });

      // With no limit, the stored rate of an Auto program is kept: an Auto
      // save stored it from a partner rate.
      it("given an Auto program, a partner with no single rate and only a cash product type > then a save that changes another field is saved", async () => {
        renderSection(
          offer({
            commission_store: 3,
            commissions: [{ Commission: "2%" }, { Commission: "8%" }],
            all_product_types: false,
            product_types: [VOUCHER],
          }),
        );

        await userEvent.type(screen.getByLabelText("Max cap"), "250");
        await save();

        const body = await savedBody();
        expect(body.has("fee_mode")).toBe(false);
        expect(body.get("commission_store")).toBe("3");
        expect(body.get("max_cap")).toBe("250");
      });

      // The program the save lands on decides. A Manual draft whose program
      // was saved as Auto under it sends no fee_mode, so its Manual rate
      // would be kept under Auto.
      it("given a partner with no single rate and the program read again as Auto under a Manual draft > then the Manual GoGoCash rate is not saved under Auto", async () => {
        const { programReadAgain } = renderSection(
          offer({
            fee_mode: "manual",
            commission_store: 3,
            commissions: [{ Commission: "2%" }, { Commission: "8%" }],
          }),
        );

        programReadAgain(
          offer({
            commission_store: 2.1,
            commissions: [{ Commission: "2%" }, { Commission: "8%" }],
          }),
        );
        await save();

        expect(
          await screen.findByText(
            "In Auto, members get the partner's rate after the fee, and the partner has no single rate. Typed in Manual: the GoGoCash rate at 3%. This program was saved as Auto after you opened Edit. Cancel, then open Edit again.",
          ),
        ).toBeInTheDocument();
        expect(mocks.patch).not.toHaveBeenCalled();
      });

      // The rate such a save keeps is the program's stored one, and the
      // program is Auto: an Auto save stored it from a partner rate.
      it("given a partner with no single rate and the program read again as Auto under a Manual draft with no cashback % product type > then the stored Auto rate is kept", async () => {
        const { programReadAgain } = renderSection(
          offer({
            fee_mode: "manual",
            commission_store: 3,
            commissions: [{ Commission: "2%" }, { Commission: "8%" }],
            all_product_types: false,
            product_types: [VOUCHER],
          }),
        );

        programReadAgain(
          offer({
            commission_store: 2.1,
            commissions: [{ Commission: "2%" }, { Commission: "8%" }],
            all_product_types: false,
            product_types: [VOUCHER],
          }),
        );
        await save();

        const body = await savedBody();
        expect(body.has("fee_mode")).toBe(false);
        expect(body.get("commission_store")).toBe("2.1");
      });

      // A product type with no rate writes no member rate, so there is
      // nothing to hold, even typed in Manual with no limit.
      it("given a partner with no single rate, a product type with no rate and no GoGoCash rate > then the switch to Auto is saved", async () => {
        renderSection(
          offer({
            fee_mode: "manual",
            commission_store: 0,
            commissions: [{ Commission: "2%" }, { Commission: "8%" }],
            ...productTypes(["Hotels", ""]),
          }),
        );

        await userEvent.selectOptions(
          screen.getByLabelText("GoGoCash fee"),
          "auto",
        );
        await save();

        const body = await savedBody();
        expect(body.get("fee_mode")).toBe("auto");
        expect(savedLines(body)).toEqual([["Hotels", ""]]);
      });
    });

    // A tagline is a heading and a cash product type pays an amount: the
    // app shows neither as a member percent (`memberCashbackRate`), so a
    // number left in their rate field is not held to the limit.
    it("given a tagline and a cash product type that carry a number > then neither is held as a member rate", async () => {
      renderSection(
        offer({
          commission_store: 2.8,
          commissions: [{ Commission: "4%" }],
          all_product_types: false,
          product_types: [
            {
              name: "Travel",
              pay_in: "cashback",
              commission_info: "5",
              is_tagline: true,
              description: "",
            },
            {
              name: "Voucher",
              pay_in: "cash",
              commission_info: "9.1",
              amount: 100,
              currency: "THB",
              description: "",
            },
            {
              name: "Hotels",
              pay_in: "cashback",
              commission_info: "2.8",
              description: "",
            },
          ],
        }),
      );

      await userEvent.type(screen.getByLabelText("Max cap"), "250");
      await save();

      const body = await savedBody();
      expect(body.get("commission_store")).toBe("2.8");
      expect(body.get("max_cap")).toBe("250");
    });
  });

  // #5512, item 3: the read view's Default rate in Product types mode, the
  // top product type's rate as the admin typed it.
  describe("the Default rate of Product types (#5512)", () => {
    it("given a Manual program > then it is the top product type's member rate as typed", () => {
      renderSection(
        offer({
          fee_mode: "manual",
          commission_store: 3,
          all_product_types: false,
          product_types: [
            { name: "Flights", pay_in: "cashback", commission_info: "1" },
            { name: "Hotels", pay_in: "cashback", commission_info: "3" },
          ],
        }),
        { open: false },
      );

      // Not 4.29, 3 worked back through the fee.
      expect(shown("Default rate")).toBe("3%");
    });

    it("given an Auto program > then it is the partner rate the top product type came from", () => {
      renderSection(
        offer({
          commission_store: 2.94,
          all_product_types: false,
          product_types: [
            { name: "Hotels", pay_in: "cashback", commission_info: "2.94" },
          ],
        }),
        { open: false },
      );

      expect(shown("Default rate")).toBe("4.2%");
    });

    // #5527: an Auto Default rate is worked back through Fee Structure's
    // fee, so it waits for that fee and names the fallback after a failure.
    // A Manual one never goes through the fee.
    const productTypes = (over: Partial<Offer> = {}) =>
      offer({
        commission_store: 2.94,
        all_product_types: false,
        product_types: [
          { name: "Flights", pay_in: "cashback", commission_info: "1" },
          { name: "Hotels", pay_in: "cashback", commission_info: "2.94" },
        ],
        ...over,
      });

    it("given an Auto program while Fee Structure loads > then it waits for the fee and the product types keep their member rates", () => {
      renderSection(productTypes(), {
        open: false,
        feePending: true,
        feeIsFallback: true,
      });

      expect(shown("Default rate")).toBe("Loading the fee structure.");
      expect(shown("GoGoCash fee")).toBe("Auto · Loading the fee structure.");
      // The rows are member rates as stored, never worked through the fee.
      expect(screen.getByRole("row", { name: /Hotels/ }).textContent).toContain(
        "2.94%",
      );
      expect(screen.queryByText(/30%|4\.2%/)).toBeNull();
    });

    it("given an Auto program and Fee Structure failed > then it names the 30% fallback it was worked back with", () => {
      renderSection(productTypes(), {
        open: false,
        feeIsFallback: true,
        feeReadFailed: true,
      });

      expect(shown("Default rate")).toBe("4.2% at the 30% fallback fee");
      expect(shown("GoGoCash fee")).toBe(
        "Auto · Fee structure did not load, so 30% is used.",
      );
    });

    it("given a Manual program while Fee Structure loads or after it failed > then it is the top member rate as typed", () => {
      for (const fee of [
        { feePending: true, feeIsFallback: true },
        { feePending: false, feeIsFallback: true },
      ]) {
        renderSection(productTypes({ fee_mode: "manual" }), {
          open: false,
          ...fee,
        });
        expect(shown("Default rate")).toBe("2.94%");
        expect(shown("GoGoCash fee")).toBe("Manual");
        cleanup();
      }
    });
  });

  // #5525 review, L5: the 30% fallback stands in for three reasons, and the
  // section says the one that is true. A draft keeps the reason it opened
  // with, as it keeps the fee (#5512).
  describe("why the 30% fallback is used (#5525)", () => {
    const REASONS = [
      {
        state: "before Fee Structure answered",
        fee: { feePending: true },
        help: "Fee structure has not loaded, so 30% is used.",
        shown: "Auto · Loading the fee structure.",
      },
      {
        state: "after its read failed",
        fee: { feeReadFailed: true },
        help: "Fee structure did not load, so 30% is used.",
        shown: "Auto · Fee structure did not load, so 30% is used.",
      },
      {
        state: "after it answered with no usable fee",
        fee: {},
        help: "Fee structure has no usable fee, so 30% is used.",
        shown: "Auto · Fee structure has no usable fee, so 30% is used.",
      },
    ];

    it.each(REASONS)(
      "given the fallback $state > then the draft's help says so",
      ({ fee, help }) => {
        renderSection(offer(), { feeIsFallback: true, ...fee });

        expect(
          screen.getByLabelText("GoGoCash fee"),
        ).toHaveAccessibleDescription(help);
      },
    );

    it.each(REASONS)(
      "given the fallback $state > then the read view says so",
      ({ fee, shown: fees }) => {
        renderSection(offer(), { open: false, feeIsFallback: true, ...fee });

        expect(shown("GoGoCash fee")).toBe(fees);
      },
    );

    it("given a draft opened before Fee Structure answered and the read then failed > then its help keeps the reason it opened with", () => {
      const view = renderSection(offer(), {
        feeIsFallback: true,
        feePending: true,
      });

      view.feeStructureFails();
      expect(screen.getByLabelText("GoGoCash fee")).toHaveAccessibleDescription(
        "Fee structure has not loaded, so 30% is used.",
      );
    });
  });

  describe("the read view with no Default rate (#5527)", () => {
    it("given an Auto program with no stored member rate while Fee Structure loads > then the Default rate is a dash, not a wait", () => {
      renderSection(offer({ commission_store: null }), {
        open: false,
        feePending: true,
        feeIsFallback: true,
      });

      // Nothing is worked back through the fee, so nothing waits for it.
      expect(shown("Default rate")).toBe("—");
      expect(shown("GoGoCash fee")).toBe("Auto · Loading the fee structure.");
    });

    it("given an Auto program with no stored member rate and Fee Structure failed > then the Default rate is a dash with no fallback", () => {
      renderSection(offer({ commission_store: null }), {
        open: false,
        feeIsFallback: true,
      });

      expect(shown("Default rate")).toBe("—");
    });
  });
});
