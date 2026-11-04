import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import type { TrackingPeriodStep } from "@mobile/api/merchantMapper";
import { SectionHeaderV2 } from "@mobile/components/v2/SectionHeaderV2";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { HOW_IT_WORKS_COPY } from "@mobile/howItWorks/howItWorksModel";
import { useHowItWorksEntry } from "@mobile/howItWorks/useHowItWorksEntry";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { Banknote, CheckCircle, ShoppingBag, type IconComponent } from "@mobile/theme/icons";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { v2Shape, v2Surfaces } from "@mobile/theme/v2Tokens";

import {
  isShopV2DefaultTrackingPeriod,
  translateShopV2TrackingDetail,
} from "./shopDetailV2Model";

const NODE = 40;
const DASHES = 6;

const STEP_ICONS: Record<TrackingPeriodStep["icon"], IconComponent> = {
  shopping: ShoppingBag,
  check: CheckCircle,
  bank: Banknote,
};

/*
 * How it works = the merchant's own tracking timeline, exactly as mapped
 * (Purchase → Tracking within N day → Confirm within N day; `two_step` gives
 * two). No step is invented. Step one is solid in the shop hue ("you are
 * here"); later steps use the pastel tint, on 40dp plates. One hue, because a
 * hue belongs to one service. Nodes pop in once per session.
 *
 * With no tracking_period on the offer, the mapper hands back the design
 * fixture's 30/30 steps. Those day counts are not this merchant's, so the
 * timeline then shows the step labels only — never "within 30 day" as fact.
 */
export function ShopV2HowItWorks({ steps }: { readonly steps: readonly TrackingPeriodStep[] }) {
  const tc = useCopy();
  const showDetails = !isShopV2DefaultTrackingPeriod(steps);
  // The general "How cashback works" page (design C1), while `how-it-works-v1` is on.
  const openHowItWorks = useHowItWorksEntry();
  return (
    <View style={styles.section} testID="shop-detail-v2-how-it-works">
      <SectionHeaderV2
        actionLabel={openHowItWorks ? tc(HOW_IT_WORKS_COPY.shopLink) : undefined}
        onAction={openHowItWorks ?? undefined}
        title={tc("Cashback Tracking Period")}
      />
      <SurfaceCard style={styles.card}>
        <View style={styles.row}>
          {steps.map((step, index) => (
            <StepColumn
              index={index}
              key={step.label}
              last={index === steps.length - 1}
              showDetail={showDetails}
              step={step}
            />
          ))}
        </View>
      </SurfaceCard>
    </View>
  );
}

function StepColumn({
  index,
  last,
  showDetail,
  step,
}: {
  readonly index: number;
  readonly last: boolean;
  /** False for the mapper's default steps: labels only. */
  readonly showDetail: boolean;
  readonly step: TrackingPeriodStep;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tone = getServiceTone(colors, "shop");
  const tc = useCopy();
  const { style: pop } = useSessionEntrance(`shop-detail-v2:step:${index}`, index, "pop");
  const Icon = STEP_ICONS[step.icon];
  const current = index === 0;

  return (
    <View style={styles.column}>
      {last ? null : (
        <View style={styles.connector}>
          {Array.from({ length: DASHES }, (_, dash) => (
            <View key={dash} style={[styles.dash, { backgroundColor: surfaces.borderSubtle }]} />
          ))}
        </View>
      )}
      <Animated.View
        style={[styles.node, { backgroundColor: current ? tone.solid : tone.tint }, pop]}
      >
        <Icon color={current ? tone.onSolid : tone.fg} size={20} weight="bold" />
      </Animated.View>
      <Text numberOfLines={2} style={[styles.label, { color: colors.ink }]}>
        {tc(step.label)}
      </Text>
      {showDetail ? (
        <Text style={[styles.detail, { color: colors.muted }]}>
          {translateShopV2TrackingDetail(step.detail, tc)}
        </Text>
      ) : null}
      {/* Default subtitles have catalog entries; admin-typed ones render as-is. */}
      {step.subtitle ? (
        <Text style={[styles.detail, { color: colors.muted }]}>{tc(step.subtitle)}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: 12,
  },
  card: {
    paddingHorizontal: 8,
    paddingVertical: 20,
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
  },
  column: {
    flex: 1,
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 4,
  },
  connector: {
    position: "absolute",
    top: NODE / 2 - 1,
    left: "50%",
    width: "100%",
    height: 2,
    flexDirection: "row",
    justifyContent: "space-evenly",
    paddingHorizontal: NODE / 2 + 4,
  },
  dash: {
    width: 6,
    height: 2,
    borderRadius: 1,
  },
  node: {
    width: NODE,
    height: NODE,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  label: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    textAlign: "center",
  },
  detail: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
  },
});
