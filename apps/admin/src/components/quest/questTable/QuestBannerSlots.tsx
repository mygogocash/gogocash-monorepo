import { QUEST_MEDIA_MAX_UPLOAD_BYTES } from "@gogocash/contracts";
import { pathImage } from "@/utils/helper";
import { MediaSlotInput } from "../MediaSlotInput";
import {
  QUEST_BANNER_FIELDS,
  QUEST_BANNER_SURFACE_LABEL,
  questBannerFieldsForSurface,
} from "../questBannerFields";
import { QUEST_BANNER_SURFACES } from "./questTableDrafts";
import type { QuestTableModel } from "./useQuestTable";

/** The banner upload slots, grouped by the surface a customer sees. */
export function QuestBannerSlots({ model }: { model: QuestTableModel }) {
  const {
    bannerValidationError,
    campaignDraft,
    canEditPresentation,
    creatingNew,
    selectedQuest,
    setCampaignDraft,
    stepperEnabled,
  } = model;
  return (
    <>
      {/*
        The artwork is the only part of a quest a customer actually
        sees, and it was presented as six identical file rows reading
        "No image set". Naming the section and how many are required
        makes the outstanding work countable at a glance.
      */}
      {stepperEnabled ? (
        <div className="mt-8 mb-3 flex flex-wrap items-baseline justify-between gap-3">
          <p className="text-[11px] font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
            Banners · {QUEST_BANNER_FIELDS.filter((f) => f.required).length}{" "}
            required
          </p>
          {/*
            The rule the server will judge these files by, stated
            before a file is chosen. An operator who only learns the
            shape rule from a rejection has already exported the
            wrong file — and the size on each slot alone reads as
            "exactly this", which would stop someone shipping a
            perfectly good 2x export.
          */}
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Bigger is fine · under{" "}
            {Math.floor(QUEST_MEDIA_MAX_UPLOAD_BYTES / (1024 * 1024))} MB each
          </p>
        </div>
      ) : null}

      {/*
        Grouped by the surface a customer sees, with English and Thai
        side by side, because the realistic mistake is uploading one
        language and forgetting the other. Six independent slots gave
        that away only by counting; a half-filled pair now reads amber
        from across the room.
      */}
      <div className="mt-4 flex flex-col gap-3">
        {QUEST_BANNER_SURFACES.map((surface) => {
          const surfaceFields = questBannerFieldsForSurface(surface);
          if (surfaceFields.length === 0) return null;
          const spec = surfaceFields[0];
          const isRequired = surfaceFields.some((f) => f.required);
          const filled = surfaceFields.filter((f) => {
            const resolved = pathImage(selectedQuest?.[f.slotKey], "banner");
            const saved =
              !creatingNew && resolved && !resolved.includes("placehold.co");
            return Boolean(campaignDraft[f.draftKey] || saved);
          }).length;
          const tone = !isRequired
            ? "req"
            : filled === surfaceFields.length
              ? "ok"
              : "warn";
          const pillLabel = !isRequired
            ? "Optional"
            : filled === surfaceFields.length
              ? "Both set"
              : filled === 0
                ? "Not set"
                : `${filled} of ${surfaceFields.length}`;
          const pillClass =
            tone === "ok"
              ? "bg-success-50 text-success-700 dark:bg-success-500/15 dark:text-success-400"
              : tone === "warn"
                ? "bg-warning-50 text-warning-700 dark:bg-warning-500/15 dark:text-warning-400"
                : "bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300";

          return (
            <div
              key={surface}
              className="rounded-xl border border-gray-200 bg-gray-50 p-4 dark:border-gray-800 dark:bg-white/[0.02]"
            >
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-3">
                <span>
                  <span className="text-sm font-semibold text-gray-900 dark:text-white">
                    {QUEST_BANNER_SURFACE_LABEL[surface]}
                  </span>
                  <span className="ml-2 text-xs text-gray-500 dark:text-gray-400">
                    {/*
                      A fixed frame states its exact size; a card
                      states only the width it needs, because its
                      height follows the picture. Printing an exact
                      size on a card would read as a demand and stop
                      someone shipping a taller graphic the API
                      accepts perfectly well.
                    */}
                    {spec.heightFlexible
                      ? `${spec.width} wide · any height`
                      : `${spec.width}×${spec.height}`}{" "}
                    · {isRequired ? "required" : "optional"}
                  </span>
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold tracking-wide uppercase ${pillClass}`}
                >
                  {pillLabel}
                </span>
              </div>
              <div className="flex flex-wrap gap-4">
                {surfaceFields.map((field) => {
                  const resolvedBanner = pathImage(
                    selectedQuest?.[field.slotKey],
                    "banner",
                  );
                  // `pathImage` substitutes a placeholder rather than returning
                  // nothing, so an unset slot arrives here looking like an image.
                  const currentUrl =
                    !creatingNew &&
                    resolvedBanner &&
                    !resolvedBanner.includes("placehold.co")
                      ? resolvedBanner
                      : null;
                  return (
                    <div
                      key={field.draftKey}
                      className="w-full min-w-0 sm:w-[260px]"
                    >
                      <MediaSlotInput
                        field={field}
                        currentUrl={currentUrl}
                        provenance={
                          creatingNew
                            ? undefined
                            : selectedQuest?.banner_asset_provenance?.[
                                field.slotKey
                              ]
                        }
                        file={campaignDraft[field.draftKey]}
                        creatingNew={creatingNew}
                        disabled={!canEditPresentation}
                        onSelect={(file) =>
                          setCampaignDraft((draft) => ({
                            ...draft,
                            [field.draftKey]: file,
                          }))
                        }
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      {bannerValidationError ? (
        <p className="mt-2 text-xs text-red-600 dark:text-red-400" role="alert">
          {bannerValidationError}
        </p>
      ) : null}
    </>
  );
}
