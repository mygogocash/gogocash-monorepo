/**
 * The Brands tab opens on brands grouped by country (Brands › country ›
 * brand). `?view=links` keeps today's list of every tracking link, with its
 * inline editor, one click away. A link carrying that list's own filters
 * (e.g. the pending-review alert's `?status=pending_review`) opens it too.
 */
export type BrandsTabView = "brands" | "links";

const LINK_LIST_FILTERS = ["status", "market"];

export function brandsTabView(params: {
  get(name: string): string | null;
}): BrandsTabView {
  if (params.get("view") === "links") return "links";
  return LINK_LIST_FILTERS.some((name) => params.get(name))
    ? "links"
    : "brands";
}
