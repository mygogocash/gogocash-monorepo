import { useCallback } from "react";
import {
  ActivityIndicator,
  FlatList,
  Text,
  View,
} from "react-native";

import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import { type RoleRow, listRoles } from "@admin/api/adminUsersApi";
import { useListQuery } from "@admin/lists/useListQuery";
import { createListScreenStyles, useThemedStyles } from "@admin/theme";

export function RolesScreen() {
  const styles = useThemedStyles(createListScreenStyles);
  // Roles are unpaginated and unsearched upstream; the hook still owns loading
  // and error state so this screen behaves like every other list.
  const fetcher = useCallback(
    async () => listRoles(await getSharedAdminApiClient()),
    [],
  );
  const list = useListQuery<RoleRow>(fetcher);

  return (
    <View style={styles.container}>
      {list.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {list.error}
        </Text>
      ) : null}
      {list.isLoading && list.rows.length === 0 ? (
        <ActivityIndicator accessibilityLabel="Loading roles" />
      ) : null}
      <FlatList
        data={list.rows}
        keyExtractor={(item) => item.id}
        ListEmptyComponent={
          list.isLoading ? null : <Text style={styles.empty}>No roles.</Text>
        }
        renderItem={({ item }) => (
          <View style={styles.row}>
            <Text style={styles.primary}>
              {item.label}
              {item.system ? " (built-in)" : ""}
            </Text>
            <Text style={styles.meta}>{item.description ?? item.id}</Text>
          </View>
        )}
      />
      <Text style={styles.meta}>{list.total} total</Text>
    </View>
  );
}

