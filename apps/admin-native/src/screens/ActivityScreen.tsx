import { useCallback } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";

import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import { QueryError } from "@admin/states/QueryError";
import { formatDateTime } from "@admin/format/dateFormat";
import {
  type AdminActivityEvent,
  listAdminActivity,
} from "@admin/api/activityApi";
import { useListQuery } from "@admin/lists/useListQuery";
import { createListScreenStyles, useThemedStyles } from "@admin/theme";

export function ActivityScreen() {
  const styles = useThemedStyles(createListScreenStyles);
  const { state } = useSharedAdminSession();
  const countrySet =
    state.status === "signed-in" ? state.identity.countrySet : undefined;
  const fetcher = useCallback(
    async (args: { page: number; pageSize: number; search: string }) =>
      listAdminActivity(await getSharedAdminApiClient(), args, countrySet),
    [countrySet],
  );

  const list = useListQuery<AdminActivityEvent>(fetcher);

  return (
    <View style={styles.container}>
      <TextInput
        accessibilityLabel="Search activity"
        autoCapitalize="none"
        onChangeText={list.setSearchInput}
        placeholder="Search"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={list.searchInput}
      />

      {/* The error sits ABOVE the rows rather than replacing them: the previous
          page stays readable while the operator decides whether to retry. */}
      <QueryError message={list.error} onRetry={list.refetch} />

      {list.isLoading && list.rows.length === 0 ? (
        <ActivityIndicator accessibilityLabel="Loading activity" />
      ) : null}

      <FlatList
        data={list.rows}
        keyExtractor={(item) => item._id}
        ListEmptyComponent={
          list.isLoading ? null : <Text style={styles.empty}>No activity.</Text>
        }
        renderItem={({ item }) => (
          <View style={styles.row}>
            <Text style={styles.primary}>{item.summary}</Text>
            <Text style={styles.meta}>
              {item.actor_label ?? item.actor_type} · {item.action} ·{" "}
              {formatDateTime(item.occurred_at, { seconds: false })}
            </Text>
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
