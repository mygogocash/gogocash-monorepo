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
  { open = true, upsizeOpen = false } = {},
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
  const section = (next: Offer) => (
    <CashbackSection
      offer={next}
      feePercent={30}
      feeIsFallback={false}
      edit={edit}
      upsizeOpen={upsizeOpen}
      onEditUpsize={vi.fn()}
    />
  );
  const view = render(section(program));
  /** The page's read of the program lands again with the draft still open. */
  const programReadAgain = (next: Offer) => view.rerender(section(next));
  return { onSaved, programReadAgain };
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

    it("given a Manual program switched to Auto > then the save sends fee_mode auto and partner x (1 - fee)", async () => {
      renderSection(offer({ fee_mode: "manual", commission_store: 3 }));

      await userEvent.selectOptions(
        screen.getByLabelText("GoGoCash fee"),
        "auto",
      );
      const partner = screen.getByLabelText("Partner rate");
      await userEvent.clear(partner);
      await userEvent.type(partner, "5");
      await save();

      const body = await savedBody();
      expect(body.get("fee_mode")).toBe("auto");
      expect(body.get("commission_store")).toBe("3.5");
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

    it("given a Manual program switched to Auto with no one partner percent > then the box is empty and the save asks for the partner rate", async () => {
      renderSection(
        offer({
          fee_mode: "manual",
          commission_store: 3,
          commissions: [{ Commission: "2%" }, { Commission: "8%" }],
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
  });
});
