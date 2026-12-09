import type {
  BrandGroupingInput,
  BrandGroupingRecord,
  BrandGroupingSource,
} from "@/types/brandGrouping";
import type { BrandListRow } from "@/types/brandPages";
import { cryptoRandomBase36 } from "@/lib/securityPrimitives";

/**
 * The words and list rules of Group links into a brand (#2875), kept from
 * today's tool (`components/brand/BrandGroupingClient.tsx`) for its redesign
 * (#3513 slice 2, decision 1 A). The classic file keeps its own copy until
 * its retire card deletes it.
 */

/** "Group into" value for a new brand. */
export const NEW_BRAND = "";

export type BrandRef = { _id: string; name: string };

/** A timeout may still have saved; the same request id makes a retry safe. */
export const APPLY_FALLBACK =
  "Could not confirm the grouping was saved. Press Apply again: it will not group twice.";

/** One per previewed choice: a retried Apply returns the first result. */
export function newRequestId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  return `req-${Date.now().toString(36)}-${cryptoRandomBase36(8)}`;
}

export function rate(value: number | null): string {
  return value == null ? "no rate" : `${value}%`;
}

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** " (1 moved from another brand)" when links left other brands, or "". */
function movedSuffix(record: BrandGroupingRecord): string {
  const moved = record.links.filter((l) => l.before_brand_id).length;
  if (!moved) return "";
  return ` (${moved} moved from ${moved === 1 ? "another brand" : "other brands"})`;
}

/** "Shopee · 2 links (1 moved from another brand)". */
export function groupedSummary(record: BrandGroupingRecord): string {
  return `${record.brand_name} · ${plural(record.links.length, "link", "links")}${movedSuffix(record)}`;
}

/** "Grouped 2 links into Shopee (1 moved from another brand)." */
export function appliedSummary(record: BrandGroupingRecord): string {
  return `Grouped ${plural(record.links.length, "link", "links")} into ${record.brand_name}${movedSuffix(record)}.`;
}

/** "Shopee Mall: 1 link moves out, 1 link stays". */
export function sourceSummary(source: BrandGroupingSource): string {
  const out = plural(source.moving.length, "link moves", "links move");
  const left = source.links_left
    ? plural(source.links_left, "link stays", "links stay")
    : "no links stay";
  return `${source.name}: ${out} out, ${left}`;
}

export function undoneSummary(record: BrandGroupingRecord): string {
  const result = record.undo_result;
  if (!result) return "Undone.";
  // A link that stayed because its old brand was deleted did not move since;
  // the API's note says why it stayed.
  const stayed = new Set(result.source_deleted ?? []);
  const movedSince = result.skipped.filter((id) => !stayed.has(id)).length;
  const parts = [
    `Undone: ${result.reverted.length} ${result.reverted.length === 1 ? "link" : "links"} put back`,
    ...(movedSince
      ? [`${movedSince} had moved since and were left alone`]
      : []),
    ...(result.brand_removed ? ["the new brand was removed"] : []),
    ...(result.media_restored ? ["the old logo and cover are back"] : []),
  ];
  return [`${parts.join(", ")}.`, ...result.notes].join(" ");
}

export type LooseLink = {
  offerId: string;
  name: string;
  partner: string;
  customerRate: number | null;
  worldwide: boolean;
};

export type BrandLink = {
  offerId: string;
  name: string;
  partner: string;
  brandId: string;
  brandName: string;
};

/**
 * The two lists: links with no brand, and links already in a brand that can
 * move into another one (#2875 slice B). The brand being grouped into is left
 * out of the second list: its links are already there. `brandOfLink` maps
 * every link in a brand to that brand, so changing the target can drop its
 * own links from the picks.
 */
export function linkLists(
  rows: readonly BrandListRow[],
  target: string,
): {
  loose: LooseLink[];
  movable: BrandLink[];
  brandOfLink: Map<string, string>;
} {
  const loose = rows.flatMap((row): LooseLink[] => {
    if (row.kind !== "programme" || row.brand_id || !row.offer_id) return [];
    const programme = row.programmes[0];
    return [
      {
        offerId: row.offer_id,
        name: programme?.name ?? row.name,
        partner: programme?.partner ?? "",
        customerRate: row.customer_rate,
        worldwide: row.worldwide,
      },
    ];
  });
  const brandOfLink = new Map<string, string>();
  const inBrands = rows.flatMap((row): BrandLink[] => {
    const brandId = row.brand_id;
    if (!brandId) return [];
    return row.programmes.map((programme) => {
      brandOfLink.set(programme.offer_id, brandId);
      return {
        offerId: programme.offer_id,
        name: programme.name,
        partner: programme.partner,
        brandId,
        brandName: row.name,
      };
    });
  });
  return {
    loose,
    movable: inBrands.filter((link) => link.brandId !== target),
    brandOfLink,
  };
}

export type GroupIntoTarget = { id: string; name: string; label: string };

/**
 * "Group into", after "A new brand": this market's brands, then brands from
 * every market that match the search, then the chosen brand (a new search can
 * hide it). "No links here yet" is said only when this market's list is
 * complete, so a brand past its first page is never mislabelled.
 */
export function groupIntoTargets({
  rows,
  marketComplete,
  otherBrands,
  chosen,
  countryName,
}: {
  rows: readonly BrandListRow[];
  marketComplete: boolean;
  otherBrands: ReadonlyArray<{ _id: string; brand_name: string }>;
  chosen: BrandRef | null;
  countryName: string;
}): GroupIntoTarget[] {
  const targets = new Map<string, GroupIntoTarget>();
  for (const row of rows) {
    if (!row.brand_id || targets.has(row.brand_id)) continue;
    targets.set(row.brand_id, {
      id: row.brand_id,
      name: row.name,
      label: row.name,
    });
  }
  for (const brand of otherBrands) {
    if (targets.has(brand._id)) continue;
    targets.set(brand._id, {
      id: brand._id,
      name: brand.brand_name,
      label: marketComplete
        ? `${brand.brand_name} (no links in ${countryName} yet)`
        : brand.brand_name,
    });
  }
  if (chosen && !targets.has(chosen._id)) {
    targets.set(chosen._id, {
      id: chosen._id,
      name: chosen.name,
      label: chosen.name,
    });
  }
  return [...targets.values()];
}

/**
 * The choice sent to preview and, unchanged, to Apply. A logo or cover pick
 * is sent only while its link is still chosen: the server refuses one from a
 * link that is not ("The logo must come from one of the chosen links.").
 */
export function groupingInput({
  country,
  picked,
  target,
  brandName,
  logoPick,
  coverPick,
}: {
  country: string;
  picked: readonly string[];
  target: string;
  brandName: string;
  logoPick?: string;
  coverPick?: string;
}): BrandGroupingInput {
  const keep = (pick?: string) =>
    pick && picked.includes(pick) ? pick : undefined;
  const logo = keep(logoPick);
  const cover = keep(coverPick);
  return {
    country,
    offer_ids: [...picked],
    ...(target ? { brand_id: target } : { brand_name: brandName.trim() }),
    ...(logo ? { logo_offer_id: logo } : {}),
    ...(cover ? { cover_offer_id: cover } : {}),
  };
}
