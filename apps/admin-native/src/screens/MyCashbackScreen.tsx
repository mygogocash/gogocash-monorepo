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
  type MyCashbackUser,
  listMyCashbackUsers,
} from "@admin/api/myCashbackApi";
import { useListQuery } from "@admin/lists/useListQuery";
import { createListScreenStyles, useThemedStyles } from "@admin/theme";

export function MyCashbackScreen() {
  const styles = useThemedStyles(createListScreenStyles);
  const fetcher = useCallback(
    async (args: { page: number; pageSize: number; search: string }) =>
      listMyCashbackUsers(await getSharedAdminApiClient(), args),
    [],
  );
  const list = useListQuery<MyCashbackUser>(fetcher);

  return (
    <View style={styles.container}>
      <TextInput
        accessibilityLabel="Search MyCashback users"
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
        <ActivityIndicator accessibilityLabel="Loading users" />
      ) : null}
      <FlatList
        data={list.rows}
        keyExtractor={(item) => item._id}
        ListEmptyComponent={
          list.isLoading ? null : <Text style={styles.empty}>No users.</Text>
        }
        renderItem={({ item }) => (
          <View style={styles.row}>
            <Text style={styles.primary}>
              {item.name ?? item.email ?? item._id}
            </Text>
            <Text style={styles.meta}>{item.status ?? "—"}</Text>
          </View>
        )}
      />
      <Text style={styles.meta}>{list.total} total</Text>
    </View>
  );
}

