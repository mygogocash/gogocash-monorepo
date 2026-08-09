/**
 * The single render path for every money-path list screen.
 *
 * WHY ONE COMPONENT AND NOT EIGHT COPIES
 *
 * These screens cut over by parallel run: an operator opens the native screen
 * and the web screen side by side and reconciles them. Eight independently
 * written screens means eight render paths to review, and a paging or
 * formatting bug in the seventh is invisible until it is the one being
 * compared. One parameterised path plus eight column lists means the path is
 * reviewed once and each screen's diff is only "which fields does it show".
 *
 * READ ONLY BY CONSTRUCTION. There is no action slot, no row press handler and
 * no mutation prop — a caller cannot add a button to a money screen by passing
 * one in. Adding actions here is a deliberate edit to this file, which is the
 * point.
 */
import { useCallback } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import type { AdminApiClient } from "@admin/api/client";
import { type ListQueryArgs, useListQuery } from "@admin/lists/useListQuery";

export type MoneyPathColumn<T> = {
  label: string;
  render(row: T): string;
};

export type MoneyPathListScreenProps<T> = {
  /** Screen name, also used for the search field's accessibility label. */
  title: string;
  /** Stable list function from the api layer. */
  fetch(
    client: AdminApiClient,
    args: ListQueryArgs,
  ): Promise<{ rows: readonly T[]; total: number }>;
  columns: readonly MoneyPathColumn<T>[];
  keyOf(row: T): string;
};

export function MoneyPathListScreen<T>({
  title,
  fetch,
  columns,
  keyOf,
}: MoneyPathListScreenProps<T>) {
  const fetcher = useCallback(
    async (args: ListQueryArgs) => fetch(await getSharedAdminApiClient(), args),
    [fetch],
  );

  const list = useListQuery<T>(fetcher);

  return (
    <View style={styles.container}>
      {/* Stated, not implied. During a parallel run an operator who cannot find
          the approve button needs to know it was never here, rather than
          assuming the screen failed to load it. */}
      <Text style={styles.readOnly}>{title} · read only</Text>

      <TextInput
        accessibilityLabel={`Search ${title.toLowerCase()}`}
        autoCapitalize="none"
        onChangeText={list.setSearchInput}
        placeholder="Search"
        style={styles.input}
        value={list.searchInput}
      />

      {/* Above the rows, not instead of them: the previous page stays readable
          while the operator decides whether to retry. */}
      {list.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {list.error}
        </Text>
      ) : null}

      {list.isLoading && list.rows.length === 0 ? (
        <ActivityIndicator
          accessibilityLabel={`Loading ${title.toLowerCase()}`}
        />
      ) : null}

      <FlatList
        data={list.rows as T[]}
        keyExtractor={keyOf}
        ListEmptyComponent={
          list.isLoading ? null : (
            <Text style={styles.empty}>Nothing to show.</Text>
          )
        }
        renderItem={({ item }) => (
          <View style={styles.row}>
            {columns.map((column) => (
              <View key={column.label} style={styles.cell}>
                <Text style={styles.label}>{column.label}</Text>
                <Text style={styles.value}>{column.render(item)}</Text>
              </View>
            ))}
          </View>
        )}
      />

      <View style={styles.pager}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !list.hasPreviousPage }}
          disabled={!list.hasPreviousPage}
          onPress={list.previousPage}
        >
          <Text style={styles.pagerText}>Previous</Text>
        </Pressable>
        {/* The total is load-bearing on this band: "showing 20" without "of
            4,318" is how an operator concludes a backlog is cleared. */}
        <Text style={styles.pagerText}>
          {list.total === 0 ? "0" : `${list.page + 1} · ${list.total} total`}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !list.hasNextPage }}
          disabled={!list.hasNextPage}
          onPress={list.nextPage}
        >
          <Text style={styles.pagerText}>Next</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, gap: 8, padding: 16 },
  readOnly: { fontSize: 12, fontWeight: "500" },
  input: { borderRadius: 8, borderWidth: 1, padding: 10 },
  row: { gap: 2, paddingVertical: 10 },
  cell: { flexDirection: "row", gap: 8, justifyContent: "space-between" },
  label: { fontSize: 12 },
  value: { fontSize: 14, fontWeight: "500" },
  empty: { fontSize: 14, paddingVertical: 12 },
  error: { fontSize: 13 },
  pager: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
  },
  pagerText: { fontSize: 14 },
});
