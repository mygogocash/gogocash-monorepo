"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import Input from "@/components/form/input/InputField";
import Switch from "@/components/form/switch/Switch";
import { ControlButton } from "@/components/ui/control/Control";
import { fetcher } from "@/lib/axios/client";
import type { OfferDisplayTags } from "@/types/api";
import type { ResCategoryList } from "@/types/category";
import type { BrandPageInfoInput, BrandPageView } from "@/types/brandPages";

import {
  CARD_CLASS,
  CardDescription,
  CardTitle,
  Chip,
  Field,
  saveErrorMessage,
} from "./brandPageUi";

type Draft = Required<BrandPageInfoInput> & {
  offer_display_tags: OfferDisplayTags;
};

function draftFrom(page: BrandPageView): Draft {
  return {
    name: page.info.name,
    slug: page.brand.slug ?? "",
    top_brands: page.info.top_brands,
    platform: page.info.platform,
    offer_display_tags: { ...page.info.offer_display_tags },
  };
}

/**
 * What a save sends. Brand info is copied to every link, so once anything
 * changed, name, platform and tags go together and every link ends up the
 * same. Top Brands only goes when it changed: re-sending it could give a
 * Top Brands slot to a link that never had one. Slug (#3980) is on the brand
 * document, sent only when it changed. Nothing changed: nothing.
 */
function changedInfo(draft: Draft, before: Draft): BrandPageInfoInput {
  const name = draft.name.trim();
  const slug = draft.slug.trim();
  const topBrandsChanged = draft.top_brands !== before.top_brands;
  const slugChanged = slug !== before.slug.trim();
  const infoChanged =
    name !== before.name.trim() ||
    draft.platform !== before.platform ||
    JSON.stringify(draft.offer_display_tags) !==
      JSON.stringify(before.offer_display_tags);
  return {
    ...(infoChanged
      ? {
          name,
          platform: draft.platform,
          offer_display_tags: draft.offer_display_tags,
        }
      : {}),
    ...(slugChanged ? { slug } : {}),
    ...(topBrandsChanged ? { top_brands: draft.top_brands } : {}),
  };
}

function tagChips(tags: OfferDisplayTags, category: string): string[] {
  const chips: string[] = [];
  if (tags.brand_category_enabled) {
    chips.push(
      tags.brand_category_label.trim() || category || "Brand category",
    );
  }
  if (tags.extra_cashback_tag) chips.push("Extra cashback");
  if (tags.grab_coupon_tag) chips.push("Grab Coupon");
  if (tags.expire_in_days_enabled && tags.expire_in_days != null) {
    chips.push(`Expire in ${tags.expire_in_days} days`);
  }
  return chips;
}

function SwitchRow({
  label,
  help,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  help: string;
  checked: boolean;
  disabled?: boolean;
  onChange?: (checked: boolean) => void;
}) {
  return (
    <div className="flex min-w-0 items-start gap-3 sm:max-w-sm">
      <Switch
        label=""
        ariaLabel={label}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
      <div className="min-w-0">
        <p className="text-head-sm font-medium text-gray-800 dark:text-gray-300">
          {label}
        </p>
        <p className="text-head-sm-desc mt-0.5 text-gray-600 dark:text-gray-400">
          {help}
        </p>
      </div>
    </div>
  );
}

/**
 * Brand info is set once for this brand in this country and copied into every
 * programme below, so the app shows the same thing whichever programme it uses.
 */
export default function BrandInfoCard({
  page,
  onSave,
  canEdit,
  outsideMarkets = false,
}: {
  page: BrandPageView;
  onSave: (input: BrandPageInfoInput) => Promise<void>;
  /**
   * #2890: the save is Super Admin only on the API, and only for an admin
   * whose markets cover every link of the brand. False hides Edit.
   */
  canEdit: boolean;
  /**
   * #2890: the role allows the save but this admin's markets do not cover
   * every link (`can_edit_info` false), so the note says that instead.
   */
  outsideMarkets?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Draft>(() => draftFrom(page));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data: categories = [], isPending: categoriesPending } = useQuery<
    ResCategoryList[]
  >({
    queryKey: ["getCategory", "form-offer-policy"],
    queryFn: () => fetcher("/offer/admin/category/list"),
    staleTime: 60_000,
    enabled: editing,
  });
  const categoryNames = [
    ...new Set(categories.map((c) => c.name.trim()).filter(Boolean)),
  ].sort((a, b) => a.localeCompare(b));

  const tags = draft.offer_display_tags;
  const setTags = (next: Partial<OfferDisplayTags>) =>
    setDraft((d) => ({
      ...d,
      offer_display_tags: { ...d.offer_display_tags, ...next },
    }));

  const begin = () => {
    setDraft(draftFrom(page));
    setError(null);
    setEditing(true);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const changes = changedInfo(draft, draftFrom(page));
      if (Object.keys(changes).length) await onSave(changes);
      setEditing(false);
    } catch (e) {
      setError(saveErrorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const shown = editing ? draft : draftFrom(page);
  const chips = tagChips(page.info.offer_display_tags, page.info.category);

  return (
    <section className={CARD_CLASS}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <CardTitle>Brand info</CardTitle>
          <CardDescription>
            Set once for {page.brand.name} and copied to every link, in every
            country. It is the brand&apos;s identity.
          </CardDescription>
        </div>
        {editing ? (
          <div className="flex gap-2">
            <ControlButton
              role="secondary"
              onClick={() => setEditing(false)}
              disabled={saving}
            >
              Cancel
            </ControlButton>
            <ControlButton
              role="primary"
              onClick={() => void save()}
              disabled={saving}
            >
              {saving ? "Saving…" : "Save changes"}
            </ControlButton>
          </div>
        ) : canEdit ? (
          <ControlButton role="secondary" onClick={begin}>
            Edit
          </ControlButton>
        ) : (
          <p className="text-head-sm text-gray-600 dark:text-gray-400">
            {outsideMarkets
              ? "This brand also has links outside your markets, so ask head office to change its brand info."
              : "Only a Super Admin can change brand info."}
          </p>
        )}
      </div>

      {error ? (
        <p className="text-head-sm mt-4 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
          {error}
        </p>
      ) : null}

      {editing ? (
        <div className="mt-5 grid gap-5 sm:grid-cols-2">
          <div>
            <label
              htmlFor="brand-info-name"
              className="text-head-sm font-medium text-gray-800 dark:text-gray-300"
            >
              Name
            </label>
            <p className="text-head-sm-desc mb-1.5 text-gray-600 dark:text-gray-400">
              Shown to users in the app.
            </p>
            <Input
              id="brand-info-name"
              type="text"
              value={draft.name}
              onChange={(e) =>
                setDraft((d) => ({ ...d, name: e.target.value }))
              }
            />
          </div>
          <div>
            <label
              htmlFor="brand-info-category"
              className="text-head-sm font-medium text-gray-800 dark:text-gray-300"
            >
              Brand category
            </label>
            <p className="text-head-sm-desc mb-1.5 text-gray-600 dark:text-gray-400">
              Pick a system category, or keep “Use partner feed”.
            </p>
            <select
              id="brand-info-category"
              value={tags.brand_category_label}
              disabled={categoriesPending}
              onChange={(e) =>
                setTags({
                  brand_category_label: e.target.value,
                  brand_category_enabled: e.target.value.trim() !== "",
                })
              }
              className="text-head-sm h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
            >
              <option value="">Use partner feed</option>
              {tags.brand_category_label &&
              !categoryNames.includes(tags.brand_category_label) ? (
                <option value={tags.brand_category_label}>
                  {tags.brand_category_label}
                </option>
              ) : null}
              {categoryNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <p className="text-head-sm font-medium text-gray-800 dark:text-gray-300">
              Tags (merchandising)
            </p>
            <div className="mt-3 flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:gap-6">
              <SwitchRow
                label="Brand category pill"
                help="Show the brand category on the card."
                checked={tags.brand_category_enabled}
                onChange={(v) => setTags({ brand_category_enabled: v })}
              />
              <SwitchRow
                label="Extra cashback"
                help="Show an “extra cashback” promo tag."
                checked={tags.extra_cashback_tag}
                onChange={(v) => setTags({ extra_cashback_tag: v })}
              />
              <SwitchRow
                label="Grab Coupon"
                help="Highlight a Grab-related coupon."
                checked={tags.grab_coupon_tag}
                onChange={(v) => setTags({ grab_coupon_tag: v })}
              />
              <SwitchRow
                label="Expire in X days"
                help="Shows “Expire in n days” on the card."
                checked={tags.expire_in_days_enabled}
                onChange={(v) => setTags({ expire_in_days_enabled: v })}
              />
            </div>
            {tags.expire_in_days_enabled ? (
              <div className="mt-3 max-w-[200px]">
                <label
                  htmlFor="brand-info-expire"
                  className="text-head-sm-desc text-gray-600 dark:text-gray-400"
                >
                  Days
                </label>
                <Input
                  id="brand-info-expire"
                  type="number"
                  min="1"
                  value={
                    tags.expire_in_days == null
                      ? ""
                      : String(tags.expire_in_days)
                  }
                  onChange={(e) =>
                    setTags({
                      expire_in_days:
                        e.target.value === "" ? null : Number(e.target.value),
                    })
                  }
                />
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <Field label="Name">{page.info.name}</Field>
          <Field label="Brand category">{page.info.category || "—"}</Field>
          <Field label="Tags (merchandising)" wide>
            {chips.length ? (
              <div className="mt-1 flex flex-wrap gap-1.5">
                {chips.map((c) => (
                  <Chip key={c}>{c}</Chip>
                ))}
              </div>
            ) : (
              "None"
            )}
          </Field>
        </div>
      )}

      <div className="mt-5 flex flex-col gap-4 border-t border-gray-200 pt-5 sm:flex-row sm:flex-wrap sm:gap-10 dark:border-gray-800">
        <SwitchRow
          label="Top Brands"
          help="Highlight this brand in top-brand placements. Each country's main link holds the spot."
          checked={shown.top_brands}
          disabled={!editing}
          onChange={(v) => setDraft((d) => ({ ...d, top_brands: v }))}
        />
        <SwitchRow
          label="Platform brand"
          help="Marketplace such as Shopee, Lazada, or TikTok Shop."
          checked={shown.platform}
          disabled={!editing}
          onChange={(v) => setDraft((d) => ({ ...d, platform: v }))}
        />
      </div>
    </section>
  );
}

// The redesigned brand page (redesign Page 6) saves with the same rules.
export { draftFrom as brandInfoDraft, changedInfo as changedBrandInfo };
export type { Draft as BrandInfoDraft };
