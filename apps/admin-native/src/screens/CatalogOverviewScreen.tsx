import { useQuery } from "@tanstack/react-query";
import { ActivityIndicator, ScrollView, StyleSheet, Text } from "react-native";

import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import {
  listCatalogBanners,
  listCatalogProducts,
  listCatalogShops,
  listCommerceOrders,
} from "@admin/api/catalogApi";
import { BarChart } from "@admin/charts/BarChart";
import {
  screenContentStyle,
  screenStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

/**
 * Catalogue overview: counts across the four collections.
 *
 * Reuses the four endpoints already ported for the individual list screens, so
 * this adds a screen without adding API surface. Each collection is its own
 * query rather than one combined fetch — a failing orders endpoint must not
 * blank the banner and shop counts too.
 *
 * The web version filters to `status === "published"` banners and
 * `shop_visible` shops. Those fields are not on the row types this app
 * declares, so the counts here are TOTALS and are labelled as such rather than
 * silently reporting a different number under the same words.
 */
export function CatalogOverviewScreen() {
  const styles = useThemedStyles(createCatalogOverviewStyles);
  const { state } = useSharedAdminSession();
  const countrySet =
    state.status === "signed-in" ? state.identity.countrySet : undefined;
  const client = () => getSharedAdminApiClient();
  const banners = useQuery({
    queryKey: ["catalog", "banners", countrySet],
    queryFn: async () => listCatalogBanners(await client(), countrySet),
  });
  const shops = useQuery({
    queryKey: ["catalog", "shops", countrySet],
    queryFn: async () => listCatalogShops(await client(), countrySet),
  });
  const products = useQuery({
    queryKey: ["catalog", "products", countrySet],
    queryFn: async () => listCatalogProducts(await client(), countrySet),
  });
  const orders = useQuery({
    queryKey: ["commerce", "orders", countrySet],
    queryFn: async () => listCommerceOrders(await client(), countrySet),
  });

  const all = [banners, shops, products, orders];
  if (all.every((q) => q.isPending)) {
    return <ActivityIndicator accessibilityLabel="Loading catalogue" />;
  }

  const failed = all.filter((q) => q.error);

  return (
    <ScrollView contentContainerStyle={styles.container} style={styles.screen}>
      {failed.length > 0 ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {failed.length} of 4 collections failed to load. Counts below exclude
          them.
        </Text>
      ) : null}
      <BarChart
        data={[
          { label: "Banners", value: banners.data?.total ?? 0 },
          { label: "Shops", value: shops.data?.total ?? 0 },
          { label: "Products", value: products.data?.total ?? 0 },
          { label: "Orders", value: orders.data?.total ?? 0 },
        ]}
        title="Catalogue totals"
      />
      <Text style={styles.note}>
        Totals, not the web overview&apos;s published/visible subsets.
      </Text>
    </ScrollView>
  );
}

function createCatalogOverviewStyles(t: AdminTheme) {
  return StyleSheet.create({
    screen: screenStyle(t.colors),
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      gap: space.sm,
    },
    note: {
      ...typeScale.caption,
      color: t.colors.inkMuted,
      marginTop: space.sm,
    },
    error: { ...typeScale.body, color: t.colors.dangerText },
  });
}
