import { useLocalSearchParams } from "expo-router";

import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { normalizeRouteParam } from "@mobile/navigation/routeParams";
import { CustomerCategoryDetailScreen } from "@mobile/screens/CustomerCategoryDetailScreen";
import { CategoryDetailV2Screen } from "@mobile/screens/v2/category/CategoryDetailV2Screen";

export default function CategoryDetailRoute() {
  const { name } = useLocalSearchParams<{ name?: string }>();
  const variant = useCustomerShellVariant();
  const categoryName = normalizeRouteParam(name);

  return variant === "v2" ? (
    <CategoryDetailV2Screen categoryName={categoryName} />
  ) : (
    <CustomerCategoryDetailScreen categoryName={categoryName} />
  );
}
