import { useLocalSearchParams } from "expo-router";
import type { Metadata } from "expo-router/server";

import { normalizeRouteParam } from "@mobile/navigation/routeParams";
import { CustomerCategoryDetailScreen } from "@mobile/screens/CustomerCategoryDetailScreen";
import { getBuildCategories } from "@mobile/web/buildCatalog";
import { pageMetadata } from "@mobile/web/staticMetadata";

// SPIKE (static rendering): one HTML file per catalog category.
export async function generateStaticParams(): Promise<Record<string, string>[]> {
  return (await getBuildCategories()).map((name) => ({ name }));
}

export function generateMetadata(
  _request: unknown,
  params: Record<string, string | string[]>,
): Metadata {
  const name = String(params.name ?? "");
  return pageMetadata(`/category/${encodeURIComponent(name)}`, {
    title: `${name} cashback shops | GoGoCash`,
    description: `Every ${name} shop paying cashback through GoGoCash, with current rates. Pick a shop and open a tracked link before you buy.`,
  });
}

export default function CategoryDetailRoute() {
  const { name } = useLocalSearchParams<{ name?: string }>();

  return <CustomerCategoryDetailScreen categoryName={normalizeRouteParam(name)} />;
}
