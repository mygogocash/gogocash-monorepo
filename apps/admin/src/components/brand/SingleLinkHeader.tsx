"use client";

import { countryNameToLaunchCode } from "@/lib/rbac/geoScope";
import { getOfferDisplayName } from "@/lib/offerDisplay";
import type { Offer } from "@/types/api";
import type { BrandPageView } from "@/types/brandPages";
import { pathImage } from "@/utils/helper";

import BrandCover, { type BrandMediaFiles } from "./BrandCover";
import { countryLabel, partnerLabel } from "./brandPageDisplay";
import { Chip } from "./brandPageUi";

const WORLDWIDE = new Set(["GLOBAL", "INTERNATIONAL"]);

function linkCountries(offer: Offer): { codes: string[]; worldwide: boolean } {
  const iso = (offer.countries_iso ?? []).map((c) => c.toUpperCase());
  if (offer.is_global || iso.some((c) => WORLDWIDE.has(c))) {
    return { codes: [], worldwide: true };
  }
  const codes = iso.filter((c) => /^[A-Z]{2}$/.test(c));
  if (codes.length) return { codes, worldwide: false };
  const fromName = countryNameToLaunchCode(offer.countries);
  return { codes: fromName ? [fromName.toUpperCase()] : [], worldwide: false };
}

/**
 * A brand with one tracking link keeps today's page under this header, which
 * works like the brand page's: logo and cover as the app shows them, with
 * Edit to replace them. `brand` is set when the link belongs to a brand: the
 * brand's own images then show first and a save lands on the brand.
 */
export default function SingleLinkHeader({
  offer,
  brand,
  canEdit = false,
  canEditCover = true,
  onSaveMedia,
}: {
  offer: Offer;
  brand?: Pick<BrandPageView, "brand" | "media"> | null;
  canEdit?: boolean;
  /** False when this admin may change the brand's logo only (#2876). */
  canEditCover?: boolean;
  onSaveMedia?: (files: BrandMediaFiles) => Promise<void>;
}) {
  const name = getOfferDisplayName(offer, offer._id);
  const { codes, worldwide } = linkCountries(offer);
  const where = worldwide
    ? "Worldwide"
    : codes.length === 1
      ? countryLabel(codes[0])
      : `${codes.length} countries`;
  const pill = worldwide
    ? "Worldwide"
    : codes.length === 1
      ? `${countryLabel(codes[0])} only`
      : `${codes.length} countries`;
  const linkCover = offer.banner || offer.banner_mobile;
  const linkLogo =
    offer.logo_desktop || offer.logo_mobile || offer.logo_circle || offer.logo;
  const coverPath = brand ? brand.media.cover : linkCover;
  const logoPath = brand ? brand.media.logo : linkLogo;
  const brandName = brand?.brand.name || name;

  return (
    <BrandCover
      name={name}
      cover={coverPath ? pathImage(coverPath, "banner") : ""}
      logo={logoPath ? pathImage(logoPath) : ""}
      coverEmpty="No cover yet"
      badge={
        <span className="text-head-sm-desc absolute top-4 right-4 rounded-full border border-gray-200 bg-white px-2 py-0.5 font-medium text-gray-800 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-300">
          {pill}
        </span>
      }
      title={
        <h3 className="text-head-lg font-semibold text-gray-900 dark:text-white">
          {name} · {where}
        </h3>
      }
      subtitle={
        <div className="text-head-sm-desc mt-1 flex flex-wrap items-center gap-2 text-gray-600 dark:text-gray-400">
          <Chip>{partnerLabel(offer.source)}</Chip>
          One tracking link
        </div>
      }
      footer={
        brand ? (
          <>
            <span>
              <b className="font-medium text-gray-800 dark:text-gray-300">
                Logo
              </b>{" "}
              ·{" "}
              {brand.media.logo_is_brand
                ? "the brand's own logo"
                : "this link's logo (the brand has none of its own yet)"}
            </span>
            <span>
              <b className="font-medium text-gray-800 dark:text-gray-300">
                Cover
              </b>{" "}
              ·{" "}
              {brand.media.cover_is_brand
                ? "the brand's own cover"
                : "this link's cover (the brand has none of its own yet)"}
            </span>
          </>
        ) : (
          <>
            <span>
              <b className="font-medium text-gray-800 dark:text-gray-300">
                Logo
              </b>{" "}
              · shown on {name}&apos;s cards across the app
            </span>
            <span>
              <b className="font-medium text-gray-800 dark:text-gray-300">
                Cover
              </b>{" "}
              · shown on {name}&apos;s shop page
            </span>
          </>
        )
      }
      savedWhere={
        brand
          ? `Saved once for ${brandName}: the app shows it on every link, in every country.`
          : `Saved on this link: the app shows it for ${name}.`
      }
      canEdit={canEdit}
      canEditCover={canEditCover}
      onSaveMedia={onSaveMedia}
    />
  );
}
