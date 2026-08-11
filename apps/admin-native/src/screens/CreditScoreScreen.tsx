import { useCallback } from "react";
import {
  ActivityIndicator,
  FlatList,
  Text,
  TextInput,
  View,
} from "react-native";

import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import {
  type CreditScoreRow,
  listCreditScores,
} from "@admin/api/adminModulesApi";
import { useListQuery } from "@admin/lists/useListQuery";
import { createListScreenStyles, useThemedStyles } from "@admin/theme";

export function CreditScoreScreen() {
  const styles = useThemedStyles(createListScreenStyles);
  const fetcher = useCallback(
    async (args: { page: number; pageSize: number; search: string }) =>
      listCreditScores(await getSharedAdminApiClient(), args),
    [],
  );
  const list = useListQuery<CreditScoreRow>(fetcher);

  return (
    <View style={styles.container}>
      <TextInput
        accessibilityLabel="Search credit scores"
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
        <ActivityIndicator accessibilityLabel="Loading credit scores" />
      ) : null}
      <FlatList
        data={list.rows}
        keyExtractor={(item) => item.userId}
        ListEmptyComponent={
          list.isLoading ? null : (
            <Text style={styles.empty}>No credit scores.</Text>
          )
        }
        renderItem={({ item }) => (
          <View style={styles.row}>
            <Text style={styles.primary}>
              {item.userName ?? item.email ?? item.userId}
            </Text>
            <Text style={styles.meta}>
              {item.currentScore ?? "—"} · {item.tier ?? "—"}
            </Text>
          </View>
        )}
      />
      <Text style={styles.meta}>{list.total} total</Text>
    </View>
  );
}

