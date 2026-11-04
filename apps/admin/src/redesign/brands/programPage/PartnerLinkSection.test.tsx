// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Offer } from "@/types/api";

vi.mock("@/lib/axios/client", () => ({
  default: { patch: vi.fn(), get: vi.fn() },
  fetcher: vi.fn(),
}));

import PartnerLinkSection from "./PartnerLinkSection";

/*
 * #5522: the tracking model is `commission_tracking` (CPS, CPA...), the field
 * every partner mapper fills and the classic pages label "Tracking model".
 * `tracking_type` is only ever "link". The GoGoCash app link is the stored
 * `app_deeplink` (written on save and by the Commission page), else the
 * suggested link; never `commission_tracking`.
 */

function offer(overrides: Partial<Record<keyof Offer, unknown>> = {}): Offer {
  return {
    _id: "66f1c2a9e4b07d3a1c5e8f99",
    offer_id: 9001,
    offer_name: "Shopee TH - CPS",
    tracking_link: "https://invl.me/cl000099",
    lookup_value: "shopee_th",
    countries: "Thailand",
    currency: "THB",
    categories: "Marketplace",
    commissions: [{ Commission: "10%" }],
    commission_store: 7,
    commission_tracking: "CPS",
    tracking_type: "link",
    source: "involve",
    ...overrides,
  } as unknown as Offer;
}

function renderSection(program: Offer) {
  render(
    <PartnerLinkSection
      offer={program}
      edit={{
        canEdit: true,
        open: false,
        blocked: false,
        onEdit: vi.fn(),
        onClose: vi.fn(),
        onSaved: vi.fn(),
      }}
    />,
  );
}

/** The value drawn next to a label in the section's KeyValueList. */
function valueOf(label: string): string {
  const term = screen.getByText(label, { selector: "dt" });
  return term.nextElementSibling?.textContent ?? "";
}

afterEach(() => {
  cleanup();
});

describe("PartnerLinkSection: the partner's fields (#5522)", () => {
  it("shows the tracking model from commission_tracking, never tracking_type's 'link'", () => {
    renderSection(offer());

    expect(valueOf("Tracking model")).toBe("CPS");
  });

  it("shows a dash when the partner gave no tracking model", () => {
    renderSection(offer({ commission_tracking: "" }));

    expect(valueOf("Tracking model")).toBe("—");
  });

  it("shows the stored app link, never the tracking model", () => {
    const stored = "https://gogocash.app/open?offer=9001&store=global";
    renderSection(offer({ app_deeplink: stored }));

    expect(valueOf("GoGoCash app link")).toBe(stored);
    expect(screen.getByRole("button", { name: "Copy app link" })).toBeTruthy();
  });

  it("with no stored app link, shows the suggested link rather than 'CPS'", () => {
    renderSection(offer({ app_deeplink: undefined }));

    const shown = valueOf("GoGoCash app link");
    expect(shown).not.toBe("CPS");
    expect(shown).not.toBe("");
  });
});
