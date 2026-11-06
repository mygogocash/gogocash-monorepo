"use client";

import type { FormEvent } from "react";
import type { AdminV2FindCampaignResponse } from "@gogocash/contracts";

import { ErrorLine, SectionHead } from "../brands/parts";
import Button, { ButtonLink } from "../ui/Button";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import {
  LINK_PARTNER_LABELS,
  LINK_PARTNERS,
  type LinkPartner,
} from "../no-offer-brands/noOfferModel";
import { andList } from "./createBrandModel";
import HitBox from "./HitBox";

/** 4D: "This exact link was added before", when Find names who holds it. */
export type HeldLink =
  | {
      kind: "named";
      programId: string;
      programName: string;
      campaignId: string;
      countries: string;
    }
  | { kind: "unnamed"; text: string };

/**
 * 1 · Tracking link (board 4A): pick the partner, paste the link, Get info
 * (`POST /admin/find-campaign`). Get info stays off until a link is typed.
 */
export default function LinkFrame({
  partner,
  link,
  onPartner,
  onLink,
  onGetInfo,
  finding,
  answer,
  held,
  error,
  disabled,
}: {
  partner: LinkPartner;
  link: string;
  onPartner: (next: LinkPartner) => void;
  onLink: (next: string) => void;
  onGetInfo: () => void;
  finding: boolean;
  answer: AdminV2FindCampaignResponse | null;
  held: HeldLink | null;
  error: string | null;
  disabled: boolean;
}) {
  const label = LINK_PARTNER_LABELS[partner];
  const found = answer?.status === "found";
  const missing = answer?.status === "not_found";
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!disabled && link.trim() && !finding) onGetInfo();
  };
  return (
    <section aria-labelledby="create-link" className="flex flex-col gap-3">
      <SectionHead
        id="create-link"
        title="1 · Tracking link"
        description="Pick the partner and paste the link. Get info fills in the rest from the partner."
      />
      <form
        onSubmit={submit}
        className="rounded-ggc-xl border-ggc-line flex flex-wrap items-start gap-4 border px-4 py-4"
      >
        <FormField
          className="flex-[1_1_200px]"
          label="Partner"
          as="select"
          value={partner}
          disabled={disabled || finding}
          options={LINK_PARTNERS.map((value) => ({
            value,
            label: LINK_PARTNER_LABELS[value],
          }))}
          onChange={(event) => onPartner(event.target.value as LinkPartner)}
        />
        <FormField
          className="flex-[3_1_420px]"
          label="Tracking link"
          mono
          value={link}
          disabled={disabled || finding}
          placeholder="Paste the partner's tracking link"
          onChange={(event) => onLink(event.target.value)}
          state={found ? "valid" : missing ? "invalid" : "default"}
          icon={found ? "checkCircle" : missing ? "crossCircle" : undefined}
          live
          help={
            found
              ? `Found in ${label}'s campaigns`
              : missing
                ? `Not found in ${label}'s campaigns. Check the partner and the link.`
                : undefined
          }
        />
        <span className="flex pt-7">
          <Button
            type="submit"
            variant="secondary"
            disabled={disabled || !link.trim() || finding}
          >
            {finding ? "Getting info…" : "Get info"}
          </Button>
        </span>
      </form>
      {answer?.status === "not_supported" ? (
        <Notice tone="rule">
          {answer.message} Pick a brand or Create new: the link is added as
          pasted, as today.
        </Notice>
      ) : null}
      {held ? (
        <HitBox
          title="We have already promoted this brand"
          action={
            held.kind === "named" ? (
              <ButtonLink
                href={`/brands/${encodeURIComponent(held.programId)}`}
                variant="secondary"
                aria-label={`View ${held.programName}`}
              >
                View
              </ButtonLink>
            ) : null
          }
        >
          {held.kind === "named"
            ? `This exact link was added before: ${held.programName} · ${label} offer ${held.campaignId} · ${held.countries}.`
            : held.text}
        </HitBox>
      ) : null}
      {error ? <ErrorLine>{error}</ErrorLine> : null}
    </section>
  );
}

/** "Thailand and Singapore", or "Worldwide". */
export function heldCountries(
  codes: readonly string[],
  worldwide: boolean,
  nameOf: (code: string) => string,
): string {
  if (worldwide) return "Worldwide";
  return codes.length ? andList(codes.map(nameOf)) : "No country";
}
