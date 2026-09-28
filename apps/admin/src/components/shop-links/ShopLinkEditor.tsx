"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import Label from "@/components/form/Label";
import Input from "@/components/form/input/InputField";
import Switch from "@/components/form/switch/Switch";
import { ControlButton } from "@/components/ui/control/Control";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { ShopLink, ShopMarketplace } from "@/types/shopLinks";

import { CARD_CLASS, CardDescription, CardTitle } from "../brand/brandPageUi";
import {
  MARKETPLACES,
  MARKETPLACE_SITES,
  changedFields,
  countryName,
  draftFrom,
  draftProblem,
  emptyDraft,
  inputFromDraft,
  marketplaceLabel,
  type ShopLinkDraft,
} from "./shopLinkDisplay";

const SELECT_CLASS =
  "text-head-sm h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white";

const HELP_CLASS = "text-head-sm-desc mb-1.5 text-gray-600 dark:text-gray-400";

/**
 * Create or edit one shop. Every save is a real request (POST or PATCH of the
 * changed fields); the API re-checks every rule and its reason is shown as-is.
 */
export default function ShopLinkEditor({
  shop,
  countries,
  defaultMarketplace,
  defaultCountry,
  onSaved,
  onCancel,
}: {
  /** The shop being edited; omit to create one. */
  shop?: ShopLink;
  /** Countries this admin may add shops for. */
  countries: string[];
  defaultMarketplace: ShopMarketplace;
  defaultCountry: string;
  onSaved: (saved: ShopLink) => void;
  onCancel: () => void;
}) {
  const original = shop ? draftFrom(shop) : null;
  const [draft, setDraft] = useState<ShopLinkDraft>(
    () => original ?? emptyDraft(defaultMarketplace, defaultCountry),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (patch: Partial<ShopLinkDraft>) =>
    setDraft((d) => ({ ...d, ...patch }));

  const site = MARKETPLACE_SITES[draft.marketplace][draft.country];
  const marketplaceCountries = countries.filter(
    (c) => MARKETPLACE_SITES[draft.marketplace][c],
  );

  const programmes = useQuery({
    queryKey: ["shop-links", "programmes", draft.marketplace, draft.country],
    queryFn: () =>
      apiClient.getShopLinkProgrammes(draft.marketplace, draft.country),
    enabled: Boolean(site),
  });
  const options = programmes.data?.data ?? [];
  const current = shop?.programme;
  const showCurrent =
    current &&
    draft.offer_id === current.offer_id &&
    !options.some((o) => o.offer_id === current.offer_id);

  const save = async () => {
    const problem = draftProblem(draft);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    let request: Promise<ShopLink>;
    if (shop && original) {
      const patch = changedFields(draft, original);
      if (!Object.keys(patch).length) {
        setError("Nothing changed yet.");
        return;
      }
      request = apiClient.updateShopLink(shop.id, patch);
    } else {
      request = apiClient.createShopLink(inputFromDraft(draft));
    }
    setSaving(true);
    try {
      onSaved(await request);
    } catch (e) {
      setError(getApiErrorMessage(e, "Could not save the shop. Try again."));
    } finally {
      setSaving(false);
    }
  };

  const title = shop ? `Edit ${shop.shop_name}` : "New shop";

  return (
    <section className={CARD_CLASS} aria-label={title}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <CardTitle>{title}</CardTitle>
          <CardDescription>
            A shop inside {marketplaceLabel(draft.marketplace)}. Its link opens
            the shop itself, so an order there earns the direct commission. New
            shops start off; nothing shows in the app yet.
          </CardDescription>
        </div>
        <div className="flex gap-2">
          <ControlButton role="secondary" onClick={onCancel} disabled={saving}>
            Cancel
          </ControlButton>
          <ControlButton
            role="primary"
            onClick={() => void save()}
            disabled={saving}
          >
            {saving ? "Saving…" : shop ? "Save changes" : "Add shop"}
          </ControlButton>
        </div>
      </div>

      {error ? (
        <p
          role="alert"
          className="text-head-sm mt-4 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300"
        >
          {error}
        </p>
      ) : null}

      <div className="mt-5 grid gap-5 sm:grid-cols-2">
        <div>
          <Label htmlFor="shop-name" required>
            Shop name
          </Label>
          <Input
            id="shop-name"
            value={draft.shop_name}
            maxLength={120}
            onChange={(e) => set({ shop_name: e.target.value })}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="shop-marketplace" required>
              Brand
            </Label>
            <select
              id="shop-marketplace"
              className={SELECT_CLASS}
              value={draft.marketplace}
              onChange={(e) =>
                set({
                  marketplace: e.target.value as ShopMarketplace,
                  offer_id: "",
                })
              }
            >
              {MARKETPLACES.map((m) => (
                <option key={m.code} value={m.code}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="shop-country" required>
              Country
            </Label>
            <select
              id="shop-country"
              className={SELECT_CLASS}
              value={draft.country}
              onChange={(e) => set({ country: e.target.value, offer_id: "" })}
            >
              {marketplaceCountries.includes(draft.country) ? null : (
                <option value={draft.country}>{draft.country}</option>
              )}
              {marketplaceCountries.map((c) => (
                <option key={c} value={c}>
                  {countryName(c)}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="sm:col-span-2">
          <Label htmlFor="shop-url" required>
            Shop link
          </Label>
          <p className={HELP_CLASS}>
            The shop&apos;s own page on {site ?? "the marketplace"}
            {draft.marketplace === "shopee"
              ? `, e.g. https://${site ?? "shopee.co.th"}/shopname`
              : `, e.g. https://www.${site ?? "lazada.co.th"}/shop/shopname`}
            . Not a product page or a short link.
          </p>
          <Input
            id="shop-url"
            type="url"
            value={draft.shop_url}
            maxLength={500}
            onChange={(e) => set({ shop_url: e.target.value })}
          />
        </div>

        <div>
          <Label htmlFor="shop-programme" required>
            Programme
          </Label>
          <p className={HELP_CLASS}>
            The tracking link the shop uses, e.g. Shopee TH 5031.
          </p>
          <select
            id="shop-programme"
            className={SELECT_CLASS}
            value={draft.offer_id}
            disabled={programmes.isPending && Boolean(site)}
            onChange={(e) => set({ offer_id: e.target.value })}
          >
            <option value="">
              {programmes.isPending && site
                ? "Loading programmes…"
                : "Pick a programme"}
            </option>
            {showCurrent ? (
              <option value={current.offer_id}>{current.name}</option>
            ) : null}
            {options.map((o) => (
              <option key={o.offer_id} value={o.offer_id}>
                {o.name} · {o.partner}
                {o.state === "live" ? "" : ` (${o.state.replace(/_/g, " ")})`}
              </option>
            ))}
          </select>
          {programmes.isError ? (
            <p className="text-head-sm-desc mt-1 text-red-700 dark:text-red-300">
              {getApiErrorMessage(
                programmes.error,
                "The programmes could not be loaded.",
              )}
            </p>
          ) : programmes.isSuccess && options.length === 0 ? (
            <p className="text-head-sm-desc mt-1 text-amber-700 dark:text-amber-600">
              No programme for {marketplaceLabel(draft.marketplace)}{" "}
              {draft.country} lists {site} in its merchant domains yet. Add it
              on the programme page first.
            </p>
          ) : null}
        </div>

        <div>
          <Label htmlFor="shop-rate" required>
            Shop cashback rate (%)
          </Label>
          <p className={HELP_CLASS}>
            What customers get, e.g. 2.5. Up to 2 decimals.
          </p>
          <Input
            id="shop-rate"
            type="number"
            inputMode="decimal"
            min="0"
            max="100"
            step="0.01"
            value={draft.cashback_rate}
            onChange={(e) => set({ cashback_rate: e.target.value })}
          />
        </div>

        <div className="sm:col-span-2">
          <Label htmlFor="shop-logo" optional>
            Logo link
          </Label>
          <Input
            id="shop-logo"
            type="url"
            value={draft.logo_url}
            maxLength={500}
            onChange={(e) => set({ logo_url: e.target.value })}
          />
        </div>

        <div>
          <Label htmlFor="shop-xtra-from" optional>
            Xtra valid from
          </Label>
          <Input
            id="shop-xtra-from"
            type="date"
            value={draft.xtra_valid_from}
            onChange={(e) => set({ xtra_valid_from: e.target.value })}
          />
        </div>
        <div>
          <Label htmlFor="shop-xtra-until" optional>
            Xtra valid until
          </Label>
          <Input
            id="shop-xtra-until"
            type="date"
            value={draft.xtra_valid_until}
            onChange={(e) => set({ xtra_valid_until: e.target.value })}
          />
        </div>

        <div className="sm:col-span-2">
          <Switch
            label="On"
            ariaLabel="Shop on"
            checked={draft.enabled}
            onChange={(v) => set({ enabled: v })}
          />
        </div>
      </div>
    </section>
  );
}
