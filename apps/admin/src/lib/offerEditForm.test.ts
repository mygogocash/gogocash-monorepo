import { describe, expect, it } from "vitest";

import { offerToEditForm } from "./offerEditForm";
import type { Offer } from "@/types/api";

describe("offerToEditForm", () => {
  it("prefills a synced draft from the partner name without publishing it", () => {
    const draft = {
      _id: "draft",
      partner_display_name: "Big C (TH)",
      disabled: true,
      status: "pending_review",
    } as unknown as Offer;
    expect(offerToEditForm(draft)).toMatchObject({
      offer_name_display: "Big C (TH)",
      disabled: true,
    });
    expect(draft).not.toHaveProperty("offer_name_display");
  });

  it("seeds a safe empty string when every name is missing", () => {
    expect(offerToEditForm({ _id: "draft" } as Offer).offer_name_display).toBe(
      "",
    );
  });

  it("seeds competitor_rates from the offer, defaulting to []", () => {
    const withRates = offerToEditForm({
      _id: "offer-rates",
      offer_name: "Shopee",
      competitor_rates: [
        {
          platform: "shopback",
          net_rate_percent: 8,
          as_of: "2026-08-31",
          caveat: "in_app_only",
        },
      ],
    } as unknown as Offer);
    expect(withRates.competitor_rates).toEqual([
      {
        platform: "shopback",
        net_rate_percent: 8,
        as_of: "2026-08-31",
        caveat: "in_app_only",
      },
    ]);

    const empty = offerToEditForm({
      _id: "offer-empty-rates",
      offer_name: "Shopee",
    } as unknown as Offer);
    expect(empty.competitor_rates).toEqual([]);
  });

  it("maps offer fields into the edit form shape", () => {
    const offer = {
      _id: "offer-1",
      offer_name: "Partner Name",
      offer_name_display: "Display Name",
      lookup_value: "display_th",
      disabled: true,
      extra_store: true,
      is_platform: true,
      product_types: [],
    } as unknown as Offer;

    const form = offerToEditForm(offer);
    expect(form.id).toBe("offer-1");
    expect(form.offer_name_display).toBe("Display Name");
    expect(form.lookup_value).toBe("display_th");
    expect(form.disabled).toBe(true);
    expect(form.extra_store).toBe(true);
    expect(form.is_platform).toBe(true);
  });

  // #503 PR-B — is_platform seeds the edit form; absent legacy docs default false.
  it("defaults is_platform to false when the offer omits it", () => {
    const form = offerToEditForm({
      _id: "offer-no-platform",
      offer_name: "Partner",
      product_types: [],
    } as unknown as Offer);
    expect(form.is_platform).toBe(false);
  });

  // #428 — real API stores rows on singular `product_type`.
  it("seeds product_types from API product_type when plural key is absent", () => {
    const form = offerToEditForm({
      _id: "offer-pt",
      offer_name: "Partner",
      product_type: [
        {
          name: "Fashion",
          pay_in: "cashback",
          commission_info: "5.6",
        },
      ],
      all_product_types: false,
    } as unknown as Offer);

    expect(form.all_product_types).toBe(false);
    expect(form.product_types).toEqual([
      expect.objectContaining({
        name: "Fashion",
        commission_info: "5.6",
      }),
    ]);
  });

  it("infers all_product_types=false from legacy product_type rows when flag is absent", () => {
    const form = offerToEditForm({
      _id: "offer-legacy-rows",
      offer_name: "Partner",
      product_type: [
        { name: "Fashion", pay_in: "cashback", commission_info: "4" },
      ],
    } as unknown as Offer);

    expect(form.all_product_types).toBe(false);
    expect(form.product_types).toHaveLength(1);
  });

  it("defaults all_product_types=true when neither flag nor rows exist", () => {
    const form = offerToEditForm({
      _id: "offer-empty",
      offer_name: "Partner",
    } as unknown as Offer);

    expect(form.all_product_types).toBe(true);
    expect(form.product_types).toEqual([]);
  });

  it("seeds tracking period from the offer, defaulting to auto with null days", () => {
    const manual = offerToEditForm({
      _id: "offer-1",
      offer_name: "Partner Name",
      tracking_period_mode: "manual",
      tracking_days: 7,
      confirm_days: 45,
      product_types: [],
    } as unknown as Offer);
    expect(manual.tracking_period_mode).toBe("manual");
    expect(manual.tracking_days).toBe(7);
    expect(manual.confirm_days).toBe(45);

    const legacy = offerToEditForm({
      _id: "offer-2",
      offer_name: "Legacy",
      product_types: [],
    } as unknown as Offer);
    expect(legacy.tracking_period_mode).toBe("auto");
    expect(legacy.tracking_days).toBeNull();
    expect(legacy.confirm_days).toBeNull();
  });

  it("seeds flow_type and subtitles from raw fields when present, defaulting to three_step with null subtitles", () => {
    const twoStep = offerToEditForm({
      _id: "offer-5",
      offer_name: "Two Step Brand",
      product_types: [],
      tracking_period_mode: "manual",
      tracking_days: 7,
      confirm_days: 45,
      flow_type: "two_step",
      tracking_subtitle: "after the return window closes",
      confirm_subtitle: "once the store approves",
    } as unknown as Offer);
    expect(twoStep.flow_type).toBe("two_step");
    expect(twoStep.tracking_subtitle).toBe("after the return window closes");
    expect(twoStep.confirm_subtitle).toBe("once the store approves");

    const legacy = offerToEditForm({
      _id: "offer-6",
      offer_name: "Legacy",
      product_types: [],
      tracking_period_mode: "auto",
    } as unknown as Offer);
    expect(legacy.flow_type).toBe("three_step");
    expect(legacy.tracking_subtitle).toBeNull();
    expect(legacy.confirm_subtitle).toBeNull();
  });

  it("seeds flow_type and subtitles from the derived tracking_period when raw fields are stripped", () => {
    const fromPublicDetail = offerToEditForm({
      _id: "offer-7",
      offer_name: "Two Step Brand",
      product_types: [],
      tracking_period: {
        tracking_days: 7,
        confirm_days: 45,
        source: "manual",
        flow_type: "two_step",
        tracking_subtitle: "after the return window closes",
        confirm_subtitle: "once the store approves",
      },
    } as unknown as Offer);
    expect(fromPublicDetail.flow_type).toBe("two_step");
    expect(fromPublicDetail.tracking_subtitle).toBe(
      "after the return window closes",
    );
    expect(fromPublicDetail.confirm_subtitle).toBe("once the store approves");
  });

  it("seeds default-equal subtitles from the derived object as null, so an unrelated save cannot pin the live default into storage", () => {
    // PR #282 review (MEDIUM): the public-detail resolver ALWAYS returns
    // subtitle strings — for never-customized offers they equal the live
    // defaults. Seeding those literals into the form meant any tracking-period
    // save persisted the default text verbatim, decoupling the offer from
    // future default-copy changes. Default-equal captions must seed as null
    // (saved as an explicit clear, which resolves to the live default).
    const neverCustomized = offerToEditForm({
      _id: "offer-8",
      offer_name: "Untouched Brand",
      product_types: [],
      tracking_period: {
        tracking_days: 30,
        confirm_days: 60,
        source: "partner",
        flow_type: "three_step",
        tracking_subtitle: "from the following month",
        confirm_subtitle: "after validation",
      },
    } as unknown as Offer);
    expect(neverCustomized.tracking_subtitle).toBeNull();
    expect(neverCustomized.confirm_subtitle).toBeNull();
  });

  it("reconstructs a manual config from the derived tracking_period when raw fields are stripped (public detail route)", () => {
    // /brands/[id] loads offers via the PUBLIC GET /offer/:id, which strips
    // tracking_period_mode/tracking_days/confirm_days and attaches the derived
    // object. Without this reconstruction a stored manual config seeded as
    // "auto" and a routine Edit → Save silently flipped the brand back.
    const fromPublicDetail = offerToEditForm({
      _id: "offer-3",
      offer_name: "Manual Brand",
      product_types: [],
      tracking_period: { tracking_days: 7, confirm_days: 45, source: "manual" },
    } as unknown as Offer);
    expect(fromPublicDetail.tracking_period_mode).toBe("manual");
    expect(fromPublicDetail.tracking_days).toBe(7);
    expect(fromPublicDetail.confirm_days).toBe(45);

    const autoFromPartner = offerToEditForm({
      _id: "offer-4",
      offer_name: "Auto Brand",
      product_types: [],
      tracking_period: {
        tracking_days: 30,
        confirm_days: 60,
        source: "partner",
      },
    } as unknown as Offer);
    expect(autoFromPartner.tracking_period_mode).toBe("auto");
    expect(autoFromPartner.tracking_days).toBeNull();
    expect(autoFromPartner.confirm_days).toBeNull();
  });
});
