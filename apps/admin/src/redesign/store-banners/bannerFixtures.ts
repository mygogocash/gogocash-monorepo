import type { CatalogBanner } from "@/types/catalog";

/** 1A list: one Live, one Draft. */
export const FIXTURE_LIST: CatalogBanner[] = [
  {
    _id: "cb1",
    title: "Songkran double cashback",
    subtitle: "13-15 April",
    image_url: "https://placehold.co/640x200/e2e8f0/64748b.png?text=Songkran",
    placement: "home_hero",
    locale: "th",
    device: "all",
    cta_type: "shop",
    cta_value: "gadgethub-th",
    priority: 1,
    status: "published",
    starts_at: "2026-04-13T00:00:00.000Z",
    ends_at: "2026-04-15T23:59:00.000Z",
  },
  {
    _id: "cb2",
    title: "New arrivals",
    subtitle: "This week only",
    image_url: "https://placehold.co/640x200/e2e8f0/64748b.png?text=Arrivals",
    placement: "home_grid",
    device: "mobile",
    cta_type: "url",
    cta_value: "https://www.gogocash.co",
    priority: 2,
    status: "draft",
  },
];

/** Oversized-file refusal copy used for board 1F. */
export const FIXTURE_COULD_NOT_SAVE =
  'Could not save: "too-big.png" is 6.0 MB. Choose an image up to 5 MB.';
