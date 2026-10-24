// SPIKE (static rendering): build-time catalog read for generateStaticParams,
// generateMetadata and static loaders. Runs in Node during `expo export` only.
// Public endpoints, no session. One fetch per export, shared by every route.

type BuildOffer = {
  _id: string;
  offer_name?: string;
  offer_name_display?: string;
  categories?: string;
  commission_store?: number;
};

// STATIC_CATALOG_API_URL lets a local export point the browser at a proxy
// while the build itself reads the real API.
const API_URL = (
  process.env.STATIC_CATALOG_API_URL ||
  process.env.EXPO_PUBLIC_API_URL ||
  "https://api.gogocash.co"
).replace(/\/+$/, "");
const PAGE_LIMIT = 100;

let catalogPromise: Promise<BuildOffer[]> | null = null;

async function fetchPage(page: number): Promise<{ data: BuildOffer[]; totalPages: number }> {
  const response = await fetch(`${API_URL}/offer?limit=${PAGE_LIMIT}&page=${page}`);
  if (!response.ok) {
    throw new Error(`build catalog: /offer page ${page} answered ${response.status}`);
  }
  return (await response.json()) as { data: BuildOffer[]; totalPages: number };
}

export function getBuildCatalog(): Promise<BuildOffer[]> {
  catalogPromise ??= (async () => {
    const first = await fetchPage(1);
    const rest = await Promise.all(
      Array.from({ length: Math.max(0, first.totalPages - 1) }, (_, index) => fetchPage(index + 2)),
    );
    return [first, ...rest].flatMap((page) => page.data);
  })();
  return catalogPromise;
}

export async function getBuildOffer(id: string): Promise<BuildOffer | undefined> {
  return (await getBuildCatalog()).find((offer) => offer._id === id);
}

export async function getBuildCategories(): Promise<string[]> {
  const names = new Set<string>();
  for (const offer of await getBuildCatalog()) {
    if (offer.categories) names.add(offer.categories);
  }
  return [...names].sort();
}

export async function fetchBuildOfferDetail(id: string): Promise<unknown> {
  const response = await fetch(`${API_URL}/offer/${encodeURIComponent(id)}`);
  if (!response.ok) {
    throw new Error(`build catalog: /offer/${id} answered ${response.status}`);
  }
  // The API answers an unknown id with `200` and an EMPTY body, not a 404.
  const text = await response.text();
  if (!text) {
    console.warn(`build catalog: /offer/${id} answered 200 with no body`);
    return null;
  }
  return JSON.parse(text) as unknown;
}
