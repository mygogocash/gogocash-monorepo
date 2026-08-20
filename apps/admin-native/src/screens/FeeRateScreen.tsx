/**
 * /fee — withdrawal fee rates, at FULL parity with the web form.
 *
 * The most leveraged write in the admin panel. Every other money screen moves
 * value for one user; this changes what every future withdrawal costs, for
 * everyone, until someone changes it back.
 *
 * Scalars save one field at a time, on purpose: a form that saves ten numbers
 * at once invites an operator to correct one and resubmit the other nine from
 * a stale read. The single exception is `withdraw_regions`, which the server
 * replaces wholesale — so its confirmation states the deletion count, the
 * same rule as the modal-popups replace-set.
 */
import { useCallback, useEffect, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import {
  type FeeField,
  type FeeRate,
  type FeeRegion,
  type GlobalMaxCapMode,
  FEE_FIELDS_PORTED,
  GLOBAL_FEE_FIELDS,
  InvalidFeeError,
  describeCapModeChange,
  describeFeeChange,
  describeRegionsChange,
  feeFieldLabel,
  fetchFeeRate,
  normalizeRegions,
  updateFeeField,
  updateGlobalCapMode,
  updateWithdrawRegions,
} from "@admin/api/feeRateApi";
import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import { canMutateGlobalBrand } from "@admin/auth/adminGeoScope";
import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import { ConfirmWriteSheet } from "@admin/mutations/ConfirmWriteSheet";
import { useConfirmedMutation } from "@admin/mutations/useConfirmedMutation";
import {
  buttonStyle,
  buttonTextStyle,
  insetStyle,
  inputStyle,
  numericType,
  screenContentStyle,
  screenStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

type PendingWrite =
  | { kind: "field"; field: FeeField; value: number }
  | { kind: "mode"; mode: GlobalMaxCapMode }
  | { kind: "regions"; regions: FeeRegion[] };

/** Numeric inputs are strings while being typed; parsed only at review time. */
type RegionDraft = {
  id: string;
  countryCode: string;
  currency: string;
  feeWithdraw: string;
  minimumWithdraw: string;
  max_cap_mode: GlobalMaxCapMode;
  max_cap_percent: string;
  max_cap_amount: string;
  max_cap_currency: string;
};

function newRegionId(): string {
  return `r-${Math.random().toString(36).slice(2, 11)}`;
}

function draftFromRegion(region: FeeRegion): RegionDraft {
  return {
    id: region.id,
    countryCode: region.countryCode,
    currency: region.currency,
    feeWithdraw: String(region.feeWithdraw),
    minimumWithdraw: String(region.minimumWithdraw),
    max_cap_mode: region.max_cap_mode === "fixed" ? "fixed" : "percent",
    max_cap_percent: String(region.max_cap_percent ?? 0),
    max_cap_amount: String(region.max_cap_amount ?? 0),
    max_cap_currency: region.max_cap_currency ?? region.currency,
  };
}

function emptyDraft(): RegionDraft {
  return {
    id: newRegionId(),
    countryCode: "",
    currency: "THB",
    feeWithdraw: "0",
    minimumWithdraw: "0",
    max_cap_mode: "percent",
    max_cap_percent: "0",
    max_cap_amount: "0",
    max_cap_currency: "",
  };
}

/** "" is NOT zero here — an empty box must refuse, not silently save 0. */
function parseDraftNumber(raw: string): number {
  return raw.trim() === "" ? Number.NaN : Number(raw);
}

function regionFromDraft(draft: RegionDraft): FeeRegion {
  return {
    id: draft.id,
    countryCode: draft.countryCode,
    currency: draft.currency,
    feeWithdraw: parseDraftNumber(draft.feeWithdraw),
    minimumWithdraw: parseDraftNumber(draft.minimumWithdraw),
    max_cap_mode: draft.max_cap_mode,
    max_cap_percent: parseDraftNumber(draft.max_cap_percent),
    max_cap_amount: parseDraftNumber(draft.max_cap_amount),
    max_cap_currency: draft.max_cap_currency.trim() || draft.currency,
  };
}

export function FeeRateScreen() {
  const styles = useThemedStyles(createFeeRateStyles);
  const [rate, setRate] = useState<FeeRate | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<FeeField, string>>>({});
  const [regionDrafts, setRegionDrafts] = useState<RegionDraft[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingWrite | null>(null);

  const load = useCallback(async () => {
    try {
      const loaded = await fetchFeeRate(await getSharedAdminApiClient());
      setRate(loaded);
      // Region drafts always restart from the server's truth — including
      // after a save, when run() re-reads. An edit in progress is worth less
      // than a stale array silently deleting a market.
      setRegionDrafts((loaded?.withdraw_regions ?? []).map(draftFromRegion));
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = useCallback(async () => {
    if (!rate || !pending) return;
    const client = await getSharedAdminApiClient();
    if (pending.kind === "field") {
      await updateFeeField(client, rate._id, pending.field, pending.value);
      setDrafts((d) => ({ ...d, [pending.field]: undefined }));
    } else if (pending.kind === "mode") {
      await updateGlobalCapMode(client, rate._id, pending.mode);
    } else {
      await updateWithdrawRegions(client, rate._id, pending.regions);
    }
    // Re-read rather than patching locally: the server is authoritative about
    // what the rate now is, including any field this screen does not show.
    await load();
  }, [rate, pending, load]);

  const { state: sessionState } = useSharedAdminSession();

  // Default deny: the server has to say yes, and it re-says it every refresh.

  const writesEnabled =
    sessionState.status === "signed-in" &&
    sessionState.identity.writesEnabled &&
    canMutateGlobalBrand(sessionState.identity.scope?.kind ?? "hq");

  const mutation = useConfirmedMutation(run, { writesEnabled });

  const ask = (field: FeeField) => {
    const raw = drafts[field];
    const value =
      raw === undefined || raw.trim() === "" ? Number.NaN : Number(raw);
    if (!Number.isFinite(value)) {
      setError("Enter a number.");
      return;
    }
    if (value < 0) {
      setError("A fee cannot be negative.");
      return;
    }
    setError(null);
    setPending({ kind: "field", field, value });
    const { effect, consequences } = describeFeeChange(
      field,
      rate?.[field],
      value,
    );
    mutation.request({ effect, band: "money-path", consequences });
  };

  const askCapMode = (mode: GlobalMaxCapMode) => {
    if (mode === rate?.global_max_cap_mode) return;
    setError(null);
    setPending({ kind: "mode", mode });
    const { effect, consequences } = describeCapModeChange(
      rate?.global_max_cap_mode,
      mode,
    );
    mutation.request({ effect, band: "money-path", consequences });
  };

  const askRegions = () => {
    let normalized: FeeRegion[];
    try {
      normalized = normalizeRegions(regionDrafts.map(regionFromDraft));
    } catch (caught) {
      setError(
        caught instanceof InvalidFeeError ? caught.message : "Enter a number.",
      );
      return;
    }
    setError(null);
    setPending({ kind: "regions", regions: normalized });
    const { effect, consequences } = describeRegionsChange(
      rate?.withdraw_regions ?? [],
      normalized,
    );
    mutation.request({ effect, band: "money-path", consequences });
  };

  const editRegion = (id: string, patch: Partial<RegionDraft>) => {
    setRegionDrafts((rows) =>
      rows.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
  };

  const numberRow = (field: FeeField) => (
    <View key={field} style={styles.row}>
      <Text style={styles.label}>{feeFieldLabel(field)}</Text>
      {/* The live value, always visible next to the input. An operator
          editing a fee needs to see what it is now, not what they typed. */}
      <Text style={styles.current}>Now: {rate?.[field] ?? "unset"}</Text>
      <TextInput
        accessibilityLabel={feeFieldLabel(field)}
        inputMode="decimal"
        onChangeText={(text) => setDrafts((d) => ({ ...d, [field]: text }))}
        placeholder="New value"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={drafts[field] ?? ""}
      />
      {/* Named per field. Buttons all reading "Review change" are
          indistinguishable to a screen reader, and on a narrow screen the
          visible label is far from the input it belongs to. */}
      <Pressable
        accessibilityLabel={`Review ${feeFieldLabel(field)}`}
        accessibilityRole="button"
        onPress={() => ask(field)}
        style={styles.reviewButton}
      >
        <Text style={styles.reviewText}>Review change</Text>
      </Pressable>
    </View>
  );

  const regionInput = (
    draft: RegionDraft,
    index: number,
    key: keyof RegionDraft,
    label: string,
  ) => (
    <TextInput
      accessibilityLabel={`Region ${index + 1} ${label}`}
      onChangeText={(text) => editRegion(draft.id, { [key]: text })}
      placeholder={label}
      placeholderTextColor={styles.placeholderColor.color}
      style={styles.input}
      value={draft[key] as string}
    />
  );

  return (
    <ScrollView contentContainerStyle={styles.container} style={styles.screen}>
      <Text style={styles.heading}>Withdrawal fees</Text>

      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}

      {FEE_FIELDS_PORTED.map(numberRow)}

      <Text style={styles.heading}>Global fee policy</Text>
      {GLOBAL_FEE_FIELDS.map(numberRow)}

      <View style={styles.row}>
        <Text style={styles.label}>Global max cap mode</Text>
        <Text style={styles.current}>
          Now: {rate?.global_max_cap_mode ?? "unset"}
        </Text>
        {(["percent", "fixed"] as const).map((mode) => {
          const isCurrent = mode === rate?.global_max_cap_mode;
          return (
            <Pressable
              accessibilityLabel={`Use ${mode} cap mode`}
              accessibilityRole="button"
              key={mode}
              onPress={() => askCapMode(mode)}
              style={isCurrent ? styles.modeOnButton : styles.modeButton}
            >
              <Text style={isCurrent ? styles.modeOnText : styles.modeText}>
                {isCurrent ? `● ${mode}` : mode}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <Text style={styles.heading}>
        Regional overrides ({regionDrafts.length})
      </Text>
      <Text style={styles.note}>
        Saving replaces the WHOLE list — removing a row reverts that market to
        global defaults. The confirmation counts removals.
      </Text>

      {regionDrafts.map((draft, index) => (
        <View key={draft.id} style={styles.regionRow}>
          <Text style={styles.label}>
            Region {index + 1}
            {draft.countryCode.trim()
              ? ` · ${draft.countryCode.trim().toUpperCase()}/${draft.currency
                  .trim()
                  .toUpperCase()}`
              : " · new"}
          </Text>
          {regionInput(draft, index, "countryCode", "country code")}
          {regionInput(draft, index, "currency", "currency")}
          {regionInput(draft, index, "minimumWithdraw", "minimum withdrawal")}
          {regionInput(draft, index, "feeWithdraw", "withdrawal fee")}
          <Pressable
            accessibilityLabel={`Region ${index + 1} cap mode`}
            accessibilityRole="button"
            onPress={() =>
              editRegion(draft.id, {
                max_cap_mode:
                  draft.max_cap_mode === "percent" ? "fixed" : "percent",
              })
            }
            style={styles.modeButton}
          >
            <Text style={styles.modeText}>Cap mode: {draft.max_cap_mode}</Text>
          </Pressable>
          {regionInput(draft, index, "max_cap_percent", "max cap percent")}
          {regionInput(draft, index, "max_cap_amount", "max cap amount")}
          {regionInput(draft, index, "max_cap_currency", "max cap currency")}
          <Pressable
            accessibilityLabel={`Remove region ${index + 1}`}
            accessibilityRole="button"
            onPress={() =>
              setRegionDrafts((rows) => rows.filter((r) => r.id !== draft.id))
            }
            style={styles.modeButton}
          >
            <Text style={styles.modeText}>Remove</Text>
          </Pressable>
        </View>
      ))}

      <Pressable
        accessibilityLabel="Add region"
        accessibilityRole="button"
        onPress={() => setRegionDrafts((rows) => [...rows, emptyDraft()])}
        style={styles.modeButton}
      >
        <Text style={styles.modeText}>Add region</Text>
      </Pressable>

      <Pressable
        accessibilityLabel="Review regions change"
        accessibilityRole="button"
        onPress={askRegions}
        style={styles.reviewButton}
      >
        <Text style={styles.reviewText}>Review regions change</Text>
      </Pressable>

      <ConfirmWriteSheet
        error={mutation.error}
        failure={mutation.failure}
        intent={mutation.pendingIntent}
        isRunning={mutation.status === "running"}
        onCancel={() => {
          mutation.cancel();
          setPending(null);
        }}
        onConfirm={() => void mutation.confirm()}
      />
    </ScrollView>
  );
}

/**
 * All 13 controls on this screen were bare `Text` inside an unstyled
 * `Pressable`: `action` carried a 14pt glyph and 6pt of vertical padding, so the
 * tap target measured roughly 29pt — on the screen that sets what every future
 * withdrawal costs. The padding also sat on the `Text`, so even growing it would
 * have grown the label's box and left the `Pressable` hugging it, which is the
 * bug already found in `app/index.tsx`. Every control now goes through
 * `buttonStyle` on the PRESSABLE and clears the 44pt floor
 * (docs/UI_DESIGN_SYSTEM.md §1).
 *
 * `regionRow` and `input` both declared `borderWidth: 1` with no `borderColor`,
 * which React Native resolves to BLACK — ten opaque black frames per screen.
 * They now take `insetStyle` and `inputStyle`, which make the colour mandatory.
 *
 * The "Now:" readout is `numericType` because ten fee values stack down the
 * screen: with proportional digits that column sits ragged, and comparing what a
 * fee IS against what it is about to BECOME is the whole reason it is rendered.
 */
function createFeeRateStyles(t: AdminTheme) {
  return StyleSheet.create({
    screen: screenStyle(t.colors),
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      gap: space.sm,
    },
    heading: {
      ...typeScale.subtitle,
      color: t.colors.ink,
      paddingTop: space.sm,
    },
    row: { gap: space.xs, paddingVertical: space.sm },
    /** A recessed sub-panel, not a second card — and never a black frame. */
    regionRow: {
      ...insetStyle(t.colors),
      gap: space.xs,
      marginVertical: space.xs,
    },
    label: { ...typeScale.value, color: t.colors.ink },
    current: { ...numericType.body, color: t.colors.inkMuted },
    /** Prose, so it stays proportional — only the readouts are tabular. */
    note: { ...typeScale.body, color: t.colors.inkMuted },
    input: inputStyle(t.colors),
    placeholderColor: { color: t.colors.placeholder },
    /** The write trigger for a field. */
    reviewButton: buttonStyle(t.colors, "primary"),
    reviewText: buttonTextStyle(t.colors, "primary"),
    /** Draft-editing and mode controls: shaped as controls, not as submits. */
    modeButton: buttonStyle(t.colors, "secondary"),
    modeText: buttonTextStyle(t.colors, "secondary"),
    modeOnButton: buttonStyle(t.colors, "primary"),
    modeOnText: buttonTextStyle(t.colors, "primary"),
    error: { ...typeScale.body, color: t.colors.dangerText },
  });
}
