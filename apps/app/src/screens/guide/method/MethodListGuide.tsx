import { ScrollView, StyleSheet, View } from "react-native";
import { RefreshControl } from "@mobile/components/RefreshControl";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { GuideButton, GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_EDGE, GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { profileHubSubNavItems, webWithdrawMethodPage } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { payoutMethodCardLabel } from "@mobile/components/PayoutMethodCard";
import { ArrowLeft, ChevronRight, Landmark, Plus } from "@mobile/theme/icons";
import { parseBilingualAccountName, type PayoutMethod } from "@mobile/withdraw/payoutMethodModel";
import type { PayoutMethodsStatus } from "@mobile/withdraw/usePayoutMethods";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { MethodMark, useMethodWords } from "./MethodMark";

/** The back bar names the section by its Profile menu label (owner rule, 2026-09-16). */
const SECTION = profileHubSubNavItems.find((item) => item.href === "/method")?.label ?? webWithdrawMethodPage.title;

export type MethodListGuideProps = {
  methods: readonly PayoutMethod[];
  status: PayoutMethodsStatus;
  onBack: () => void;
  /** Opens the saved method on today's edit page. */
  onOpen: (methodId: string) => void;
  onAdd: () => void;
  /** Pull to refresh: re-reads the saved methods. */
  onRefresh?: () => void;
  refreshing?: boolean;
};

/**
 * Payout methods, design C (owner picked 2026-10-14, canvas "วิธีการถอนเงิน"):
 * the saved methods split into Bank account and PromptPay, the default tagged,
 * a tap opens the method, Add at the bottom. Nothing saved: today's two lines.
 */
export function MethodListGuide(props: MethodListGuideProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const banks = props.methods.filter((method) => method.type === "bank");
  const promptpay = props.methods.filter((method) => method.type === "promptpay");
  return (
    <View style={styles.root} testID="method-list-guide-screen">
      <ScrollView
        contentContainerStyle={[styles.page, { paddingTop: insets.top + 16 }]}
        refreshControl={
          props.onRefresh ? (
            <RefreshControl onRefresh={props.onRefresh} progressViewOffset={insets.top} refreshing={props.refreshing ?? false} style={{ zIndex: 1 }} tintColor={g.greenText} />
          ) : undefined
        }
        showsVerticalScrollIndicator={false}
        testID="method-list-guide-scroll"
      >
        <View style={styles.topBar}>
          <GuideRoundButton accessibilityLabel={tc("Back")} icon={ArrowLeft} onPress={props.onBack} />
          <GText bold size={16}>
            {tc(SECTION)}
          </GText>
          <View style={styles.spacer} />
        </View>
        <GText accessibilityRole="header" bold size={22} style={styles.title}>
          {tc(webWithdrawMethodPage.heading)}
        </GText>
        {props.status === "empty" ? <EmptyMethods /> : null}
        {banks.length > 0 ? <MethodGroup methods={banks} onOpen={props.onOpen} testID="method-list-bank" title={tc("Bank account")} /> : null}
        {promptpay.length > 0 ? (
          <MethodGroup methods={promptpay} onOpen={props.onOpen} testID="method-list-promptpay" title={tc("PromptPay")} />
        ) : null}
      </ScrollView>
      <View style={[styles.bottomBar, { paddingBottom: insets.bottom + 12 }]}>
        <GuideButton haptic="navigate" icon={Plus} label={tc(webWithdrawMethodPage.addLabel)} onPress={props.onAdd} testID="method-list-add" />
      </View>
    </View>
  );
}

function MethodGroup({
  methods,
  onOpen,
  testID,
  title,
}: {
  methods: readonly PayoutMethod[];
  onOpen: (methodId: string) => void;
  testID: string;
  title: string;
}) {
  const styles = useGuideStyles(createStyles);
  return (
    <View style={styles.group} testID={testID}>
      <GText accessibilityRole="header" bold size={16}>
        {title}
      </GText>
      <View style={styles.card}>
        {methods.map((method, index) => (
          <MethodRow key={method.id} last={index === methods.length - 1} method={method} onOpen={onOpen} />
        ))}
      </View>
    </View>
  );
}

function MethodRow({ last, method, onOpen }: { last: boolean; method: PayoutMethod; onOpen: (methodId: string) => void }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const words = useMethodWords()(method);
  // One name, as drawn: the English one in capitals (as today's card prints it), else the Thai one.
  const { englishName, thaiName } = parseBilingualAccountName(method.accountName);
  const owner = (englishName.trim() || thaiName.trim()).toUpperCase();
  const where = method.type === "promptpay" ? words.masked : tc("To account {account}", { account: words.masked });
  // Spoken as today's card is: owner, bank, the last digits (not the asterisks), Default.
  const spoken = payoutMethodCardLabel({
    accountName: owner,
    bankName: words.name,
    defaultLabel: tc("Default"),
    isDefault: method.isDefault,
    maskedAccount: words.masked,
  });
  return (
    <MotionPressable
      hoverLift={false}
      pressScale={motion.scale.subtlePress}
      accessibilityLabel={`${tc("Edit")}, ${spoken}`}
      accessibilityRole="button"
      onPress={() => onOpen(method.id)}
      style={[styles.row, last ? null : styles.rowLine]}
    >
      <MethodMark method={method} />
      <View style={styles.rowWords}>
        <View style={styles.nameLine}>
          <GText numberOfLines={1} size={16} style={styles.shrink}>
            {words.name}
          </GText>
          {method.isDefault ? (
            <View style={styles.tag}>
              <GText bold color={g.green} size={12}>
                {tc("Default")}
              </GText>
            </View>
          ) : null}
        </View>
        <GText color={g.ink3} numberOfLines={1} size={12}>
          {owner ? `${where} · ${owner}` : where}
        </GText>
      </View>
      <ChevronRight color={g.ink3} size={16} />
    </MotionPressable>
  );
}

function EmptyMethods() {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <View style={styles.empty} testID="method-list-empty">
      <View style={styles.emptyDisc}>
        <Landmark color={g.green} size={36} />
      </View>
      <GText bold size={20} style={styles.center}>
        {tc(webWithdrawMethodPage.emptyLine1)}
      </GText>
      <GText color={g.ink2} size={14} style={styles.center}>
        {tc(webWithdrawMethodPage.emptyLine2)}
      </GText>
    </View>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    bottomBar: { backgroundColor: g.card, borderTopColor: g.line, borderTopWidth: 1, paddingHorizontal: GUIDE_EDGE, paddingTop: 12 },
    card: { borderColor: g.line, borderRadius: 16, borderWidth: 1, overflow: "hidden" },
    center: { textAlign: "center" },
    empty: { alignItems: "center", gap: 8, paddingTop: 72 },
    emptyDisc: { alignItems: "center", backgroundColor: g.tint, borderRadius: GUIDE_ROUND, height: 72, justifyContent: "center", marginBottom: 8, width: 72 },
    group: { gap: 8, marginBottom: 24 },
    nameLine: { alignItems: "center", flexDirection: "row", gap: 8 },
    page: { paddingBottom: 32, paddingHorizontal: GUIDE_EDGE },
    root: { backgroundColor: g.page, flex: 1 },
    row: { alignItems: "center", flexDirection: "row", gap: 12, minHeight: 72, paddingHorizontal: 16, paddingVertical: 12 },
    rowLine: { borderBottomColor: g.line, borderBottomWidth: 1 },
    rowWords: { flex: 1, gap: 2, minWidth: 0 },
    shrink: { flexShrink: 1 },
    spacer: { width: 44 },
    tag: { backgroundColor: g.tint, borderRadius: GUIDE_ROUND, height: 22, justifyContent: "center", paddingHorizontal: 8 },
    title: { marginBottom: 24, marginTop: 24 },
    topBar: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
  });
