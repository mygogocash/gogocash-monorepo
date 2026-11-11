import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { GuideButton } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_EDGE, GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { walletLongDate } from "@mobile/screens/guide/wallet/walletGuideModel";
import { CheckCircle } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import {
  MissingBottomBar,
  MissingCard,
  MissingCopyValue,
  MissingLine,
  MissingSteps,
  MissingTextButton,
  MissingTopBar,
  missingStyles,
} from "./MissingGuideParts";
import { missingAmount, missingClaimSteps, missingDateFromDmy } from "./missingGuideModel";

export type MissingSentReceipt = {
  /** When the claim left the phone. */
  at: number;
  /** The reference the server gave back; null when it gave none (never invented). */
  claimId: string | null;
  shop: string;
  orderId: string;
  /** As typed: "1250" or "1,250.00". */
  amount: string;
  /** DD-MM-YYYY. */
  purchaseDate: string;
};

export type MissingSentGuideProps = {
  receipt: MissingSentReceipt;
  onViewStatus(): void;
  onShop(): void;
};

/** "ส่งเคลมแล้ว" as picked (owner, 2026-10-14): the C-dot steps and the reference with icon copy. */
export function MissingSentGuide({ onShop, onViewStatus, receipt }: MissingSentGuideProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const active = useActiveLocale();
  const locale = active === "th" ? "th" : active === "vi" ? "vi" : "en";
  const insets = useSafeAreaInsets();
  const at = new Date(receipt.at);
  const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  const steps = missingClaimSteps({ resolvedAt: null, status: "pending", submittedDate: "" }, locale, `${walletLongDate(receipt.at, locale)} · ${time}`, g);
  return (
    <View style={styles.root} testID="missing-guide-sent">
      <KeyboardAwareScreen contentContainerStyle={[styles.page, { paddingBottom: 32, paddingTop: insets.top + 16 }]} showsVerticalScrollIndicator={false}>
        <MissingTopBar />
        <View style={styles.hero}>
          <View style={styles.heroDisc}>
            <CheckCircle color={g.green} size={48} weight="fill" />
          </View>
          <GText accessibilityRole="header" bold size={22} style={[missingStyles.center, styles.heroTitle]}>
            {tc("Claim sent")}
          </GText>
          <GText color={g.ink2} size={14} style={missingStyles.center}>
            {`${receipt.shop} · ${receipt.orderId.trim()}`}
          </GText>
        </View>
        <MissingCard>
          <MissingSteps steps={steps} />
        </MissingCard>
        <View style={styles.details}>
          <MissingCard compact>
            {receipt.claimId ? (
              <MissingLine label={tc("Reference number")}>
                <MissingCopyValue value={receipt.claimId} />
              </MissingLine>
            ) : null}
            <MissingLine label={tc("Purchase amount")}>
              <GText size={14}>{missingAmount(Number(receipt.amount.replace(/,/g, "")) || 0, "THB")}</GText>
            </MissingLine>
            <MissingLine label={tc("Purchase Date")}>
              <GText size={14}>{missingDateFromDmy(receipt.purchaseDate, locale)}</GText>
            </MissingLine>
          </MissingCard>
        </View>
      </KeyboardAwareScreen>
      <MissingBottomBar>
        <GuideButton haptic="navigate" label={tc("View claim status")} onPress={onViewStatus} testID="missing-guide-view-status" />
        <MissingTextButton label={tc("Continue Shopping")} onPress={onShop} />
      </MissingBottomBar>
    </View>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    details: { marginTop: 16 },
    hero: { alignItems: "center", marginBottom: 32, marginTop: 32 },
    heroDisc: { alignItems: "center", backgroundColor: g.tint, borderRadius: GUIDE_ROUND, height: 72, justifyContent: "center", width: 72 },
    heroTitle: { marginBottom: 8, marginTop: 16 },
    page: { paddingHorizontal: GUIDE_EDGE },
    root: { backgroundColor: g.page, flex: 1 },
  });
