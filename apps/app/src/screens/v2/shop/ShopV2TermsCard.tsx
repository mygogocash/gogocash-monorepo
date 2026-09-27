import { useState } from "react";
import { StyleSheet, View, type LayoutChangeEvent } from "react-native";

import type { ShopTermsViewModel } from "@mobile/account/policyResource";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { SectionHeaderV2 } from "@mobile/components/v2/SectionHeaderV2";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { ChevronDown, ChevronUp, FileText, Info } from "@mobile/theme/icons";
import { v2Shape, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";

import { ShopV2IconPlate } from "./ShopV2IconPlate";
import { resolveShopV2TermsDisclosure } from "./shopDetailV2Model";

/*
 * Terms summary (FE-042 progressive disclosure), placed BEFORE coupons because
 * a coupon's Use is a handoff too. Short terms show in full; longer ones show
 * their first conditions and expand in place with View more / View less — no
 * navigation, so the deciding exclusions are readable before leaving. Max cap
 * is never hidden here: it already sits in the identity strip and the rates
 * card. custom_terms stays a freeform body (#466); bullets keep muted legal
 * markers (#426). The take-note plate carries `shop.note`; the exclusions
 * title leads with the shop-tone plate.
 */
export function ShopV2TermsCard({
  note,
  onLayout,
  terms,
}: {
  readonly note: string;
  readonly onLayout?: (event: LayoutChangeEvent) => void;
  readonly terms: ShopTermsViewModel;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const neutral = v2StatusTone(colors, "neutral");
  const tc = useCopy();
  const [expanded, setExpanded] = useState(false);
  const disclosure = resolveShopV2TermsDisclosure(terms);
  const bullets = expanded || !disclosure.collapsible ? terms.bullets : disclosure.previewBullets;

  return (
    <View onLayout={onLayout} style={styles.section} testID="shop-detail-terms-panel">
      <SectionHeaderV2 subtitle={tc(terms.subtitle)} title={tc(terms.title)} />
      <SurfaceCard style={styles.card}>
        <View style={styles.titleRow}>
          <ShopV2IconPlate Icon={FileText} />
          <Text style={[styles.exclusionsTitle, { color: surfaces.inkStrong }]}>
            {tc(terms.exclusionsTitle)}
          </Text>
        </View>
        {terms.body ? (
          <Text
            numberOfLines={expanded ? undefined : disclosure.previewBodyLines}
            style={[styles.body, { color: colors.ink }]}
            testID="shop-detail-terms-body"
          >
            {terms.body}
          </Text>
        ) : (
          <View style={styles.list}>
            {bullets.map((bullet) => (
              <View key={bullet} style={styles.bulletRow}>
                <View style={[styles.marker, { backgroundColor: colors.muted }]} />
                <Text style={[styles.body, styles.bulletText, { color: colors.ink }]}>{bullet}</Text>
              </View>
            ))}
          </View>
        )}
        {disclosure.collapsible ? (
          <MotionPressable
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            onPress={() => setExpanded((open) => !open)}
            pressScale={0.98}
            style={styles.toggle}
            testID="shop-detail-terms-toggle"
          >
            <Text style={[styles.toggleText, { color: colors.accentSoft }]}>
              {expanded ? tc("View less") : tc("View more")}
            </Text>
            {expanded ? (
              <ChevronUp color={colors.accentSoft} size={16} />
            ) : (
              <ChevronDown color={colors.accentSoft} size={16} />
            )}
          </MotionPressable>
        ) : null}
        <View style={[styles.note, { backgroundColor: neutral.tint }]} testID="shop-detail-v2-take-note">
          <Info color={neutral.fg} size={18} weight="bold" />
          <View style={styles.noteCopy}>
            <Text style={[styles.noteTitle, { color: surfaces.inkStrong }]}>{tc("Take note")}</Text>
            <Text style={[styles.noteBody, { color: colors.ink }]}>{tc(note)}</Text>
          </View>
        </View>
      </SurfaceCard>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: 12,
  },
  card: {
    gap: 12,
    padding: 16,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  exclusionsTitle: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
  list: {
    gap: 8,
  },
  bulletRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  marker: {
    width: 6,
    height: 6,
    marginTop: 8,
    borderRadius: 3,
  },
  body: {
    fontSize: 15,
    lineHeight: 22,
  },
  bulletText: {
    flex: 1,
  },
  toggle: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 4,
    minHeight: 44,
  },
  toggleText: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  note: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    padding: 12,
    borderRadius: v2Shape.logo,
  },
  noteCopy: {
    flex: 1,
    gap: 2,
  },
  noteTitle: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  noteBody: {
    fontSize: 13,
    lineHeight: 18,
  },
});
