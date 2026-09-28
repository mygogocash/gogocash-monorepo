"use client";

import {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePathname, useSearchParams } from "next/navigation";
import toast from "react-hot-toast";
import {
  FLOATING_WIDGET_LABEL_MAX_LENGTH,
  FLOATING_WIDGET_MOTIONS,
  FLOATING_WIDGET_PRIORITY_MAX,
  MAX_FLOATING_WIDGETS,
  validateFloatingWidgetSet,
  type FloatingWidgetAdmin,
  type FloatingWidgetMotion,
} from "@gogocash/contracts";

import DatePicker from "@/components/form/date-picker";
import Switch from "@/components/form/switch/Switch";
import CmsMarketScopeBar from "@/components/market/CmsMarketScopeBar";
import Badge from "@/components/ui/badge/Badge";
import Button from "@/components/ui/button/Button";
import { usePermissions } from "@/hooks/usePermissions";
import { ADMIN_DATETIME_VALUE_FORMAT } from "@/lib/adminDateTimeFormat";
import {
  popupTimezoneForAdminMarket,
  popupTimezoneLabel,
} from "@/lib/appOpenPopupUiStatus";
import { devApiError } from "@/lib/devConsole";
import {
  describeFloatingWidgetSetProblem,
  fetchAdminFloatingWidgets,
  saveAdminFloatingWidgets,
  uploadFloatingWidgetMedia,
  type FloatingWidgetMediaVariant,
} from "@/lib/floatingWidgetApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isDirty } from "@/lib/isDirty";
import { parseMarketFilter } from "@/lib/marketFilter";

import FloatingWidgetDestinationPicker from "./FloatingWidgetDestinationPicker";
import FloatingWidgetMotionPreview from "./FloatingWidgetMotionPreview";
import FloatingWidgetAppearanceEditor from "./FloatingWidgetAppearanceEditor";
import {
  emptyFloatingWidgetFormItem,
  floatingWidgetFormItemProblem,
  floatingWidgetFormItemStatus,
  floatingWidgetFormItemToInput,
  floatingWidgetToFormItem,
  labelCharactersLeft,
  type FloatingWidgetFormItem,
  type FloatingWidgetFormStatus,
} from "./floatingWidgetForm";

/**
 * Per-market editor for the v2 Home floating widget (plan D11/D12, Admin).
 *
 * A replace-set of at most 3 widgets per market, saved as one unit through
 * `PUT /admin/floating-widget/:market`; the app shows the single active widget
 * with the highest priority. Images upload the moment they are picked, so a
 * save can never silently drop a file. Every save is checked against the shared
 * contract first (the API client refuses too), and whatever the server says
 * back is shown verbatim — no mock-mode silent saves, no generic toasts.
 */

const MOTION_OPTIONS: Record<
  FloatingWidgetMotion,
  { label: string; hint: string }
> = {
  none: { label: "None", hint: "still bubble" },
  bob: { label: "Bob", hint: "floats up and down" },
  pulse: { label: "Pulse", hint: "grows slightly" },
  wiggle: { label: "Wiggle", hint: "tilts side to side" },
};

const STATUS_BADGE: Record<
  FloatingWidgetFormStatus,
  "success" | "warning" | "light" | "error"
> = {
  Active: "success",
  Scheduled: "warning",
  Ended: "light",
  Disabled: "light",
  "Needs image": "error",
  Incomplete: "error",
};

const FIELD_CLASS =
  "focus:border-brand-500 focus:ring-brand-500/20 dark:focus:border-brand-400 h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-head-sm text-gray-800 placeholder:text-gray-400 focus:ring-2 focus:outline-none disabled:opacity-50 lg:h-9 dark:border-gray-600 dark:bg-gray-900 dark:text-white";

const FILE_CLASS =
  "text-head-sm-desc block w-full rounded-lg border border-gray-300 bg-white text-gray-800 file:mr-2 file:rounded file:border-0 file:bg-gray-100 file:px-3 file:py-1.5 disabled:opacity-50 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-300 dark:file:bg-white/[0.06]";

const LABEL_CLASS = "text-head-sm mb-1 block text-gray-800 dark:text-gray-300";
const HINT_CLASS = "text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400";

const MEDIA_SLOTS: ReadonlyArray<{
  variant: FloatingWidgetMediaVariant;
  field: "imageStaticUrl" | "imageAnimatedUrl";
  label: string;
  accept: string;
  hint: string;
}> = [
  {
    variant: "static",
    field: "imageStaticUrl",
    label: "Static image (PNG or WebP)",
    accept: "image/png,image/webp",
    hint: "Required. Square works best for Circle and Rounded square; Artwork keeps the full image. Shown alone for members who turn on Reduce Motion.",
  },
  {
    variant: "animated",
    field: "imageAnimatedUrl",
    label: "Animated image (GIF or WebP, optional)",
    accept: "image/gif,image/webp",
    hint: "Optional loop, at most 300 KB. Plays only while Home is on screen.",
  },
];

let draftSequence = 0;
function nextDraftKey(): string {
  draftSequence += 1;
  return `draft-${draftSequence}`;
}

export default function FloatingWidgetSetForm() {
  const { can, canMutateGlobal } = usePermissions();
  const hasBannerManage = can("banner:manage");
  const mayMutateGlobal = canMutateGlobal ?? true;
  const canManage = hasBannerManage && mayMutateGlobal;
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const market = parseMarketFilter(searchParams.get("market")) ?? "TH";
  const timezone = popupTimezoneForAdminMarket(market);
  const timezoneLabel = popupTimezoneLabel(timezone);

  const [items, setItems] = useState<FloatingWidgetFormItem[]>([]);
  const [initialSnapshot, setInitialSnapshot] = useState<unknown[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showProblems, setShowProblems] = useState(false);
  /** `${key}:${variant}` for every upload in flight. */
  const [uploading, setUploading] = useState<ReadonlySet<string>>(new Set());
  /** Clock for the status badges; set on load and ticked each minute. */
  const [nowMs, setNowMs] = useState<number | null>(null);
  /** Drops a slow response for a market the operator already left. */
  const requestSeq = useRef(0);

  const applyServerSet = useCallback(
    (widgets: FloatingWidgetAdmin[]) => {
      const next = widgets.map((widget) =>
        floatingWidgetToFormItem(widget, timezone),
      );
      setItems(next);
      setInitialSnapshot(
        next.map((item) => floatingWidgetFormItemToInput(item, timezone)),
      );
      setShowProblems(false);
      setNowMs(Date.now());
    },
    [timezone],
  );

  const hydrate = useCallback(async () => {
    requestSeq.current += 1;
    const request = requestSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      const widgets = await fetchAdminFloatingWidgets(market);
      if (request !== requestSeq.current) return;
      applyServerSet(widgets);
    } catch (err: unknown) {
      if (request !== requestSeq.current) return;
      devApiError("Floating widget load failed:", err, "Load failed");
      setItems([]);
      setInitialSnapshot([]);
      setLoadError(
        getApiErrorMessage(
          err,
          "Couldn't load the floating widgets. Refresh to try again, or contact an administrator if it continues.",
        ),
      );
    } finally {
      if (request === requestSeq.current) setLoading(false);
    }
  }, [applyServerSet, market]);

  useEffect(() => {
    // hydrate() sets loading state before its first await, so it goes through
    // a transition to stay off the urgent render path (same as the popup form).
    startTransition(() => {
      void hydrate();
    });
  }, [hydrate]);

  useEffect(() => {
    const tick = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(tick);
  }, []);

  const updateItem = useCallback(
    (key: string, patch: Partial<FloatingWidgetFormItem>) => {
      setItems((prev) =>
        prev.map((item) => (item.key === key ? { ...item, ...patch } : item)),
      );
    },
    [],
  );

  const setUploadingFlag = useCallback((token: string, active: boolean) => {
    setUploading((prev) => {
      const next = new Set(prev);
      if (active) next.add(token);
      else next.delete(token);
      return next;
    });
  }, []);

  const handleFilePicked = useCallback(
    async (
      key: string,
      slot: (typeof MEDIA_SLOTS)[number],
      input: HTMLInputElement,
    ): Promise<void> => {
      const file = input.files?.[0];
      if (!file) return;
      const token = `${key}:${slot.variant}`;
      setUploadingFlag(token, true);
      try {
        const url = await uploadFloatingWidgetMedia(file, slot.variant);
        updateItem(key, { [slot.field]: url });
        toast.success("Image uploaded. Save the widgets to publish it.");
      } catch (err: unknown) {
        devApiError("Floating widget upload failed:", err, "Upload failed");
        toast.error(
          getApiErrorMessage(
            err,
            "Couldn't upload that image. Please try again, or contact an administrator if it continues.",
          ),
        );
        input.value = "";
      } finally {
        setUploadingFlag(token, false);
      }
    },
    [setUploadingFlag, updateItem],
  );

  const addItem = () => {
    const key = nextDraftKey();
    setItems((prev) =>
      prev.length >= MAX_FLOATING_WIDGETS
        ? prev
        : [...prev, emptyFloatingWidgetFormItem(key)],
    );
  };

  const removeItem = (key: string) => {
    setItems((prev) => prev.filter((item) => item.key !== key));
  };

  const inputs = useMemo(
    () => items.map((item) => floatingWidgetFormItemToInput(item, timezone)),
    [items, timezone],
  );
  const problems = useMemo(
    () =>
      items.map((item, index) =>
        floatingWidgetFormItemProblem(item, timezone, index),
      ),
    [items, timezone],
  );
  const dirty = useMemo(
    () => isDirty(inputs, initialSnapshot),
    [inputs, initialSnapshot],
  );

  const handleSave = async () => {
    if (!canManage) return;
    const problem =
      problems.find((entry): entry is string => entry !== null) ??
      describeFloatingWidgetSetProblem(validateFloatingWidgetSet(inputs));
    if (problem) {
      setShowProblems(true);
      toast.error(problem);
      return;
    }

    setSaving(true);
    const request = requestSeq.current;
    try {
      const confirmed = await saveAdminFloatingWidgets(market, inputs);
      // The operator switched market mid-save: the server set is saved, but
      // it belongs to the market they left, so do not paint it over this one.
      if (request === requestSeq.current) applyServerSet(confirmed);
      toast.success(
        `Saved ${confirmed.length} floating widget${confirmed.length === 1 ? "" : "s"} for ${market}.`,
      );
    } catch (err: unknown) {
      devApiError("Floating widget save failed:", err, "Save failed");
      toast.error(
        getApiErrorMessage(
          err,
          "Couldn't save the floating widgets. Please try again, or contact an administrator if it continues.",
        ),
      );
    } finally {
      setSaving(false);
    }
  };

  const canAdd = items.length < MAX_FLOATING_WIDGETS;
  const uploadsInFlight = uploading.size > 0;
  const locked = !canManage || saving;

  if (loadError) {
    return (
      <div>
        <div
          role="alert"
          className="text-head-sm bg-error-50 rounded-xl border border-red-300 px-4 py-3 text-red-800 dark:border-red-800 dark:bg-white/[0.02] dark:text-red-300"
        >
          <p className="font-medium">
            Couldn&rsquo;t load the floating widgets
          </p>
          <p className="mt-1">{loadError}</p>
        </div>
        <div className="mt-4">
          <Button size="sm" variant="outline" onClick={() => void hydrate()}>
            Try again
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-6 rounded-xl border border-gray-200 bg-gray-50 p-4 sm:p-5 dark:border-gray-800 dark:bg-white/[0.02]">
        <h4 className="text-head-md text-gray-900 dark:text-white">
          Floating widget on v2 Home
        </h4>
        <p className="text-head-md-desc mt-2 text-gray-600 dark:text-gray-400">
          A draggable bubble on the v2 Home screen (mobile and tablet). Set up
          to <strong>{MAX_FLOATING_WIDGETS}</strong> per market; the app shows
          the one active widget with the highest priority. Members can hide it
          with × until the next day. Times are in {timezoneLabel}, the {market}{" "}
          market clock. It reaches the app only while the server switch{" "}
          <code>FLOATING_WIDGET_ENABLED</code> is on.
        </p>
        {!canManage ? (
          <p className="text-head-sm-desc mt-3 rounded-lg border border-gray-200 bg-white px-3 py-2 text-gray-600 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-400">
            {hasBannerManage
              ? "Country teams cannot change floating widgets."
              : "Read only: changing floating widgets needs the banner:manage permission."}
          </p>
        ) : null}
        <div className="mt-4">
          <CmsMarketScopeBar
            pathname={pathname ?? "/banner/floating-widget"}
            search={searchParams.toString()}
            market={market}
          />
        </div>
      </div>

      {loading ? (
        <p
          role="status"
          className="text-head-sm text-gray-600 dark:text-gray-400"
        >
          Loading floating widgets…
        </p>
      ) : null}

      {!loading && items.length === 0 ? (
        <p className="text-head-sm rounded-xl border border-dashed border-gray-300 px-4 py-6 text-center text-gray-600 dark:border-gray-600 dark:text-gray-400">
          No floating widget for this market. Members see nothing until you add
          one and save.
        </p>
      ) : null}

      <div className="space-y-4">
        {items.map((item, index) => {
          const n = index + 1;
          const headingId = `fw-${item.key}-heading`;
          const status =
            nowMs === null
              ? null
              : floatingWidgetFormItemStatus(item, timezone, nowMs);
          const problem = showProblems ? problems[index] : null;
          const labelLeft = labelCharactersLeft(item.label);
          return (
            <section
              key={item.key}
              role="group"
              aria-labelledby={headingId}
              className="rounded-xl border border-gray-200 bg-gray-50 p-4 sm:p-5 dark:border-gray-800 dark:bg-white/[0.02]"
            >
              <div className="mb-4 flex items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h5
                    id={headingId}
                    className="text-head-sm text-gray-900 dark:text-white"
                  >
                    Widget {n} of {MAX_FLOATING_WIDGETS}
                  </h5>
                  {status ? (
                    <Badge size="sm" color={STATUS_BADGE[status]}>
                      {status}
                    </Badge>
                  ) : null}
                </div>
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => removeItem(item.key)}
                  aria-label={`Remove widget ${n}`}
                  className="text-head-sm inline-flex h-11 items-center justify-center rounded-lg border border-gray-300 bg-white px-4 text-gray-800 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 lg:h-9 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-300 dark:hover:bg-white/[0.06]"
                >
                  Remove
                </button>
              </div>

              {problem ? (
                <p
                  aria-live="polite"
                  className="text-head-sm-desc bg-error-50 mb-4 rounded-lg border border-red-300 px-3 py-2 text-red-700 dark:border-red-800 dark:bg-white/[0.02] dark:text-red-300"
                >
                  {problem}
                </p>
              ) : null}

              <div className="grid gap-5 lg:grid-cols-[1fr_16rem]">
                <div className="space-y-5">
                  <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
                    <div>
                      <label
                        htmlFor={`fw-${item.key}-label`}
                        className={LABEL_CLASS}
                      >
                        Label
                      </label>
                      <input
                        id={`fw-${item.key}-label`}
                        type="text"
                        value={item.label}
                        maxLength={FLOATING_WIDGET_LABEL_MAX_LENGTH}
                        disabled={locked}
                        onChange={(event) =>
                          updateItem(item.key, { label: event.target.value })
                        }
                        className={FIELD_CLASS}
                      />
                      <p className={HINT_CLASS}>
                        Read aloud to screen-reader users as the link name.{" "}
                        {labelLeft} characters left.
                      </p>
                    </div>
                    <div>
                      <label
                        htmlFor={`fw-${item.key}-priority`}
                        className={LABEL_CLASS}
                      >
                        Priority
                      </label>
                      <input
                        id={`fw-${item.key}-priority`}
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={FLOATING_WIDGET_PRIORITY_MAX}
                        step={1}
                        value={item.priority}
                        disabled={locked}
                        onChange={(event) =>
                          updateItem(item.key, { priority: event.target.value })
                        }
                        className={FIELD_CLASS}
                      />
                      <p className={HINT_CLASS}>
                        0–{FLOATING_WIDGET_PRIORITY_MAX}; higher wins.
                      </p>
                    </div>
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    {MEDIA_SLOTS.map((slot) => {
                      const inputId = `fw-${item.key}-${slot.variant}`;
                      const busy = uploading.has(`${item.key}:${slot.variant}`);
                      const url = item[slot.field];
                      return (
                        <div key={slot.variant}>
                          <label htmlFor={inputId} className={LABEL_CLASS}>
                            {slot.label}
                          </label>
                          <input
                            id={inputId}
                            type="file"
                            accept={slot.accept}
                            disabled={locked || busy}
                            onChange={(event) =>
                              void handleFilePicked(
                                item.key,
                                slot,
                                event.target,
                              )
                            }
                            className={FILE_CLASS}
                          />
                          {busy ? (
                            <p
                              role="status"
                              className="text-head-sm-desc text-brand-500 dark:text-brand-400 mt-1"
                            >
                              Uploading…
                            </p>
                          ) : url ? (
                            <div className="mt-1 flex items-center gap-2">
                              <p className="text-head-sm-desc min-w-0 flex-1 truncate text-gray-600 dark:text-gray-400">
                                {url}
                              </p>
                              {slot.variant === "animated" ? (
                                <button
                                  type="button"
                                  disabled={locked}
                                  onClick={() =>
                                    updateItem(item.key, {
                                      imageAnimatedUrl: "",
                                    })
                                  }
                                  aria-label={`Remove the animated upload from widget ${n}`}
                                  className="text-head-sm-desc text-red-600 hover:underline disabled:opacity-50 dark:text-red-300"
                                >
                                  Remove
                                </button>
                              ) : null}
                            </div>
                          ) : (
                            <p className={HINT_CLASS}>{slot.hint}</p>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <FloatingWidgetAppearanceEditor
                    value={item.appearance}
                    disabled={locked}
                    onChange={(appearance) =>
                      updateItem(item.key, { appearance })
                    }
                  />

                  <fieldset>
                    <legend className={LABEL_CLASS}>Motion</legend>
                    <div className="flex flex-wrap gap-2">
                      {FLOATING_WIDGET_MOTIONS.map((motion) => (
                        <label
                          key={motion}
                          className="has-[:checked]:border-brand-500 has-[:checked]:ring-brand-500/20 dark:has-[:checked]:border-brand-400 text-head-sm-desc flex cursor-pointer items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-gray-800 has-[:checked]:ring-2 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-300"
                        >
                          <input
                            type="radio"
                            name={`fw-${item.key}-motion`}
                            value={motion}
                            checked={item.motion === motion}
                            disabled={locked}
                            onChange={() => updateItem(item.key, { motion })}
                            className="text-brand-500 h-3.5 w-3.5 border-gray-300 dark:border-gray-600 dark:bg-gray-900"
                          />
                          <span>
                            {MOTION_OPTIONS[motion].label}
                            <span className="text-gray-600 dark:text-gray-400">
                              {" "}
                              — {MOTION_OPTIONS[motion].hint}
                            </span>
                          </span>
                        </label>
                      ))}
                    </div>
                    <p className={HINT_CLASS}>
                      Loops with a rest between runs, pauses when Home is off
                      screen, and is turned off for members who use Reduce
                      Motion.
                    </p>
                  </fieldset>

                  <FloatingWidgetDestinationPicker
                    idPrefix={`fw-${item.key}`}
                    linkKind={item.linkKind}
                    appKey={item.appKey}
                    appId={item.appId}
                    externalUrl={item.externalUrl}
                    disabled={locked}
                    onChange={(patch) => updateItem(item.key, patch)}
                  />

                  <fieldset className="space-y-3">
                    <legend className={LABEL_CLASS}>
                      Schedule ({timezoneLabel})
                    </legend>
                    <div className="grid gap-4 sm:grid-cols-2">
                      {(
                        [
                          ["startsAt", "Starts at"],
                          ["endsAt", "Ends at"],
                        ] as const
                      ).map(([field, name]) => (
                        <div key={field}>
                          <p className={LABEL_CLASS} aria-hidden="true">
                            {name}
                          </p>
                          <DatePicker
                            id={`fw-${item.key}-${field}`}
                            ariaLabel={`${name}, ${timezoneLabel}`}
                            value={item[field]}
                            enableTime
                            dateFormat={ADMIN_DATETIME_VALUE_FORMAT}
                            disabled={locked}
                            onValueChange={(next) =>
                              updateItem(item.key, { [field]: next })
                            }
                            className={FIELD_CLASS}
                          />
                        </div>
                      ))}
                    </div>
                    <p className={HINT_CLASS}>
                      Shown from the start (inclusive) until the end
                      (exclusive), both in {timezoneLabel}.
                    </p>
                  </fieldset>

                  <Switch
                    label="Enabled"
                    ariaLabel={`Widget ${n} enabled`}
                    checked={item.enabled}
                    disabled={locked}
                    onChange={(enabled) => updateItem(item.key, { enabled })}
                  />
                </div>

                <div>
                  <p className={LABEL_CLASS}>Preview</p>
                  <FloatingWidgetMotionPreview
                    appearance={item.appearance}
                    label={item.label}
                    imageUrl={item.imageStaticUrl}
                    animatedImageUrl={item.imageAnimatedUrl}
                    motion={item.motion}
                  />
                  <p className={HINT_CLASS}>
                    Shows the starting corner; members can drag it to either
                    side edge.
                  </p>
                </div>
              </div>
            </section>
          );
        })}
      </div>

      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Button
          size="sm"
          variant="outline"
          onClick={addItem}
          disabled={!canAdd || loading || locked}
        >
          {canAdd ? "Add widget" : `Add widget (max ${MAX_FLOATING_WIDGETS})`}
        </Button>
        <div className="flex items-center gap-3 sm:ml-auto">
          {uploadsInFlight ? (
            <span className="text-head-sm-desc text-gray-600 dark:text-gray-400">
              Waiting for image upload…
            </span>
          ) : null}
          <Button
            size="sm"
            onClick={() => void handleSave()}
            disabled={
              saving || loading || uploadsInFlight || !dirty || !canManage
            }
          >
            {saving ? "Saving…" : "Save widgets"}
          </Button>
        </div>
      </div>
    </div>
  );
}
