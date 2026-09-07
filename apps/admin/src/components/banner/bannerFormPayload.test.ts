import { describe, expect, it } from "vitest";
import type { BannerRequestForm } from "@/types/banner";
import {
  buildBannerClearSlotFormData,
  buildBannerSlotFormData,
  buildBannerSlotFormState,
} from "./bannerFormPayload";

const baseForm: BannerRequestForm = {
  id: "1",
  image_1: null,
  image_2: null,
  image_3: null,
  image_4: null,
  image_5: null,
  link_1: "",
  link_2: "",
  link_3: "",
  link_4: "",
  link_5: "",
  link_kind_1: "external",
  link_kind_2: "external",
  link_kind_3: "external",
  link_kind_4: "external",
  link_kind_5: "external",
  enabled_1: true,
  enabled_2: true,
  enabled_3: true,
  enabled_4: true,
  enabled_5: true,
  start_date_1: "",
  start_date_2: "",
  start_date_3: "",
  start_date_4: "",
  start_date_5: "",
  end_date_1: "",
  end_date_2: "",
  end_date_3: "",
  end_date_4: "",
  end_date_5: "",
  end_forever_1: true,
  end_forever_2: true,
  end_forever_3: true,
  end_forever_4: true,
  end_forever_5: true,
};

describe("buildBannerSlotFormState", () => {
  it("given no banner doc yet > then returns empty defaults for the requested slot", () => {
    const form = buildBannerSlotFormState(null, 2);

    expect(form.id).toBe("2");
    expect(form.image_2).toBeNull();
    expect(form.link_2).toBe("");
    expect(form.enabled_2).toBe(true);
    expect(form.end_forever_2).toBe(true);
  });

  it("given existing banner data > then hydrates slot fields for editing", () => {
    const form = buildBannerSlotFormState(
      {
        image_1: "hero-1",
        image_2: null,
        image_3: null,
        image_4: null,
        image_5: null,
        link_1: "/promo",
        link_2: "",
        link_3: "",
        link_4: "",
        link_5: "",
        end_date_1: "2026-12-31",
      },
      1,
    );

    expect(form.id).toBe("1");
    expect(form.image_1).toBe("hero-1");
    expect(form.link_1).toBe("/promo");
    expect(form.end_date_1).toBe("2026-12-31");
    expect(form.end_forever_1).toBe(false);
  });

  /*
   * #1412 follow-up — the reported bug: pick "Specific brand", save, reopen,
   * and the modal was back on "Paste outside link" because the discriminator
   * never made it into the form state.
   */
  it("given a slot saved as an in-app destination > then it reopens on the app mode", () => {
    const form = buildBannerSlotFormState(
      {
        image_1: null,
        image_2: null,
        image_3: null,
        image_4: null,
        image_5: null,
        link_1: "",
        link_2: "",
        link_3: "",
        link_4: "",
        link_5: "shop:6512ab34cd56ef7890123456",
        link_kind_5: "app",
      },
      5,
    );

    expect(form.link_kind_5).toBe("app");
    expect(form.link_5).toBe("shop:6512ab34cd56ef7890123456");
  });

  it("given a banner saved before the discriminator existed > then it reads as external", () => {
    const form = buildBannerSlotFormState(
      {
        image_1: null,
        image_2: null,
        image_3: null,
        image_4: null,
        image_5: null,
        link_1: "https://example.com/promo",
        link_2: "",
        link_3: "",
        link_4: "",
        link_5: "",
      },
      1,
    );

    expect(form.link_kind_1).toBe("external");
  });

  it("given no banner doc yet > then every slot defaults to external", () => {
    const form = buildBannerSlotFormState(null, 1);

    expect(form.link_kind_1).toBe("external");
    expect(form.link_kind_5).toBe("external");
  });

  it("treats whitespace-only dates as forever across every banner slot", () => {
    const form = buildBannerSlotFormState(
      {
        image_1: null,
        image_2: null,
        image_3: null,
        image_4: null,
        image_5: null,
        link_1: "",
        link_2: "",
        link_3: "",
        link_4: "",
        link_5: "",
        end_date_1: "  ",
        end_date_2: "\t",
        end_date_3: "\n",
        end_date_4: "",
        end_date_5: "  \t ",
      },
      5,
    );

    expect([
      form.end_forever_1,
      form.end_forever_2,
      form.end_forever_3,
      form.end_forever_4,
      form.end_forever_5,
    ]).toEqual([true, true, true, true, true]);
  });
});

describe("buildBannerSlotFormData", () => {
  it("given an edited slot set to forever > then submits a blank end date to clear existing schedule", () => {
    const payload = buildBannerSlotFormData({
      ...baseForm,
      end_date_1: "2026-06-01",
      end_forever_1: true,
      link_1: "/quest",
    });

    expect(payload?.get("link_1")).toBe("/quest");
    expect(payload?.get("end_date_1")).toBe("");
  });

  it("given a cleared start date > then submits blank start date instead of omitting it", () => {
    const payload = buildBannerSlotFormData({
      ...baseForm,
      start_date_1: "",
      end_forever_1: false,
      end_date_1: "2026-07-31",
    });

    expect(payload?.get("start_date_1")).toBe("");
    expect(payload?.get("end_date_1")).toBe("2026-07-31");
  });

  it("given an in-app destination > then sends the app discriminator", () => {
    const payload = buildBannerSlotFormData({
      ...baseForm,
      link_1: "shop:6512ab34cd56ef7890123456",
      link_kind_1: "app",
    });

    expect(payload?.get("link_1")).toBe("shop:6512ab34cd56ef7890123456");
    expect(payload?.get("link_kind_1")).toBe("app");
  });

  it("given a slot switched back to a pasted URL > then external is sent explicitly", () => {
    // Sending nothing would leave a previously-saved `app` kind in place on the
    // stored document, and the app would try to route to a URL.
    const payload = buildBannerSlotFormData({
      ...baseForm,
      link_1: "https://example.com/promo",
      link_kind_1: "external",
    });

    expect(payload?.get("link_kind_1")).toBe("external");
  });

  it("given another slot is being edited > then only sends that slot keys", () => {
    const payload = buildBannerSlotFormData({
      ...baseForm,
      id: "3",
      link_3: "/slot-3",
      start_date_3: "2026-07-01",
      end_forever_3: false,
      end_date_3: "2026-07-31",
    });

    expect(payload?.get("link_3")).toBe("/slot-3");
    expect(payload?.get("start_date_3")).toBe("2026-07-01");
    expect(payload?.get("end_date_3")).toBe("2026-07-31");
    expect(payload?.has("link_1")).toBe(false);
    expect(payload?.has("end_date_1")).toBe(false);
  });
});

describe("buildBannerClearSlotFormData", () => {
  it("given slot 2 > then submits empty link, disabled, and clear_image flag", () => {
    const payload = buildBannerClearSlotFormData(2);

    expect(payload.get("link_2")).toBe("");
    expect(payload.get("enabled_2")).toBe("false");
    expect(payload.get("start_date_2")).toBe("");
    expect(payload.get("end_date_2")).toBe("");
    expect(payload.get("clear_image_2")).toBe("true");
    expect(payload.has("link_1")).toBe(false);
  });
});
