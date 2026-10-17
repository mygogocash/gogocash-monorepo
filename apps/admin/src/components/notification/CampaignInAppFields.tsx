"use client";

import {
  CAMPAIGN_CTA_LABEL_MAX,
  CAMPAIGN_CTA_PATH_PREFIXES,
  CAMPAIGN_EXPIRED_VISIBLE_DAYS,
  CAMPAIGN_EXPIRY_MAX_DAYS,
  isCampaignCtaPathAllowed,
} from "@gogocash/contracts";
import { useState } from "react";

import DatePicker from "@/components/form/date-picker";
import Badge from "@/components/ui/badge/Badge";
import Button from "@/components/ui/button/Button";
import { ADMIN_DATETIME_VALUE_FORMAT } from "@/lib/adminDateTimeFormat";

import {
  CTA_DESTINATIONS,
  claimChecklist,
  formatIct,
  ictInputToIso,
  splitCtaPath,
  type CtaPrefix,
  type Draft,
} from "./campaignComposerModel";
import {
  HINT_CLASS,
  INPUT_CLASS,
  INSET_CLASS,
  LEGEND_CLASS,
  OPTION_CLASS,
  TEXT_CLASS,
  WARNING_BOX_CLASS,
} from "./campaignComposerStyles";

type PreviewLocale = "en" | "th" | "vi";

const LOCALES: ReadonlyArray<{
  id: PreviewLocale;
  name: string;
  title: "titleEn" | "titleTh" | "titleVi";
  body: "bodyEn" | "bodyTh" | "bodyVi";
  cta: "ctaEn" | "ctaTh" | "ctaVi";
}> = [
  { id: "en", name: "English", title: "titleEn", body: "bodyEn", cta: "ctaEn" },
  { id: "th", name: "Thai", title: "titleTh", body: "bodyTh", cta: "ctaTh" },
  {
    id: "vi",
    name: "Vietnamese",
    title: "titleVi",
    body: "bodyVi",
    cta: "ctaVi",
  },
];

/**
 * The card a member would see for one locale, with the same whole-message
 * English fallback the API applies (`resolveCampaignUpdateCopy`).
 */
function resolvePreview(draft: Draft, locale: PreviewLocale) {
  const pick = (id: PreviewLocale) => {
    const spec = LOCALES.find((entry) => entry.id === id);
    if (!spec) return null;
    const title = draft[spec.title].trim();
    const body = draft[spec.body].trim();
    if (!title || !body) return null;
    return { title, body, label: draft[spec.cta].trim() };
  };
  const own = pick(locale);
  if (own) return { ...own, fellBack: false };
  const english = pick("en");
  return english
    ? { ...english, fellBack: locale !== "en" }
    : { title: "", body: "", label: "", fellBack: false };
}

/**
 * The "GoGoCash updates" fields of a campaign: category, end date (ICT), the
 * button (an allowlisted destination plus a label per language), the claims
 * checklist, and a live preview of the card members see under
 * Activity › Messages.
 *
 * Mount with a `key` per campaign: the chosen destination is local state so a
 * half-typed path does not flip the picker back to "No button".
 */
export default function CampaignInAppFields({
  draft,
  disabled,
  promoUpdatesEnabled,
  onEdit,
}: {
  draft: Draft;
  disabled: boolean;
  promoUpdatesEnabled: boolean;
  onEdit: (patch: Partial<Draft>) => void;
}) {
  const [prefix, setPrefix] = useState<CtaPrefix | "">(
    () => splitCtaPath(draft.path)?.prefix ?? "",
  );
  const [previewLocale, setPreviewLocale] = useState<PreviewLocale>("en");

  const path = draft.path.trim();
  const onPrefix = prefix !== "" && draft.path.startsWith(prefix);
  const rest = onPrefix ? draft.path.slice(prefix.length) : "";
  const unknownPath = path !== "" && !onPrefix;
  const pathAllowed = isCampaignCtaPathAllowed(path);
  const promotional = draft.category === "promotional";
  const checklist = claimChecklist(draft);
  const card = resolvePreview(draft, previewLocale);
  const expiresIso = ictInputToIso(draft.expiresAt);

  const chooseDestination = (value: string) => {
    const next = (CAMPAIGN_CTA_PATH_PREFIXES as readonly string[]).includes(
      value,
    )
      ? (value as CtaPrefix)
      : "";
    setPrefix(next);
    // "No button" clears the labels too: a label without a destination is
    // refused by the API, and hidden labels would be refused invisibly.
    onEdit(
      next ? { path: next } : { path: "", ctaEn: "", ctaTh: "", ctaVi: "" },
    );
  };

  return (
    <div className="space-y-4">
      <fieldset className="space-y-2">
        <legend className={LEGEND_CLASS}>Category</legend>
        <label className={OPTION_CLASS}>
          <input
            type="radio"
            name="campaign-category"
            checked={draft.category === "service"}
            disabled={disabled}
            onChange={() => onEdit({ category: "service" })}
          />
          Service
        </label>
        <p className={HINT_CLASS}>
          Account and product news. Reaches every member in the audience; no
          opt-in needed.
        </p>
        <label className={OPTION_CLASS}>
          <input
            type="radio"
            name="campaign-category"
            checked={promotional}
            disabled={disabled || !promoUpdatesEnabled}
            onChange={() => onEdit({ category: "promotional" })}
          />
          Promotional
          {!promoUpdatesEnabled ? (
            <Badge size="sm" color="warning">
              Locked — legal review
            </Badge>
          ) : null}
        </label>
        <p className={HINT_CLASS}>
          Offers. Needs an end date and a second admin&rsquo;s approval
          {promoUpdatesEnabled
            ? "."
            : ", and cannot be chosen or sent until the legal review of promotional updates is complete."}
        </p>
      </fieldset>

      <label className="block space-y-1">
        <span className={TEXT_CLASS}>
          End date, Asia/Bangkok time (ICT){" "}
          {promotional ? "— required" : "— optional"}
        </span>
        <DatePicker
          id="notification-campaign-expiry"
          ariaLabel="End date (ICT)"
          className={INPUT_CLASS}
          clearable
          enableTime
          dateFormat={ADMIN_DATETIME_VALUE_FORMAT}
          value={draft.expiresAt}
          disabled={disabled}
          onValueChange={(next) => onEdit({ expiresAt: next })}
        />
        <span className={`block ${HINT_CLASS}`}>
          After the send starts and at most {CAMPAIGN_EXPIRY_MAX_DAYS} days
          later. Once it passes, the card stays in the feed for{" "}
          {CAMPAIGN_EXPIRED_VISIBLE_DAYS} days, dimmed and without its button.
        </span>
      </label>

      <fieldset className="space-y-2">
        <legend className={LEGEND_CLASS}>Button (optional)</legend>
        <label className="block space-y-1">
          <span className={TEXT_CLASS}>Opens</span>
          <select
            aria-label="Button destination"
            className={INPUT_CLASS}
            value={prefix}
            disabled={disabled}
            onChange={(event) => chooseDestination(event.target.value)}
          >
            <option value="">No button</option>
            {CAMPAIGN_CTA_PATH_PREFIXES.map((option) => (
              <option key={option} value={option}>
                {CTA_DESTINATIONS[option].label}
              </option>
            ))}
          </select>
        </label>
        {unknownPath ? (
          <div className={`space-y-2 ${WARNING_BOX_CLASS}`}>
            <p>
              The saved path {path} is not an allowed in-app destination. Pick
              one above, or remove it.
            </p>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => chooseDestination("")}
            >
              Remove this path
            </Button>
          </div>
        ) : null}
        {prefix ? (
          <>
            <label className="block space-y-1">
              <span className={TEXT_CLASS}>
                Rest of the path after {prefix}
              </span>
              <input
                aria-label="Rest of the path"
                className={INPUT_CLASS}
                value={rest}
                placeholder={CTA_DESTINATIONS[prefix].restHint}
                disabled={disabled}
                onChange={(event) =>
                  onEdit({ path: `${prefix}${event.target.value}` })
                }
              />
            </label>
            <p className={HINT_CLASS}>
              {pathAllowed
                ? `Opens ${path} in the app.`
                : `${path} is not an allowed destination yet. ${CTA_DESTINATIONS[prefix].restHint}.`}
            </p>
            {LOCALES.map((locale) => (
              <label key={locale.id} className="block space-y-1">
                <span className={TEXT_CLASS}>
                  {locale.name} button label
                  {locale.id === "en"
                    ? ""
                    : ` (needed when the ${locale.name} title and body are written)`}
                </span>
                <input
                  aria-label={`${locale.name} button label`}
                  className={INPUT_CLASS}
                  value={draft[locale.cta]}
                  maxLength={CAMPAIGN_CTA_LABEL_MAX}
                  disabled={disabled}
                  onChange={(event) =>
                    onEdit({ [locale.cta]: event.target.value })
                  }
                />
              </label>
            ))}
            <p className={HINT_CLASS}>
              Up to {CAMPAIGN_CTA_LABEL_MAX} characters per label.
            </p>
          </>
        ) : null}
      </fieldset>

      <div className="space-y-2">
        <p className={LEGEND_CLASS}>Claims checklist</p>
        <ul className="space-y-1">
          {checklist.map((item) => (
            <li
              key={item.id}
              className={`text-head-sm flex gap-2 ${
                item.tone === "ok"
                  ? "dark:text-success-600 text-green-700"
                  : "text-amber-700 dark:text-amber-600"
              }`}
            >
              <span aria-hidden="true">{item.tone === "ok" ? "✓" : "!"}</span>
              <span>{item.text}</span>
            </li>
          ))}
        </ul>
      </div>

      <section aria-label="In-app card preview" className={INSET_CLASS}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className={HINT_CLASS}>
            Preview: Activity › Messages › GoGoCash updates
          </p>
          <select
            aria-label="Preview language"
            className="text-head-sm rounded-lg border border-gray-300 bg-white px-3 py-2 text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
            value={previewLocale}
            onChange={(event) =>
              setPreviewLocale(event.target.value as PreviewLocale)
            }
          >
            {LOCALES.map((locale) => (
              <option key={locale.id} value={locale.id}>
                {locale.name}
              </option>
            ))}
          </select>
        </div>
        <div className="mt-3 space-y-2 rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]">
          {draft.category ? (
            <Badge size="sm" color={promotional ? "warning" : "primary"}>
              {promotional ? "Promotional" : "Service"}
            </Badge>
          ) : null}
          <p className="text-head-sm font-semibold text-gray-900 dark:text-white">
            {card.title || "No title yet"}
          </p>
          <p className={TEXT_CLASS}>{card.body || "No body yet"}</p>
          {card.label && pathAllowed ? (
            <span className="bg-brand-500 text-head-sm-desc inline-flex rounded-full px-3 py-1 font-medium text-white">
              {card.label}
            </span>
          ) : null}
          {expiresIso ? (
            <p className={HINT_CLASS}>Ends {formatIct(expiresIso)}</p>
          ) : null}
        </div>
        {card.fellBack ? (
          <p className={`mt-2 ${HINT_CLASS}`}>
            No complete{" "}
            {LOCALES.find((locale) => locale.id === previewLocale)?.name} title
            and body, so these members read the English update.
          </p>
        ) : null}
      </section>
    </div>
  );
}
