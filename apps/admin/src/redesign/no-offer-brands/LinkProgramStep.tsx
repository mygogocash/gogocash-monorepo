"use client";

/**
 * Shared "Link a program" step (#4217 / page 30 board 1B). Exported for
 * Create brand (#3513) to import unchanged. Paste + Find (#3890) is live;
 * searching the partner's program catalogue stays greyed until a search API
 * lands. Attach uses today's Super Admin `POST /brand/:id/integrations`.
 */

import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import type { AdminV2FindCampaignFound } from "@gogocash/contracts";

import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import { findPartnerCampaign, linkProgramToBrand } from "./noOfferApi";
import {
  LINK_COUNTRIES,
  LINK_PARTNER_LABELS,
  LINK_PARTNERS,
  attachBodyFromPaste,
  defaultLinkCountry,
  foundProgramLines,
  type LinkCountry,
  type LinkPartner,
} from "./noOfferModel";

export type LinkProgramStepProps = {
  open: boolean;
  brandId: string;
  brandName: string;
  defaultCountry?: string;
  /** Super Admin only — Find and Link stay off for everyone else. */
  canLink: boolean;
  onClose: () => void;
  /** Called after a successful attach; `offerId` when the API returned one. */
  onLinked: (offerId: string | null) => void;
};

/**
 * Side panel: pick a partner, paste a tracking link, Find the campaign, then
 * Link program. Impact Find answers "not supported"; paste+attach still works.
 */
export default function LinkProgramStep({
  open,
  brandId,
  brandName,
  defaultCountry,
  canLink,
  onClose,
  onLinked,
}: LinkProgramStepProps) {
  const [partner, setPartner] = useState<LinkPartner>("involve");
  const [link, setLink] = useState("");
  const [country, setCountry] = useState<LinkCountry>(() =>
    defaultLinkCountry(defaultCountry),
  );
  const [found, setFound] = useState<AdminV2FindCampaignFound | null>(null);
  const [findNote, setFindNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function resetFind() {
    setFound(null);
    setFindNote(null);
  }

  const findMutation = useMutation({
    mutationFn: () => findPartnerCampaign({ partner, link: link.trim() }),
    onSuccess: (answer) => {
      setError(null);
      if (answer.status === "found") {
        setFound(answer);
        setFindNote(null);
        setCountry(defaultLinkCountry(defaultCountry, answer.countries));
        return;
      }
      setFound(null);
      setFindNote(answer.message);
    },
    onError: (err) => {
      resetFind();
      setError(getApiErrorMessage(err, "Could not find that program."));
    },
  });

  const linkMutation = useMutation({
    mutationFn: async () => {
      const body = attachBodyFromPaste({
        partner,
        trackingLink: link,
        country,
      });
      return linkProgramToBrand(brandId, body);
    },
    onSuccess: (offer) => {
      setError(null);
      const offerId =
        offer && typeof (offer as { _id?: unknown })._id === "string"
          ? (offer as { _id: string })._id
          : null;
      onLinked(offerId);
    },
    onError: (err) => {
      setError(getApiErrorMessage(err, "Could not link this program."));
    },
  });

  const busy = findMutation.isPending || linkMutation.isPending;
  const canFind = canLink && link.trim().length > 0 && !busy;
  const canSubmit =
    canLink && link.trim().length > 0 && !busy && !linkMutation.isPending;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;
    linkMutation.mutate();
  }

  return (
    <DetailPanel
      open={open}
      title="Link a program"
      density="roomy"
      onClose={onClose}
      closeLabel="Close link a program"
      recordId={brandId}
      meta={
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          {brandName} · once linked it moves to Brands
        </p>
      }
      footer={
        canLink ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="link-program-form"
              variant="primary"
              disabled={!canSubmit}
            >
              {linkMutation.isPending ? "Linking…" : "Link program"}
            </Button>
          </div>
        ) : undefined
      }
    >
      <form
        id="link-program-form"
        className="flex flex-col gap-5"
        onSubmit={onSubmit}
      >
        {!canLink ? (
          <Notice tone="rule">
            Only a Super Admin can link a program. Ask one to attach a partner
            link for this brand.
          </Notice>
        ) : null}

        {error ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {error}
          </p>
        ) : null}

        <DetailPanelSection title="Partner">
          <FormField
            as="select"
            label="Partner"
            value={partner}
            disabled={!canLink || busy}
            options={LINK_PARTNERS.map((value) => ({
              value,
              label: LINK_PARTNER_LABELS[value],
            }))}
            onChange={(event) => {
              setPartner(event.target.value as LinkPartner);
              resetFind();
            }}
          />
        </DetailPanelSection>

        <DetailPanelSection title="Partner link">
          <div className="flex flex-col gap-3">
            <FormField
              label="Tracking link"
              type="url"
              value={link}
              disabled={!canLink || busy}
              placeholder="Paste the partner tracking link"
              onChange={(event) => {
                setLink(event.target.value);
                resetFind();
              }}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={!canFind}
                aria-label="Find the partner program"
                onClick={() => findMutation.mutate()}
              >
                {findMutation.isPending ? "Finding…" : "Find"}
              </Button>
            </div>
            {findNote ? (
              <p className="text-ggc-body text-ggc-ink-muted m-0">{findNote}</p>
            ) : null}
            {found ? (
              <div
                className="rounded-ggc-lg border border-[color-mix(in_srgb,var(--color-ggc-accent)_35%,var(--color-ggc-line))] bg-[color-mix(in_srgb,var(--color-ggc-accent)_8%,var(--color-ggc-surface))] px-3.5 py-3"
                data-testid="found-program-card"
              >
                <p className="text-ggc-caption text-ggc-ink-muted m-0 mb-2 font-medium">
                  Program found
                </p>
                <dl className="m-0 flex flex-col gap-1.5">
                  {foundProgramLines(found, partner).map((row) => (
                    <div
                      key={row.label}
                      className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5"
                    >
                      <dt className="text-ggc-caption text-ggc-ink-muted m-0">
                        {row.label}
                      </dt>
                      <dd className="text-ggc-body text-ggc-ink m-0 font-medium">
                        {row.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            ) : null}
          </div>
        </DetailPanelSection>

        <DetailPanelSection title="Search programs">
          <StateBlock variant="waiting">
            <div className="border-ggc-line bg-ggc-subtle rounded-ggc-lg border px-3.5 py-2.5">
              <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                Search the partner&apos;s programs
              </p>
              <p className="text-ggc-caption text-ggc-ink-muted m-0 mt-1">
                Type a campaign name to pick one without pasting a link.
              </p>
            </div>
          </StateBlock>
        </DetailPanelSection>

        <DetailPanelSection title="Country route">
          <FormField
            as="select"
            label="Country"
            value={country}
            disabled={!canLink || busy}
            options={LINK_COUNTRIES.map((value) => ({
              value,
              label: value,
            }))}
            onChange={(event) => setCountry(event.target.value as LinkCountry)}
          />
        </DetailPanelSection>
      </form>
    </DetailPanel>
  );
}
