/**
 * /banner/modal-popups — enable, disable and remove app-open popups.
 *
 * The riskiest catalogue screen, and the reason is not obvious from using it:
 * the save is a REPLACE-SET PUT. The body is the whole set, so a popup missing
 * from the request is deleted, not left alone. The screen shows what remains;
 * nothing on it shows what is about to vanish. `describePopupSetSave` supplies
 * that count, and the confirmation states it.
 *
 * Artwork upload and reordering are NOT ported. Both need a file picker and a
 * drag affordance that would have to be designed for touch, and neither is
 * needed for the operation this screen exists for on a phone — taking a popup
 * down. Adding them later is additive; getting the delete semantics wrong now
 * is not.
 */
import { useCallback, useEffect, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";

import {
  type AppOpenPopup,
  type AppOpenPopupInput,
  getAppOpenPopupUiStatus,
} from "@gogocash/contracts";

import {
  describePopupSetSave,
  fetchAdminAppOpenPopups,
  saveAdminAppOpenPopups,
} from "@admin/api/appOpenPopupApi";
import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import { ConfirmWriteSheet } from "@admin/mutations/ConfirmWriteSheet";
import { useConfirmedMutation } from "@admin/mutations/useConfirmedMutation";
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

/** Strip the server-owned fields the replace-set body must not carry back. */
function toInput(popup: AppOpenPopup): AppOpenPopupInput {
  const { id: _id, order: _order, ...rest } = popup;
  return rest as AppOpenPopupInput;
}

export function AppOpenPopupSettingsScreen({
  now = () => new Date(),
}: {
  now?: () => Date;
}) {
  const styles = useThemedStyles(createPopupSettingsStyles);
  /** Server truth, as last read. The baseline the removal count is against. */
  const [saved, setSaved] = useState<readonly AppOpenPopup[]>([]);
  const [draft, setDraft] = useState<readonly AppOpenPopup[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const rows = await fetchAdminAppOpenPopups(
        await getSharedAdminApiClient(),
      );
      setSaved(rows);
      setDraft(rows);
      setLoadError(null);
    } catch (caught) {
      setLoadError(
        caught instanceof Error ? caught.message : "Could not load.",
      );
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = useCallback(async () => {
    const client = await getSharedAdminApiClient();
    const rows = await saveAdminAppOpenPopups(client, draft.map(toInput));
    // Adopt the SERVER's set, not the draft. Order is server-assigned, so the
    // draft is not what now exists even on success.
    setSaved(rows);
    setDraft(rows);
  }, [draft]);

  const { state: sessionState } = useSharedAdminSession();

  // Default deny: the server has to say yes, and it re-says it every refresh.

  const writesEnabled =
    sessionState.status === "signed-in" && sessionState.identity.writesEnabled;

  const mutation = useConfirmedMutation(run, { writesEnabled });

  const ask = () => {
    const { effect, consequences } = describePopupSetSave(
      saved,
      draft.map(toInput),
    );
    mutation.request({ effect, band: "catalog", consequences });
  };

  const toggle = (id: string) =>
    setDraft((rows) =>
      rows.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r)),
    );

  const remove = (id: string) =>
    setDraft((rows) => rows.filter((r) => r.id !== id));

  const at = now();
  const dirty =
    draft.length !== saved.length ||
    draft.some(
      (d, i) => d.enabled !== saved[i]?.enabled || d.id !== saved[i]?.id,
    );

  return (
    <View style={styles.container}>
      <Text style={styles.heading}>App-open popups</Text>

      {loadError ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {loadError}
        </Text>
      ) : null}

      <FlatList
        data={draft as AppOpenPopup[]}
        keyExtractor={(item) => item.id}
        ListEmptyComponent={
          <Text style={styles.empty}>No popups in the draft set.</Text>
        }
        renderItem={({ item }) => (
          <View style={styles.row}>
            <Text style={styles.title}>
              {item.order}. {item.link.trim() || "No link"}
            </Text>
            <Text style={styles.status}>
              {getAppOpenPopupUiStatus(item, at)}
            </Text>
            <View style={styles.actions}>
              <Pressable
                accessibilityRole="button"
                onPress={() => toggle(item.id)}
                style={styles.actionButton}
              >
                <Text style={styles.actionText}>
                  {item.enabled ? "Disable" : "Enable"}
                </Text>
              </Pressable>
              {/* Removing a row only edits the draft — but the draft IS what the
                  replace-set PUT sends, so this is destructive by one more tap
                  and gets the danger button rather than a bare word. */}
              <Pressable
                accessibilityRole="button"
                onPress={() => remove(item.id)}
                style={styles.removeButton}
              >
                <Text style={styles.removeText}>Remove</Text>
              </Pressable>
            </View>
          </View>
        )}
      />

      {/* Nothing is sent until this is pressed AND confirmed. Removing a row
          above only edits the draft. */}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: !dirty }}
        disabled={!dirty}
        onPress={ask}
        style={dirty ? styles.saveButton : styles.saveButtonOff}
      >
        <Text style={styles.saveText}>Review changes</Text>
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
 * Every control here was a bare `Text` inside a `Pressable` before the
 * migration. Disable/Enable and Remove landed near 32pt and Review changes near
 * 40pt — on a screen whose save DELETES anything missing from the set. All three
 * now go through `buttonStyle`, which carries the 44pt floor
 * (docs/UI_DESIGN_SYSTEM.md §1), and the disabled Review button is visibly dead
 * rather than only `disabled`.
 */
function createPopupSettingsStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      ...screenStyle(t.colors),
      gap: space.sm,
    },
    heading: { ...typeScale.subtitle, color: t.colors.ink },
    /** Interactive: the row carries two buttons, so it takes the tap height. */
    row: { ...listRowStyle(t.colors, { interactive: true }), gap: space.xs },
    title: { ...typeScale.value, color: t.colors.ink },
    status: { ...typeScale.body, color: t.colors.inkMuted },
    actions: { alignItems: "center", flexDirection: "row", gap: space.md },
    actionButton: buttonStyle(t.colors, "secondary"),
    actionText: buttonTextStyle(t.colors, "secondary"),
    removeButton: buttonStyle(t.colors, "danger"),
    removeText: buttonTextStyle(t.colors, "danger"),
    saveButton: buttonStyle(t.colors, "primary"),
    /** A dead button must look dead; `disabled` alone is invisible. */
    saveButtonOff: { ...buttonStyle(t.colors, "primary"), opacity: 0.45 },
    saveText: buttonTextStyle(t.colors, "primary"),
    empty: {
      ...typeScale.value,
      color: t.colors.inkMuted,
      paddingVertical: space.md,
    },
    error: { ...typeScale.body, color: t.colors.dangerText },
  });
}
