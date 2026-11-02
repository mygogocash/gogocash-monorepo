import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import type { MyOfferRow } from "@mobile/api/offersMapper";
import { GuideEmptyState, GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { ArrowLeft, Copy, Ticket } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { GUIDE_NAV_CLEARANCE } from "../wallet/WalletGuide";
import { OFFER_GUIDE_COPY as COPY } from "./offerGuideCopy";

export type OfferGuideProps = {
  onBack(): void;
  onCopyLink(deeplink: string): void;
  rows: readonly MyOfferRow[];
};

/**
 * My Offer redesign (#3673): guide kit like Personal Information — title,
 * rows with name + date + Copy Link, empty state. Presentation only.
 */
export function OfferGuide({ onBack, onCopyLink, rows }: OfferGuideProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const insets = useSafeAreaInsets();

  return (
    <View style={styles.root} testID="offer-guide-screen">
      <View style={{ paddingTop: insets.top }}>
        <View style={styles.bar}>
          <GuideRoundButton accessibilityLabel={tc(COPY.back)} icon={ArrowLeft} onPress={onBack} />
          <GText bold size={16} style={styles.barWords}>
            {tc(COPY.section)}
          </GText>
          <View style={styles.side} />
        </View>
        <GText accessibilityRole="header" bold size={22} style={styles.title}>
          {tc(COPY.title)}
        </GText>
        <GText color={g.ink2} size={14} style={styles.body}>
          {tc(COPY.body)}
        </GText>
      </View>

      {rows.length === 0 ? (
        <View style={styles.empty}>
          <GuideEmptyState icon={Ticket} line={tc(COPY.emptyBody)} title={tc(COPY.emptyTitle)} />
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.listPad}
          showsVerticalScrollIndicator={false}
          style={styles.list}
        >
          <View style={styles.card}>
            {rows.map((row, index) => (
              <View
                key={row.id}
                style={[styles.row, index === rows.length - 1 ? null : styles.rowRule]}
                testID={`offer-row-${row.offer_id || row.id}`}
              >
                <View style={styles.rowWords}>
                  <GText bold numberOfLines={2} size={16}>
                    {row.offer_name || row.offer_id}
                  </GText>
                  {row.createdAt ? (
                    <GText color={g.ink3} size={12}>
                      {row.createdAt}
                    </GText>
                  ) : null}
                </View>
                {/* #4938 (D12): Shopee TH's terms forbid sharing its links in chat apps, so a marked row has no Copy. */}
                {row.shareRestricted ? null : (
                  <MotionPressable
                    accessibilityLabel={tc(COPY.copyLink)}
                    accessibilityRole="button"
                    hitSlop={8}
                    hoverLift={false}
                    onPress={() => onCopyLink(row.deeplink)}
                    pressScale={0.94}
                    style={styles.copyHit}
                  >
                    <Copy color={g.greenText} size={18} />
                    <GText bold color={g.greenText} size={14}>
                      {tc(COPY.copyLink)}
                    </GText>
                  </MotionPressable>
                )}
              </View>
            ))}
          </View>
        </ScrollView>
      )}
    </View>
  );
}

function createStyles(g: GuidePalette) {
  return StyleSheet.create({
    root: {
      backgroundColor: g.page,
      flex: 1,
      gap: 12,
      paddingBottom: GUIDE_NAV_CLEARANCE,
      paddingHorizontal: 16,
    },
    bar: {
      alignItems: "center",
      flexDirection: "row",
      height: 44,
      marginBottom: 8,
    },
    barWords: {
      flex: 1,
      textAlign: "center",
    },
    side: {
      width: 40,
    },
    title: {
      marginBottom: 4,
    },
    body: {
      marginBottom: 8,
    },
    empty: {
      flex: 1,
      justifyContent: "center",
    },
    list: {
      flex: 1,
    },
    listPad: {
      paddingBottom: 24,
    },
    card: {
      backgroundColor: g.card,
      borderColor: g.line,
      borderRadius: GUIDE_ROUND,
      borderWidth: 1,
      overflow: "hidden",
    },
    row: {
      alignItems: "center",
      flexDirection: "row",
      gap: 12,
      minHeight: 72,
      paddingHorizontal: 16,
      paddingVertical: 12,
    },
    rowRule: {
      borderBottomColor: g.line,
      borderBottomWidth: StyleSheet.hairlineWidth,
    },
    rowWords: {
      flex: 1,
      gap: 4,
    },
    copyHit: {
      alignItems: "center",
      flexDirection: "row",
      gap: 6,
      minHeight: 44,
      paddingHorizontal: 4,
    },
  });
}
