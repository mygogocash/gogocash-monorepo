import type { ReactElement, ReactNode } from "react";
import { StyleSheet, View, type RefreshControlProps } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { GuideSegmented } from "@mobile/design/guide/GuideBlocks";
import { GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_EDGE, GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { webMissingOrdersPage } from "@mobile/design/webDesignParity";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { ArrowLeft, Copy, Storefront, type IconComponent } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import type { MissingStep } from "./missingGuideModel";

export type MissingSection = "create" | "review";

/** Back on the left, the title in the middle (as drawn). */
export function MissingTopBar({ onBack }: { onBack?: () => void }) {
  const styles = useGuideStyles(createStyles);
  const tc = useCopy();
  return (
    <View style={styles.topBar}>
      <View style={styles.side}>{onBack ? <GuideRoundButton accessibilityLabel={tc("Back")} icon={ArrowLeft} onPress={onBack} /> : null}</View>
      <GText accessibilityRole="header" bold size={16}>
        {tc(webMissingOrdersPage.title)}
      </GText>
      <View style={styles.side} />
    </View>
  );
}

export function MissingBottomBar({ children }: { children: ReactNode }) {
  const styles = useGuideStyles(createStyles);
  const insets = useSafeAreaInsets();
  return <View style={[styles.bottomBar, { paddingBottom: insets.bottom + 12 }]}>{children}</View>;
}

/**
 * The page both tabs share: top bar, the two tabs with no count (owner,
 * 2026-10-14), the tab's own content, and its bottom bar when it has one.
 */
export function MissingPage({
  bottom,
  children,
  onBack,
  onSection,
  refreshControl,
  section,
  testID,
}: {
  bottom?: ReactNode;
  children: ReactNode;
  onBack(): void;
  onSection(section: MissingSection): void;
  /** Pull to refresh on the page's scroll (the claim list; the form has none). */
  refreshControl?: ReactElement<RefreshControlProps>;
  section: MissingSection;
  testID: string;
}) {
  const styles = useGuideStyles(createStyles);
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  return (
    <View style={styles.root} testID={testID}>
      <KeyboardAwareScreen
        contentContainerStyle={[styles.page, { paddingBottom: 32, paddingTop: insets.top + 16 }]}
        refreshControl={refreshControl}
        showsVerticalScrollIndicator={false}
      >
        <MissingTopBar onBack={onBack} />
        <View style={styles.tabs}>
          <GuideSegmented
            onChange={onSection}
            options={[
              { label: tc(webMissingOrdersPage.sectionTabs.create), value: "create" },
              { label: tc(webMissingOrdersPage.sectionTabs.review), value: "review" },
            ]}
            value={section}
          />
        </View>
        {children}
      </KeyboardAwareScreen>
      {bottom ? <MissingBottomBar>{bottom}</MissingBottomBar> : null}
    </View>
  );
}

/** A round mark: the shop disc (40 Surface, 20 Ink 2) and its smaller kin. */
export function MissingDisc({
  background,
  color,
  icon: Icon = Storefront,
  iconSize = 20,
  size = 40,
  weight,
}: {
  background?: string;
  color?: string;
  icon?: IconComponent;
  iconSize?: number;
  size?: number;
  weight?: "fill";
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View style={[styles.disc, { backgroundColor: background ?? g.surface, height: size, width: size }]}>
      <Icon color={color ?? g.ink2} size={iconSize} weight={weight} />
    </View>
  );
}

/** Label on the left in Ink 2, the value on the right. */
export function MissingLine({ children, label }: { children: ReactNode; label: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View style={styles.line}>
      <GText color={g.ink2} size={14}>
        {label}
      </GText>
      <View style={styles.lineEnd}>{children}</View>
    </View>
  );
}

/**
 * Copy, GGC's Profile pattern (owner, 2026-10-14): the value, then a 16 Ink
 * copy icon in the value's colour (owner, 2026-10-15); the pair is one 44-tall
 * tap, and the toast says it was copied.
 */
export function MissingCopyValue({ value }: { value: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const toast = useToast();
  return (
    <MotionPressable
      hoverLift={false}
      accessibilityLabel={`${tc("Copy")} ${value}`}
      accessibilityRole="button"
      onPress={() => {
        void copyToClipboard(value).then((ok) => {
          if (!ok) return;
          toast.show(tc("Copied to clipboard"));
          playHaptic("valueCopied");
        });
      }}
      style={styles.copy}
    >
      <GText numberOfLines={1} size={14} style={styles.copyValue}>
        {value}
      </GText>
      <Copy color={g.ink} size={16} />
    </MotionPressable>
  );
}

export function MissingCard({ children, compact = false }: { children: ReactNode; compact?: boolean }) {
  const styles = useGuideStyles(createStyles);
  return <View style={[styles.card, compact ? styles.cardCompact : null]}>{children}</View>;
}

/**
 * The claim's steps with C dots (owner, 2026-10-14, from Shop's delivery
 * progress): an 8 dot, the date above each title, the line between steps
 * green once a step is done.
 */
export function MissingSteps({
  brand = "",
  steps,
}: {
  brand?: string;
  steps: readonly MissingStep[];
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <View>
      {steps.map((step, index) => {
        const last = index === steps.length - 1;
        return (
          <View key={step.title} style={styles.step} testID={`missing-guide-step-${step.state}`}>
            <View style={styles.rail}>
              <View style={[styles.dot, { backgroundColor: step.dotColor }]} />
              {last ? null : <View style={[styles.segment, { backgroundColor: step.state === "done" ? g.green : g.line }]} />}
            </View>
            <View style={[styles.stepWords, last ? null : styles.stepGap]}>
              {step.meta ? (
                <GText color={step.metaColor} size={12}>
                  {step.metaIsWords ? tc(step.meta) : step.meta}
                </GText>
              ) : null}
              <GText bold={step.state === "now"} color={step.state === "todo" ? g.ink2 : g.ink} size={14}>
                {tc(step.title)}
              </GText>
              {step.reason ? (
                <View style={styles.explain} testID="missing-guide-step-reason">
                  <GText color={g.ink2} size={12}>
                    {tc(step.reason).replaceAll("{brand}", brand)}
                  </GText>
                </View>
              ) : null}
              {step.explain ? (
                <View style={styles.explain}>
                  <GText color={g.ink2} size={12}>
                    {tc("The shop's partner checks this order against the shop's records. The result will show here")}
                  </GText>
                </View>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

export function MissingErrors({ errors }: { errors: readonly string[] }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  if (errors.length === 0) return null;
  return (
    <View accessibilityRole="alert" style={styles.errors}>
      {errors.map((message) => (
        <GText color={g.red} key={message} size={14}>
          {message}
        </GText>
      ))}
    </View>
  );
}

/** Underlined 14 Ink 2 words under a main button (as Withdraw's Edit). */
export function MissingTextButton({ disabled = false, label, onPress }: { disabled?: boolean; label: string; onPress(): void }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <MotionPressable hoverLift={false} accessibilityLabel={label} accessibilityRole="button" disabled={disabled} onPress={onPress} style={styles.textButton}>
      <GText color={g.ink2} size={14} style={styles.underline}>
        {label}
      </GText>
    </MotionPressable>
  );
}

export const missingStyles = StyleSheet.create({
  center: { textAlign: "center" },
  /** A 1 rule; its colour is the theme's Line, given where it is drawn. */
  divider: { height: 1 },
  grow: { flex: 1, minWidth: 0 },
  words: { flex: 1, gap: 2, minWidth: 0 },
});

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    bottomBar: { backgroundColor: g.card, borderTopColor: g.line, borderTopWidth: 1, gap: 4, paddingHorizontal: GUIDE_EDGE, paddingTop: 12 },
    card: { backgroundColor: g.card, borderColor: g.line, borderRadius: 16, borderWidth: 1, padding: 16 },
    cardCompact: { gap: 8, paddingHorizontal: 16, paddingVertical: 12 },
    copy: { alignItems: "center", flexDirection: "row", flexShrink: 1, gap: 8, marginVertical: -12, minHeight: 44 },
    copyValue: { flexShrink: 1 },
    disc: { alignItems: "center", borderRadius: GUIDE_ROUND, flexShrink: 0, justifyContent: "center" },
    dot: { borderRadius: GUIDE_ROUND, height: 8, marginTop: 4, width: 8 },
    errors: { backgroundColor: g.redBg, borderRadius: 12, gap: 4, padding: 12 },
    explain: { backgroundColor: g.surface, borderRadius: 12, marginTop: 8, paddingHorizontal: 12, paddingVertical: 10 },
    line: { alignItems: "center", flexDirection: "row", gap: 8, justifyContent: "space-between", minHeight: 28 },
    lineEnd: { alignItems: "center", flexDirection: "row", flexShrink: 1, gap: 8, justifyContent: "flex-end" },
    page: { paddingHorizontal: GUIDE_EDGE },
    rail: { alignItems: "center", width: 16 },
    root: { backgroundColor: g.page, flex: 1 },
    segment: { flex: 1, marginTop: 4, minHeight: 12, width: 2 },
    side: { flex: 1, flexDirection: "row", minWidth: 44 },
    step: { flexDirection: "row", gap: 12 },
    stepGap: { paddingBottom: 16 },
    stepWords: { flex: 1, gap: 2, minWidth: 0 },
    tabs: { marginTop: 24 },
    textButton: { alignItems: "center", alignSelf: "center", justifyContent: "center", minHeight: 44 },
    topBar: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
    underline: { textDecorationLine: "underline" },
  });
