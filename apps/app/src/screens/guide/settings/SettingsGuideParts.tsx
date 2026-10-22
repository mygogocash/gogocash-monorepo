import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View, type AccessibilityRole } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { ClipPath, Defs, G, Polygon, Rect } from "react-native-svg";

import { GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { ArrowLeft, Check, ChevronRight, type IconComponent } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { SETTINGS_GUIDE_COPY as COPY } from "./settingsGuideCopy";

/** The section in the bar, the page's own name beneath (as My Rating Score look B). */
export function SettingsHeader({ onBack, section, title }: { onBack: () => void; section?: string; title: string }) {
  const styles = useGuideStyles(createStyles);
  const tc = useCopy();
  // The page draws edge to edge, so the bar clears the status bar itself.
  const insets = useSafeAreaInsets();
  return (
    <View style={{ paddingTop: insets.top }} testID="settings-guide-header">
      <View style={styles.bar}>
        <GuideRoundButton accessibilityLabel={tc(COPY.back)} icon={ArrowLeft} onPress={onBack} />
        <GText bold size={16} style={styles.barWords}>
          {section ?? tc(COPY.section)}
        </GText>
        <View style={styles.side} />
      </View>
      <GText accessibilityRole="header" bold size={22} style={styles.title}>
        {title}
      </GText>
    </View>
  );
}

/** A Line-edged list, radius 16; its rows draw the lines between them. */
export function SettingsList({ children, testID }: { children: ReactNode; testID?: string }) {
  const styles = useGuideStyles(createStyles);
  return (
    <View style={styles.list} testID={testID}>
      {children}
    </View>
  );
}

/** A 40 disc: Surface with an Ink 2 icon, or Red bg with a Red icon for the danger rows. */
function Disc({ danger, icon: Icon }: { danger: boolean; icon: IconComponent }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View style={[styles.disc, { backgroundColor: danger ? g.redBg : g.surface }]}>
      <Icon color={danger ? g.red : g.ink2} size={20} />
    </View>
  );
}

/**
 * A settings row: 40 disc, 16 words (Ink, Ink 3 for a coming-soon row, Red for
 * ลบบัญชี) with an optional 12 Ink 3 line under, then what sits at its end.
 * 56 tall (64 for the delete page's facts), a Line under all but the last.
 */
export function SettingsRow({
  accessibilityLabel,
  accessibilityRole,
  checked,
  disabled = false,
  end,
  height = 56,
  icon,
  label,
  last = false,
  onPress,
  sub,
  testID,
  tone = "default",
}: {
  accessibilityLabel?: string;
  accessibilityRole?: AccessibilityRole;
  /** A switch row's state, read out to screen readers. */
  checked?: boolean;
  disabled?: boolean;
  end?: ReactNode;
  height?: 56 | 64;
  icon: IconComponent;
  label: string;
  last?: boolean;
  onPress?: () => void;
  sub?: string | null;
  testID?: string;
  tone?: "default" | "quiet" | "danger";
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const words = tone === "danger" ? g.red : tone === "quiet" ? g.ink3 : g.ink;
  const body = (
    <>
      <Disc danger={tone === "danger"} icon={icon} />
      <View style={styles.rowWords}>
        <GText color={words} size={16}>
          {label}
        </GText>
        {sub ? (
          <GText color={g.ink3} size={12}>
            {sub}
          </GText>
        ) : null}
      </View>
      {end}
    </>
  );
  const frame = [styles.row, { minHeight: height }, last ? null : styles.rowLine];
  if (!onPress) {
    return (
      <View style={frame} testID={testID}>
        {body}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityRole={accessibilityRole ?? "button"}
      accessibilityState={{ checked, disabled }}
      aria-checked={checked}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [...frame, pressed ? styles.pressed : null]}
      testID={testID}
    >
      {body}
    </Pressable>
  );
}

/** The 16 Ink 3 arrow, after an optional 14 Ink 2 value (a flag before it for the country); no arrow when it opens nothing. */
export function ValueCaret({ caret = true, flag, value }: { caret?: boolean; flag?: string; value?: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View style={styles.end}>
      {value ? (
        <View style={styles.value}>
          {flag ? <GText size={14}>{flag}</GText> : null}
          <GText color={g.ink2} size={14}>
            {value}
          </GText>
        </View>
      ) : null}
      {caret ? <ChevronRight color={g.ink3} size={16} /> : null}
    </View>
  );
}

/** The busy mark where a row's arrow sits while its check runs. */
export function RowSpinner() {
  const g = useGuide();
  return <ActivityIndicator color={g.ink3} size="small" />;
}

/** เร็วๆ นี้: a 22 Surface tag, 12 Bold Ink 2. */
export function SoonTag() {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <View style={styles.soon}>
      <GText bold color={g.ink2} size={12}>
        {tc(COPY.soon)}
      </GText>
    </View>
  );
}

/** A 51×31 switch: on Green with the knob right, off Line strong; half see-through while it cannot be used. */
export function SettingsSwitch({ dim, on }: { dim: boolean; on: boolean }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View style={[styles.switch, { backgroundColor: on ? g.green : g.lineStrong }, dim ? styles.dim : null]}>
      <View style={[styles.knob, on ? { right: 2 } : { left: 2 }]} />
    </View>
  );
}

export type LookValue = "system" | "light" | "dark";

/** The Appearance picture of a dark screen: drawn the same whatever the theme. */
const DARK_SCREEN = { bar: "#3A423E", fill: "#1F2421", line: "#2C332F" };
const LINE_WIDTHS = [38.4, 28.8, 33.6];

function ScreenLayer({ dark }: { dark: boolean }) {
  const g = useGuide();
  return (
    <G>
      {dark ? (
        <Rect fill={DARK_SCREEN.fill} height={96} rx={12} width={64} />
      ) : (
        <Rect fill={g.white} height={95} rx={11.5} stroke={g.line} strokeWidth={1} width={63} x={0.5} y={0.5} />
      )}
      <Rect fill={dark ? DARK_SCREEN.bar : g.line} height={14} rx={4} width={48} x={8} y={10} />
      {LINE_WIDTHS.map((width, index) => (
        <Rect fill={dark ? DARK_SCREEN.line : g.surface} height={8} key={width} rx={4} width={width} x={8} y={30 + index * 14} />
      ))}
    </G>
  );
}

/** A tiny 64×96 screen: light, dark, or light with its lower-right half dark for ตามระบบ. */
function MiniScreen({ kind }: { kind: LookValue }) {
  return (
    <Svg height={96} viewBox="0 0 64 96" width={64}>
      <Defs>
        <ClipPath id={`settings-look-${kind}`}>
          <Polygon points="64,0 64,96 0,96" />
        </ClipPath>
      </Defs>
      <ScreenLayer dark={kind === "dark"} />
      {kind === "system" ? (
        <G clipPath={`url(#settings-look-${kind})`}>
          <ScreenLayer dark />
        </G>
      ) : null}
    </Svg>
  );
}

/** การแสดงผล: three picture tiles; the picked one has a 2 Green edge, the Tint fill and a tick. */
export function LookTiles({ onPick, value }: { onPick: (value: LookValue) => void; value: LookValue }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const tiles: { label: string; value: LookValue }[] = [
    { label: tc(COPY.system), value: "system" },
    { label: tc(COPY.light), value: "light" },
    { label: tc(COPY.dark), value: "dark" },
  ];
  return (
    <View accessibilityRole="radiogroup" style={styles.tiles}>
      {tiles.map((tile) => {
        const on = tile.value === value;
        return (
          <Pressable
            accessibilityLabel={tile.label}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            aria-checked={on}
            key={tile.value}
            onPress={() => onPick(tile.value)}
            style={[styles.tile, on ? styles.tileOn : styles.tileOff]}
          >
            {on ? (
              <View style={styles.tileTick}>
                <Check color={g.white} size={12} weight="bold" />
              </View>
            ) : null}
            <MiniScreen kind={tile.value} />
            <GText bold={on} size={14}>
              {tile.label}
            </GText>
          </Pressable>
        );
      })}
    </View>
  );
}

export type PickOption = { flag?: string; label: string; sub?: string; value: string };

/**
 * One pick sheet for language (SetA3) and country: the title on the left with
 * the round close, then a card per choice; the picked one has a 2 Green edge,
 * the Tint fill and a Green tick. A tap picks and closes. An optional note sits
 * under the title (the navigation bar's rule).
 */
export function PickSheet({
  note,
  onClose,
  onPick,
  options,
  testID,
  title,
  value,
}: {
  note?: string;
  onClose: () => void;
  onPick: (value: string) => void;
  options: readonly PickOption[];
  testID?: string;
  title: string;
  value: string;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  // A long country list scrolls inside a taller sheet; two languages fit as drawn.
  const tall = options.length > 5;
  return (
    <GuideSheet fromTop={tall ? 120 : undefined} onClose={onClose} paddingBottom={40} testID={testID} title={title} visible>
      {note ? (
        <GText color={g.ink2} size={14} style={styles.note}>
          {note}
        </GText>
      ) : null}
      <View accessibilityRole="radiogroup" style={styles.choices}>
        {options.map((option) => {
          const on = option.value === value;
          return (
            <Pressable
              accessibilityLabel={option.label}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              aria-checked={on}
              key={option.value}
              onPress={() => onPick(option.value)}
              style={[styles.choice, on ? styles.choiceOn : styles.choiceOff]}
            >
              {option.flag ? <GText size={16}>{option.flag}</GText> : null}
              <View style={styles.rowWords}>
                <GText bold={on} size={16}>
                  {option.label}
                </GText>
                {option.sub ? (
                  <GText color={g.ink3} size={12}>
                    {option.sub}
                  </GText>
                ) : null}
              </View>
              {on ? (
                <View style={styles.tick}>
                  <Check color={g.white} size={14} weight="bold" />
                </View>
              ) : (
                <View style={styles.untick} />
              )}
            </Pressable>
          );
        })}
      </View>
    </GuideSheet>
  );
}

/**
 * The red button (ลบบัญชีถาวร, ใช่ ออกจากระบบทุกอุปกรณ์): 52, white 16 Bold on
 * Red; not ready it is Surface with Ink 3 words; working it shows a spinner.
 */
export function DangerButton({
  disabled = false,
  label,
  loading = false,
  loadingLabel,
  onPress,
  testID,
}: {
  disabled?: boolean;
  label: string;
  loading?: boolean;
  loadingLabel?: string;
  onPress: () => void;
  testID?: string;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const off = disabled && !loading;
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ busy: loading, disabled: disabled || loading }}
      disabled={disabled || loading}
      onPress={onPress}
      style={({ pressed }) => [styles.danger, { backgroundColor: off ? g.surface : g.red }, pressed ? styles.dangerPressed : null]}
      testID={testID}
    >
      {loading ? <ActivityIndicator color={g.white} size="small" /> : null}
      <GText bold color={off ? g.ink3 : g.white} size={16}>
        {loading && loadingLabel ? loadingLabel : label}
      </GText>
    </Pressable>
  );
}

/** An underlined 16 Ink text button, 44 tall, centred (ยกเลิก under a big button). */
export function UnderlineButton({ disabled = false, label, onPress }: { disabled?: boolean; label: string; onPress: () => void }) {
  const styles = useGuideStyles(createStyles);
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={styles.underlineHit}>
      <GText size={16} style={styles.underline}>
        {label}
      </GText>
    </Pressable>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    bar: { alignItems: "center", flexDirection: "row", gap: 8 },
    barWords: { flex: 1, textAlign: "center" },
    choice: { alignItems: "center", borderRadius: 16, flexDirection: "row", gap: 12, minHeight: 64, paddingHorizontal: 16, paddingVertical: 10 },
    choiceOff: { backgroundColor: g.card, borderColor: g.line, borderWidth: 1 },
    choiceOn: { backgroundColor: g.tint, borderColor: g.green, borderWidth: 2 },
    choices: { gap: 8 },
    danger: { alignItems: "center", borderRadius: GUIDE_ROUND, flexDirection: "row", gap: 8, height: 52, justifyContent: "center" },
    dangerPressed: { opacity: 0.9 },
    dim: { opacity: 0.5 },
    disc: { alignItems: "center", borderRadius: GUIDE_ROUND, flexShrink: 0, height: 40, justifyContent: "center", width: 40 },
    end: { alignItems: "center", flexDirection: "row", flexShrink: 0, gap: 8 },
    // A switch's knob is white by day and night, as on every phone.
    knob: { backgroundColor: g.white, borderRadius: GUIDE_ROUND, boxShadow: "0px 1px 3px rgba(16, 24, 20, 0.2)", height: 27, position: "absolute", top: 2, width: 27 },
    list: { backgroundColor: g.card, borderColor: g.line, borderRadius: 16, borderWidth: 1, overflow: "hidden" },
    pressed: { backgroundColor: g.surface },
    row: { alignItems: "center", flexDirection: "row", gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
    rowLine: { borderBottomColor: g.line, borderBottomWidth: 1 },
    note: { marginBottom: 12 },
    rowWords: { flex: 1, gap: 2, minWidth: 0 },
    side: { width: 44 },
    soon: { alignItems: "center", backgroundColor: g.surface, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 22, justifyContent: "center", paddingHorizontal: 8 },
    switch: { borderRadius: GUIDE_ROUND, flexShrink: 0, height: 31, width: 51 },
    tick: { alignItems: "center", backgroundColor: g.green, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 24, justifyContent: "center", width: 24 },
    tile: { alignItems: "center", borderRadius: 16, flex: 1, gap: 10, paddingBottom: 12, paddingTop: 16 },
    tileOff: { backgroundColor: g.card, borderColor: g.line, borderWidth: 1 },
    tileOn: { backgroundColor: g.tint, borderColor: g.green, borderWidth: 2 },
    tileTick: { alignItems: "center", backgroundColor: g.green, borderRadius: GUIDE_ROUND, height: 20, justifyContent: "center", position: "absolute", right: 8, top: 8, width: 20, zIndex: 1 },
    tiles: { flexDirection: "row", gap: 8 },
    title: { marginTop: 8 },
    underline: { textDecorationLine: "underline" },
    underlineHit: { alignItems: "center", alignSelf: "center", justifyContent: "center", minHeight: 44 },
    untick: { borderColor: g.lineStrong, borderRadius: GUIDE_ROUND, borderWidth: 2, flexShrink: 0, height: 24, width: 24 },
    value: { alignItems: "center", flexDirection: "row", gap: 6 },
  });
