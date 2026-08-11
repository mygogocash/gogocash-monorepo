/**
 * /points and /reward — credit value to a user.
 *
 * One screen for both. They differ only in the endpoint and whether a currency
 * applies; they are identical in the thing that matters, which is that a wrong
 * entry mints balance a customer can withdraw.
 *
 * No optimistic state: the form does not clear until the server confirms. A
 * cleared form is how an operator concludes a grant landed and grants again.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, Text, TextInput, View, Pressable } from "react-native";

import {
  type RewardGrantReceipt,
  type ValueGrant,
  type ValueGrantKind,
  assertGrantable,
  describeGrant,
  describeRewardGrantReceipt,
  grantValue,
} from "@admin/api/valueGrantApi";
import {
  type ConfirmedRewardGrantCommand,
  acknowledgeNativeRewardGrantCommand,
  confirmNativeRewardGrantCommand,
  discardNativeRewardGrantCommand,
  loadNativeRewardGrantCommand,
  stageNativeRewardGrantCommand,
} from "@admin/api/rewardGrantCommandStore";
import { AdminApiError, type AdminApiClient } from "@admin/api/client";
import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import { resolveApiBaseUrl } from "@admin/config/adminAppConfig";
import { ConfirmWriteSheet } from "@admin/mutations/ConfirmWriteSheet";
import { useConfirmedMutation } from "@admin/mutations/useConfirmedMutation";
import { WriteNotSentError } from "@admin/mutations/describeWriteFailure";
import {
  buttonStyle,
  buttonTextStyle,
  insetStyle,
  inputStyle,
  screenContentStyle,
  screenStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

export function ValueGrantScreen({ kind }: { kind: ValueGrantKind }) {
  const styles = useThemedStyles(createValueGrantStyles);
  const [label, setLabel] = useState("");
  const [amount, setAmount] = useState("");
  const [user, setUser] = useState("");
  const [currency, setCurrency] = useState("THB");
  const [invalid, setInvalid] = useState<string | null>(null);
  const [confirmedReward, setConfirmedReward] =
    useState<ConfirmedRewardGrantCommand | null>(null);
  const stagedGrant = useRef<{
    grant: ValueGrant;
    ownerId: string;
  } | null>(null);

  const { state: sessionState } = useSharedAdminSession();
  const ownerId =
    sessionState.status === "signed-in"
      ? sessionState.identity._id.trim()
      : null;
  const apiEnvironment = resolveApiBaseUrl();

  useEffect(() => {
    let active = true;
    // Never carry a receipt across a route or identity transition while the
    // newly scoped SecureStore record is still loading.
    setConfirmedReward(null);
    if (kind !== "reward" || !ownerId) {
      return () => {
        active = false;
      };
    }
    void loadNativeRewardGrantCommand(apiEnvironment, ownerId)
      .then((command) => {
        if (active && command?.state === "confirmed") {
          setConfirmedReward(command);
        }
      })
      .catch((caught: unknown) => {
        if (active) {
          setInvalid(
            caught instanceof Error
              ? caught.message
              : "The reward journal could not be loaded.",
          );
        }
      });
    return () => {
      active = false;
    };
  }, [apiEnvironment, kind, ownerId]);

  const grant: ValueGrant = {
    kind,
    label,
    // An empty field is NaN, not 0. assertGrantable rejects both, but the
    // distinction matters: 0 would look like a deliberate zero grant.
    amount: amount.trim() === "" ? Number.NaN : Number(amount),
    user,
    currency: kind === "reward" ? currency : undefined,
  };

  const run = useCallback(async () => {
    // Snapshot before the first await. The form remains editable while the
    // client resolves, so reading the ref afterwards could send a newer grant
    // than the one named in the confirmation the operator approved.
    const approved = stagedGrant.current;
    if (!approved) throw new WriteNotSentError("No value grant is staged.");
    if (!ownerId || ownerId !== approved.ownerId) {
      throw new WriteNotSentError(
        "The signed-in admin changed after review. No reward request was sent.",
      );
    }

    let client: AdminApiClient;
    try {
      client = await getSharedAdminApiClient();
    } catch (caught) {
      throw new WriteNotSentError(
        caught instanceof Error
          ? `${caught.message} No reward request was sent.`
          : "The admin client is unavailable. No reward request was sent.",
      );
    }
    if (approved.grant.kind === "points") {
      return grantValue(client, approved.grant, undefined, approved.ownerId);
    }

    let command;
    try {
      command = await stageNativeRewardGrantCommand(
        apiEnvironment,
        approved.ownerId,
        approved.grant,
      );
    } catch (caught) {
      // The shared mutation substrate deliberately replaces raw money-write
      // errors with certainty wording. Keep that safeguard, but also expose
      // the durable-journal reason so an operator knows which exact prior
      // reward must be reconciled instead of repeatedly submitting this one.
      setInvalid(
        caught instanceof Error
          ? caught.message
          : "The reward command could not be secured.",
      );
      throw new WriteNotSentError(
        caught instanceof Error
          ? caught.message
          : "The reward command could not be secured. No request was sent.",
      );
    }
    if (command.state === "confirmed") {
      // The same normalized intent already has an authoritative receipt. It is
      // a display operation now, never another network request.
      setConfirmedReward(command);
      return command;
    }
    setConfirmedReward(null);
    let receipt: RewardGrantReceipt | undefined;
    try {
      receipt = await grantValue(
        client,
        approved.grant,
        command.key,
        approved.ownerId,
      );
    } catch (caught) {
      // These are the statuses the API client can prove were refusals. A 5xx,
      // timeout, malformed response, or storage failure retains the command so
      // the only available retry reuses the same identity.
      const namedPreWriteConflict =
        caught instanceof AdminApiError &&
        caught.status === 409 &&
        [
          "ADMIN_ACTOR_PRECONDITION_FAILED",
          "ADMIN_SESSION_IDENTITY_CHANGED",
        ].includes(caught.code ?? "");
      if (
        caught instanceof AdminApiError &&
        ([400, 401, 403, 404, 422].includes(caught.status) ||
          namedPreWriteConflict)
      ) {
        try {
          await discardNativeRewardGrantCommand(command);
        } catch {
          // The API refusal is still authoritative. If the exact record was
          // retained it will keep later grants fail-closed; if deletion landed
          // before SecureStore reported an error, starting a new command is
          // safe because this request definitely did not apply.
        }
      }
      throw caught;
    }
    if (!receipt) {
      // Rewards always return a verified receipt. This branch is a type-level
      // guard against accidentally weakening grantValue's contract later.
      throw new Error("The reward response did not include a receipt.");
    }
    const inMemoryConfirmation: ConfirmedRewardGrantCommand = {
      ...command,
      state: "confirmed",
      receipt,
    };
    try {
      const confirmed = await confirmNativeRewardGrantCommand(command, receipt);
      setConfirmedReward(confirmed);
      return confirmed;
    } catch (caught) {
      // The HTTP response is authoritative even if SecureStore failed. Show it
      // in this process; the durable record remains either pending (and safely
      // reuses this key) or confirmed if the write landed before an exception.
      setConfirmedReward(inMemoryConfirmation);
      setInvalid(
        caught instanceof Error
          ? `Server confirmed the reward, but its local receipt could not be secured: ${caught.message}`
          : "Server confirmed the reward, but its local receipt could not be secured.",
      );
      return inMemoryConfirmation;
    }
  }, [apiEnvironment, ownerId]);
  // Default deny: the server has to say yes, and it re-says it every refresh.
  const writesEnabled =
    sessionState.status === "signed-in" && sessionState.identity.writesEnabled;
  const mutation = useConfirmedMutation(run, { writesEnabled });

  const ask = () => {
    try {
      setInvalid(null);
      // Validate BEFORE staging the confirmation. Without this an empty form
      // produced a sheet reading 'Credit NaN points to  as ""' — long enough to
      // pass assertSpecificEffect, and exactly the nonsense prompt the
      // substrate exists to prevent. grantValue re-checks; this is about what
      // the operator is asked to approve.
      assertGrantable(grant);
      if (!ownerId) throw new Error("A signed-in admin identity is required.");
      // Freeze the values named by the confirmation. Retry must resend both
      // the same payload and the same command key.
      stagedGrant.current = { grant: { ...grant }, ownerId };
      mutation.request({
        effect: describeGrant(grant),
        band: "money-path",
        consequences: ["The recipient can withdraw this balance."],
      });
    } catch (caught) {
      // Covers both an invalid grant and a confirmation too vague to show.
      setInvalid(caught instanceof Error ? caught.message : "Cannot continue.");
    }
  };

  const done =
    kind === "reward" ? confirmedReward !== null : mutation.status === "done";

  const acknowledgeReward = useCallback(async () => {
    const confirmed = confirmedReward;
    if (!confirmed) return;
    try {
      const acknowledged = await acknowledgeNativeRewardGrantCommand(confirmed);
      if (!acknowledged) {
        throw new Error(
          "The stored receipt changed before it could be acknowledged.",
        );
      }
      setConfirmedReward(null);
      stagedGrant.current = null;
      setUser("");
      setAmount("");
      setLabel("");
      setCurrency("THB");
      setInvalid(null);
    } catch (caught) {
      setInvalid(
        caught instanceof Error
          ? caught.message
          : "The reward receipt could not be acknowledged.",
      );
    }
  }, [confirmedReward]);

  return (
    <View style={styles.container}>
      <Text style={styles.heading}>
        {kind === "points" ? "Grant points" : "Grant reward"}
      </Text>

      <TextInput
        accessibilityLabel={kind === "reward" ? "Member ID" : "Recipient"}
        autoCapitalize="none"
        onChangeText={setUser}
        placeholder={kind === "reward" ? "24-character member ID" : "Recipient"}
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={user}
      />
      <TextInput
        accessibilityLabel="Amount"
        inputMode="numeric"
        onChangeText={setAmount}
        placeholder="Amount"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={amount}
      />
      {kind === "reward" ? (
        <TextInput
          accessibilityLabel="Currency"
          autoCapitalize="characters"
          onChangeText={setCurrency}
          placeholder="Currency"
          placeholderTextColor={styles.placeholderColor.color}
          style={styles.input}
          value={currency}
        />
      ) : null}
      <TextInput
        accessibilityLabel="Label"
        onChangeText={setLabel}
        placeholder={kind === "points" ? "Point name" : "Reward type"}
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={label}
      />

      {invalid ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {invalid}
        </Text>
      ) : null}

      {done ? (
        kind === "reward" && confirmedReward ? (
          <View style={styles.receipt}>
            <Text accessibilityRole="alert" style={styles.done}>
              {describeRewardGrantReceipt(confirmedReward.receipt)}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => void acknowledgeReward()}
              style={styles.acknowledgeButton}
            >
              <Text style={styles.acknowledgeText}>
                Acknowledge and start new grant
              </Text>
            </Pressable>
          </View>
        ) : (
          // Points do not yet have a server idempotency/receipt contract.
          <Text style={styles.done}>Credited.</Text>
        )
      ) : null}

      <Pressable
        accessibilityRole="button"
        onPress={ask}
        style={styles.submitButton}
      >
        <Text style={styles.submitText}>Review grant</Text>
      </Pressable>

      <ConfirmWriteSheet
        error={mutation.error}
        failure={mutation.failure}
        intent={mutation.pendingIntent}
        isRunning={mutation.status === "running"}
        onCancel={mutation.cancel}
        onConfirm={() => void mutation.confirm()}
      />
    </View>
  );
}

/**
 * Both controls on the screen that mints withdrawable balance were bare `Text`
 * inside an unstyled `Pressable`: "Review grant" measured roughly 38pt and
 * "Acknowledge and start new grant" roughly 33pt, against the 44pt floor. Each
 * now carries `buttonStyle` on the PRESSABLE itself rather than padding on its
 * label, and all four inputs go through `inputStyle` — they declared
 * `borderWidth: 1` with no `borderColor`, which React Native draws BLACK.
 *
 * The receipt is an `insetStyle` panel rather than a bare stack: the sentence
 * proving a reward already landed is the one thing on this screen that must not
 * read as another form field, because misreading it is how a grant is sent twice.
 */
function createValueGrantStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      ...screenStyle(t.colors),
      gap: space.sm,
    },
    heading: { ...typeScale.subtitle, color: t.colors.ink },
    input: inputStyle(t.colors),
    placeholderColor: { color: t.colors.placeholder },
    submitButton: buttonStyle(t.colors, "primary"),
    submitText: buttonTextStyle(t.colors, "primary"),
    error: { ...typeScale.body, color: t.colors.dangerText },
    /** `accentText`, never `accent`: mint on the canvas is 1.99:1. */
    done: { ...typeScale.value, color: t.colors.accentText },
    receipt: { ...insetStyle(t.colors), gap: space.sm },
    acknowledgeButton: buttonStyle(t.colors, "secondary"),
    acknowledgeText: buttonTextStyle(t.colors, "secondary"),
  });
}
