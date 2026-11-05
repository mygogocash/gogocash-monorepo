"use client";

import React, {
  startTransition,
  useState,
  useEffect,
  useCallback,
  useMemo,
} from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
import Button from "@/components/ui/button/Button";
import toast from "react-hot-toast";
import { isDirty } from "@/lib/isDirty";
import { devApiError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { MAX_ADMIN_UPLOAD_BYTES } from "@/lib/uploadLimits";
import {
  fetchAdminAppOpenPopups,
  saveAdminAppOpenPopups,
  uploadAppOpenPopupMedia,
} from "@/lib/appOpenPopupApi";
import {
  APP_OPEN_POPUP_PLATFORM_LABELS,
  popupTimezoneForAdminMarket,
  popupTimezoneLabel,
  resolveAppOpenPopupUiStatus,
} from "@/lib/appOpenPopupUiStatus";
import { usePermissions } from "@/hooks/usePermissions";
import CmsMarketScopeBar from "@/components/market/CmsMarketScopeBar";
import DatePicker from "@/components/form/date-picker";
import { parseMarketFilter } from "@/lib/marketFilter";
import {
  APP_OPEN_POPUP_DURATIONS,
  APP_OPEN_POPUP_PLATFORMS,
  MAX_APP_OPEN_POPUPS,
  calendarDayIn,
  hasAppOpenPopupArtwork,
  normalizeAppOpenPopupPlatforms,
  type AppOpenPopup,
  type AppOpenPopupDuration,
  type AppOpenPopupInput,
  type AppOpenPopupPlatform,
} from "@gogocash/contracts";

/** Which artwork slot a file input feeds. */
type ImageField = "imageDesktop" | "imageMobile";

/**
 * One popup as the form edits it.
 *
 * `key` is local identity for React and for keying in-flight uploads.
 * `persistedId` is the server id, empty for a row that has never been saved —
 * it is sent back so the server can keep "seen" state stable across edits.
 * Both image fields hold the UPLOADED URL, never a `File`: the file is
 * uploaded the moment it is picked, so nothing can be silently dropped on save.
 */
interface AppOpenPopupFormItem {
  key: string;
  persistedId: string;
  imageDesktop: string;
  imageMobile: string;
  duration: AppOpenPopupDuration;
  link: string;
  startDate: string;
  endForever: boolean;
  endDate: string;
  enabled: boolean;
  /** #5117 — where the popup shows; kept in APP_OPEN_POPUP_PLATFORMS order. */
  platforms: AppOpenPopupPlatform[];
}

const DURATION_LABELS: Record<AppOpenPopupDuration, string> = {
  "3": "3 seconds",
  "5": "5 seconds",
  until_close: "Until user closes",
};

function makeKey() {
  return `popup-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function serverToItem(popup: AppOpenPopup): AppOpenPopupFormItem {
  return {
    key: popup.id || makeKey(),
    persistedId: popup.id,
    imageDesktop: popup.imageDesktop,
    imageMobile: popup.imageMobile,
    duration: popup.duration,
    link: popup.link,
    startDate: popup.startDate,
    endForever: popup.endForever,
    endDate: popup.endForever ? "" : popup.endDate,
    enabled: popup.enabled,
    // A popup saved before #5117 has no list and reads as every platform.
    platforms: normalizeAppOpenPopupPlatforms(popup.platforms),
  };
}

function defaultItem(): AppOpenPopupFormItem {
  return {
    key: makeKey(),
    persistedId: "",
    imageDesktop: "",
    imageMobile: "",
    duration: "5",
    link: "",
    startDate: "",
    endForever: true,
    endDate: "",
    enabled: true,
    platforms: [...APP_OPEN_POPUP_PLATFORMS],
  };
}

/**
 * Payload row. `order` is intentionally absent — the server assigns it from
 * array position, which is what the add/remove ordering UX already means.
 */
function toInput(item: AppOpenPopupFormItem): AppOpenPopupInput {
  return {
    ...(item.persistedId ? { id: item.persistedId } : {}),
    imageDesktop: item.imageDesktop,
    imageMobile: item.imageMobile,
    link: item.link.trim(),
    duration: item.duration,
    startDate: item.startDate.trim(),
    endForever: item.endForever,
    endDate: item.endForever ? "" : item.endDate.trim(),
    enabled: item.enabled,
    platforms: item.platforms,
  };
}

/** Draft row as a wire-shaped popup so UI status matches the server helper. */
function formItemAsPopup(
  item: AppOpenPopupFormItem,
  order: number,
): AppOpenPopup {
  return {
    id: item.persistedId || item.key,
    order,
    imageDesktop: item.imageDesktop,
    imageMobile: item.imageMobile,
    link: item.link,
    duration: item.duration,
    startDate: item.startDate,
    endForever: item.endForever,
    endDate: item.endDate,
    enabled: item.enabled,
    platforms: item.platforms,
  };
}

/** The tick list for one platform checkbox, kept in the fixed order. */
function togglePlatform(
  platforms: readonly AppOpenPopupPlatform[],
  platform: AppOpenPopupPlatform,
  on: boolean,
): AppOpenPopupPlatform[] {
  return APP_OPEN_POPUP_PLATFORMS.filter((candidate) =>
    candidate === platform ? on : platforms.includes(candidate),
  );
}

/** 1-based positions of popups with no platform ticked (the API refuses them). */
function noPlatformIndexes(items: readonly AppOpenPopupFormItem[]): number[] {
  return items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.platforms.length === 0)
    .map(({ index }) => index + 1);
}

function enabledWithoutArtworkIndexes(
  items: readonly AppOpenPopupFormItem[],
): number[] {
  return items
    .map((item, index) => ({ item, index }))
    .filter(
      ({ item }) =>
        item.enabled &&
        !hasAppOpenPopupArtwork({
          imageDesktop: item.imageDesktop,
          imageMobile: item.imageMobile,
        }),
    )
    .map(({ index }) => index + 1);
}

/** Comparable projection of everything that gets persisted — drives "dirty". */
function snapshot(items: AppOpenPopupFormItem[]) {
  return items.map(toInput);
}

function todayIsoDate(timezone: string): string {
  return calendarDayIn(new Date(), timezone);
}

type Props = {
  /** Load / reset state when this flips true (e.g. modal opened). */
  isActive?: boolean;
  /** Called after a server-confirmed save (e.g. close modal). */
  onSaved?: () => void;
  className?: string;
};

export default function AppOpenPopupSettingsForm({
  isActive = true,
  onSaved,
  className = "",
}: Props) {
  const { canMutateGlobal } = usePermissions();
  const mayMutateGlobal = canMutateGlobal ?? true;
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const market = parseMarketFilter(searchParams.get("market")) ?? "TH";
  const timezone = popupTimezoneForAdminMarket(market);
  const [items, setItems] = useState<AppOpenPopupFormItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** `${key}:${field}` for every upload currently in flight. */
  const [uploading, setUploading] = useState<ReadonlySet<string>>(new Set());
  const [initialSnapshot, setInitialSnapshot] = useState<
    ReturnType<typeof snapshot>
  >([]);

  const applyServerSet = useCallback((popups: AppOpenPopup[]) => {
    const next = popups.length > 0 ? popups.map(serverToItem) : [defaultItem()];
    setItems(next);
    setInitialSnapshot(snapshot(next));
  }, []);

  const hydrate = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      applyServerSet(await fetchAdminAppOpenPopups(market));
    } catch (err: unknown) {
      devApiError("App-open popup load failed:", err, "Load failed");
      setItems([]);
      setInitialSnapshot([]);
      setLoadError(
        getApiErrorMessage(
          err,
          "Couldn't load the modal popup configuration. Refresh to try again, or contact an administrator if it continues.",
        ),
      );
    } finally {
      setLoading(false);
    }
  }, [applyServerSet, market]);

  useEffect(() => {
    if (!isActive) return;
    // hydrate() sets loading/loadError synchronously before its first await, so
    // it has to go through a transition to stay off the urgent render path.
    startTransition(() => {
      void hydrate();
    });
  }, [isActive, hydrate]);

  const updateItem = useCallback(
    (key: string, patch: Partial<AppOpenPopupFormItem>) => {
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

  const handleImagePicked = useCallback(
    async (
      key: string,
      field: ImageField,
      input: HTMLInputElement,
    ): Promise<void> => {
      const file = input.files?.[0];
      if (!file) return;

      if (file.size > MAX_ADMIN_UPLOAD_BYTES) {
        toast.error(
          "That image is too large (over 32 MB). Compress it or export a smaller PNG/JPG/WebP, then try again.",
        );
        input.value = "";
        return;
      }

      const token = `${key}:${field}`;
      setUploadingFlag(token, true);
      try {
        const url = await uploadAppOpenPopupMedia(file);
        updateItem(key, { [field]: url });
        toast.success("Image uploaded. Save the configuration to publish it.");
      } catch (err: unknown) {
        devApiError(
          "App-open popup image upload failed:",
          err,
          "Upload failed",
        );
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
    setItems((prev) =>
      prev.length >= MAX_APP_OPEN_POPUPS ? prev : [...prev, defaultItem()],
    );
  };

  const removeItem = (key: string) => {
    setItems((prev) =>
      prev.length <= 1 ? prev : prev.filter((item) => item.key !== key),
    );
  };

  const handleSave = async () => {
    if (!mayMutateGlobal) return;
    const blocked = enabledWithoutArtworkIndexes(items);
    if (blocked.length > 0) {
      const list = blocked.join(", ");
      toast.error(
        `Popup ${list}: upload desktop or mobile artwork before enabling, or uncheck Enabled.`,
      );
      return;
    }
    const noPlatform = noPlatformIndexes(items);
    if (noPlatform.length > 0) {
      toast.error(
        `Popup ${noPlatform.join(", ")}: choose at least one platform it shows on.`,
      );
      return;
    }

    setSaving(true);
    try {
      // Server owns the cap, the enum, the date rules and the link rule; we
      // send what the operator built and report whatever it says back.
      const confirmed = await saveAdminAppOpenPopups(
        items.map(toInput),
        market,
      );
      applyServerSet(confirmed);
      toast.success(
        `Saved ${confirmed.length} modal popup${confirmed.length === 1 ? "" : "s"}.`,
      );
      onSaved?.();
    } catch (err: unknown) {
      devApiError("App-open popup save failed:", err, "Save failed");
      toast.error(
        getApiErrorMessage(
          err,
          "Couldn't save the modal popups. Please try again, or contact an administrator if it continues.",
        ),
      );
    } finally {
      setSaving(false);
    }
  };

  const canAdd = items.length < MAX_APP_OPEN_POPUPS;
  const uploadsInFlight = uploading.size > 0;
  const dirty = useMemo(
    () => isDirty(snapshot(items), initialSnapshot),
    [items, initialSnapshot],
  );

  const now = new Date();

  if (loadError) {
    return (
      <div className={className}>
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200"
        >
          <p className="font-medium">
            Couldn&rsquo;t load the modal popup configuration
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
    <div className={className}>
      <div className="mb-6 rounded-xl border border-gray-200 bg-gradient-to-br from-gray-50 to-white p-4 sm:p-5 dark:border-gray-800 dark:from-gray-900/80 dark:to-gray-900">
        <h4 className="text-lg font-semibold text-gray-900 dark:text-white">
          Modal popups on app open
        </h4>
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
          Configure up to <strong>{MAX_APP_OPEN_POPUPS}</strong> full-screen
          style popups shown when users open the app. This is the{" "}
          <strong>only</strong> customer home modal — there is no separate
          editable text intro. Set a <strong>redirect link</strong> for where
          taps should go (offer, shop, or external URL). Order follows the list,
          top to bottom. Images upload as soon as you pick them; the
          configuration is stored on the server and reaches the customer app on
          the next cold start. An empty or disabled set means nothing shows.
          Schedule days are calendar days in {popupTimezoneLabel(timezone)}.
        </p>
        {!mayMutateGlobal ? (
          <p className="mt-3 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs text-gray-600 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-300">
            Country teams cannot change worldwide app-open popups.
          </p>
        ) : null}
        <div className="mt-4">
          <CmsMarketScopeBar
            pathname={pathname ?? "/banner/modal-popups"}
            search={searchParams.toString()}
            market={market}
          />
        </div>
      </div>

      {loading ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Loading modal popup configuration…
        </p>
      ) : null}

      <div className="space-y-4">
        {items.map((item, index) => {
          const draftStatus = resolveAppOpenPopupUiStatus(
            formItemAsPopup(item, index + 1),
            now,
            timezone,
          );
          const artworkGuidanceId = `popup-artwork-guidance-${item.key}`;
          return (
            <div
              key={item.key}
              className="rounded-xl border border-gray-200 bg-gray-50/80 p-4 sm:p-5 dark:border-gray-600 dark:bg-white/[0.02]"
            >
              <div className="mb-3 flex items-center justify-between gap-2">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-gray-800 dark:text-gray-100">
                    Popup {index + 1} of {MAX_APP_OPEN_POPUPS}
                  </span>
                  <span className={draftStatus.badgeClass}>
                    {draftStatus.status}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => removeItem(item.key)}
                  disabled={items.length <= 1}
                  className="rounded-lg p-2 text-gray-400 hover:bg-gray-200 hover:text-red-600 disabled:opacity-40 dark:hover:bg-gray-700 dark:hover:text-red-400"
                  title="Remove this popup"
                  aria-label="Remove popup"
                >
                  <svg
                    className="h-5 w-5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                    />
                  </svg>
                </button>
              </div>

              <div className="space-y-4">
                <p
                  id={artworkGuidanceId}
                  className="text-head-sm-desc text-gray-600 dark:text-gray-400"
                >
                  The app draws its own close button over the top-right corner
                  of the card. Keep that corner of the artwork clear — roughly
                  13% of the image width in from the corner, or 145 px on a 1080
                  px-wide file — and never paint a close button into the image
                  itself.
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {(
                    [
                      ["imageDesktop", "Image (desktop)"],
                      ["imageMobile", "Image (mobile)"],
                    ] as const
                  ).map(([field, label]) => {
                    const inputId = `popup-${field}-${item.key}`;
                    const busy = uploading.has(`${item.key}:${field}`);
                    const url = item[field];
                    return (
                      <div key={field}>
                        <label
                          htmlFor={inputId}
                          className="mb-1 block text-xs font-medium text-gray-600 dark:text-gray-400"
                        >
                          {label}
                        </label>
                        <input
                          id={inputId}
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          aria-describedby={artworkGuidanceId}
                          disabled={busy || saving}
                          onChange={(e) =>
                            void handleImagePicked(item.key, field, e.target)
                          }
                          className="block w-full rounded-lg border border-gray-200 bg-white text-xs text-gray-800 file:mr-2 file:rounded file:border-0 file:bg-gray-100 file:px-3 file:py-1.5 disabled:opacity-50 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200 dark:file:bg-gray-800"
                        />
                        {busy ? (
                          <p
                            role="status"
                            className="text-brand-600 dark:text-brand-400 mt-1 text-xs"
                          >
                            Uploading…
                          </p>
                        ) : url ? (
                          <div className="mt-2">
                            <RemoteOrBlobImage
                              src={url}
                              alt={`${label} preview for popup ${index + 1}`}
                              width={320}
                              height={180}
                              className="h-auto w-full max-w-[200px] rounded-lg border border-gray-200 object-contain dark:border-gray-600"
                            />
                            <p className="mt-1 truncate text-xs text-gray-500 dark:text-gray-400">
                              {url}
                            </p>
                          </div>
                        ) : (
                          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                            No image uploaded.
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-gray-600 dark:text-gray-400">
                    Display duration
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {APP_OPEN_POPUP_DURATIONS.map((value) => (
                      <label
                        key={value}
                        className="has-[:checked]:border-brand-500 has-[:checked]:ring-brand-500/20 dark:has-[:checked]:border-brand-400 flex cursor-pointer items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs has-[:checked]:ring-2 dark:border-gray-600 dark:bg-gray-900"
                      >
                        <input
                          type="radio"
                          name={`duration-${item.key}`}
                          value={value}
                          checked={item.duration === value}
                          onChange={() =>
                            updateItem(item.key, { duration: value })
                          }
                          className="text-brand-500 h-3.5 w-3.5 border-gray-300 dark:border-gray-600 dark:bg-white/[0.03]"
                        />
                        <span className="text-gray-700 dark:text-gray-200">
                          {DURATION_LABELS[value]}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor={`popup-start-${item.key}`}
                      className="mb-1 block text-xs font-medium text-gray-600 dark:text-gray-400"
                    >
                      Start date
                    </label>
                    <DatePicker
                      id={`popup-start-${item.key}`}
                      ariaLabel="Start date"
                      value={item.startDate}
                      clearable
                      onValueChange={(next) =>
                        updateItem(item.key, { startDate: next })
                      }
                      className="focus:border-brand-500 focus:ring-brand-500/20 dark:focus:border-brand-400 h-11 w-full rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-800 focus:ring-2 focus:outline-none lg:h-9 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                    />
                    <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                      Optional. First {timezone} day this popup may show
                      (inclusive). Leave empty for no fixed start.
                    </p>
                  </div>
                  <div>
                    <span className="mb-1 block text-xs font-medium text-gray-600 dark:text-gray-400">
                      End date
                    </span>
                    <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2.5 text-sm text-gray-800 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200">
                      <input
                        type="checkbox"
                        checked={item.endForever}
                        onChange={(e) => {
                          const forever = e.target.checked;
                          updateItem(item.key, {
                            endForever: forever,
                            endDate: forever
                              ? ""
                              : item.endDate ||
                                item.startDate ||
                                todayIsoDate(timezone),
                          });
                        }}
                        className="text-brand-500 h-4 w-4 rounded border-gray-300 dark:border-gray-600 dark:bg-white/[0.03]"
                      />
                      No end date (forever)
                    </label>
                    {!item.endForever && (
                      <>
                        <div className="mt-2">
                          <DatePicker
                            id={`popup-end-${item.key}`}
                            ariaLabel="End date"
                            value={item.endDate}
                            minDate={item.startDate || undefined}
                            clearable
                            onValueChange={(next) =>
                              updateItem(item.key, { endDate: next })
                            }
                            className="focus:border-brand-500 focus:ring-brand-500/20 dark:focus:border-brand-400 h-11 w-full rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-800 focus:ring-2 focus:outline-none lg:h-9 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                          />
                        </div>
                        <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                          Last {timezone} day this popup may show (inclusive).
                        </p>
                      </>
                    )}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor={`popup-link-${item.key}`}
                    className="mb-1 block text-xs font-medium text-gray-600 dark:text-gray-400"
                  >
                    Redirect link (tap target)
                  </label>
                  <input
                    id={`popup-link-${item.key}`}
                    type="url"
                    value={item.link}
                    onChange={(e) =>
                      updateItem(item.key, { link: e.target.value })
                    }
                    placeholder="https://app.gogocash.co/offer/… or https://…"
                    className="focus:border-brand-500 focus:ring-brand-500/20 dark:focus:border-brand-400 h-11 w-full rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-800 placeholder:text-gray-400 focus:ring-2 focus:outline-none lg:h-9 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                  />
                  <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                    Absolute URL opened when the user taps this popup. Leave
                    empty to make the popup non-clickable.
                  </p>
                </div>

                <fieldset>
                  <legend className="text-head-sm-desc mb-1 block font-medium text-gray-600 dark:text-gray-400">
                    Shows on
                  </legend>
                  <div className="flex flex-wrap gap-2">
                    {APP_OPEN_POPUP_PLATFORMS.map((platform) => (
                      <label
                        key={platform}
                        className="text-head-sm-desc flex cursor-pointer items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-gray-800 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-300"
                      >
                        <input
                          type="checkbox"
                          checked={item.platforms.includes(platform)}
                          onChange={(e) =>
                            updateItem(item.key, {
                              platforms: togglePlatform(
                                item.platforms,
                                platform,
                                e.target.checked,
                              ),
                            })
                          }
                          className="text-brand-500 h-3.5 w-3.5 rounded border-gray-300 dark:border-gray-600 dark:bg-white/[0.03]"
                        />
                        {APP_OPEN_POPUP_PLATFORM_LABELS[platform]}
                      </label>
                    ))}
                  </div>
                  <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
                    Web covers every browser, including the LINE mini-app. App
                    versions released before this setting ignore it and show
                    every popup, so keep App Store, Google Play and
                    download-the-app popups switched off until those versions
                    are retired.
                  </p>
                </fieldset>

                <label className="flex cursor-pointer items-center gap-2 text-sm text-gray-800 dark:text-gray-200">
                  <input
                    type="checkbox"
                    checked={item.enabled}
                    onChange={(e) =>
                      updateItem(item.key, { enabled: e.target.checked })
                    }
                    className="text-brand-500 h-4 w-4 rounded border-gray-300 dark:border-gray-600 dark:bg-white/[0.03]"
                  />
                  Enabled
                </label>
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <button
          type="button"
          onClick={addItem}
          disabled={!canAdd || loading || !mayMutateGlobal}
          className="hover:border-brand-500 hover:text-brand-600 dark:hover:border-brand-400 dark:hover:text-brand-400 inline-flex h-11 items-center justify-center gap-2 rounded-lg border border-dashed border-gray-300 bg-white px-4 text-sm font-medium text-gray-600 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 lg:h-9 dark:border-gray-600 dark:bg-white/[0.03]"
        >
          <svg
            className="h-5 w-5"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M12 4v16m8-8H4"
            />
          </svg>
          Add popup {!canAdd ? `(max ${MAX_APP_OPEN_POPUPS})` : ""}
        </button>
        <div className="flex items-center gap-3 sm:ml-auto">
          {uploadsInFlight ? (
            <span className="text-xs text-gray-500 dark:text-gray-400">
              Waiting for image upload…
            </span>
          ) : null}
          <Button
            size="sm"
            onClick={() => void handleSave()}
            disabled={
              saving || loading || uploadsInFlight || !dirty || !mayMutateGlobal
            }
          >
            {saving ? "Saving…" : "Save configuration"}
          </Button>
        </div>
      </div>
    </div>
  );
}
