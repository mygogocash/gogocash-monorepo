"use client";

/**
 * Add / Edit a marketplace shop (#4227 boards 1C / 1D). DetailPanel at 440px.
 * New shops start Off. A refused save keeps the form open with the server's
 * words.
 */

import { useQuery } from "@tanstack/react-query";

import { MARKETPLACE_SITES } from "@/components/shop-links/shopLinkDisplay";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { ShopMarketplace } from "@/types/shopLinks";

import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import {
  MARKETPLACE_PROGRAMMES_QUERY_KEY,
  MARKETPLACES,
  countryName,
  marketplaceLabel,
  type ShopLinkDraft,
} from "./marketplaceShopsModel";

export type ShopEditorProps = {
  open: boolean;
  mode: "add" | "edit";
  /** Edit title stays the shop's saved name so typing the field does not rename the dialog. */
  shopTitle?: string;
  draft: ShopLinkDraft;
  countries: readonly string[];
  canEdit: boolean;
  saving: boolean;
  saveError: string | null;
  onChange: (next: ShopLinkDraft) => void;
  onSave: () => void;
  onClose: () => void;
};

/**
 * Roomy 440px panel: name, marketplace, country, shop link, programme, rate,
 * logo, extra-rate dates, On.
 */
export default function ShopEditor({
  open,
  mode,
  shopTitle,
  draft,
  countries,
  canEdit,
  saving,
  saveError,
  onChange,
  onSave,
  onClose,
}: ShopEditorProps) {
  const site = MARKETPLACE_SITES[draft.marketplace][draft.country];
  const marketplaceCountries = countries.filter(
    (code) => MARKETPLACE_SITES[draft.marketplace][code],
  );

  const programmes = useQuery({
    queryKey: [
      ...MARKETPLACE_PROGRAMMES_QUERY_KEY,
      draft.marketplace,
      draft.country,
    ],
    queryFn: () =>
      apiClient.getShopLinkProgrammes(draft.marketplace, draft.country),
    enabled: open && Boolean(site),
    retry: false,
  });
  const options = programmes.data?.data ?? [];

  if (!open) return null;

  const title =
    mode === "add"
      ? "Add a shop"
      : shopTitle?.trim() || draft.shop_name.trim() || "Edit shop";

  function patch(partial: Partial<ShopLinkDraft>) {
    onChange({ ...draft, ...partial });
  }

  const programmeOptions = [
    {
      value: "",
      label: programmes.isPending ? "Loading programmes…" : "Pick a programme",
    },
    ...options.map((option) => ({
      value: option.offer_id,
      label: `${option.name} · ${option.partner}${
        option.state === "live" ? "" : ` (${option.state.replace(/_/g, " ")})`
      }`,
    })),
  ];

  return (
    <DetailPanel
      open={open}
      density="roomy"
      title={title}
      recordId={mode === "edit" ? draft.shop_name : "new-shop"}
      onClose={onClose}
      closeLabel="Close shop"
      footer={
        canEdit ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="md"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              size="md"
              onClick={onSave}
              disabled={saving}
            >
              {saving ? "Saving…" : mode === "add" ? "Add shop" : "Save"}
            </Button>
          </div>
        ) : undefined
      }
    >
      {saveError ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {saveError}
        </p>
      ) : null}

      <DetailPanelSection title="Shop">
        <FormField
          label="Shop name"
          value={draft.shop_name}
          maxLength={120}
          disabled={!canEdit}
          onChange={(event) => patch({ shop_name: event.target.value })}
        />
        <FormField
          as="select"
          label="Marketplace"
          value={draft.marketplace}
          disabled={!canEdit}
          options={MARKETPLACES.map((row) => ({
            value: row.code,
            label: row.label,
          }))}
          onChange={(event) =>
            patch({
              marketplace: event.target.value as ShopMarketplace,
              offer_id: "",
            })
          }
        />
        <FormField
          as="select"
          label="Country"
          value={draft.country}
          disabled={!canEdit}
          options={marketplaceCountries.map((code) => ({
            value: code,
            label: countryName(code),
          }))}
          onChange={(event) =>
            patch({ country: event.target.value, offer_id: "" })
          }
        />
        <FormField
          label="Shop link"
          type="url"
          value={draft.shop_url}
          maxLength={500}
          disabled={!canEdit}
          help={
            draft.marketplace === "shopee"
              ? `The shop's own page, e.g. https://${site ?? "shopee.co.th"}/shopname — not a product page.`
              : `The shop's own page, e.g. https://www.${site ?? "lazada.co.th"}/shop/shopname — not a product page.`
          }
          onChange={(event) => patch({ shop_url: event.target.value })}
        />
      </DetailPanelSection>

      <DetailPanelSection title="Cashback">
        <FormField
          as="select"
          label="Programme"
          value={draft.offer_id}
          disabled={!canEdit || (programmes.isPending && Boolean(site))}
          options={programmeOptions}
          help={`The tracking programme for ${marketplaceLabel(draft.marketplace)} ${draft.country}.`}
          onChange={(event) => patch({ offer_id: event.target.value })}
        />
        {programmes.isError ? (
          <p className="text-ggc-caption text-ggc-danger m-0">
            {getApiErrorMessage(
              programmes.error,
              "The programmes could not be loaded.",
            )}
          </p>
        ) : null}
        <FormField
          label="Cashback rate (%)"
          type="number"
          inputMode="decimal"
          min={0}
          max={100}
          step="0.01"
          value={draft.cashback_rate}
          disabled={!canEdit}
          help="What customers get, e.g. 2.5. Up to 2 decimals."
          onChange={(event) => patch({ cashback_rate: event.target.value })}
        />
        <FormField
          label="Logo link"
          optional
          type="url"
          value={draft.logo_url}
          maxLength={500}
          disabled={!canEdit}
          onChange={(event) => patch({ logo_url: event.target.value })}
        />
      </DetailPanelSection>

      <DetailPanelSection title="Extra rate dates">
        <FormField
          label="Extra rate from"
          optional
          type="date"
          value={draft.xtra_valid_from}
          disabled={!canEdit}
          onChange={(event) => patch({ xtra_valid_from: event.target.value })}
        />
        <FormField
          label="Extra rate until"
          optional
          type="date"
          value={draft.xtra_valid_until}
          disabled={!canEdit}
          onChange={(event) => patch({ xtra_valid_until: event.target.value })}
        />
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          When the extra rate ends, the shop stays on at its normal rate.
        </p>
      </DetailPanelSection>

      <DetailPanelSection title="On">
        <label className="font-ggc text-ggc-body text-ggc-ink flex items-start gap-2">
          <input
            type="checkbox"
            className="accent-ggc-accent mt-px size-4.5 shrink-0 cursor-pointer disabled:cursor-not-allowed"
            checked={draft.enabled}
            disabled={!canEdit}
            aria-label="On"
            onChange={(event) => patch({ enabled: event.target.checked })}
          />
          <span>
            {mode === "add"
              ? "New shops start off. Turn on when the link is ready."
              : "Shop is on for customers"}
          </span>
        </label>
      </DetailPanelSection>
    </DetailPanel>
  );
}
