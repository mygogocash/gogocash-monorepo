"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo, useState, type FormEvent } from "react";

import { isActiveGoGoCashOffer } from "@/lib/isActiveGoGoCashOffer";
import {
  getOfferDisplayName,
  resolveAdminOfferLogoPath,
} from "@/lib/offerDisplay";
import { fetchOffersList, offersListQueryKey } from "@/lib/query/offersQueries";
import { pathImage } from "@/utils/helper";
import type { Offer } from "@/types/api";

import Button, { IconButton } from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import SortableList from "../ui/SortableList";
import StatusPill from "../ui/StatusPill";
import {
  CARD_VARIANT_OPTIONS,
  brandLabel,
  memberFacingTitle,
  type RailDraft,
} from "./landingRailsModel";

export type LandingRailsEditorProps = {
  open: boolean;
  draft: RailDraft | null;
  market: string;
  maxBrands: number;
  offerById: Map<string, Offer>;
  onRegisterOffers: (offers: readonly Offer[]) => void;
  onChange: (next: RailDraft) => void;
  onClose: () => void;
  onRemove: () => void;
  readOnly?: boolean;
  busy?: boolean;
};

type BrandRow = { id: string; label: string };

/**
 * Edit side panel for one landing rail (board 1B). Roomy 440px.
 * Title, emoji, On, See all, card style, one brand order, Remove rail.
 */
export default function LandingRailsEditor({
  open,
  draft,
  market,
  maxBrands,
  offerById,
  onRegisterOffers,
  onChange,
  onClose,
  onRemove,
  readOnly = false,
  busy = false,
}: LandingRailsEditorProps) {
  const [brandQuery, setBrandQuery] = useState("");
  const pickerActive = brandQuery.trim().length > 0;

  const pickerQuery = useMemo(
    () => ({
      search: brandQuery.trim(),
      page: 1,
      limit: 12,
      country: "",
      market,
    }),
    [brandQuery, market],
  );

  const offersQ = useQuery({
    queryKey: offersListQueryKey(pickerQuery),
    queryFn: () => fetchOffersList(pickerQuery),
    enabled: open && pickerActive && !readOnly,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

  if (!draft) {
    return (
      <DetailPanel
        open={false}
        title="A rail on edit mode"
        density="roomy"
        onClose={onClose}
        closeLabel="Close rail"
      >
        {null}
      </DetailPanel>
    );
  }

  const title = memberFacingTitle(draft);
  const listed = new Set(draft.brandIds);
  const atBrandCap = draft.brandIds.length >= maxBrands;
  const brandRows: BrandRow[] = draft.brandIds.map((id) => ({
    id,
    label: brandLabel(id, offerById),
  }));

  const offerChoices = (offersQ.data?.data ?? [])
    .filter(isActiveGoGoCashOffer)
    .filter((offer) => !listed.has(offer._id))
    .map((offer) => ({
      id: offer._id,
      label: getOfferDisplayName(offer),
      offer,
    }));

  function addBrand(offer: Offer) {
    if (readOnly || busy || atBrandCap) return;
    if (!isActiveGoGoCashOffer(offer)) return;
    if (listed.has(offer._id)) return;
    onRegisterOffers([offer]);
    onChange({
      ...draft!,
      brandIds: [...draft!.brandIds, offer._id],
    });
    setBrandQuery("");
  }

  return (
    <DetailPanel
      open={open}
      title={title}
      density="roomy"
      status={
        draft.enabled ? (
          <StatusPill status="Live" />
        ) : (
          <StatusPill label="Off" tone="neutral" />
        )
      }
      onClose={onClose}
      closeLabel="Close rail"
      recordId={draft.key}
      footer={
        readOnly ? undefined : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              variant="textDanger"
              disabled={busy}
              onClick={onRemove}
            >
              Remove rail
            </Button>
            <Button type="button" variant="secondary" onClick={onClose}>
              Close
            </Button>
          </div>
        )
      }
    >
      <form
        className="flex flex-col gap-5"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          onClose();
        }}
      >
        <DetailPanelSection title="Title members see">
          <div className="flex flex-col gap-3">
            <FormField
              label="Title members see"
              value={draft.title}
              disabled={readOnly || busy}
              onChange={(event) =>
                onChange({ ...draft, title: event.target.value })
              }
            />
            <FormField
              label="Emoji"
              value={draft.emoji}
              maxLength={4}
              disabled={readOnly || busy}
              help="Shown with the title in the app."
              onChange={(event) =>
                onChange({ ...draft, emoji: event.target.value })
              }
            />
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                role="switch"
                aria-checked={draft.enabled}
                aria-label="On"
                disabled={readOnly || busy}
                onClick={() => onChange({ ...draft, enabled: !draft.enabled })}
                className={`rounded-ggc-pill focus-visible:outline-ggc-focus relative inline-flex h-6 w-10 items-center border-0 p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed ${
                  draft.enabled ? "bg-ggc-accent" : "bg-ggc-line-strong"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`rounded-ggc-pill bg-ggc-surface block h-5 w-5 ${
                    draft.enabled ? "translate-x-4" : "translate-x-0"
                  }`}
                />
              </button>
              <span className="font-ggc text-ggc-body text-ggc-ink">On</span>
            </div>
          </div>
        </DetailPanelSection>

        <DetailPanelSection title="See all link">
          <FormField
            label="See all link"
            value={draft.link}
            disabled={readOnly || busy}
            placeholder="/category/Travel"
            onChange={(event) =>
              onChange({ ...draft, link: event.target.value })
            }
          />
        </DetailPanelSection>

        <DetailPanelSection title="Card style">
          <FormField
            as="select"
            label="Card style"
            options={[...CARD_VARIANT_OPTIONS]}
            value={draft.cardVariant || "brandLogoBadge"}
            disabled={readOnly || busy}
            onChange={(event) =>
              onChange({ ...draft, cardVariant: event.target.value })
            }
          />
        </DetailPanelSection>

        <DetailPanelSection title="Brands in order">
          <div className="flex flex-col gap-3">
            {brandRows.length === 0 ? (
              <p className="text-ggc-body text-ggc-ink-muted m-0">
                No brands in this rail yet.
              </p>
            ) : (
              <SortableList
                label="Brands in this rail, in order"
                items={brandRows}
                disabled={readOnly || busy}
                onReorder={(rows) =>
                  onChange({
                    ...draft,
                    brandIds: rows.map((row) => row.id),
                  })
                }
                renderItem={(row) => {
                  const offer = offerById.get(row.id);
                  const logoPath = offer
                    ? resolveAdminOfferLogoPath(offer)
                    : "";
                  return (
                    <div className="flex min-w-0 flex-auto items-center gap-2">
                      {logoPath ? (
                        <img
                          src={pathImage(logoPath)}
                          alt=""
                          className="border-ggc-line rounded-ggc-md size-8 border object-cover"
                        />
                      ) : (
                        <span className="bg-ggc-subtle border-ggc-line rounded-ggc-md size-8 border" />
                      )}
                      <span className="text-ggc-body text-ggc-ink min-w-0 flex-auto truncate font-medium">
                        {row.label}
                      </span>
                      {!readOnly ? (
                        <IconButton
                          type="button"
                          label={`Remove ${row.label}`}
                          icon="close"
                          size={28}
                          disabled={busy}
                          onClick={() =>
                            onChange({
                              ...draft,
                              brandIds: draft.brandIds.filter(
                                (id) => id !== row.id,
                              ),
                            })
                          }
                        />
                      ) : null}
                    </div>
                  );
                }}
              />
            )}

            <p className="text-ggc-caption text-ggc-ink-muted m-0 tabular-nums">
              {`${draft.brandIds.length} of ${maxBrands} brands · one order for phone and computer`}
            </p>

            {!readOnly ? (
              <>
                <FormField
                  label="Add a brand"
                  value={brandQuery}
                  placeholder="Name, partner or offer ID"
                  disabled={busy || atBrandCap}
                  help={
                    atBrandCap
                      ? `This rail is full (${maxBrands}). Remove a brand before adding another.`
                      : undefined
                  }
                  onChange={(event) => setBrandQuery(event.target.value)}
                />
                {pickerActive && !atBrandCap ? (
                  <ul
                    aria-label="Brand matches"
                    className="border-ggc-line m-0 flex list-none flex-col gap-1 border p-0"
                  >
                    {offerChoices.length === 0 ? (
                      <li className="text-ggc-caption text-ggc-ink-muted px-3 py-2">
                        No active brands match that search.
                      </li>
                    ) : (
                      offerChoices.map((choice) => (
                        <li key={choice.id} className="m-0">
                          <button
                            type="button"
                            className="font-ggc text-ggc-body text-ggc-ink hover:bg-ggc-subtle w-full px-3 py-2 text-left"
                            onClick={() => addBrand(choice.offer)}
                          >
                            {choice.label}
                          </button>
                        </li>
                      ))
                    )}
                  </ul>
                ) : null}
              </>
            ) : null}
          </div>
        </DetailPanelSection>
      </form>
    </DetailPanel>
  );
}
