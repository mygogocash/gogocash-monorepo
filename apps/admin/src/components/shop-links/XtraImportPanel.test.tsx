// @vitest-environment happy-dom
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { XtraImportPreview } from "@/types/shopLinks";

const mocks = vi.hoisted(() => ({
  previewXtraImport: vi.fn(),
  applyXtraImport: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    previewXtraImport: mocks.previewXtraImport,
    applyXtraImport: mocks.applyXtraImport,
  },
}));

import XtraImportPanel from "./XtraImportPanel";

const HASH = "b".repeat(64);

function previewOf(
  overrides: Partial<XtraImportPreview> = {},
): XtraImportPreview {
  return {
    country: "TH",
    counts: { create: 1, update: 1, skip: 2 },
    skipped_by_reason: { admin_edited: 1, invalid_link: 1 },
    create: [
      {
        involve_shop_id: 1001,
        shop_name: "Alpha Mall Store",
        shop_url: "https://shopee.co.th/alpha",
        cashback_rate: 1.5,
        xtra_valid_until: "2026-12-31T23:59:59.000Z",
      },
    ],
    update: [
      {
        id: "s2",
        involve_shop_id: 1002,
        shop_name: "Beta Store",
        fields: ["cashback_rate", "xtra_valid_until"],
      },
    ],
    skip: [
      {
        involve_shop_id: 1003,
        shop_name: "Gamma Store",
        reason: "admin_edited",
        detail: "An admin edited this shop after it was imported.",
      },
      {
        involve_shop_id: 1004,
        shop_name: "Delta Store",
        reason: "invalid_link",
        detail: "This is a product page.",
      },
    ],
    truncated: false,
    plan_hash: HASH,
    ...overrides,
  };
}

function renderPanel(overrides: { countries?: string[] } = {}) {
  const onImported = vi.fn();
  const onClose = vi.fn();
  render(
    createElement(XtraImportPanel, {
      countries: overrides.countries ?? ["TH", "VN"],
      defaultCountry: "TH",
      onImported,
      onClose,
    }),
  );
  return { onImported, onClose };
}

describe("XtraImportPanel (#2835)", () => {
  beforeEach(() => {
    mocks.previewXtraImport.mockReset();
    mocks.applyXtraImport.mockReset();
  });

  afterEach(() => cleanup());

  it("writes nothing until a preview is confirmed", async () => {
    renderPanel();

    expect(mocks.previewXtraImport).not.toHaveBeenCalled();
    expect(mocks.applyXtraImport).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^Import \d/ })).toBeNull();
  });

  it("previews what will be added, updated and skipped, with the reason for each skip", async () => {
    mocks.previewXtraImport.mockResolvedValue(previewOf());
    const user = userEvent.setup();
    renderPanel();

    await user.selectOptions(
      screen.getByRole("combobox", { name: "Import country" }),
      "VN",
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Import country" }),
      "TH",
    );
    await user.click(screen.getByRole("button", { name: "Preview import" }));

    expect(mocks.previewXtraImport).toHaveBeenCalledWith("TH");
    expect(
      await screen.findByText(
        "Shopee Thailand: 1 to add · 1 to update · 2 skipped",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Alpha Mall Store · 1\.50% · shopee\.co\.th\/alpha/),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Beta Store: cashback, Xtra end"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Gamma Store: Edited by an admin after import\. An admin edited this shop after it was imported\./,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Delta Store: Link is not a shop page\./),
    ).toBeInTheDocument();
    expect(mocks.applyXtraImport).not.toHaveBeenCalled();
  });

  it("imports exactly the previewed plan on confirm", async () => {
    mocks.previewXtraImport.mockResolvedValue(previewOf());
    const result = {
      country: "TH",
      created: 1,
      updated: 1,
      skipped: 2,
      plan_hash: HASH,
    };
    mocks.applyXtraImport.mockResolvedValue(result);
    const user = userEvent.setup();
    const { onImported } = renderPanel();

    await user.click(screen.getByRole("button", { name: "Preview import" }));
    await user.click(
      await screen.findByRole("button", { name: "Import 2 shops" }),
    );

    expect(mocks.applyXtraImport).toHaveBeenCalledWith("TH", HASH);
    expect(onImported).toHaveBeenCalledWith(result);
  });

  it("given the plan changed since the preview > shows the API reason and asks for a fresh preview", async () => {
    mocks.previewXtraImport.mockResolvedValue(previewOf());
    mocks.applyXtraImport.mockRejectedValue({
      response: {
        status: 409,
        data: {
          message:
            "The Xtra shops or the shop list changed since the preview. Preview again before importing.",
        },
      },
    });
    const user = userEvent.setup();
    const { onImported } = renderPanel();

    await user.click(screen.getByRole("button", { name: "Preview import" }));
    await user.click(
      await screen.findByRole("button", { name: "Import 2 shops" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "changed since the preview",
    );
    expect(screen.queryByRole("button", { name: /^Import \d/ })).toBeNull();
    expect(onImported).not.toHaveBeenCalled();
  });

  it("given nothing to add or update > does not offer an import", async () => {
    mocks.previewXtraImport.mockResolvedValue(
      previewOf({
        counts: { create: 0, update: 0, skip: 1 },
        create: [],
        update: [],
        skip: [
          {
            involve_shop_id: 1001,
            shop_name: "Alpha Mall Store",
            reason: "unchanged",
            detail: "Already up to date.",
          },
        ],
        skipped_by_reason: { unchanged: 1 },
      }),
    );
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole("button", { name: "Preview import" }));

    expect(
      await screen.findByRole("button", { name: "Nothing to import" }),
    ).toBeDisabled();
  });

  it("given the preview fails > shows the API reason", async () => {
    mocks.previewXtraImport.mockRejectedValue({
      response: { status: 403, data: { message: "Outside your countries." } },
    });
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole("button", { name: "Preview import" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Outside your countries.",
    );
  });
});
