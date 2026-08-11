/**
 * /withdraw/[id] — approve or reject a user's MyCashback requests.
 *
 * The last screen ported and the sharpest: approving credits a customer wallet
 * immediately, and nothing on this screen reverses it.
 *
 * NOT the whole web detail. Manual mark-paid and profile editing stay on the
 * web admin — see cashbackRequestApi for why the tx-hash transcription is a bad
 * fit for a phone. This screen is the decision an operator opens it to make.
 *
 * Every row is resolved through its own confirmation naming the amount and the
 * recipient. There is no bulk action, deliberately: "approve all" on a wallet
 * credit is a single tap that cannot be reasoned about after the fact.
 */
import { useCallback, useEffect, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";

import {
  type CashbackRequest,
  describeCashbackDecision,
  listCashbackRequests,
  resolveCashbackRequest,
} from "@admin/api/cashbackRequestApi";
import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import { canApprove } from "@admin/auth/adminRole";
import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import { formatAmount, formatStatus } from "@admin/money-path/formatMoney";
import { ConfirmWriteSheet } from "@admin/mutations/ConfirmWriteSheet";
import { useConfirmedMutation } from "@admin/mutations/useConfirmedMutation";
import {
  buttonStyle,
  buttonTextStyle,
  listRowStyle,
  numeric,
  screenContentStyle,
  screenStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

export function WithdrawDetailScreen({
  userId,
  userLabel = userId,
}: {
  userId: string;
  userLabel?: string;
}) {
  const styles = useThemedStyles(createWithdrawDetailStyles);
  const [rows, setRows] = useState<readonly CashbackRequest[]>([]);
  const [error, setError] = useState<string | null>(null);
  const { state: sessionState } = useSharedAdminSession();
  // Approving credits a wallet. A viewer gets 403 from the server; showing them
  // the button anyway is how a refusal starts reading as a broken app.
  const mayApprove =
    sessionState.status === "signed-in" &&
    canApprove(sessionState.identity.role);
  const [decision, setDecision] = useState<{
    request: CashbackRequest;
    action: "approve" | "reject";
  } | null>(null);

  const load = useCallback(async () => {
    try {
      setRows(
        await listCashbackRequests(await getSharedAdminApiClient(), userId),
      );
      setError(null);
    } catch (caught) {
      // Rows are kept: an empty list would read as "nothing to approve", which
      // is a different and more consequential claim than "did not load".
      setError(caught instanceof Error ? caught.message : "Could not load.");
    }
  }, [userId]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = useCallback(async () => {
    if (!decision) return;
    await resolveCashbackRequest(
      await getSharedAdminApiClient(),
      decision.request.conversion_id,
      decision.action,
    );
    // Re-read. A locally removed row is one nobody notices failed to resolve.
    await load();
  }, [decision, load]);

  // Default deny: the server has to say yes, and it re-says it every refresh.

  const writesEnabled =
    sessionState.status === "signed-in" && sessionState.identity.writesEnabled;

  const mutation = useConfirmedMutation(run, { writesEnabled });

  const ask = (request: CashbackRequest, action: "approve" | "reject") => {
    setDecision({ request, action });
    const { effect, consequences } = describeCashbackDecision(
      action,
      request,
      userLabel,
    );
    mutation.request({ effect, band: "money-path", consequences });
  };

  return (
    <View style={styles.container}>
      <Text style={styles.heading}>Cashback requests · {userLabel}</Text>

      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}

      <FlatList
        data={rows as CashbackRequest[]}
        keyExtractor={(item) => String(item.conversion_id)}
        ListEmptyComponent={
          <Text style={styles.empty}>No cashback requests.</Text>
        }
        renderItem={({ item }) => (
          <View style={styles.row}>
            <Text style={styles.amount}>
              {formatAmount(item.amount, item.currency)}
            </Text>
            <Text style={styles.meta}>
              {item.offer_name ?? "—"} · {formatStatus(item.status)}
            </Text>
            {!mayApprove ? (
              <Text style={styles.readOnly}>
                Your role cannot resolve cashback requests.
              </Text>
            ) : (
              <View style={styles.actions}>
                {/* Reject first: a mistap should land on the action that does not
                  move money. */}
                <Pressable
                  accessibilityLabel={`Reject request ${item.conversion_id}`}
                  accessibilityRole="button"
                  onPress={() => ask(item, "reject")}
                  style={styles.rejectButton}
                >
                  <Text style={styles.rejectText}>Reject</Text>
                </Pressable>
                <Pressable
                  accessibilityLabel={`Approve request ${item.conversion_id}`}
                  accessibilityRole="button"
                  onPress={() => ask(item, "approve")}
                  style={styles.approveButton}
                >
                  <Text style={styles.approveText}>Approve</Text>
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

/**
 * Reject and Approve were bare `Text` with 6pt of vertical padding — roughly
 * 29pt — on the control that credits a customer wallet irreversibly. Both now
 * carry `buttonStyle` on the PRESSABLE, so the 44pt floor applies to the thing
 * that receives the tap rather than to the label inside it
 * (docs/UI_DESIGN_SYSTEM.md §1).
 *
 * Approve is the filled primary and Reject the outlined secondary, matching
 * `PendingOfferReviewScreen`: the shape difference survives for an operator who
 * cannot rely on colour, and the two money-path decision screens should not
 * disagree about which shape means "this one acts".
 *
 * `amount` composes tabular figures onto the 16pt subtitle rather than dropping
 * to `numericType.value`. The amount is the row's headline on a screen whose
 * whole job is deciding on it, so it keeps its prominence — but a column of
 * payouts with proportional digits sits ragged, and `numeric()` is how the
 * figures stay comparable without a `fontVariant` literal leaking out of
 * `src/theme/numeric.ts`.
 */
function createWithdrawDetailStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      ...screenStyle(t.colors),
      gap: space.sm,
    },
    heading: { ...typeScale.subtitle, color: t.colors.ink },
    /** Interactive: the row carries the approve/reject decision. */
    row: {
      ...listRowStyle(t.colors, { interactive: true }),
      gap: space.sm,
      paddingVertical: space.md,
    },
    amount: { ...numeric(typeScale.subtitle), color: t.colors.ink },
    meta: { ...typeScale.body, color: t.colors.inkMuted },
    actions: { alignItems: "center", flexDirection: "row", gap: space.md },
    rejectButton: buttonStyle(t.colors, "secondary"),
    rejectText: buttonTextStyle(t.colors, "secondary"),
    approveButton: buttonStyle(t.colors, "primary"),
    approveText: buttonTextStyle(t.colors, "primary"),
    /**
     * A caution, not a caption: this is the sentence explaining that the approve
     * button was never here, which an operator otherwise reads as a broken app.
     */
    readOnly: {
      ...typeScale.label,
      color: t.colors.warningText,
      paddingVertical: space.xs,
    },
    empty: {
      ...typeScale.value,
      color: t.colors.inkMuted,
      paddingVertical: space.md,
    },
    error: { ...typeScale.body, color: t.colors.dangerText },
  });
}
