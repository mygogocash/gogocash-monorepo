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

export function WithdrawDetailScreen({
  userId,
  userLabel = userId,
}: {
  userId: string;
  userLabel?: string;
}) {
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
                >
                  <Text style={styles.reject}>Reject</Text>
                </Pressable>
                <Pressable
                  accessibilityLabel={`Approve request ${item.conversion_id}`}
                  accessibilityRole="button"
                  onPress={() => ask(item, "approve")}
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
  heading: { fontSize: 15, fontWeight: "600" },
  row: { gap: 4, paddingVertical: 12 },
  amount: { fontSize: 16, fontWeight: "600" },
  meta: { fontSize: 13 },
  actions: { flexDirection: "row", gap: 20 },
  reject: { fontSize: 14, paddingVertical: 6 },
  approve: { fontSize: 14, fontWeight: "600", paddingVertical: 6 },
  readOnly: { fontSize: 13, paddingVertical: 6 },
  empty: { fontSize: 14, paddingVertical: 12 },
  error: { fontSize: 13 },
});
