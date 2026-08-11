/**
 * /quest/create and /quest/[questId]/edit — quest campaign authoring.
 *
 * CAPABILITY-DRIVEN, not optimistic. When QUEST_REVISION_WORKFLOW_ENABLED is
 * true the server refuses direct creation (409 QUEST_DIRECT_CREATE_DISABLED) —
 * the posture on preview today. Rendering a create form there would produce a
 * screen that always fails, so the screen asks
 * GET /point/admin-quest-capabilities first and says which path is available.
 *
 * Editing is unaffected by that flag: the block only fires when `_id` is
 * absent, so edit renders regardless.
 *
 * Quest writes are @Roles('superadmin') server-side — stricter than everything
 * canApprove covers, hence canAdminister.
 */
import { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import {
  type QuestBannerSlot,
  type QuestCapabilities,
  QUEST_BANNER_SLOTS,
  assertQuestCampaignValid,
  createQuestCampaign,
  describeQuestCampaign,
  fetchQuestCapabilities,
  questRequestKey,
  updateQuestCampaign,
} from "@admin/api/questCampaignApi";
import { canAdminister } from "@admin/auth/adminRole";
import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import type { AdminPickedImage } from "@admin/media/adminMediaTypes";
import { type ImagePickerLike, pickImage } from "@admin/media/pickImage";
import { ConfirmWriteSheet } from "@admin/mutations/ConfirmWriteSheet";
import { useConfirmedMutation } from "@admin/mutations/useConfirmedMutation";
import {
  buttonStyle,
  buttonTextStyle,
  inputStyle,
  screenContentStyle,
  screenStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

export type QuestCampaignScreenProps = {
  picker: ImagePickerLike;
  /** Absent = create mode. */
  questId?: string;
};

export function QuestCampaignScreen({
  picker,
  questId,
}: QuestCampaignScreenProps) {
  const styles = useThemedStyles(createQuestCampaignStyles);
  const mode = questId ? "edit" : "create";
  const [capabilities, setCapabilities] = useState<QuestCapabilities | null>(
    null,
  );
  const [name, setName] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [facebookPage, setFacebookPage] = useState("");
  const [facebookPost, setFacebookPost] = useState("");
  const [line, setLine] = useState("");
  const [campaignRevision, setCampaignRevision] = useState("0");
  const [configRevision, setConfigRevision] = useState("0");
  const [banners, setBanners] = useState<
    Partial<Record<QuestBannerSlot, AdminPickedImage>>
  >({});
  const [invalid, setInvalid] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const { state: sessionState } = useSharedAdminSession();

  useEffect(() => {
    void (async () => {
      try {
        setCapabilities(
          await fetchQuestCapabilities(await getSharedAdminApiClient()),
        );
      } catch {
        // Probe failure is not a create licence. Default deny.
        setCapabilities({
          revision_workflow_enabled: true,
          direct_create_enabled: false,
        });
      }
    })();
  }, []);

  const buildInput = () => ({
    questId,
    requestKey: questRequestKey({
      questId,
      startDate,
      endDate,
      bannerNames: QUEST_BANNER_SLOTS.map((s) => banners[s]?.name ?? ""),
    }),
    campaignRevision: Number(campaignRevision) || 0,
    configRevision: Number(configRevision) || 0,
    name,
    startDate,
    endDate,
    facebookPage,
    facebookPost,
    line,
    banners,
  });

  const run = useCallback(async () => {
    const client = await getSharedAdminApiClient();
    const input = buildInput();
    if (questId) {
      await updateQuestCampaign(client, questId, input);
    } else {
      await createQuestCampaign(client, input);
    }
    setSaved(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    questId,
    name,
    startDate,
    endDate,
    facebookPage,
    facebookPost,
    line,
    campaignRevision,
    configRevision,
    banners,
  ]);

  // Default deny: the server has to say yes, and it re-says it every refresh.
  const writesEnabled =
    sessionState.status === "signed-in" && sessionState.identity.writesEnabled;
  const mutation = useConfirmedMutation(run, { writesEnabled });

  const mayAuthor =
    sessionState.status === "signed-in" &&
    canAdminister(sessionState.identity.role);

  const pick = async (slot: QuestBannerSlot) => {
    try {
      setInvalid(null);
      const image = await pickImage(picker);
      if (image) setBanners((current) => ({ ...current, [slot]: image }));
    } catch (caught) {
      setInvalid(caught instanceof Error ? caught.message : "Could not pick.");
    }
  };

  const ask = () => {
    try {
      setInvalid(null);
      const input = buildInput();
      assertQuestCampaignValid(input, mode);
      const { effect, consequences } = describeQuestCampaign(input, mode);
      mutation.request({ effect, band: "catalog", consequences });
    } catch (caught) {
      setInvalid(caught instanceof Error ? caught.message : "Cannot continue.");
    }
  };

  if (!mayAuthor) {
    return (
      <View style={styles.container}>
        <Text style={styles.readOnly}>
          Quest authoring is restricted to superadmins.
        </Text>
      </View>
    );
  }

  if (capabilities === null) {
    return (
      <View style={styles.container}>
        <Text style={styles.readOnly}>Checking what this server allows…</Text>
      </View>
    );
  }

  // The whole point of the probe: say why, instead of rendering a form that
  // the server will refuse on submit.
  if (mode === "create" && !capabilities.direct_create_enabled) {
    return (
      <View style={styles.container}>
        <Text style={styles.heading}>Create quest</Text>
        <Text style={styles.readOnly}>
          Direct quest creation is switched off on this server
          (QUEST_REVISION_WORKFLOW_ENABLED). New campaigns are created as
          revisions of an existing quest and published from the web admin.
        </Text>
        <Text style={styles.readOnly}>
          Editing an existing quest still works here.
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <Text style={styles.heading}>
        {mode === "create" ? "Create quest" : "Edit quest campaign"}
      </Text>

      <TextInput
        accessibilityLabel="Quest name"
        onChangeText={setName}
        placeholder={mode === "edit" ? "Name (blank keeps current)" : "Name"}
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={name}
      />
      <TextInput
        accessibilityLabel="Start date"
        autoCapitalize="none"
        onChangeText={setStartDate}
        placeholder="Start date (YYYY-MM-DD)"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={startDate}
      />
      <TextInput
        accessibilityLabel="End date"
        autoCapitalize="none"
        onChangeText={setEndDate}
        placeholder="End date (YYYY-MM-DD)"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={endDate}
      />
      <TextInput
        accessibilityLabel="Facebook page"
        autoCapitalize="none"
        onChangeText={setFacebookPage}
        placeholder="Facebook page"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={facebookPage}
      />
      <TextInput
        accessibilityLabel="Facebook post"
        autoCapitalize="none"
        onChangeText={setFacebookPost}
        placeholder="Facebook post"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={facebookPost}
      />
      <TextInput
        accessibilityLabel="Line"
        autoCapitalize="none"
        onChangeText={setLine}
        placeholder="Line"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={line}
      />

      {mode === "edit" ? (
        <>
          {/* CAS values. The server refuses a stale write rather than
              overwriting whatever another admin changed. */}
          <TextInput
            accessibilityLabel="Campaign revision"
            inputMode="numeric"
            onChangeText={setCampaignRevision}
            placeholder="Campaign revision"
            placeholderTextColor={styles.placeholderColor.color}
            style={styles.input}
            value={campaignRevision}
          />
          <TextInput
            accessibilityLabel="Config revision"
            inputMode="numeric"
            onChangeText={setConfigRevision}
            placeholder="Config revision"
            placeholderTextColor={styles.placeholderColor.color}
            style={styles.input}
            value={configRevision}
          />
          <Text style={styles.note}>
            Social links and dates are overwritten with what is typed above —
            copy the current values across if you are not changing them.
          </Text>
        </>
      ) : null}

      {QUEST_BANNER_SLOTS.map((slot) => (
        <Pressable
          accessibilityLabel={`Pick ${slot}`}
          accessibilityRole="button"
          key={slot}
          onPress={() => void pick(slot)}
          style={styles.pickButton}
        >
          <Text style={styles.pickText}>
            {slot}:{" "}
            {banners[slot]?.name ?? (mode === "edit" ? "keep current" : "none")}
          </Text>
        </Pressable>
      ))}

      {invalid ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {invalid}
        </Text>
      ) : null}

      {saved ? <Text style={styles.done}>Saved.</Text> : null}

      <Pressable
        accessibilityRole="button"
        onPress={ask}
        style={styles.submitButton}
      >
        <Text style={styles.submitText}>
          {mode === "create" ? "Review quest" : "Review changes"}
        </Text>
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
 * The four banner pickers and the submit control were bare `Text` inside a
 * `Pressable`, landing near 32pt and 40pt. Both now go through `buttonStyle` and
 * its 44pt floor (docs/UI_DESIGN_SYSTEM.md §1).
 *
 * `input` also had `borderWidth: 1` with no `borderColor`, which React Native
 * resolves to BLACK — all eight fields, including the two CAS revision fields,
 * drew an opaque black frame.
 *
 * The revision note is a warning about overwriting another admin's values, so it
 * takes the warning ink rather than sitting at muted-caption weight where it
 * reads as a footnote.
 */
function createQuestCampaignStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      ...screenStyle(t.colors),
      gap: space.sm,
    },
    heading: { ...typeScale.subtitle, color: t.colors.ink },
    input: inputStyle(t.colors),
    placeholderColor: { color: t.colors.placeholder },
    pickButton: {
      ...buttonStyle(t.colors, "secondary"),
      alignItems: "flex-start",
    },
    pickText: buttonTextStyle(t.colors, "secondary"),
    note: { ...typeScale.caption, color: t.colors.warningText },
    submitButton: buttonStyle(t.colors, "primary"),
    submitText: buttonTextStyle(t.colors, "primary"),
    readOnly: {
      ...typeScale.value,
      color: t.colors.inkMuted,
      paddingVertical: space.xs,
    },
    error: { ...typeScale.body, color: t.colors.dangerText },
    /** `accentText`, never `accent`: mint on the canvas is 1.99:1. */
    done: { ...typeScale.value, color: t.colors.accentText },
  });
}
