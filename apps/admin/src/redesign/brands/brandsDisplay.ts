import { brandCountryTabs } from "@/components/brand/brandPageDisplay";
import type { BrandListRow } from "@/types/brandPages";

type AdminCountrySet = "all" | readonly string[];

export type BrandsCountry = {
  code: string;
  name: string;
  /** Shown in a chip after the name: a brand page's programs per country. */
  count?: number;
};

/** Worldwide brands are the `GLOBAL` tab in the API. */
const WORLDWIDE = "GLOBAL";

/**
 * The approved country picker (B, owner 22 Oct 2026): Worldwide, Thailand and
 * the next four countries as tabs; every other country sits in "More
 * countries". The board orders the four by brand count; the API has no count
 * per country yet, so they keep today's tab order (TH, SG, MY, ID, PH, VN).
 * A country- or region-scoped admin gets only their own countries, never
 * Worldwide, exactly as today's tabs.
 */
export function brandsCountryChoices(countrySet: AdminCountrySet): {
  tabs: BrandsCountry[];
  more: BrandsCountry[];
} {
  const all = brandCountryTabs(countrySet).map((tab) => ({
    code: tab.code,
    name: tab.code === WORLDWIDE ? "Worldwide" : tab.name,
  }));
  const ordered = [
    ...all.filter((c) => c.code === WORLDWIDE),
    ...all.filter((c) => c.code !== WORLDWIDE),
  ];
  return { tabs: ordered.slice(0, 6), more: ordered.slice(6) };
}

/** The country in the URL when the admin may open it, else Thailand, else the first. */
export function pickBrandsCountry(
  fromUrl: string | null,
  countries: readonly BrandsCountry[],
): BrandsCountry | null {
  const wanted = fromUrl?.trim().toUpperCase();
  return (
    countries.find((c) => c.code === wanted) ??
    countries.find((c) => c.code === "TH") ??
    countries[0] ??
    null
  );
}

export function brandsCountryHref(code: string): string {
  return `/brands?country=${encodeURIComponent(code)}`;
}

/** "1 program", "7 programs". */
export function countLabel(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

/** The partner of the brand's main link, from its own program row. */
export function mainLinkPartner(row: BrandListRow): string | null {
  if (!row.main_link) return null;
  const id = row.main_link.offer_id;
  return row.programmes.find((p) => p.offer_id === id)?.partner ?? null;
}

export function liveProgramCount(row: BrandListRow): number {
  return row.programmes.filter((p) => p.state === "live").length;
}

/** Up to two initials for a brand without a logo: "Banana IT" > "BI". */
export function brandInitials(name: string): string {
  return name
    .replace(/[^\p{L}\p{M}\p{N} ]/gu, "")
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? "")
    .join("")
    .toUpperCase();
}
