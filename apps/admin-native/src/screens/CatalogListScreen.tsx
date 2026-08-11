import { useCallback } from "react";
import { ActivityIndicator, FlatList, Text, View } from "react-native";

import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import type { AdminApiClient } from "@admin/api/client";
import { useListQuery } from "@admin/lists/useListQuery";
import { createListScreenStyles, useThemedStyles } from "@admin/theme";

export type CatalogListScreenProps<T> = {
  /** Fetches the whole (unpaginated) collection. */
  fetchAll: (client: AdminApiClient) => Promise<{ rows: T[]; total: number }>;
  keyOf: (row: T) => string;
  primary: (row: T) => string;
  secondary: (row: T) => string;
  loadingLabel: string;
  emptyLabel: string;
};

/**
 * One shell for the four unpaginated catalogue collections.
 *
 * They differ only in endpoint and which two fields to show, so a shared shell
 * beats four near-identical screens — a fix to loading or error handling then
 * lands once rather than being applied three times and missed on the fourth.
 */
export function CatalogListScreen<T>({
  fetchAll,
  keyOf,
  primary,
  secondary,
  loadingLabel,
  emptyLabel,
}: CatalogListScreenProps<T>) {
  const styles = useThemedStyles(createListScreenStyles);
  const fetcher = useCallback(
    async () => fetchAll(await getSharedAdminApiClient()),
    [fetchAll],
  );
  const list = useListQuery<T>(fetcher);

  return (
    <View style={styles.container}>
      {list.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {list.error}
        </Text>
      ) : null}
      {list.isLoading && list.rows.length === 0 ? (
        <ActivityIndicator accessibilityLabel={loadingLabel} />
      ) : null}
      <FlatList
        data={list.rows}
        keyExtractor={keyOf}
        ListEmptyComponent={
          list.isLoading ? null : <Text style={styles.empty}>{emptyLabel}</Text>
        }
        renderItem={({ item }) => (
          <View style={styles.row}>
            <Text style={styles.primary}>{primary(item)}</Text>
            <Text style={styles.meta}>{secondary(item)}</Text>
          </View>
        )}
      />
      <Text style={styles.meta}>{list.total} total</Text>
    </View>
  );
}
