"use client";

import type { BrandPageView } from "@/types/brandPages";
import { pathImage } from "@/utils/helper";

import BrandCover, { type BrandMediaFiles } from "./BrandCover";
import { ALL_TAB, countryLabel } from "./brandPageDisplay";

export type { BrandMediaFiles } from "./BrandCover";

/**
 * Logo and cover as the app shows them: the brand's own, set here once for
 * every link, else the ones of the tab's main link.
 */
export default function BrandHeaderCard({
  page,
  canEdit = false,
  canEditCover = true,
  onSaveMedia,
}: {
  page: BrandPageView;
  canEdit?: boolean;
  canEditCover?: boolean;
  onSaveMedia?: (files: BrandMediaFiles) => Promise<void>;
}) {
  const name = page.brand.name || page.info.name;
  const hasWorldwide = page.programmes.some((p) => p.is_worldwide);
  const where =
    page.view === ALL_TAB ? "the main link" : `${page.view}'s main link`;

  return (
    <BrandCover
      name={name}
      cover={page.media.cover ? pathImage(page.media.cover, "banner") : ""}
      logo={page.media.logo ? pathImage(page.media.logo) : ""}
      coverEmpty={`Cover shows once ${where} is chosen`}
      title={
        <h3 className="text-head-lg font-semibold text-gray-900 dark:text-white">
          {name}
        </h3>
      }
      subtitle={
        <div className="text-head-sm-desc mt-1 flex flex-wrap items-center gap-1.5 text-gray-600 dark:text-gray-400">
          Countries:
          {page.countries.map((code) => (
            <span
              key={code}
              title={countryLabel(code)}
              className="rounded-md bg-gray-100 px-2 py-0.5 font-medium text-gray-800 dark:bg-white/[0.06] dark:text-gray-300"
            >
              {code}
            </span>
          ))}
          {hasWorldwide ? (
            <span className="rounded-md bg-gray-100 px-2 py-0.5 font-medium text-gray-800 dark:bg-white/[0.06] dark:text-gray-300">
              Worldwide
            </span>
          ) : null}
        </div>
      }
      footer={
        <>
          <span>
            <b className="font-medium text-gray-800 dark:text-gray-300">Logo</b>{" "}
            ·{" "}
            {page.media.logo_is_brand
              ? "the brand's own logo, on every link"
              : `from ${where} (the brand has none of its own yet)`}
          </span>
          <span>
            <b className="font-medium text-gray-800 dark:text-gray-300">
              Cover
            </b>{" "}
            ·{" "}
            {page.media.cover_is_brand
              ? "the brand's own cover, on every link"
              : `from ${where} (the brand has none of its own yet)`}
          </span>
        </>
      }
      savedWhere={`Saved once for ${name}: the app shows it on every link, in every country.`}
      canEdit={canEdit}
      canEditCover={canEditCover}
      onSaveMedia={onSaveMedia}
    />
  );
}
