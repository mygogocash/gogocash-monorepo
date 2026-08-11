import { useCallback } from "react";
import {
  ActivityIndicator,
  FlatList,
  Text,
  TextInput,
  View,
} from "react-native";

import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import { type ReferralRow, listReferrals } from "@admin/api/adminModulesApi";
import { useListQuery } from "@admin/lists/useListQuery";
import { createListScreenStyles, useThemedStyles } from "@admin/theme";

export function ReferralScreen() {
  const styles = useThemedStyles(createListScreenStyles);
  const fetcher = useCallback(
    async (args: { page: number; pageSize: number; search: string }) =>
      listReferrals(await getSharedAdminApiClient(), args),
    [],
  );
  const list = useListQuery<ReferralRow>(fetcher);

  return (
    <View style={styles.container}>
      <TextInput
        accessibilityLabel="Search referrals"
        autoCapitalize="none"
        onChangeText={list.setSearchInput}
        placeholder="Search"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={list.searchInput}
      />
      {list.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {list.error}
        </Text>
      ) : null}
      {list.isLoading && list.rows.length === 0 ? (
        <ActivityIndicator accessibilityLabel="Loading referrals" />
      ) : null}
      <FlatList
        data={list.rows}
        keyExtractor={(item) => item.id}
        ListEmptyComponent={
          list.isLoading ? null : (
            <Text style={styles.empty}>No referrals.</Text>
          )
        }
        renderItem={({ item }) => (
          <View style={styles.row}>
            <Text style={styles.primary}>
              {item.referrerName ?? "—"} → {item.refereeName ?? "—"}
            </Text>
            <Text style={styles.meta}>
              {item.status ?? "—"} · {item.date ?? "—"}
            </Text>
          </View>
        )}
      />
      <Text style={styles.meta}>{list.total} total</Text>
    </View>
  );
}

