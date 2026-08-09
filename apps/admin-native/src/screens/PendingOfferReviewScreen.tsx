/**
 * /brands/pending/[id] — approve or reject offers awaiting review.
 *
 * The first write screen on native. Both actions route through
 * useConfirmedMutation, so neither can fire on a single tap, and the
 * confirmation names the offer rather than asking "are you sure".
 *
 * Rows are re-read from the server after a decision rather than removed
 * locally. An offer that vanishes from the list because the client assumed
 * success is one nobody notices failed.
 */
import { useCallback, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";

import {
  type PendingOffer,
  approveOffer,
  describeOfferDecision,
  listPendingOffers,
  rejectOffer,
} from "@admin/api/pendingOfferApi";
import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import { canApprove } from "@admin/auth/adminRole";
import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import { useListQuery } from "@admin/lists/useListQuery";
import { ConfirmWriteSheet } from "@admin/mutations/ConfirmWriteSheet";
import {
  type MutationIntent,
  useConfirmedMutation,
} from "@admin/mutations/useConfirmedMutation";

type Decision = { offer: PendingOffer; action: "approve" | "reject" };

export function PendingOfferReviewScreen() {
  const fetcher = useCallback(
    async (args: { page: number; pageSize: number; search: string }) =>
      listPendingOffers(await getSharedAdminApiClient(), args),
    [],
  );
  const list = useListQuery<PendingOffer>(fetcher);
  const [decision, setDecision] = useState<Decision | null>(null);
  const { state: sessionState } = useSharedAdminSession();
  // Both routes are @Roles('approver'). The server refuses a viewer anyway;
  // this stops the UI offering the button in the first place.
  const mayApprove =
    sessionState.status === "signed-in" &&
    canApprove(sessionState.identity.role);

  const run = useCallback(async () => {
    if (!decision) return;
    const client = await getSharedAdminApiClient();
    if (decision.action === "approve") {
      await approveOffer(client, decision.offer._id);
    } else {
      await rejectOffer(client, decision.offer._id);
    }
    // Server truth, not a local splice.
    list.refetch();
  }, [decision, list]);

  // Default deny: the server has to say yes, and it re-says it every refresh.

  const writesEnabled =
    sessionState.status === "signed-in" && sessionState.identity.writesEnabled;

  const mutation = useConfirmedMutation(run, { writesEnabled });

  const ask = (offer: PendingOffer, action: "approve" | "reject") => {
    setDecision({ offer, action });
    const intent: MutationIntent = {
      effect: describeOfferDecision(action, offer),
      band: "catalog",
      consequences:
        action === "approve"
          ? ["Customers can see this offer immediately."]
          : undefined,
    };
    mutation.request(intent);
  };

  return (
    <View style={styles.container} testID="pending-offer-screen">
      <Text style={styles.heading}>Offers awaiting review</Text>

      {list.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {list.error}
        </Text>
      ) : null}

      <FlatList
        data={list.rows as PendingOffer[]}
        keyExtractor={(item) => item._id}
        ListEmptyComponent={
          list.isLoading ? null : (
            <Text style={styles.empty}>Nothing awaiting review.</Text>
          )
        }
        renderItem={({ item }) => (
          <View style={styles.row}>
            <Text style={styles.name}>
              {item.name?.trim() || item._id}
              {item.brand_name ? ` · ${item.brand_name}` : ""}
            </Text>
            {!mayApprove ? (
              <Text style={styles.readOnly} testID="pending-offer-readonly">
                Your role cannot approve offers.
              </Text>
            ) : (
              <View style={styles.actions}>
                {/* Reject first: the reversible-by-resubmission action sits where
                  a mistap is cheapest, and approve is what publishes. */}
                <Pressable
                  accessibilityRole="button"
                  onPress={() => ask(item, "reject")}
                  testID="pending-offer-reject"
                >
                  <Text style={styles.reject}>Reject</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => ask(item, "approve")}
                  testID="pending-offer-approve"
                >
                  <Text style={styles.approve}>Approve</Text>
                </Pressable>
              </View>
            )}
          </View>
        )}
      />

      <ConfirmWriteSheet
        error={mutation.error}
        failure={mutation.failure}
        intent={mutation.pendingIntent}
        isRunning={mutation.status === "running"}
        onCancel={() => {
          mutation.cancel();
          setDecision(null);
        }}
        onConfirm={() => void mutation.confirm()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, gap: 8, padding: 16 },
  heading: { fontSize: 12, fontWeight: "500" },
  row: { gap: 6, paddingVertical: 12 },
  name: { fontSize: 15, fontWeight: "500" },
  actions: { flexDirection: "row", gap: 20 },
  reject: { fontSize: 14, paddingVertical: 6 },
  approve: { fontSize: 14, fontWeight: "600", paddingVertical: 6 },
  readOnly: { fontSize: 13, paddingVertical: 6 },
  empty: { fontSize: 14, paddingVertical: 12 },
  error: { fontSize: 13 },
});
