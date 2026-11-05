"use client";

import type { AdminV2FindCampaignFound } from "@gogocash/contracts";

import { maxCapCurrency } from "@/lib/offerMaxCap";

import BrandLogo from "../brands/BrandLogo";
import { SectionHead } from "../brands/parts";
import { formatMoney } from "../format";
import Button from "../ui/Button";
import KeyValueList, { type KeyValueItem } from "../ui/KeyValueList";
import { andList, type BrandPick } from "./createBrandModel";

const NOT_GIVEN = "Not given";

/** 2 · Brand group after Confirm (4C): which brand each country joins. */
export function JoinedGroup({
  picks,
  nameOf,
  onChange,
}: {
  picks: readonly BrandPick[];
  nameOf: (code: string) => string;
  /** Back to the brand group; left out once this page created a brand. */
  onChange?: () => void;
}) {
  const first = picks[0];
  const items: KeyValueItem[] = picks.map((p) => ({
    label: p.country ? nameOf(p.country) : "The link",
    value: `Joins ${p.name}`,
  }));
  return (
    <section aria-labelledby="create-group" className="flex flex-col gap-3">
      <SectionHead
        id="create-group"
        title="2 · Brand group"
        description="The link joins these brands. Their logo, cover and shop page stay as they are."
        actions={
          onChange ? (
            <Button variant="secondary" size="header" onClick={onChange}>
              Change
            </Button>
          ) : null
        }
      />
      <KeyValueList parts={[{ items }]} />
      {first ? (
        <div className="flex items-center gap-3">
          <BrandLogo name={first.name} logo={first.logo} />
          <span className="text-ggc-caption text-ggc-ink-muted">
            Logo and cover from {first.name}. Change them on the brand page.
          </span>
        </div>
      ) : null}
    </section>
  );
}

/** 2 · Brand group for Create new (4E). */
export function NewGroup({
  linkCountries,
  nameOf,
  onChange,
}: {
  linkCountries: readonly string[];
  nameOf: (code: string) => string;
  /** Back to the brand group; left out once this page created a brand. */
  onChange?: () => void;
}) {
  return (
    <section aria-labelledby="create-group" className="flex flex-col gap-3">
      <SectionHead
        id="create-group"
        title="2 · Brand group"
        description="A new brand for this link. Fill in the brand below."
        actions={
          onChange ? (
            <Button variant="secondary" size="header" onClick={onChange}>
              Change
            </Button>
          ) : null
        }
      />
      <KeyValueList
        parts={[
          {
            items: [
              {
                label: "Brand group",
                value: "Create new",
              },
              {
                label: "The link runs in",
                value: linkCountries.length
                  ? andList(linkCountries.map(nameOf))
                  : NOT_GIVEN,
              },
            ],
          },
        ]}
      />
    </section>
  );
}

/**
 * Campaign from <partner> (4C, 4E): read only, from Find. A value the
 * partner did not give stays empty, never guessed (#3890).
 */
export function CampaignBlock({
  number,
  partnerLabel,
  found,
  countries,
}: {
  number: number;
  partnerLabel: string;
  found: AdminV2FindCampaignFound;
  countries: string;
}) {
  const items: KeyValueItem[] = [
    { label: "Partner", value: partnerLabel },
    {
      label: "Offer ID",
      value: found.campaign_id || NOT_GIVEN,
      mono: Boolean(found.campaign_id),
      ...(found.campaign_id
        ? { copy: { text: found.campaign_id, label: "Copy offer ID" } }
        : {}),
    },
    {
      label: "Partner offer name",
      value: found.name || NOT_GIVEN,
      ...(found.name
        ? { copy: { text: found.name, label: "Copy partner offer name" } }
        : {}),
    },
    { label: "Tracking model", value: found.tracking_model || NOT_GIVEN },
    { label: "Partner rate", value: found.rate || NOT_GIVEN },
    {
      label: "Max cap",
      value:
        found.max_cap != null
          ? formatMoney(found.max_cap, maxCapCurrency(found.currency))
          : NOT_GIVEN,
    },
    { label: "Currency", value: found.currency || NOT_GIVEN },
    { label: "Category", value: found.category || NOT_GIVEN },
    {
      label: "Approved for GoGoCash",
      value:
        found.approved === null
          ? NOT_GIVEN
          : found.approved
            ? "Approved"
            : "Not approved",
    },
    {
      label: "Cashback rule",
      value:
        found.cashback_rule === "allowed"
          ? "Allowed"
          : found.cashback_rule === "prohibited"
            ? "Not allowed"
            : (found.cashback_rule_note ?? NOT_GIVEN),
    },
    { label: "Countries", value: countries || NOT_GIVEN },
  ];
  return (
    <section aria-labelledby="create-campaign" className="flex flex-col gap-3">
      <SectionHead
        id="create-campaign"
        title={`${number} · Campaign from ${partnerLabel}`}
        description="From the partner's campaign data. Nothing to type here."
      />
      <KeyValueList parts={[{ items }]} />
    </section>
  );
}
