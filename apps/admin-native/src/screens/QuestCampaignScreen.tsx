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

export type QuestCampaignScreenProps = {
  picker: ImagePickerLike;
  /** Absent = create mode. */
  questId?: string;
};

export function QuestCampaignScreen({
  picker,
  questId,
}: QuestCampaignScreenProps) {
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
        style={styles.input}
        value={name}
      />
      <TextInput
        accessibilityLabel="Start date"
        autoCapitalize="none"
        onChangeText={setStartDate}
        placeholder="Start date (YYYY-MM-DD)"
        style={styles.input}
        value={startDate}
      />
      <TextInput
        accessibilityLabel="End date"
        autoCapitalize="none"
        onChangeText={setEndDate}
        placeholder="End date (YYYY-MM-DD)"
        style={styles.input}
        value={endDate}
      />
      <TextInput
        accessibilityLabel="Facebook page"
        autoCapitalize="none"
        onChangeText={setFacebookPage}
        placeholder="Facebook page"
        style={styles.input}
        value={facebookPage}
      />
      <TextInput
        accessibilityLabel="Facebook post"
        autoCapitalize="none"
        onChangeText={setFacebookPost}
        placeholder="Facebook post"
        style={styles.input}
        value={facebookPost}
      />
      <TextInput
        accessibilityLabel="Line"
        autoCapitalize="none"
        onChangeText={setLine}
        placeholder="Line"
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
            style={styles.input}
            value={campaignRevision}
          />
          <TextInput
            accessibilityLabel="Config revision"
            inputMode="numeric"
            onChangeText={setConfigRevision}
            placeholder="Config revision"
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
        >
          <Text style={styles.pickRow}>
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

      <Pressable accessibilityRole="button" onPress={ask}>
        <Text style={styles.submit}>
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

const styles = StyleSheet.create({
  container: { flex: 1, gap: 8, padding: 16 },
  heading: { fontSize: 16, fontWeight: "600" },
  input: { borderRadius: 8, borderWidth: 1, padding: 10 },
  pickRow: { fontSize: 14, paddingVertical: 6 },
  note: { fontSize: 12 },
  submit: { fontSize: 15, fontWeight: "600", paddingVertical: 10 },
  readOnly: { fontSize: 14, lineHeight: 20, paddingVertical: 6 },
  error: { fontSize: 13 },
  done: { fontSize: 14, fontWeight: "500" },
});
