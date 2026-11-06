"use client";

import { useDeferredValue, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type {
  AdminV2BrandMatchCandidate,
  AdminV2BrandMatchCountry,
} from "@gogocash/contracts";

import { apiClient } from "@/lib/api";

import BrandLogo from "../brands/BrandLogo";
import { SectionHead } from "../brands/parts";
import FormField from "../ui/FormField";
import KeyValueList from "../ui/KeyValueList";
import StatusPill from "../ui/StatusPill";
import {
  andList,
  type BrandPick,
  type GroupChoice,
  WORLDWIDE_NOT_JOINABLE,
} from "./createBrandModel";

const REASON_WORDS: Record<AdminV2BrandMatchCandidate["reason"], string> = {
  same_name_and_website: "Same name and website",
  similar_name: "Similar name",
};

function candidateSub(c: AdminV2BrandMatchCandidate): string {
  if (c.programs_in_country === 0) return `A new country for ${c.name}`;
  const n = c.programs_in_country;
  const programs = `${n} ${n === 1 ? "program" : "programs"}`;
  return c.partners_in_country.length
    ? `${programs} · ${andList(c.partners_in_country)}`
    : programs;
}

function Row({
  label,
  checked,
  disabled,
  onToggle,
  name,
  logo,
  sub,
  why,
  recommended,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
  name: string;
  logo: string;
  sub: string;
  why: string;
  recommended?: boolean;
}) {
  return (
    <label
      className={`border-ggc-line grid grid-cols-[24px_minmax(0,1fr)_200px] items-center gap-3 border-t px-4 py-2.5 ${
        checked ? "bg-ggc-accent-tint" : ""
      } ${disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}
    >
      <input
        type="checkbox"
        className="size-4"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={onToggle}
      />
      <span className="flex min-w-0 items-center gap-3">
        <BrandLogo name={name} logo={logo} />
        <span className="flex min-w-0 flex-col">
          <span className="text-ggc-body text-ggc-ink flex flex-wrap items-center gap-2 font-bold">
            {name}
            {recommended ? (
              <StatusPill label="Recommended" tone="positive" />
            ) : null}
          </span>
          <span className="text-ggc-caption text-ggc-ink-muted">{sub}</span>
        </span>
      </span>
      <span className="text-ggc-body text-ggc-ink-muted">{why}</span>
    </label>
  );
}

/**
 * 2 · Brand group (board 4B): what the system matched on, our brands per
 * country (`POST /admin/brand-match`, Recommended ticked), Search other
 * brands, and "None of these: Create new". One brand per country.
 * Impact has no campaign API, so it lists no matches: search or Create new.
 */
export default function BrandGroupStep({
  from,
  category,
  countries,
  linkCountries,
  choice,
  onToggle,
  onReplace,
  onCreateNew,
  nameOf,
}: {
  /** What the brands were compared with; null for Impact. */
  from: { name: string } | null;
  category: string;
  countries: readonly AdminV2BrandMatchCountry[];
  linkCountries: readonly string[];
  choice: GroupChoice;
  /** One row ticked or unticked (`toggleBrandPick`). */
  onToggle: (pick: BrandPick) => void;
  /** A searched brand: these picks replace every other one. */
  onReplace: (picks: BrandPick[]) => void;
  onCreateNew: () => void;
  nameOf: (code: string) => string;
}) {
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search.trim());
  const others = useQuery({
    queryKey: ["create-brand", "search", query],
    queryFn: () => apiClient.listCanonicalBrands({ search: query, limit: 8 }),
    enabled: query.length >= 2,
  });
  const picks = choice.kind === "brands" ? choice.picks : [];
  const isPicked = (country: string, brandId: string) =>
    picks.some((p) => p.country === country && p.brandId === brandId);
  // A searched brand takes every country of the link (a link is in one
  // brand); Impact's link has no countries, so it takes the brand alone.
  const pickEverywhere = (
    brandId: string,
    name: string,
    defaultCountry?: string,
  ) => {
    const codes = linkCountries.length ? linkCountries : [""];
    const all = codes.every((code) => isPicked(code, brandId));
    onReplace(
      all
        ? []
        : codes.map((country) => ({
            country,
            brandId,
            name,
            logo: "",
            defaultCountry,
          })),
    );
  };
  const n = linkCountries.length;

  return (
    <section aria-labelledby="create-group" className="flex flex-col gap-3">
      <SectionHead
        id="create-group"
        title="2 · Brand group"
        description="The system matched the link with brands we already have. Pick one brand per country, or Create new."
      />
      {from ? (
        <KeyValueList
          parts={[
            {
              title: "From the link",
              items: [
                { label: "Name", value: from.name || "Not given" },
                { label: "Category", value: category || "Not given" },
                {
                  label: "Countries",
                  value: n ? andList(linkCountries.map(nameOf)) : "Not given",
                },
              ],
            },
          ]}
        />
      ) : null}
      <div className="rounded-ggc-xl border-ggc-line bg-ggc-surface flex flex-col border">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3">
          <span className="text-ggc-card-title text-ggc-ink flex-auto font-bold">
            Brand groups
          </span>
          <FormField
            className="flex-[0_1_280px]"
            label="Search other brands"
            hideLabel
            type="search"
            placeholder="Search other brands"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        {countries.map((country) => (
          <div
            key={country.country}
            role="group"
            aria-label={nameOf(country.country)}
          >
            <p className="text-ggc-body text-ggc-ink border-ggc-line bg-ggc-subtle m-0 border-t px-4 py-2 font-bold">
              {nameOf(country.country)}
            </p>
            {!country.in_your_markets ? (
              <p className="text-ggc-body text-ggc-ink-muted border-ggc-line m-0 border-t px-4 py-2.5">
                Outside your markets. No brand is named.
              </p>
            ) : country.candidates.length === 0 ? (
              <p className="text-ggc-body text-ggc-ink-muted border-ggc-line m-0 border-t px-4 py-2.5">
                No brand of ours matches here.
              </p>
            ) : (
              country.candidates.map((c) => (
                <Row
                  key={c.brand_id}
                  label={`Pick ${c.name} in ${nameOf(country.country)}`}
                  checked={isPicked(country.country, c.brand_id)}
                  disabled={c.switched_off || !c.joinable}
                  onToggle={() =>
                    onToggle({
                      country: country.country,
                      brandId: c.brand_id,
                      name: c.name,
                      logo: c.logo,
                    })
                  }
                  name={c.name}
                  logo={c.logo}
                  sub={
                    c.switched_off
                      ? "Switched off"
                      : !c.joinable
                        ? WORLDWIDE_NOT_JOINABLE
                        : candidateSub(c)
                  }
                  why={REASON_WORDS[c.reason]}
                  recommended={c.recommended}
                />
              ))
            )}
          </div>
        ))}
        {query.length >= 2 ? (
          <div role="group" aria-label="Other brands">
            <p className="text-ggc-body text-ggc-ink border-ggc-line bg-ggc-subtle m-0 border-t px-4 py-2 font-bold">
              Other brands
            </p>
            {others.isPending ? (
              <p className="text-ggc-body text-ggc-ink-muted border-ggc-line m-0 border-t px-4 py-2.5">
                Searching…
              </p>
            ) : (others.data?.data ?? []).length === 0 ? (
              <p className="text-ggc-body text-ggc-ink-muted border-ggc-line m-0 border-t px-4 py-2.5">
                {others.isError
                  ? "Our brands cannot be searched right now."
                  : `No brand of ours is named like “${query}”.`}
              </p>
            ) : (
              (others.data?.data ?? []).map((brand) => (
                <Row
                  key={brand._id}
                  label={`Pick ${brand.brand_name}`}
                  checked={
                    picks.length > 0 &&
                    picks.every((p) => p.brandId === brand._id)
                  }
                  onToggle={() =>
                    pickEverywhere(
                      brand._id,
                      brand.brand_name,
                      brand.default_country,
                    )
                  }
                  name={brand.brand_name}
                  logo=""
                  sub={n ? `In every country of the link` : "Takes the link"}
                  why="Your search"
                />
              ))
            )}
          </div>
        ) : null}
        <p className="text-ggc-body text-ggc-ink border-ggc-line bg-ggc-subtle m-0 border-t px-4 py-2 font-bold">
          None of these
        </p>
        <Row
          label="Pick Create new"
          checked={choice.kind === "new"}
          onToggle={onCreateNew}
          name="Create new"
          logo=""
          sub={
            n
              ? `A new brand for this link, in all ${n} ${n === 1 ? "country" : "countries"}`
              : "A new brand for this link"
          }
          why="—"
        />
      </div>
      <p className="text-ggc-caption text-ggc-ink-muted m-0">
        One brand per country.
      </p>
    </section>
  );
}
