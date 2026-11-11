"use client";

import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

import {
  changedBrandInfo,
  brandInfoDraft,
  type BrandInfoDraft,
} from "@/components/brand/BrandInfoCard";
import { fetcher } from "@/lib/axios/client";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { BrandPageInfoInput, BrandPageView } from "@/types/brandPages";
import type { ResCategoryList } from "@/types/category";

import { FrameIcon } from "../../frame/frameIcons";
import Button from "../../ui/Button";
import FormField from "../../ui/FormField";
import KeyValueList from "../../ui/KeyValueList";
import { ErrorLine, SectionHead, Switch } from "../parts";
import { countryNames, joinNames } from "./programDisplay";

function formatUpsizeRange(startDate: string, endDate: string): string {
  const fmt = (raw: string): string => {
    const match = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return raw.trim();
    return `${match[3]}/${match[2]}/${match[1]}`;
  };
  const start = startDate ? fmt(startDate) : "";
  const end = endDate ? fmt(endDate) : "";
  if (start && end) return `${start} to ${end}`;
  if (start) return `from ${start}`;
  if (end) return `until ${end}`;
  return "";
}

function YesNo({ on, note }: { on: boolean; note: string }) {
  return (
    <span className="flex flex-col gap-0.5">
      <span className="inline-flex items-center gap-1.5">
        {on ? (
          <FrameIcon
            name="check"
            size={16}
            strokeWidth={2}
            className="text-ggc-accent"
          />
        ) : null}
        {on ? "Yes" : "No"}
      </span>
      <span className="text-ggc-caption text-ggc-ink-faint">{note}</span>
    </span>
  );
}

/** #3984 — Upsize / Coupon rollups: check + status, programme · dates under. */
function AutoTagRow({
  on,
  value,
  note,
}: {
  on: boolean;
  value: string;
  note: string;
}) {
  return (
    <span className="flex flex-col gap-0.5">
      <span className="inline-flex items-center gap-1.5">
        {on ? (
          <FrameIcon
            name="check"
            size={16}
            strokeWidth={2}
            className="text-ggc-accent"
          />
        ) : null}
        <span className={on ? "text-ggc-ink" : "text-ggc-ink-muted"}>
          {value}
        </span>
      </span>
      {note ? (
        <span className="text-ggc-caption text-ggc-ink-faint">{note}</span>
      ) : null}
    </span>
  );
}

function EditRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="border-ggc-line grid grid-cols-[140px_minmax(0,1fr)] items-start gap-2 border-t py-3 first:border-t-0">
      <span className="text-ggc-body text-ggc-ink-muted pt-2">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

const PLATFORM_NOTE = "A marketplace with shops inside";
const TOP_NOTE = "Holds a top-brand spot in the app";

/**
 * Brand info, set once for the brand and copied to every program
 * (`PATCH /admin/brand-pages/:brand/:country`, superadmin on the server, as
 * today). Two frames: who the brand is, and its Platform and Top brand
 * switches. Edit opens both; Save sends only what changed, the same rules as
 * today's card. The save is Super Admin only on the API, so every other role
 * gets no Edit and reads who can change it, as on the classic page (#4356).
 */
export default function BrandInfoSection({
  page,
  canEdit,
  onSave,
}: {
  page: BrandPageView;
  /** Whether this admin may save brand info (a Super Admin). */
  canEdit: boolean;
  /** Resolves after the save; throws with the API's error. */
  onSave: (input: BrandPageInfoInput) => Promise<void>;
}) {
  const [editingState, setEditing] = useState(false);
  // A role that changes while the form is open closes it with the Edit.
  const editing = canEdit && editingState;
  const [draft, setDraft] = useState<BrandInfoDraft>(() =>
    brandInfoDraft(page),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const categories = useQuery<ResCategoryList[]>({
    queryKey: ["getCategory", "form-offer-policy"],
    queryFn: () => fetcher("/offer/admin/category/list"),
    staleTime: 60_000,
    enabled: editing,
  });
  const categoryNames = [
    ...new Set(
      (categories.data ?? []).map((c) => c.name.trim()).filter(Boolean),
    ),
  ].sort((a, b) => a.localeCompare(b));
  const label = draft.offer_display_tags.brand_category_label;

  const begin = () => {
    setDraft(brandInfoDraft(page));
    setError(null);
    setEditing(true);
  };
  const save = async () => {
    const name = draft.name.trim();
    if (!name) {
      setError("Type the name members see.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const changes = changedBrandInfo(draft, brandInfoDraft(page));
      if (Object.keys(changes).length) await onSave(changes);
      setEditing(false);
    } catch (e) {
      setError(getApiErrorMessage(e, "Brand info could not be saved."));
    } finally {
      setSaving(false);
    }
  };

  const countries = joinNames(countryNames(page.countries)) || "—";
  const brandId = page.brand._id;
  const upsize = page.info.upsize ?? null;
  const coupon = page.info.coupon ?? null;
  const upsizeValue = upsize
    ? upsize.status === "live"
      ? "Live"
      : "Scheduled"
    : "None";
  const upsizeNote = upsize
    ? [upsize.program, formatUpsizeRange(upsize.start_date, upsize.end_date)]
        .filter(Boolean)
        .join(" · ")
    : "";
  const couponValue = coupon ? `${coupon.live_count} live` : "None";
  const couponNote = coupon?.program ?? "";

  return (
    <section aria-labelledby="brand-info-title" className="flex flex-col gap-3">
      <SectionHead
        id="brand-info-title"
        title="Brand info"
        actions={
          editing ? (
            <>
              <Button
                variant="secondary"
                size="header"
                disabled={saving}
                onClick={() => setEditing(false)}
              >
                Cancel
              </Button>
              <Button
                size="header"
                disabled={saving}
                onClick={() => void save()}
              >
                {saving ? "Saving…" : "Save changes"}
              </Button>
            </>
          ) : canEdit ? (
            <Button variant="secondary" size="header" onClick={begin}>
              Edit
            </Button>
          ) : (
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              Only a Super Admin can change brand info.
            </p>
          )
        }
      />
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {editing ? (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] items-stretch gap-4">
          <div className="rounded-ggc-xl border-ggc-line border px-4 py-1">
            <EditRow label="Name">
              <FormField
                label="Name"
                hideLabel
                value={draft.name}
                help="Shown to members in the app."
                onChange={(event) =>
                  setDraft((d) => ({ ...d, name: event.target.value }))
                }
              />
            </EditRow>
            <EditRow label="Category">
              <FormField
                as="select"
                label="Category"
                hideLabel
                value={label}
                disabled={categories.isPending}
                options={[
                  { value: "", label: "From the partner feed" },
                  ...(label && !categoryNames.includes(label)
                    ? [{ value: label, label }]
                    : []),
                  ...categoryNames.map((name) => ({
                    value: name,
                    label: name,
                  })),
                ]}
                onChange={(event) => {
                  const next = event.target.value;
                  setDraft((d) => ({
                    ...d,
                    offer_display_tags: {
                      ...d.offer_display_tags,
                      brand_category_label: next,
                      brand_category_enabled: next.trim() !== "",
                    },
                  }));
                }}
              />
            </EditRow>
            <EditRow label="Countries">
              <span className="text-ggc-body text-ggc-ink flex flex-col gap-0.5 pt-2">
                {countries}
                <span className="text-ggc-caption text-ggc-ink-faint">
                  From the programs.
                </span>
              </span>
            </EditRow>
            <EditRow label="Slug">
              <FormField
                label="Slug"
                hideLabel
                value={draft.slug}
                help="Lowercase letters, numbers and hyphens."
                className="font-ggc-mono"
                onChange={(event) =>
                  setDraft((d) => ({ ...d, slug: event.target.value }))
                }
              />
            </EditRow>
            <EditRow label="Brand ID">
              <span className="text-ggc-body flex flex-col gap-0.5 pt-2">
                <span className="font-ggc-mono text-ggc-id-body text-ggc-ink">
                  {brandId}
                </span>
                <span className="text-ggc-caption text-ggc-ink-faint">
                  Can&apos;t be changed.
                </span>
              </span>
            </EditRow>
          </div>
          <div className="rounded-ggc-xl border-ggc-line border px-4 py-1">
            <EditRow label="Platform brand">
              <span className="flex flex-col gap-1 pt-1">
                <Switch
                  label="Platform brand"
                  checked={draft.platform}
                  onChange={(next) =>
                    setDraft((d) => ({ ...d, platform: next }))
                  }
                />
                <span className="text-ggc-caption text-ggc-ink-faint">
                  {PLATFORM_NOTE}
                </span>
              </span>
            </EditRow>
            <EditRow label="Top brand">
              <span className="flex flex-col gap-1 pt-1">
                <Switch
                  label="Top brand"
                  checked={draft.top_brands}
                  onChange={(next) =>
                    setDraft((d) => ({ ...d, top_brands: next }))
                  }
                />
                <span className="text-ggc-caption text-ggc-ink-faint">
                  {TOP_NOTE}
                </span>
              </span>
            </EditRow>
            <EditRow label="Upsize">
              <span className="pt-2">
                <AutoTagRow
                  on={Boolean(upsize)}
                  value={upsizeValue}
                  note={upsizeNote || "Change on the program"}
                />
              </span>
            </EditRow>
            <EditRow label="Coupon">
              <span className="pt-2">
                <AutoTagRow
                  on={Boolean(coupon)}
                  value={couponValue}
                  note={couponNote || "Change on the Coupons page"}
                />
              </span>
            </EditRow>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] items-stretch gap-4">
          <KeyValueList
            labelWidth={140}
            parts={[
              {
                items: [
                  { label: "Name", value: page.info.name || page.brand.name },
                  { label: "Category", value: page.info.category || "—" },
                  { label: "Countries", value: countries },
                  ...(page.brand.slug
                    ? [
                        {
                          label: "Slug",
                          value: page.brand.slug,
                          mono: true as const,
                          copy: {
                            text: page.brand.slug,
                            label: `Copy slug ${page.brand.slug}`,
                          },
                        },
                      ]
                    : []),
                  {
                    label: "Brand ID",
                    value: brandId,
                    mono: true,
                    copy: { text: brandId, label: `Copy brand ID ${brandId}` },
                  },
                ],
              },
            ]}
          />
          <KeyValueList
            labelWidth={140}
            parts={[
              {
                items: [
                  {
                    label: "Platform brand",
                    value: (
                      <YesNo on={page.info.platform} note={PLATFORM_NOTE} />
                    ),
                  },
                  {
                    label: "Top brand",
                    value: <YesNo on={page.info.top_brands} note={TOP_NOTE} />,
                  },
                  {
                    label: "Upsize",
                    value: (
                      <AutoTagRow
                        on={Boolean(upsize)}
                        value={upsizeValue}
                        note={upsizeNote}
                      />
                    ),
                  },
                  {
                    label: "Coupon",
                    value: (
                      <AutoTagRow
                        on={Boolean(coupon)}
                        value={couponValue}
                        note={couponNote}
                      />
                    ),
                  },
                ],
              },
            ]}
          />
        </div>
      )}
    </section>
  );
}
