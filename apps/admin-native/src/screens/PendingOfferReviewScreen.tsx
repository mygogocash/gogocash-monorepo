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
  CASHBACK_ALLOWED_APPROVE_REASON,
  approveOffer,
  describeOfferDecision,
  isCashbackAllowedAnswered,
  listPendingOffers,
  rejectOffer,
} from "@admin/api/pendingOfferApi";
import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import { QueryError } from "@admin/states/QueryError";
import { canApprove } from "@admin/auth/adminRole";
import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import { useListQuery } from "@admin/lists/useListQuery";
import { ConfirmWriteSheet } from "@admin/mutations/ConfirmWriteSheet";
import {
  type MutationIntent,
  useConfirmedMutation,
} from "@admin/mutations/useConfirmedMutation";
import {
  buttonStyle,
  buttonTextStyle,
  listRowStyle,
  screenContentStyle,
  screenStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

type Decision = { offer: PendingOffer; action: "approve" | "reject" };

export function PendingOfferReviewScreen() {
  const styles = useThemedStyles(createPendingOfferStyles);
  const { state: sessionState } = useSharedAdminSession();
  const countrySet =
    sessionState.status === "signed-in"
      ? sessionState.identity.countrySet
      : undefined;
  const fetcher = useCallback(
    async (args: { page: number; pageSize: number; search: string }) =>
      listPendingOffers(await getSharedAdminApiClient(), args, countrySet),
    [countrySet],
  );
  const list = useListQuery<PendingOffer>(fetcher);
  const [decision, setDecision] = useState<Decision | null>(null);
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

      <QueryError message={list.error} onRetry={list.refetch} />

      <FlatList
        data={list.rows as PendingOffer[]}
        keyExtractor={(item) => item._id}
        ListEmptyComponent={
          list.isLoading ? null : (
            <Text style={styles.empty}>Nothing awaiting review.</Text>
          )
        }
        renderItem={({ item }) => {
          // #3112: the API refuses to approve while "Partner allows cashback"
          // is unanswered, and this screen cannot answer it, so Approve is
          // off with the reason rather than failing after the confirmation.
          const cashbackUnanswered = !isCashbackAllowedAnswered(item);
          return (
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
                <>
                  <View style={styles.actions}>
                    {/* Reject first: the reversible-by-resubmission action sits
                      where a mistap is cheapest, and approve is what publishes. */}
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => ask(item, "reject")}
                      style={styles.rejectButton}
                      testID="pending-offer-reject"
                    >
                      <Text style={styles.rejectText}>Reject</Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ disabled: cashbackUnanswered }}
                      accessibilityHint={
                        cashbackUnanswered
                          ? CASHBACK_ALLOWED_APPROVE_REASON
                          : undefined
                      }
                      disabled={cashbackUnanswered}
                      onPress={() => ask(item, "approve")}
                      style={[
                        styles.approveButton,
                        cashbackUnanswered ? styles.approveDisabled : null,
                      ]}
                      testID="pending-offer-approve"
                    >
                      <Text style={styles.approveText}>Approve</Text>
                    </Pressable>
                  </View>
                  {cashbackUnanswered ? (
                    <Text
                      style={styles.readOnly}
                      testID="pending-offer-approve-reason"
                    >
                      {CASHBACK_ALLOWED_APPROVE_REASON}
                    </Text>
                  ) : null}
                </>
              )}
            </View>
          );
        }}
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

/**
 * Reject and Approve were bare `Text` with 6pt of padding — around 32pt — on the
 * control that publishes an offer to every customer. Both now go through
 * `buttonStyle` and its 44pt floor (docs/UI_DESIGN_SYSTEM.md §1).
 *
 * Approve gets the filled primary and Reject the outlined secondary: the
 * publishing action is the one that needs to be unmistakable, and the shape
 * difference survives for an operator who cannot rely on colour.
 */
function createPendingOfferStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      ...screenStyle(t.colors),
      gap: space.sm,
    },
    heading: {
      ...typeScale.micro,
      color: t.colors.inkMuted,
      textTransform: "uppercase",
    },
    /** Interactive: the row carries the two decisions. */
    row: {
      ...listRowStyle(t.colors, { interactive: true }),
      gap: space.sm,
      paddingVertical: space.md,
    },
    name: { ...typeScale.value, color: t.colors.ink },
    actions: { alignItems: "center", flexDirection: "row", gap: space.md },
    rejectButton: buttonStyle(t.colors, "secondary"),
    rejectText: buttonTextStyle(t.colors, "secondary"),
    approveButton: buttonStyle(t.colors, "primary"),
    /** #3112: off until "Partner allows cashback" is answered. */
    approveDisabled: { opacity: 0.45 },
    approveText: buttonTextStyle(t.colors, "primary"),
    readOnly: {
      ...typeScale.body,
      color: t.colors.inkMuted,
      paddingVertical: space.xs,
    },
    empty: {
      ...typeScale.value,
      color: t.colors.inkMuted,
      paddingVertical: space.md,
    },
  });
}
