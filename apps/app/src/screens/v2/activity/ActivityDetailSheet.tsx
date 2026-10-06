import { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
} from "react-native-reanimated";

import {
  formatWalletTxBrand,
  formatWalletTxInfo,
  type WalletTxRow,
} from "@mobile/api/walletTransactions";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { ToastProvider } from "@mobile/components/Toast";
import { ListRowV2 } from "@mobile/components/v2/ListRowV2";
import { StatusChip } from "@mobile/components/v2/StatusChip";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { SupportChatEntryCardV2 } from "@mobile/components/v2/chat/SupportChatEntryV2";
import { webContactSupport } from "@mobile/design/webDesignParity";
import { ORDER_ID_CLAIM_MENU_LABEL } from "@mobile/features/orderIdClaim";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useToast } from "@mobile/hooks/useToast";
import { toastErrorMessages } from "@mobile/i18n/toastMessages";
import { useCopy } from "@mobile/i18n/useCopy";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import {
  AlertCircle,
  Check,
  Copy,
  FileSearch,
  Hourglass,
  MessageCircle,
  X,
} from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { v2Shape, v2Space, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";
import {
  ACTIVITY_STATUS,
  ACTIVITY_STEP_STATE_LABEL,
  activityStepAccessibilityLabel,
  buildActivityTimeline,
  formatActivityDateTime,
  resolveActivityStatus,
  rowOffersMissingOrders,
  type ActivityStep,
} from "@mobile/screens/v2/activity/activityModel";
import { activityRowIcon, activityRowTone } from "@mobile/screens/v2/activity/ActivityList";
import { WalletTxExplorerLink } from "@mobile/wallet/WalletTxExplorerLink";

type ActivityDetailSheetProps = {
  readonly row: WalletTxRow;
  readonly locale: string;
  readonly onClose: () => void;
  readonly onContactSupport: () => void;
  /** Present only when the missing-orders route is enabled for this member. */
  readonly onMissingOrders?: () => void;
  /** Present only when this withdrawal has an on-page bank-details correction. */
  readonly onUpdateBankDetails?: () => void;
  /**
   * Present only for a withdrawal while in-app support chat is on: the help
   * card becomes "Need a hand? Chat with us", opening the thread with this
   * withdrawal attached (in-app support chat plan §10.1) instead of LINE.
   */
  readonly onChatWithUs?: () => void;
};

/*
 * Transaction detail as a bottom sheet (no new route, no drag: there is no
 * gesture-handler dependency). Scrim tap, the close button and Android back
 * all dismiss. Entrance rides `spring.sheet`; Reduce Motion presents it in
 * place. The timeline dates only the first step — the one timestamp the API
 * returns — and never promises an ETA.
 *
 * The sheet hosts its own ToastProvider: a native Modal draws above the app's
 * root toast host, so a toast raised from inside the sheet (copy failed) would
 * otherwise render behind it, unseen.
 */
export function ActivityDetailSheet({
  locale,
  onChatWithUs,
  onClose,
  onContactSupport,
  onMissingOrders,
  onUpdateBankDetails,
  row,
}: ActivityDetailSheetProps) {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const { height: windowHeight } = useWindowDimensions();
  const progress = useSharedValue(reducedMotion ? 1 : 0);

  useEffect(() => {
    playHaptic("sheetOpen");
  }, []);
  useEffect(() => {
    progress.value = reducedMotion ? 1 : withSpring(1, springConfig("sheet"));
  }, [progress, reducedMotion]);

  const scrimStyle = useAnimatedStyle(() => ({ opacity: progress.value }));
  const sheetStyle = useAnimatedStyle(
    () => ({ transform: [{ translateY: (1 - progress.value) * windowHeight }] }),
    Platform.OS === "web" ? [windowHeight] : undefined,
  );

  const status = ACTIVITY_STATUS[resolveActivityStatus(row)];
  const hue = getServiceTone(colors, activityRowTone(row));
  const Icon = activityRowIcon(row);
  const brand = formatWalletTxBrand(row, tc);
  const info = formatWalletTxInfo(row, tc);
  const when = formatActivityDateTime(row.ts, locale);
  const steps = buildActivityTimeline(row);
  const details: { key: string; label: string; value: string; copyable: boolean }[] = [
    ...row.identifiers.map((slot) => ({
      key: `${slot.title}:${slot.value}`,
      label: tc(slot.title),
      value: slot.value,
      copyable: true,
    })),
    ...(row.kind === "withdraw" && row.accountName
      ? [{ key: "account", label: tc("Account name"), value: row.accountName, copyable: false }]
      : []),
    ...(row.kind === "withdraw" && info
      ? [{ key: "destination", label: tc("Destination account"), value: info, copyable: false }]
      : []),
  ];
  const showMissingOrders = Boolean(onMissingOrders) && rowOffersMissingOrders(row);

  return (
    <Modal
      animationType="none"
      onRequestClose={onClose}
      statusBarTranslucent
      transparent
      visible
    >
      <ToastProvider>
        <View style={styles.root}>
          <Animated.View style={[styles.scrim, { backgroundColor: surfaces.scrim }, scrimStyle]}>
            <Pressable
              accessibilityLabel={tc("Close")}
              accessibilityRole="button"
              onPress={onClose}
              style={styles.fill}
            />
          </Animated.View>
          <Animated.View
            {...({ role: "dialog" } as const)}
            accessibilityLabel={tc("Transaction details")}
            accessibilityViewIsModal
            style={[
              styles.sheet,
              { backgroundColor: surfaces.page, paddingBottom: insets.bottom + v2Space.md },
              sheetStyle,
            ]}
            testID="activity-detail-sheet"
          >
            <View style={styles.header}>
              <Text
                accessibilityRole="header"
                style={[styles.headerTitle, { color: surfaces.inkStrong }]}
              >
                {tc("Transaction details")}
              </Text>
              <SpringPressable
                accessibilityLabel={tc("Close")}
                accessibilityRole="button"
                contentStyle={[styles.closeButton, { backgroundColor: colors.fieldMuted }]}
                onPress={onClose}
                testID="activity-detail-close"
              >
                <X color={colors.ink} size={20} />
              </SpringPressable>
            </View>
            <ScrollView
              contentContainerStyle={styles.body}
              showsVerticalScrollIndicator={false}
            >
              <View style={styles.hero}>
                <View
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  style={[styles.heroPlate, { backgroundColor: hue.tint }]}
                >
                  <Icon color={hue.fg} size={28} weight="duotone" />
                </View>
                <Text numberOfLines={2} style={[styles.heroBrand, { color: surfaces.inkStrong }]}>
                  {brand}
                </Text>
                {row.kind === "earn" && info ? (
                  <Text numberOfLines={2} style={[styles.heroMeta, { color: colors.muted }]}>
                    {info}
                  </Text>
                ) : null}
                <Text style={[styles.heroAmount, { color: surfaces.inkStrong }]}>
                  {`${row.amount} ${row.currency}`}
                </Text>
                <StatusChip label={tc(status.label)} tone={status.tone} />
                {when ? (
                  <Text style={[styles.heroMeta, { color: colors.muted }]}>{when}</Text>
                ) : null}
              </View>

              <SurfaceCard style={styles.card}>
                <Text accessibilityRole="header" style={[styles.cardTitle, { color: surfaces.inkStrong }]}>
                  {tc("Status")}
                </Text>
                <View testID="activity-timeline">
                  {steps.map((step, index) => (
                    <TimelineStep
                      isLast={index === steps.length - 1}
                      key={step.id}
                      meta={
                        step.meta?.type === "date"
                          ? when
                          : step.meta?.type === "destination"
                            ? info
                            : step.meta?.type === "copy"
                              ? tc(step.meta.english)
                              : ""
                      }
                      reducedMotion={reducedMotion}
                      step={step}
                    />
                  ))}
                </View>
                {onUpdateBankDetails ? (
                  <SpringPressable
                    accessibilityLabel={tc("Update your bank details")}
                    accessibilityRole="button"
                    contentStyle={[styles.primaryAction, { backgroundColor: colors.primary }]}
                    onPress={onUpdateBankDetails}
                    testID="activity-detail-update-bank"
                  >
                    <Text style={[styles.primaryActionText, { color: colors.onPrimary }]}>
                      {tc("Update your bank details")}
                    </Text>
                  </SpringPressable>
                ) : null}
              </SurfaceCard>

              {details.length > 0 ? (
                <SurfaceCard style={styles.card}>
                  <Text accessibilityRole="header" style={[styles.cardTitle, { color: surfaces.inkStrong }]}>
                    {tc("Details")}
                  </Text>
                  {details.map((detail) =>
                    detail.copyable ? (
                      <CopyableValueRow key={detail.key} label={detail.label} value={detail.value} />
                    ) : (
                      <DetailRow key={detail.key} label={detail.label} value={detail.value} />
                    ),
                  )}
                  {/* Paid Solana USDC withdrawals only (#2997). */}
                  <WalletTxExplorerLink row={row} />
                </SurfaceCard>
              ) : null}

              {onChatWithUs ? (
                <SupportChatEntryCardV2
                  accessibilityLabel={tc("Chat with us about this withdrawal")}
                  actionLabel={tc("Chat with us")}
                  body={tc("Ask GoGoCash Support about this withdrawal.")}
                  onPress={onChatWithUs}
                  testID="activity-detail-support-chat"
                  title={tc("Need a hand?")}
                />
              ) : (
                <SurfaceCard style={styles.card}>
                  <Text accessibilityRole="header" style={[styles.cardTitle, { color: surfaces.inkStrong }]}>
                    {tc("Need help with this transaction?")}
                  </Text>
                  {showMissingOrders && onMissingOrders ? (
                    <ListRowV2
                      icon={FileSearch}
                      onPress={onMissingOrders}
                      subtitle={tc("Report a purchase that never showed up")}
                      testID="activity-detail-missing-orders"
                      title={tc(ORDER_ID_CLAIM_MENU_LABEL)}
                      tone="shop"
                    />
                  ) : null}
                  <ListRowV2
                    icon={MessageCircle}
                    onPress={onContactSupport}
                    subtitle={tc(webContactSupport.subtitle)}
                    testID="activity-detail-support"
                    title={tc(webContactSupport.title)}
                    tone="travel"
                  />
                </SurfaceCard>
              )}
            </ScrollView>
          </Animated.View>
        </View>
      </ToastProvider>
    </Modal>
  );
}

function TimelineStep({
  isLast,
  meta,
  reducedMotion,
  step,
}: {
  readonly isLast: boolean;
  readonly meta: string;
  readonly reducedMotion: boolean;
  readonly step: ActivityStep;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const done = step.state === "done";
  const muted = step.state === "future";
  const emphasised = !done && !muted;
  const title = tc(step.title);
  // One element per step: the node glyph and colour carry the state visually,
  // so screen readers get it in words ("<title>, <state>", then the detail).
  const label = activityStepAccessibilityLabel({
    meta,
    state: tc(ACTIVITY_STEP_STATE_LABEL[step.state]),
    title,
  });
  return (
    <View
      accessibilityLabel={label}
      accessible
      style={styles.step}
      testID={`activity-step-${step.id}`}
    >
      <View style={styles.nodeColumn}>
        <TimelineNode reducedMotion={reducedMotion} state={step.state} />
        {isLast ? null : (
          <View
            style={[
              styles.connector,
              {
                backgroundColor: done
                  ? v2StatusTone(colors, "success").fg
                  : surfaces.borderSubtle,
              },
            ]}
          />
        )}
      </View>
      <View style={styles.stepCopy}>
        <Text
          style={[
            styles.stepTitle,
            emphasised ? styles.stepTitleStrong : null,
            { color: muted ? colors.muted : surfaces.inkStrong },
          ]}
        >
          {title}
        </Text>
        {meta ? (
          <Text style={[styles.stepMeta, { color: colors.muted }]}>{meta}</Text>
        ) : null}
      </View>
    </View>
  );
}

/**
 * Node glyphs by state. The current step carries the one status pulse the
 * system allows; it is absent under Reduce Motion.
 */
function TimelineNode({
  reducedMotion,
  state,
}: {
  readonly reducedMotion: boolean;
  readonly state: ActivityStep["state"];
}) {
  const { colors } = useTheme();
  const success = v2StatusTone(colors, "success");
  const pending = v2StatusTone(colors, "pending");
  const danger = v2StatusTone(colors, "danger");
  const info = v2StatusTone(colors, "info");
  const neutral = v2StatusTone(colors, "neutral");
  if (state === "done") {
    return (
      <View style={[styles.node, { backgroundColor: success.fg }]}>
        <Check color={colors.card} size={12} weight="bold" />
      </View>
    );
  }
  if (state === "failed") {
    return (
      <View style={[styles.node, { backgroundColor: danger.fg }]}>
        <X color={colors.card} size={12} weight="bold" />
      </View>
    );
  }
  if (state === "action") {
    return (
      <View style={[styles.node, { backgroundColor: info.fg }]}>
        <AlertCircle color={colors.card} size={14} weight="bold" />
      </View>
    );
  }
  if (state === "hold") {
    return (
      <View style={[styles.node, styles.nodeRing, { borderColor: neutral.fg }]}>
        <Hourglass color={neutral.fg} size={12} weight="bold" />
      </View>
    );
  }
  if (state === "current") {
    return <CurrentNode color={pending.fg} reducedMotion={reducedMotion} />;
  }
  return <View style={[styles.nodeFuture, { borderColor: colors.controlLine }]} />;
}

function CurrentNode({
  color,
  reducedMotion,
}: {
  readonly color: string;
  readonly reducedMotion: boolean;
}) {
  const pulse = useSharedValue(0);
  useEffect(() => {
    if (reducedMotion) {
      pulse.value = 0;
      return;
    }
    pulse.value = withRepeat(
      withTiming(1, timingConfig(motion.duration.statusPulse, "out")),
      -1,
      false,
    );
    return () => cancelAnimation(pulse);
  }, [pulse, reducedMotion]);
  const haloStyle = useAnimatedStyle(() => ({
    opacity: 0.35 * (1 - pulse.value),
    transform: [{ scale: 1 + 0.8 * pulse.value }],
  }));
  return (
    <View style={styles.nodeSlot}>
      {reducedMotion ? null : (
        <Animated.View style={[styles.halo, { backgroundColor: color }, haloStyle]} />
      )}
      <View style={[styles.node, styles.nodeRing, { borderColor: color }]}>
        <View style={[styles.nodeDot, { backgroundColor: color }]} />
      </View>
    </View>
  );
}

function DetailRow({ label, value }: { readonly label: string; readonly value: string }) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  return (
    <View style={styles.detailRow}>
      <Text style={[styles.detailLabel, { color: colors.muted }]}>{label}</Text>
      <Text numberOfLines={2} style={[styles.detailValue, { color: surfaces.inkStrong }]}>
        {value}
      </Text>
    </View>
  );
}

/**
 * An identifier with a copy control. Success plays the `valueCopied` haptic,
 * crossfades the control from "Copy" to "Copied" for one toast dwell, then back,
 * renames the button "Copied" and announces it for screen readers. A failed
 * copy raises the shared copy-failed toast and never claims "Copied". Values
 * are data and never translated. Needs a ToastProvider above it (the sheet
 * hosts one).
 */
export function CopyableValueRow({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}) {
  const tc = useCopy();
  const toast = useToast();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const reducedMotion = useReducedMotion();
  const [copied, setCopied] = useState(false);
  const progress = useSharedValue(0);
  const resetRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (resetRef.current) clearTimeout(resetRef.current);
    };
  }, []);
  useEffect(() => {
    const target = copied ? 1 : 0;
    progress.value = reducedMotion
      ? target
      : withTiming(target, timingConfig(motion.duration.fast, "out"));
  }, [copied, progress, reducedMotion]);

  const copyStyle = useAnimatedStyle(() => ({ opacity: 1 - progress.value }));
  const copiedStyle = useAnimatedStyle(() => ({ opacity: progress.value }));
  const success = v2StatusTone(colors, "success");

  const onCopy = () => {
    void copyToClipboard(value).then((ok) => {
      if (!alive.current) return;
      if (!ok) {
        toast.show(tc(toastErrorMessages.copyFailed), { variant: "error" });
        return;
      }
      playHaptic("valueCopied");
      AccessibilityInfo.announceForAccessibility(tc("Copied"));
      setCopied(true);
      if (resetRef.current) clearTimeout(resetRef.current);
      resetRef.current = setTimeout(() => setCopied(false), motion.duration.toast);
    });
  };

  return (
    <View style={styles.detailRow}>
      <View style={styles.copyCopy}>
        <Text style={[styles.detailLabel, { color: colors.muted }]}>{label}</Text>
        <Text
          ellipsizeMode="middle"
          numberOfLines={1}
          selectable
          style={[styles.detailValueLeft, { color: surfaces.inkStrong }]}
        >
          {value}
        </Text>
      </View>
      <SpringPressable
        accessibilityLabel={copied ? tc("Copied") : tc("Copy {label}", { label })}
        accessibilityRole="button"
        contentStyle={[styles.copyButton, { backgroundColor: colors.fieldMuted }]}
        onPress={onCopy}
        testID={`activity-copy-${value}`}
      >
        <Animated.View
          accessibilityElementsHidden={copied}
          aria-hidden={copied}
          importantForAccessibility={copied ? "no-hide-descendants" : "auto"}
          style={[styles.copyLayer, copyStyle]}
        >
          <Copy color={colors.ink} size={16} />
          <Text numberOfLines={1} style={[styles.copyText, { color: colors.ink }]}>
            {tc("Copy")}
          </Text>
        </Animated.View>
        <Animated.View
          accessibilityElementsHidden={!copied}
          aria-hidden={!copied}
          importantForAccessibility={copied ? "auto" : "no-hide-descendants"}
          style={[styles.copyLayer, styles.copyLayerOver, copiedStyle]}
          testID="activity-copied-layer"
        >
          <Check color={success.fg} size={16} weight="bold" />
          <Text
            accessibilityLiveRegion="polite"
            numberOfLines={1}
            style={[styles.copyText, { color: success.fg }]}
          >
            {tc("Copied")}
          </Text>
        </Animated.View>
      </SpringPressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: "flex-end",
  },
  scrim: {
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  fill: {
    flex: 1,
  },
  sheet: {
    alignSelf: "center",
    borderTopLeftRadius: v2Shape.sheet,
    borderTopRightRadius: v2Shape.sheet,
    maxHeight: "92%",
    maxWidth: 640,
    overflow: "hidden",
    width: "100%",
  },
  header: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.sm,
    paddingHorizontal: v2Space.gutter,
    paddingTop: v2Space.md,
    paddingBottom: v2Space.xs,
  },
  headerTitle: {
    flex: 1,
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "700",
  },
  closeButton: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  body: {
    gap: v2Space.sm,
    paddingHorizontal: v2Space.gutter,
    paddingBottom: v2Space.md,
  },
  hero: {
    alignItems: "center",
    gap: v2Space.xs,
    paddingVertical: v2Space.md,
  },
  heroPlate: {
    alignItems: "center",
    borderRadius: v2Shape.card,
    height: 56,
    justifyContent: "center",
    width: 56,
  },
  heroBrand: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "700",
    textAlign: "center",
  },
  heroMeta: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
  },
  heroAmount: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  card: {
    gap: v2Space.xs,
    padding: v2Space.md,
  },
  cardTitle: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
  step: {
    flexDirection: "row",
    gap: v2Space.sm,
    minHeight: 52,
  },
  nodeColumn: {
    alignItems: "center",
    width: 24,
  },
  nodeSlot: {
    alignItems: "center",
    height: 20,
    justifyContent: "center",
    width: 20,
  },
  node: {
    alignItems: "center",
    borderRadius: 10,
    height: 20,
    justifyContent: "center",
    marginTop: 1,
    width: 20,
  },
  nodeRing: {
    backgroundColor: "transparent",
    borderWidth: 2,
  },
  nodeDot: {
    borderRadius: 4,
    height: 8,
    width: 8,
  },
  nodeFuture: {
    borderRadius: 6,
    borderWidth: 1.5,
    height: 12,
    marginTop: 5,
    width: 12,
  },
  halo: {
    borderRadius: 10,
    height: 20,
    position: "absolute",
    width: 20,
  },
  connector: {
    borderRadius: 1,
    flex: 1,
    marginVertical: 2,
    minHeight: 16,
    width: 2,
  },
  stepCopy: {
    flex: 1,
    gap: 2,
    paddingBottom: v2Space.sm,
  },
  stepTitle: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "500",
  },
  stepTitleStrong: {
    fontWeight: "700",
  },
  stepMeta: {
    fontSize: 13,
    lineHeight: 18,
  },
  primaryAction: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: v2Space.lg,
  },
  primaryActionText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
  },
  detailRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.sm,
    justifyContent: "space-between",
    minHeight: 44,
  },
  detailLabel: {
    fontSize: 13,
    lineHeight: 18,
  },
  detailValue: {
    flexShrink: 1,
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
    textAlign: "right",
  },
  detailValueLeft: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  copyCopy: {
    flex: 1,
    gap: 2,
  },
  copyButton: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    justifyContent: "center",
    minHeight: 44,
    minWidth: 104,
    paddingHorizontal: v2Space.sm,
  },
  copyLayer: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6,
    justifyContent: "center",
  },
  copyLayerOver: {
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  copyText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
});
