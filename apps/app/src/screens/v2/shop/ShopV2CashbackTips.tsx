import { Fragment } from "react";
import { StyleSheet, View } from "react-native";

import { catalogEnglish } from "@mobile/components/shop/catalogCopy";
import type {
  ShopCashbackTip,
  ShopCashbackTipHighlight,
  ShopCashbackTipId,
  ShopCashbackTipsConfig,
  ShopCashbackTipText,
} from "@mobile/components/shop/shopCashbackTipsTypes";
import { SectionHeaderV2 } from "@mobile/components/v2/SectionHeaderV2";
import { StatusChip } from "@mobile/components/v2/StatusChip";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import {
  ClipboardText,
  Cookie,
  CreditCard,
  ShieldCheck,
  ShoppingCart,
  Sparkles,
  Storefront,
  type IconComponent,
} from "@mobile/theme/icons";
import { v2Shape, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";

import { SHOP_V2_TIP_TONES, resolveShopV2Tips } from "./shopV2ExtrasModel";

const PLATE = 40;
const ROW_GAP = 12;

const TIP_ICONS: Readonly<Record<ShopCashbackTipId, IconComponent>> = {
  "excluded-products": ShoppingCart,
  "check-terms": ClipboardText,
  "restart-platform": Storefront,
  "no-adblock": ShieldCheck,
  "empty-cart": Sparkles,
  "payment-fail": CreditCard,
  "accept-cookies": Cookie,
};

/*
 * v2 Cashback Tips: the SAME tips and copy as the legacy ShopCashbackTipsPanel
 * (fixture tips, category-filtered), drawn as one hairline card of Gojek list
 * rows: a 40dp pastel plate in the tip's status tone, a bold title and a
 * muted body. The "Excluded products" tip keeps its labelled danger chip and
 * its "Shop from Live" / "Shop from Video" chips. Nothing here is pressable.
 * With no visible tip the section is not drawn at all.
 */
export function ShopV2CashbackTips({
  shop,
}: {
  readonly shop: {
    readonly category: string;
    readonly cashbackTips: ShopCashbackTipsConfig;
  };
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tips = resolveShopV2Tips(shop.cashbackTips.tips, shop.category);
  if (tips.length === 0) return null;

  return (
    <View style={styles.section} testID="shop-detail-v2-tips">
      <SectionHeaderV2 title={tc("Cashback Tips")} />
      <SurfaceCard style={styles.card}>
        {tips.map((tip, index) => (
          <Fragment key={tip.id}>
            {index > 0 ? (
              <View style={[styles.divider, { backgroundColor: surfaces.borderSubtle }]} />
            ) : null}
            <TipRow tip={tip} />
          </Fragment>
        ))}
      </SurfaceCard>
    </View>
  );
}

function TipRow({ tip }: { readonly tip: ShopCashbackTip }) {
  const { colors } = useTheme();
  const tone = v2StatusTone(colors, SHOP_V2_TIP_TONES[tip.id]);
  const Icon = TIP_ICONS[tip.id];
  return (
    <View style={styles.row} testID={`shop-detail-v2-tip-${tip.id}`}>
      {/* The View hides the glyph: react-native-svg would pass a11y props to the web DOM. */}
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.plate, { backgroundColor: tone.tint }]}
        testID={`shop-detail-v2-tip-plate-${tip.id}`}
      >
        <Icon color={tone.fg} size={22} weight="duotone" />
      </View>
      {tip.kind === "highlight" ? <HighlightCopy tip={tip} /> : <TextCopy tip={tip} />}
    </View>
  );
}

function TextCopy({ tip }: { readonly tip: ShopCashbackTipText }) {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  return (
    <View style={styles.copy}>
      <Text style={[styles.title, { color: surfaces.inkStrong }]}>
        {tc(catalogEnglish(tip.titleKey))}
      </Text>
      <Text style={[styles.body, { color: colors.muted }]}>
        {tc(catalogEnglish(tip.bodyKey))}
      </Text>
    </View>
  );
}

function HighlightCopy({ tip }: { readonly tip: ShopCashbackTipHighlight }) {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  return (
    <View style={styles.copy}>
      <StatusChip
        label={tc(catalogEnglish(tip.badgeKey))}
        testID="shop-detail-v2-tip-excluded-chip"
        tone="danger"
      />
      <Text style={[styles.lead, { color: colors.ink }]}>
        {tc(catalogEnglish(tip.leadKey))}
        <Text style={[styles.emphasis, { color: surfaces.inkStrong }]}>
          {tc(catalogEnglish(tip.emphasisKey))}
        </Text>
      </Text>
      {tip.showLiveVideoLabels ? (
        <View style={styles.pills}>
          <View
            style={[
              styles.pill,
              { backgroundColor: colors.fieldMuted, borderColor: surfaces.borderSubtle },
            ]}
          >
            <Text numberOfLines={1} style={[styles.pillText, { color: colors.ink }]}>
              {tc(catalogEnglish("merchantTipShopFromLive"))}
            </Text>
          </View>
          <View
            style={[
              styles.pill,
              { backgroundColor: colors.fieldMuted, borderColor: surfaces.borderSubtle },
            ]}
          >
            <Text numberOfLines={1} style={[styles.pillText, { color: colors.ink }]}>
              {tc(catalogEnglish("merchantTipShopFromVideo"))}
            </Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: 12,
  },
  card: {
    paddingHorizontal: 16,
    paddingVertical: 4,
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: ROW_GAP,
    paddingVertical: 14,
  },
  divider: {
    height: 1,
    marginLeft: PLATE + ROW_GAP,
  },
  plate: {
    width: PLATE,
    height: PLATE,
    borderRadius: v2Shape.tile - 2,
    alignItems: "center",
    justifyContent: "center",
  },
  copy: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  title: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
  body: {
    fontSize: 13,
    lineHeight: 18,
  },
  lead: {
    fontSize: 15,
    lineHeight: 22,
    marginTop: 4,
  },
  emphasis: {
    fontWeight: "700",
  },
  pills: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 6,
  },
  pill: {
    minHeight: 28,
    justifyContent: "center",
    paddingHorizontal: 12,
    borderRadius: v2Shape.pill,
    borderWidth: 1,
  },
  pillText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
});
