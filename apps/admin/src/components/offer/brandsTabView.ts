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

/**
 * A URL the link list writes for itself (a status or market filter changed or
 * stripped). Bare `/brands` is the brands view, so clearing the list's last
 * filter would bounce the admin out of it and close the inline editor; the
 * path gets `view=links` whenever it would not open the list on its own.
 */
export function keepLinksView(path: string): string {
  const q = path.indexOf("?");
  const pathname = q === -1 ? path : path.slice(0, q);
  const params = new URLSearchParams(q === -1 ? "" : path.slice(q + 1));
  if (brandsTabView(params) === "links") return path;
  params.set("view", "links");
  return `${pathname}?${params.toString()}`;
}
