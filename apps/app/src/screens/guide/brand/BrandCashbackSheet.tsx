import { useState } from "react";
import { View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { resolveListRate } from "@mobile/components/v2/shops/shopListV2Model";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";

import { useCopy } from "@mobile/i18n/useCopy";
import { translateTrackingDetail } from "@mobile/screens/customerShopDetail/ShopTrackingPeriod";
import type { ShopDetail } from "@mobile/screens/customerShopDetail/shopDetailModel";
import { resolveShopV2ProductRates } from "@mobile/screens/v2/shop/shopDetailV2Model";
import { ChevronRight, Info } from "@mobile/theme/icons";
import { useGuide } from "@mobile/design/guide/useGuide";

/** The drawing's sheet stands 132 from the top of the screen. */
const SHEET_TOP = 132;
/** "ข้อควรทราบ" as drawn: the three shopping tips that matter most. */
const TIPS = [
  "Start every shop from GoGoCash so your cashback can be tracked",
  "Don't use ad blockers or click other affiliate links while shopping",
  "No cashback for items added from Live/Videos",
] as const;
/** Same wording as the live brand page's footer. */
const DISCLAIMER =
  "Cashback rates, tracking windows, exclusions, and availability can change. Final approval remains subject to the merchant and partner network.";

/** "เงินคืนและเงื่อนไข": top rate, per-type rates (5, then more), the two waits, three tips, small print. */
export function BrandCashbackSheet({ onClose, shop, visible }: { onClose: () => void; shop: ShopDetail; visible: boolean }) {
  const g = useGuide();
  const tc = useCopy();
  const [expanded, setExpanded] = useState(false);
  const upTo = resolveListRate(shop.rateSummary.upTo) ?? resolveListRate(shop.cashback);
  const from = resolveListRate(shop.rateSummary.from);
  const rates = resolveShopV2ProductRates(shop.allProductTypes ? [] : shop.productRates, expanded);
  const waits = shop.trackingPeriod.filter((step) => step.icon !== "shopping");
  return (
    <GuideSheet fromTop={SHEET_TOP} gap={20} onClose={onClose} paddingBottom={24} title={tc("Cashback and terms")} visible={visible}>
      <View>
        <View>
          <View style={{ alignItems: "baseline", flexDirection: "row", gap: 8 }}>
            <GText color={g.ink2} size={14}>
              {tc("Max cashback")}
            </GText>
            <GText bold color={g.greenText} size={28}>
              {upTo ?? "—"}
            </GText>
          </View>
          {from ? (
            <GText color={g.ink3} size={12}>
              {tc("From {rate} · depends on product type", { rate: from })}
            </GText>
          ) : null}
        </View>
        {rates.visible.length > 0 ? (
          <View style={{ marginTop: 4 }}>
            {rates.visible.map((rate, index) => (
              <View
                key={`${rate.name}-${index}`}
                style={{
                  alignItems: "flex-start",
                  borderBottomColor: g.line,
                  borderBottomWidth: index === rates.visible.length - 1 ? 0 : 1,
                  flexDirection: "row",
                  gap: 16,
                  justifyContent: "space-between",
                  paddingVertical: 12,
                }}
              >
                <GText size={14} style={{ flex: 1 }}>
                  {rate.name}
                </GText>
                <GText bold size={14}>
                  {rate.rate}
                </GText>
              </View>
            ))}
            {rates.collapsible ? (
              <MotionPressable
                hoverLift={false}
                accessibilityRole="button"
                hitSlop={{ bottom: 12, top: 12 }}
                onPress={() => setExpanded((open) => !open)}
                style={{ alignItems: "center", alignSelf: "flex-start", flexDirection: "row", gap: 2, marginTop: 4 }}
              >
                <GText bold color={g.greenText} size={14}>
                  {expanded ? tc("View less") : `${tc("View more")} (${rates.hiddenCount})`}
                </GText>
                <ChevronRight color={g.greenText} size={16} />
              </MotionPressable>
            ) : null}
          </View>
        ) : null}
      </View>
      {waits.length > 0 ? (
        <View style={{ flexDirection: "row", gap: 8 }}>
          {waits.map((step) => (
            <View key={step.label} style={{ backgroundColor: g.surface, borderRadius: 12, flex: 1, padding: 12 }}>
              <GText color={g.ink2} size={12}>
                {tc(step.label)}
              </GText>
              <GText bold size={16}>
                {translateTrackingDetail(step.detail, tc)}
              </GText>
              {step.subtitle ? (
                <GText color={g.ink3} size={12}>
                  {tc(step.subtitle)}
                </GText>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
      <View style={{ backgroundColor: g.surface, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 12 }}>
        <View style={{ alignItems: "center", flexDirection: "row", gap: 8 }}>
          <Info color={g.ink} size={16} />
          <GText bold size={14}>
            {tc("Good to know")}
          </GText>
        </View>
        <View style={{ marginTop: 4 }}>
          {TIPS.map((tip) => (
            <View key={tip} style={{ flexDirection: "row", marginTop: 4 }}>
              <GText color={g.ink} size={16} style={{ paddingRight: 6, textAlign: "right", width: 20 }}>
                •
              </GText>
              <GText color={g.ink2} size={14} style={{ flex: 1 }}>
                {tc(tip)}
              </GText>
            </View>
          ))}
        </View>
      </View>
      <GText color={g.ink3} size={12}>
        {tc(DISCLAIMER)}
      </GText>
    </GuideSheet>
  );
}
