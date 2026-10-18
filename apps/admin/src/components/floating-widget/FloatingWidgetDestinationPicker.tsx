"use client";

import {
  BANNER_APP_DESTINATION_OPTIONS,
  isBannerAppDestination,
  type FloatingWidgetLinkKind,
} from "@gogocash/contracts";

import BannerDestinationIdPicker from "@/components/banner/BannerDestinationIdPicker";
import {
  externalUrlHint,
  type FloatingWidgetFormItem,
} from "./floatingWidgetForm";

/**
 * Where a floating widget sends the member: a CLOSED in-app page from the
 * banner destination registry (plus its id for brand/category/quest-round
 * pages), or an https link. Keys, not paths, so a widget cannot be saved
 * pointing somewhere the app cannot route (plan D11). The app re-checks the
 * link at tap time and hides the widget rather than open a bad one.
 */

type DestinationFields = Pick<
  FloatingWidgetFormItem,
  "linkKind" | "appKey" | "appId" | "externalUrl"
>;

type Props = DestinationFields & {
  /** Unique per widget; prefixes every control id. */
  idPrefix: string;
  disabled: boolean;
  onChange: (patch: Partial<DestinationFields>) => void;
};

const MODES: ReadonlyArray<{ value: FloatingWidgetLinkKind; label: string }> = [
  { value: "app", label: "In-app page" },
  { value: "external", label: "External https link" },
];

const CONTROL_CLASS =
  "focus:border-brand-500 focus:ring-brand-500/20 dark:focus:border-brand-400 h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-head-sm text-gray-800 placeholder:text-gray-400 focus:ring-2 focus:outline-none disabled:opacity-50 lg:h-9 dark:border-gray-600 dark:bg-gray-900 dark:text-white";

const AWAITING_ID_COPY: Record<string, string> = {
  shop: "Choose a brand to finish this destination.",
  category: "Choose a category to finish this destination.",
  questRound: "Enter a quest round id to finish this destination.",
};

export default function FloatingWidgetDestinationPicker({
  idPrefix,
  linkKind,
  appKey,
  appId,
  externalUrl,
  disabled,
  onChange,
}: Props) {
  const selected = BANNER_APP_DESTINATION_OPTIONS.find(
    (option) => option.key === appKey,
  );
  const needsId = Boolean(selected?.needsId);
  const destination =
    needsId && appId.trim() ? `${appKey}:${appId.trim()}` : appKey;
  const awaitingId = needsId && appId.trim() === "";
  const unknownDestination =
    appKey !== "" && !awaitingId && !isBannerAppDestination(destination);
  const urlHint = externalUrlHint(externalUrl);
  const keyId = `${idPrefix}-app-page`;
  const urlId = `${idPrefix}-https-link`;

  return (
    <fieldset className="space-y-3">
      <legend className="text-head-sm mb-1 text-gray-800 dark:text-gray-300">
        Destination
      </legend>
      <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
        Pick an in-app page to keep members inside the app. Use an https link
        only for partner or third-party pages.
      </p>

      {/*
        Switching mode clears the other mode's value, so a hidden leftover URL
        never sits behind an in-app choice (same rule as the banner form).
      */}
      <div className="flex flex-wrap gap-4">
        {MODES.map((mode) => (
          <label
            key={mode.value}
            className="text-head-sm flex items-center gap-2 text-gray-800 dark:text-gray-300"
          >
            <input
              type="radio"
              name={`${idPrefix}-link-kind`}
              value={mode.value}
              checked={linkKind === mode.value}
              disabled={disabled}
              onChange={() =>
                onChange({
                  linkKind: mode.value,
                  appKey: "",
                  appId: "",
                  externalUrl: "",
                })
              }
              className="text-brand-500 h-4 w-4 border-gray-300 dark:border-gray-600 dark:bg-gray-900"
            />
            {mode.label}
          </label>
        ))}
      </div>

      {linkKind === "app" ? (
        <div className="space-y-2">
          <label
            htmlFor={keyId}
            className="text-head-sm block text-gray-800 dark:text-gray-300"
          >
            App page
          </label>
          <select
            id={keyId}
            value={appKey}
            disabled={disabled}
            onChange={(event) =>
              onChange({ appKey: event.target.value, appId: "" })
            }
            className={CONTROL_CLASS}
          >
            <option value="">Select a page…</option>
            {BANNER_APP_DESTINATION_OPTIONS.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
          {needsId ? (
            <BannerDestinationIdPicker
              destinationKey={appKey}
              value={appId}
              disabled={disabled}
              onChange={(id) => onChange({ appId: id })}
            />
          ) : null}
          {awaitingId ? (
            <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
              {AWAITING_ID_COPY[appKey] ??
                "Choose an id to finish this destination."}
            </p>
          ) : null}
          {unknownDestination ? (
            <p className="text-head-sm-desc text-red-600 dark:text-red-300">
              This destination is not one the app can open. Pick a page from the
              list.
            </p>
          ) : null}
        </div>
      ) : (
        <div className="space-y-2">
          <label
            htmlFor={urlId}
            className="text-head-sm block text-gray-800 dark:text-gray-300"
          >
            https link
          </label>
          <input
            id={urlId}
            type="url"
            inputMode="url"
            value={externalUrl}
            disabled={disabled}
            placeholder="https://partner.example.com/promo"
            aria-invalid={urlHint ? true : undefined}
            aria-describedby={urlHint ? `${urlId}-hint` : undefined}
            onChange={(event) => onChange({ externalUrl: event.target.value })}
            className={CONTROL_CLASS}
          />
          {urlHint ? (
            <p
              id={`${urlId}-hint`}
              className="text-head-sm-desc text-red-600 dark:text-red-300"
            >
              {urlHint}
            </p>
          ) : null}
        </div>
      )}
    </fieldset>
  );
}
