import { useCallback } from "react";
import {
  ActivityIndicator,
  FlatList,
  Text,
  TextInput,
  View,
} from "react-native";

import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import { QueryError } from "@admin/states/QueryError";
import { type CouponRow, listCoupons } from "@admin/api/couponApi";
import { useListQuery } from "@admin/lists/useListQuery";
import { createListScreenStyles, useThemedStyles } from "@admin/theme";

export function CouponScreen() {
  const styles = useThemedStyles(createListScreenStyles);
  const { state } = useSharedAdminSession();
  const countrySet =
    state.status === "signed-in" ? state.identity.countrySet : undefined;
  const fetcher = useCallback(
    async (args: { page: number; pageSize: number; search: string }) =>
      listCoupons(await getSharedAdminApiClient(), args, countrySet),
    [countrySet],
  );
  const list = useListQuery<CouponRow>(fetcher);

  return (
    <View style={styles.container}>
      <TextInput
        accessibilityLabel="Search coupons"
        autoCapitalize="none"
        onChangeText={list.setSearchInput}
        placeholder="Search"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={list.searchInput}
      />
      <QueryError message={list.error} onRetry={list.refetch} />
      {list.isLoading && list.rows.length === 0 ? (
        <ActivityIndicator accessibilityLabel="Loading coupons" />
      ) : null}
      <FlatList
        data={list.rows}
        keyExtractor={(item) => item._id}
        ListEmptyComponent={
          list.isLoading ? null : <Text style={styles.empty}>No coupons.</Text>
        }
        renderItem={({ item }) => (
          <View style={styles.row}>
            <Text style={styles.primary}>{item.name ?? item._id}</Text>
            <Text style={styles.meta}>
              {item.code ?? "—"} · ends {item.end_date ?? "—"}
            </Text>
          </View>
        )}
      />
      <Text style={styles.meta}>{list.total} total</Text>
    </View>
  );
}
