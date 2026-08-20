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
 *
 * THREE DEFECTS FIXED IN THE THEME MIGRATION:
 *   1. the search input declared `borderWidth: 1` with no `borderColor`, which
 *      React Native resolves to BLACK — an opaque black frame on a white page;
 *   2. the pager's Previous/Next were bare Text inside a Pressable, so the tap
 *      targets were text-sized on a money screen. Now 44pt, per §1 of
 *      docs/UI_DESIGN_SYSTEM.md;
 *   3. `disabled` was set on those buttons with no visual difference, so a
 *      dead Next looked identical to a live one.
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
import type { AdminCountrySet } from "@admin/auth/adminGeoScope";
import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import { type ListQueryArgs, useListQuery } from "@admin/lists/useListQuery";
import {
  buttonStyle,
  buttonTextStyle,
  control,
  inputStyle,
  listRowStyle,
  numericType,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

export type MoneyPathColumn<T> = {
  label: string;
  render(row: T): string;
  /**
   * `"numeric"` right-aligns the value and gives it tabular figures.
   *
   * Optional so the eight existing column lists keep working unchanged. Worth
   * setting on every amount: without tabular figures a column of right-aligned
   * money sits ragged, because proportional digits have different advance
   * widths and "1,111" renders narrower than "8,888".
   */
  align?: "text" | "numeric";
};

export type MoneyPathListScreenProps<T> = {
  /** Screen name, also used for the search field's accessibility label. */
  title: string;
  /** Stable list function from the api layer. */
  fetch(
    client: AdminApiClient,
    args: ListQueryArgs,
    countrySet?: AdminCountrySet,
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
  const styles = useThemedStyles(createMoneyPathStyles);
  const { state } = useSharedAdminSession();
  const countrySet =
    state.status === "signed-in" ? state.identity.countrySet : undefined;
  const fetcher = useCallback(
    async (args: ListQueryArgs) =>
      fetch(await getSharedAdminApiClient(), args, countrySet),
    [countrySet, fetch],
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
        placeholderTextColor={styles.placeholderColor.color}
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
                <Text
                  style={
                    column.align === "numeric"
                      ? styles.valueNumeric
                      : styles.value
                  }
                >
                  {column.render(item)}
                </Text>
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
          style={[styles.pagerButton, !list.hasPreviousPage && styles.pagerOff]}
        >
          <Text style={styles.pagerButtonText}>Previous</Text>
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
          style={[styles.pagerButton, !list.hasNextPage && styles.pagerOff]}
        >
          <Text style={styles.pagerButtonText}>Next</Text>
        </Pressable>
      </View>
    </View>
  );
}

function createMoneyPathStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: {
      backgroundColor: t.colors.canvas,
      flex: 1,
      gap: space.sm,
      padding: t.layout.screenPadding,
    },
    // A caution, not a caption: this is the sentence that tells an operator the
    // approve button was never here.
    readOnly: { ...typeScale.label, color: t.colors.warningText },
    input: inputStyle(t.colors),
    placeholderColor: { color: t.colors.placeholder },
    // Non-interactive: these rows are read-only by construction, so they may be
    // denser than the 44pt tap-target floor.
    row: listRowStyle(t.colors, { interactive: false }),
    cell: {
      flexDirection: "row",
      gap: space.sm,
      justifyContent: "space-between",
    },
    label: { ...typeScale.label, color: t.colors.inkMuted },
    value: { ...typeScale.value, color: t.colors.ink },
    valueNumeric: {
      ...numericType.value,
      color: t.colors.ink,
      textAlign: "right",
    },
    empty: {
      ...typeScale.value,
      color: t.colors.inkMuted,
      paddingVertical: space.md,
    },
    error: { ...typeScale.body, color: t.colors.dangerText },
    pager: {
      alignItems: "center",
      flexDirection: "row",
      gap: space.sm,
      justifyContent: "space-between",
      minHeight: control.minTouch,
    },
    pagerButton: buttonStyle(t.colors, "secondary"),
    pagerButtonText: buttonTextStyle(t.colors, "secondary"),
    // A dead pager button must look dead; `disabled` alone is invisible.
    pagerOff: { opacity: 0.45 },
    pagerText: { ...numericType.caption, color: t.colors.inkMuted },
  });
}
