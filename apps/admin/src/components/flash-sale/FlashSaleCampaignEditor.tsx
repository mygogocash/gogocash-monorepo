"use client";

import { useId, useMemo, useState } from "react";
import toast from "react-hot-toast";

import DatePicker from "@/components/form/date-picker";
import TimeFieldHM from "@/components/form/input/TimeFieldHM";
import {
  ControlButton,
  ControlIconButton,
  ControlInput,
} from "@/components/ui/control/Control";
import { devApiError } from "@/lib/devConsole";
import { createAdminFlashSale, updateAdminFlashSale } from "@/lib/flashSaleApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isDirty } from "@/lib/isDirty";
import { marketDisplayName } from "@/lib/marketFilter";
import {
  FLASH_SALE_MAX_ITEMS,
  FLASH_SALE_SUBTITLE_MAX_LENGTH,
  FLASH_SALE_TITLE_MAX_LENGTH,
  FLASH_SALE_UPCOMING_LEAD_HOURS,
  type FlashSaleAdminCampaign,
} from "@gogocash/contracts";
import FlashSaleItemLabel from "./FlashSaleItemLabel";
import FlashSaleItemPicker from "./FlashSaleItemPicker";
import FlashSalePreview from "./FlashSalePreview";
import FlashSaleAppearanceEditor from "./FlashSaleAppearanceEditor";
import {
  draftFromCampaign,
  emptyFlashSaleDraft,
  flashSaleDraftProblems,
  flashSaleDraftToInput,
  type FlashSaleDraft,
  type FlashSaleDraftItem,
  type FlashSaleMarketClock,
} from "./flashSaleEditorModel";

const FIELD_LABEL =
  "text-head-sm mb-1 block font-medium text-gray-800 dark:text-gray-300";
const FIELD_HINT = "text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400";
const DATE_INPUT =
  "h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-head-sm text-gray-800 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 focus:outline-none lg:h-9 dark:border-gray-600 dark:bg-gray-900 dark:text-white";

type Props = {
  market: string;
  clock: FlashSaleMarketClock;
  /** The campaign being edited, or null for a new one. */
  campaign: FlashSaleAdminCampaign | null;
  onSaved: (campaign: FlashSaleAdminCampaign) => void;
  onCancel: () => void;
};

function moveItem(
  items: readonly FlashSaleDraftItem[],
  index: number,
  delta: -1 | 1,
): FlashSaleDraftItem[] {
  const target = index + delta;
  if (target < 0 || target >= items.length) return [...items];
  const next = [...items];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/**
 * Create or edit one campaign for the market in scope.
 *
 * Times are typed in the market timezone and sent with its explicit offset.
 * The shared contract rules block Save with a reason before any request; a
 * server rejection (overlap, market, anything else) is shown verbatim and the
 * draft stays open so nothing typed is lost.
 */
export default function FlashSaleCampaignEditor({
  market,
  clock,
  campaign,
  onSaved,
  onCancel,
}: Props) {
  const initial = useMemo(
    () =>
      campaign ? draftFromCampaign(campaign, clock) : emptyFlashSaleDraft(),
    [campaign, clock],
  );
  const [draft, setDraft] = useState<FlashSaleDraft>(initial);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const headingId = useId();
  const titleId = useId();
  const subtitleId = useId();
  const problemsId = useId();

  const problems = flashSaleDraftProblems(draft, clock);
  const input = flashSaleDraftToInput(draft, market, clock);
  const initialInput = useMemo(
    () => flashSaleDraftToInput(initial, market, clock),
    [initial, market, clock],
  );
  // An edit that changes nothing on the wire has nothing to save.
  const unchanged = campaign !== null && !isDirty(input, initialInput);

  const patch = (next: Partial<FlashSaleDraft>) => {
    setServerError(null);
    setDraft((prev) => ({ ...prev, ...next }));
  };

  const handleSave = async () => {
    if (!input || saving) return;
    setSaving(true);
    setServerError(null);
    try {
      const saved = campaign
        ? await updateAdminFlashSale(campaign.id, input)
        : await createAdminFlashSale(input);
      toast.success("Flash sale saved.");
      onSaved(saved);
    } catch (err: unknown) {
      devApiError("Flash sale save failed:", err, "Save failed");
      const message = getApiErrorMessage(
        err,
        "Couldn't save the flash sale. Please try again, or contact an administrator if it continues.",
      );
      setServerError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      aria-labelledby={headingId}
      className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]"
    >
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h4
          id={headingId}
          className="text-head-md font-semibold text-gray-900 dark:text-white"
        >
          {campaign ? "Edit flash sale" : "New flash sale"}
        </h4>
        <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
          Market: {market} — {marketDisplayName(market)}
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div className="space-y-5">
          <div>
            <label htmlFor={titleId} className={FIELD_LABEL}>
              Title
            </label>
            <ControlInput
              id={titleId}
              value={draft.title}
              disabled={saving}
              onChange={(e) => patch({ title: e.target.value })}
              aria-describedby={`${titleId}-hint`}
            />
            <p id={`${titleId}-hint`} className={FIELD_HINT}>
              Heads the Flash Sale page. {draft.title.trim().length}/
              {FLASH_SALE_TITLE_MAX_LENGTH}
            </p>
          </div>

          <div>
            <label htmlFor={subtitleId} className={FIELD_LABEL}>
              Promise line (optional)
            </label>
            <ControlInput
              id={subtitleId}
              value={draft.subtitle}
              disabled={saving}
              onChange={(e) => patch({ subtitle: e.target.value })}
              aria-describedby={`${subtitleId}-hint`}
            />
            <p id={`${subtitleId}-hint`} className={FIELD_HINT}>
              One line on the bar. Leave empty for the app&rsquo;s default.
              Promise only what the items really offer.{" "}
              {draft.subtitle.trim().length}/{FLASH_SALE_SUBTITLE_MAX_LENGTH}
            </p>
          </div>

          <FlashSaleAppearanceEditor
            value={draft.appearance}
            disabled={saving}
            onChange={(appearance) => patch({ appearance })}
          />

          <fieldset className="grid gap-4 sm:grid-cols-2">
            <legend className="text-head-sm mb-2 font-medium text-gray-800 dark:text-gray-300">
              Window in {clock.label}
            </legend>
            {(
              [
                ["start", "Start", "startDate", "startTime"],
                ["end", "End", "endDate", "endTime"],
              ] as const
            ).map(([key, label, dateField, timeField]) => (
              <div key={key} className="space-y-2">
                <DatePicker
                  id={`flash-sale-${key}-date`}
                  ariaLabel={`${label} date`}
                  label={`${label} date`}
                  value={draft[dateField]}
                  minDate={
                    key === "end" ? draft.startDate || undefined : undefined
                  }
                  disabled={saving}
                  onValueChange={(next) => patch({ [dateField]: next })}
                  className={DATE_INPUT}
                />
                <div>
                  <span className={FIELD_LABEL}>{label} time (24-hour)</span>
                  <TimeFieldHM
                    ariaLabel={`${label} time`}
                    value={draft[timeField]}
                    disabled={saving}
                    onChange={(next) => patch({ [timeField]: next })}
                  />
                </div>
              </div>
            ))}
            <p className={`${FIELD_HINT} sm:col-span-2`}>
              1 to 48 hours. The bar shows &ldquo;starts at&rdquo; up to{" "}
              {FLASH_SALE_UPCOMING_LEAD_HOURS} hours before the start, then
              counts down to the end.
            </p>
          </fieldset>

          <label className="text-head-sm flex cursor-pointer items-center gap-2 text-gray-800 dark:text-gray-300">
            <input
              type="checkbox"
              checked={draft.enabled}
              disabled={saving}
              onChange={(e) => patch({ enabled: e.target.checked })}
              className="text-brand-500 h-4 w-4 rounded border-gray-300 dark:border-gray-600 dark:bg-white/[0.03]"
            />
            Enabled
          </label>

          <div>
            <h5 className="text-head-sm mb-2 font-medium text-gray-800 dark:text-gray-300">
              Items ({draft.items.length}/{FLASH_SALE_MAX_ITEMS})
            </h5>
            {draft.items.length === 0 ? (
              <p className={FIELD_HINT}>
                No items yet. Add existing coupons or brands below.
              </p>
            ) : (
              <ol className="mb-3 space-y-2">
                {draft.items.map((item, index) => (
                  <li
                    key={`${item.kind}:${item.refId}`}
                    className="flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 dark:border-gray-800 dark:bg-gray-900"
                  >
                    <span className="text-head-sm-desc w-6 shrink-0 text-gray-600 dark:text-gray-400">
                      {index + 1}.
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="text-head-sm block truncate text-gray-900 dark:text-white">
                        <FlashSaleItemLabel item={item} />
                      </span>
                      <span className="text-head-sm-desc text-gray-600 dark:text-gray-400">
                        {item.kind === "offer" ? "Brand" : "Coupon"}
                      </span>
                    </span>
                    <ControlIconButton
                      size="S"
                      aria-label={`Move item ${index + 1} up`}
                      disabled={saving || index === 0}
                      onClick={() =>
                        patch({ items: moveItem(draft.items, index, -1) })
                      }
                    >
                      ↑
                    </ControlIconButton>
                    <ControlIconButton
                      size="S"
                      aria-label={`Move item ${index + 1} down`}
                      disabled={saving || index === draft.items.length - 1}
                      onClick={() =>
                        patch({ items: moveItem(draft.items, index, 1) })
                      }
                    >
                      ↓
                    </ControlIconButton>
                    <ControlIconButton
                      size="S"
                      aria-label={`Remove item ${index + 1}`}
                      disabled={saving}
                      onClick={() =>
                        patch({
                          items: draft.items.filter((_, i) => i !== index),
                        })
                      }
                    >
                      ×
                    </ControlIconButton>
                  </li>
                ))}
              </ol>
            )}
            <FlashSaleItemPicker
              market={market}
              items={draft.items}
              disabled={saving}
              onAdd={(item) => patch({ items: [...draft.items, item] })}
            />
          </div>
        </div>

        <FlashSalePreview draft={draft} clock={clock} />
      </div>

      {problems.length > 0 ? (
        <div
          id={problemsId}
          className="mt-6 rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 dark:border-gray-800 dark:bg-white/[0.02]"
        >
          <p className="text-head-sm font-medium text-gray-800 dark:text-gray-300">
            Before you can save:
          </p>
          <ul className="text-head-sm-desc mt-1 list-disc pl-5 text-amber-700 dark:text-amber-600">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {serverError ? (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 dark:border-red-900/50 dark:bg-red-950/30"
        >
          <p className="text-head-sm font-medium text-red-800 dark:text-red-300">
            The server did not save this flash sale
          </p>
          <p className="text-head-sm-desc mt-1 text-red-700 dark:text-red-300">
            {serverError}
          </p>
        </div>
      ) : null}

      <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <ControlButton role="secondary" disabled={saving} onClick={onCancel}>
          Cancel
        </ControlButton>
        <ControlButton
          aria-describedby={problems.length > 0 ? problemsId : undefined}
          disabled={saving || input === null || unchanged}
          onClick={() => void handleSave()}
        >
          {saving ? "Saving…" : "Save flash sale"}
        </ControlButton>
      </div>
    </section>
  );
}
