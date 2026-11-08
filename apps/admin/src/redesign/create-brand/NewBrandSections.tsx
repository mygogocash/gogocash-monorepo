"use client";

import type { ReactNode } from "react";
import type {
  AdminV2BrandShopSlugCheck,
  AdminV2CountryRegionGroup,
} from "@gogocash/contracts";

import { SectionHead, Switch } from "../brands/parts";
import Button from "../ui/Button";
import FormField from "../ui/FormField";
import ImageUpload from "../ui/ImageUpload";
import CountriesField from "./CountriesField";
import type { CountryChoice } from "./createBrandModel";

const LOCKED = "pointer-events-none opacity-40 select-none";

const IMAGE_TYPES = ["image/webp", "image/png", "image/jpeg"] as const;
/**
 * `POST /brand` takes each file up to the API's media limit, 10 MB unless
 * `MEDIA_MAX_UPLOAD_BYTES` says otherwise (`resolveMaxUploadBytes` in
 * `apps/api/src/media/media-folders.config.ts`), the board's "up to 10 MB".
 */
const BRAND_MEDIA_MAX_BYTES = 10 * 1024 * 1024;

export type CategoryState =
  | { kind: "loading" }
  | { kind: "error"; retrying: boolean; onRetry: () => void }
  | { kind: "ready"; names: string[] };

export type SlugState =
  | { kind: "none" }
  | { kind: "checking" }
  | { kind: "answer"; check: AdminV2BrandShopSlugCheck }
  | { kind: "error"; message: string };

function slugHelp(
  state: SlugState,
  auto: boolean,
  oneCountry: boolean,
): { text: string; tone: "default" | "valid" | "invalid" } {
  if (state.kind === "checking") return { text: "Checking…", tone: "default" };
  if (state.kind === "error") return { text: state.message, tone: "invalid" };
  if (state.kind === "none") {
    return {
      text: "Lowercase letters, numbers and hyphens. Leave it empty for no shop page yet.",
      tone: "default",
    };
  }
  const { check } = state;
  if (check.available) {
    return {
      text: auto
        ? `Available · made from the brand name${oneCountry ? " and country" : ""}`
        : "Available",
      tone: "valid",
    };
  }
  if (check.reason === "taken") {
    return { text: "Taken by another brand. Type another.", tone: "invalid" };
  }
  return {
    text: "Lowercase letters, numbers and hyphens only, no hyphen at either end.",
    tone: "invalid",
  };
}

/**
 * The 4E brand sections: Brand (name, category, countries, and a box per
 * country the brand is already in), Logo and cover, Shop profile. Also the
 * whole of "Create brand without a link" (founder, decision 3 A).
 */
export default function NewBrandSections({
  first,
  locked = false,
  countriesLocked = false,
  name,
  onName,
  categories,
  category,
  onCategory,
  regions,
  regionsState,
  countries,
  onCountries,
  allowWorldwide,
  countriesHelp,
  nameOf,
  hits,
  media,
  logo,
  onLogo,
  cover,
  onCover,
  slug,
  onSlug,
  slugAuto,
  slugState,
  shopVisible,
  onShopVisible,
}: {
  /** The number of the Brand section on the page. */
  first: number;
  /**
   * Review round 2 L-a: the brand is created, so what POST /brand saved
   * (name, category, logo, cover, shop) is greyed and cannot be edited.
   */
  locked?: boolean;
  /** Countries are saved too (PUT /brand/:id/countries landed). */
  countriesLocked?: boolean;
  name: string;
  onName: (next: string) => void;
  categories: CategoryState;
  category: string;
  onCategory: (next: string) => void;
  regions: readonly AdminV2CountryRegionGroup[];
  regionsState: ReactNode;
  countries: CountryChoice;
  onCountries: (next: CountryChoice) => void;
  allowWorldwide: boolean;
  countriesHelp: string;
  nameOf: (code: string) => string;
  /** "We have already promoted this brand" boxes, one per country. */
  hits: ReactNode;
  /** Wraps Logo and cover and Shop profile (4F greys them). */
  media: (children: ReactNode) => ReactNode;
  logo: File | null;
  onLogo: (file: File) => void;
  cover: File | null;
  onCover: (file: File) => void;
  slug: string;
  onSlug: (next: string) => void;
  slugAuto: boolean;
  slugState: SlugState;
  shopVisible: boolean;
  onShopVisible: (next: boolean) => void;
}) {
  const help = slugHelp(
    slugState,
    slugAuto,
    !countries.worldwide && countries.codes.length === 1,
  );
  return (
    <>
      <section
        aria-labelledby="create-brand-info"
        className="flex flex-col gap-3"
      >
        <SectionHead
          id="create-brand-info"
          title={`${first} · Brand`}
          description="GoGoCash owns the brand's name. Members see it."
        />
        {hits}
        <div className="rounded-ggc-xl border-ggc-line flex flex-wrap gap-4 border px-4 py-4">
          <div
            inert={locked}
            aria-hidden={locked || undefined}
            className={`flex flex-[1_1_100%] flex-wrap gap-4 ${locked ? LOCKED : ""}`}
          >
            <FormField
              className="flex-[1_1_260px]"
              label="Brand name"
              value={name}
              maxLength={120}
              onChange={(event) => onName(event.target.value)}
              state={name.trim() ? "default" : "invalid"}
              showInvalid="after-touch"
              help={
                name.trim() ? "The name members see." : "Type the brand name."
              }
            />
            <div className="flex flex-[1_1_220px] flex-col gap-1.5">
              {categories.kind === "loading" ? (
                <>
                  <span className="text-ggc-body text-ggc-ink font-medium">
                    Category
                  </span>
                  <p
                    role="status"
                    className="text-ggc-body text-ggc-ink-muted m-0"
                  >
                    Loading categories…
                  </p>
                </>
              ) : categories.kind === "error" ? (
                <>
                  <span className="text-ggc-body text-ggc-ink font-medium">
                    Category
                  </span>
                  <div
                    role="alert"
                    className="flex flex-wrap items-center gap-3"
                  >
                    <p className="text-ggc-body text-ggc-danger m-0">
                      The category list cannot be read right now.
                    </p>
                    <Button
                      variant="secondary"
                      disabled={categories.retrying}
                      onClick={categories.onRetry}
                    >
                      {categories.retrying ? "Retrying…" : "Retry"}
                    </Button>
                  </div>
                </>
              ) : categories.names.length === 0 ? (
                <>
                  <span className="text-ggc-body text-ggc-ink font-medium">
                    Category
                  </span>
                  <p className="text-ggc-body text-ggc-ink-muted m-0">
                    No categories yet. Add one in Category first.
                  </p>
                </>
              ) : (
                <FormField
                  label="Category"
                  as="select"
                  value={category}
                  options={[
                    { value: "", label: "No category" },
                    ...categories.names.map((value) => ({
                      value,
                      label: value,
                    })),
                  ]}
                  onChange={(event) => onCategory(event.target.value)}
                />
              )}
            </div>
          </div>
          <div
            inert={countriesLocked}
            aria-hidden={countriesLocked || undefined}
            className={`flex-[1_1_100%] ${countriesLocked ? LOCKED : ""}`}
          >
            {regionsState ?? (
              <CountriesField
                regions={regions}
                value={countries}
                onChange={onCountries}
                allowWorldwide={allowWorldwide}
                help={countriesHelp}
                nameOf={nameOf}
              />
            )}
          </div>
        </div>
      </section>

      {media(
        <>
          <section
            aria-labelledby="create-media"
            className="flex flex-col gap-3"
          >
            <SectionHead
              id="create-media"
              title={`${first + 1} · Logo and cover`}
              description="GoGoCash keeps its own copy. Partner logos are never imported."
            />
            <div className="rounded-ggc-xl border-ggc-line flex flex-col gap-4 border px-4 py-4">
              <ImageUpload
                label="Square logo"
                types={IMAGE_TYPES}
                maxBytes={BRAND_MEDIA_MAX_BYTES}
                hint="Square, at least 144 × 144 px. Cut to a circle in round spots."
                file={logo}
                onFile={onLogo}
              />
              <ImageUpload
                label="Cover (optional)"
                types={IMAGE_TYPES}
                maxBytes={BRAND_MEDIA_MAX_BYTES}
                hint="1,200 × 410 px."
                file={cover}
                onFile={onCover}
              />
            </div>
          </section>
          <section
            aria-labelledby="create-shop"
            className="flex flex-col gap-3"
          >
            <SectionHead
              id="create-shop"
              title={`${first + 2} · Shop profile (optional)`}
            />
            <div className="rounded-ggc-xl border-ggc-line flex flex-wrap items-start gap-4 border px-4 py-4">
              <FormField
                className="flex-[1_1_260px]"
                label="Shop slug"
                mono
                maxLength={120}
                value={slug}
                onChange={(event) => onSlug(event.target.value)}
                state={help.tone}
                live
                help={help.text}
              />
              <div className="flex flex-[1_1_260px] flex-col gap-1.5">
                <span className="text-ggc-body text-ggc-ink font-medium">
                  Show the shop profile
                </span>
                <Switch
                  label="Show the shop profile when the brand goes live"
                  checked={shopVisible}
                  onChange={onShopVisible}
                />
              </div>
            </div>
          </section>
        </>,
      )}
    </>
  );
}
