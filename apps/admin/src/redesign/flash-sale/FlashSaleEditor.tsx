"use client";

/**
 * Flash sale create/edit side panel (#4240 boards 1B / 1C / 1D).
 */

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import {
  searchFlashSaleBrands,
  searchFlashSaleCoupons,
} from "@/lib/flashSaleApi";

import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import StatusPill from "../ui/StatusPill";
import {
  FLASH_SALE_MAX_ITEMS,
  FLASH_SALE_SUBTITLE_MAX_LENGTH,
  FLASH_SALE_TITLE_MAX_LENGTH,
  LIVE_EDIT_WARNING,
  LOOK_OPTIONS,
  REAL_VALUE_NOTICE,
  appearanceFromLook,
  flashSaleDraftProblems,
  flashSaleStatusPill,
  lookValueFromAppearance,
  type FlashSaleDraft,
  type FlashSaleDraftItem,
  type FlashSaleMarketClock,
  type FlashSaleStatusWord,
} from "./flashSaleModel";

export type FlashSaleEditorProps = {
  open: boolean;
  mode: "add" | "edit";
  draft: FlashSaleDraft;
  clock: FlashSaleMarketClock;
  market: string;
  statusWord: FlashSaleStatusWord | null;
  nowMs: number;
  canEdit: boolean;
  saving: boolean;
  saveError: string | null;
  onChange: (next: FlashSaleDraft) => void;
  onSave: () => void;
  onClose: () => void;
};

const SEARCH_DEBOUNCE_MS = 250;

function useDebounced(value: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/**
 * Roomy 440px panel: title, promise, look, window, On, items.
 */
export default function FlashSaleEditor({
  open,
  mode,
  draft,
  clock,
  market,
  statusWord,
  nowMs,
  canEdit,
  saving,
  saveError,
  onChange,
  onSave,
  onClose,
}: FlashSaleEditorProps) {
  const [kind, setKind] = useState<"coupon" | "offer">("coupon");
  const [search, setSearch] = useState("");
  const debounced = useDebounced(search, SEARCH_DEBOUNCE_MS).trim();

  const coupons = useQuery({
    queryKey: ["flash-sale-picker", "coupons", debounced],
    queryFn: () => searchFlashSaleCoupons(debounced),
    enabled: open && kind === "coupon",
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: false,
  });
  const brands = useQuery({
    queryKey: ["flash-sale-picker", "brands", debounced, market],
    queryFn: () => searchFlashSaleBrands(debounced, market),
    enabled: open && kind === "offer",
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: false,
  });

  const problems = flashSaleDraftProblems(draft, clock);
  const live = statusWord === "Live";
  const title =
    draft.title.trim() || (mode === "add" ? "New flash sale" : "Flash sale");
  const look = lookValueFromAppearance(draft.appearance);
  const options =
    kind === "coupon" ? (coupons.data ?? []) : (brands.data ?? []);
  const full = draft.items.length >= FLASH_SALE_MAX_ITEMS;
  const picked = new Set(
    draft.items.map((item) => `${item.kind}:${item.refId}`),
  );

  function patch(partial: Partial<FlashSaleDraft>) {
    onChange({ ...draft, ...partial });
  }

  function addItem(item: FlashSaleDraftItem, label?: string) {
    if (full || picked.has(`${item.kind}:${item.refId}`)) return;
    patch({
      items: [...draft.items, { ...item, ...(label ? { label } : {}) }],
    });
  }

  const pill = statusWord ? flashSaleStatusPill(statusWord) : null;

  return (
    <DetailPanel
      open={open}
      title={title}
      density="roomy"
      status={
        pill ? (
          "status" in pill ? (
            <StatusPill status={pill.status} />
          ) : (
            <StatusPill label={pill.label} tone={pill.tone} />
          )
        ) : undefined
      }
      onClose={onClose}
      closeLabel="Close flash sale"
      recordId={mode === "edit" ? draft.startDate + draft.title : "new"}
      footer={
        canEdit ? (
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              onClick={onSave}
              disabled={saving || problems.length > 0}
            >
              {saving ? "Saving…" : "Save"}
            </Button>
          </>
        ) : null
      }
    >
      {live ? <Notice tone="rule">{LIVE_EDIT_WARNING}</Notice> : null}

      {saveError ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {saveError}
        </p>
      ) : null}

      {problems.length > 0 && canEdit ? (
        <div role="status" className="flex flex-col gap-1">
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            Before you can save
          </p>
          <ul className="text-ggc-body text-ggc-danger m-0 list-disc pl-5">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <DetailPanelSection title="Copy">
        <FormField
          label="Title"
          value={draft.title}
          maxLength={FLASH_SALE_TITLE_MAX_LENGTH}
          placeholder="Lunch flash"
          disabled={!canEdit}
          onChange={(event) => patch({ title: event.target.value })}
          help={`${draft.title.length}/${FLASH_SALE_TITLE_MAX_LENGTH}`}
        />
        <FormField
          label="Promise line"
          optional
          value={draft.subtitle}
          maxLength={FLASH_SALE_SUBTITLE_MAX_LENGTH}
          placeholder="Up to ฿100 off"
          disabled={!canEdit}
          onChange={(event) => patch({ subtitle: event.target.value })}
          help={`${draft.subtitle.length}/${FLASH_SALE_SUBTITLE_MAX_LENGTH}`}
        />
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          {REAL_VALUE_NOTICE}
        </p>
      </DetailPanelSection>

      <DetailPanelSection title="Look">
        <FormField
          as="select"
          label="Look"
          value={look}
          options={LOOK_OPTIONS.map((option) => ({
            value: option.value,
            label: option.label,
          }))}
          disabled={!canEdit}
          onChange={(event) =>
            patch({
              appearance: appearanceFromLook(
                event.target.value as "coral" | "green" | "blue" | "custom",
              ),
            })
          }
        />
      </DetailPanelSection>

      <DetailPanelSection title="Window">
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          Times in {clock.label}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField
            label="Start date"
            type="date"
            value={draft.startDate}
            disabled={!canEdit}
            onChange={(event) => patch({ startDate: event.target.value })}
          />
          <FormField
            label="Start time"
            type="time"
            value={draft.startTime}
            disabled={!canEdit}
            onChange={(event) => patch({ startTime: event.target.value })}
            help="24-hour"
          />
          <FormField
            label="End date"
            type="date"
            value={draft.endDate}
            disabled={!canEdit}
            onChange={(event) => patch({ endDate: event.target.value })}
          />
          <FormField
            label="End time"
            type="time"
            value={draft.endTime}
            disabled={!canEdit}
            onChange={(event) => patch({ endTime: event.target.value })}
            help="24-hour"
          />
        </div>
        <label className="text-ggc-body text-ggc-ink flex items-center gap-2">
          <input
            type="checkbox"
            className="size-4"
            checked={draft.enabled}
            disabled={!canEdit}
            onChange={(event) => patch({ enabled: event.target.checked })}
          />
          On
        </label>
      </DetailPanelSection>

      <DetailPanelSection
        title={`Items (${draft.items.length}/${FLASH_SALE_MAX_ITEMS})`}
      >
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {draft.items.map((item, index) => (
            <li
              key={`${item.kind}:${item.refId}`}
              className="border-ggc-line rounded-ggc-lg flex items-center justify-between gap-2 border px-3 py-2"
            >
              <span className="text-ggc-body text-ggc-ink min-w-0 truncate">
                {item.label || `${item.kind} · ${item.refId}`}
              </span>
              {canEdit ? (
                <Button
                  type="button"
                  variant="textDanger"
                  size="sm"
                  aria-label={`Remove ${item.label || item.refId}`}
                  onClick={() =>
                    patch({
                      items: draft.items.filter((_, i) => i !== index),
                    })
                  }
                >
                  Remove
                </Button>
              ) : null}
            </li>
          ))}
        </ul>

        {canEdit && !full ? (
          <div className="flex flex-col gap-3">
            <div
              role="group"
              aria-label="Item type"
              className="flex flex-wrap gap-2"
            >
              <Button
                type="button"
                size="sm"
                variant={kind === "coupon" ? "primary" : "secondary"}
                onClick={() => setKind("coupon")}
              >
                Coupons
              </Button>
              <Button
                type="button"
                size="sm"
                variant={kind === "offer" ? "primary" : "secondary"}
                onClick={() => setKind("offer")}
              >
                Brands
              </Button>
            </div>
            <FormField
              label="Search items"
              value={search}
              placeholder={
                kind === "coupon" ? "Coupon code or name" : "Brand name"
              }
              onChange={(event) => setSearch(event.target.value)}
            />
            <ul
              className="m-0 flex max-h-40 list-none flex-col gap-1 overflow-y-auto p-0"
              aria-label="Matches"
            >
              {options.map((option) => {
                const blocked =
                  Boolean(option.unavailableReason) ||
                  picked.has(`${option.kind}:${option.refId}`);
                return (
                  <li key={`${option.kind}:${option.refId}`}>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="w-full justify-start"
                      disabled={blocked}
                      onClick={() =>
                        addItem(
                          { kind: option.kind, refId: option.refId },
                          option.label,
                        )
                      }
                    >
                      {option.label}
                      {option.unavailableReason
                        ? ` · ${option.unavailableReason}`
                        : picked.has(`${option.kind}:${option.refId}`)
                          ? " · Added"
                          : ""}
                    </Button>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
      </DetailPanelSection>

      <DetailPanelSection title="Preview">
        <div
          role="group"
          aria-label="Member strip preview"
          className="rounded-ggc-lg bg-ggc-accent-soft text-ggc-accent-strong flex flex-col gap-1 px-3 py-3"
        >
          <p className="text-ggc-body m-0 font-semibold">
            {draft.title.trim() || "Untitled flash sale"}
          </p>
          <p className="text-ggc-caption m-0">
            {draft.subtitle.trim() ||
              "Members see each item's real value and a real countdown"}
          </p>
          <p className="text-ggc-caption m-0">
            {draft.items.length === 1
              ? "1 item"
              : `${draft.items.length} items`}
            {statusWord ? ` · ${statusWord}` : ""}
          </p>
        </div>
        {/* Keep nowMs referenced so live status stays current when parent ticks. */}
        <span className="sr-only">{nowMs}</span>
      </DetailPanelSection>
    </DetailPanel>
  );
}
