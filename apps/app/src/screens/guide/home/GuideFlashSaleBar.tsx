import { View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { isFlashSaleEnabled } from "@mobile/config/featureFlags";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { useCopy } from "@mobile/i18n/useCopy";
import { useOpenCustomerV2Link } from "@mobile/navigation/useOpenCustomerV2Link";
import { useFlashSaleRemainingMs } from "@mobile/screens/home/flashSale/FlashSaleCountdown";
import { FLASH_SALE_COPY } from "@mobile/screens/home/flashSale/flashSaleCopy";
import { useFlashSaleDismissal } from "@mobile/screens/home/flashSale/flashSaleDismissal";
import { flashSaleBarAccessibilityLabel, flashSalePromise, formatFlashSaleCountdown, formatFlashSaleStart } from "@mobile/screens/home/flashSale/flashSaleModel";
import { FLASH_SALE_PAGE_HREF } from "@mobile/screens/home/flashSale/HomeV2FlashSaleBar";
import { useFlashSale } from "@mobile/screens/home/flashSale/useFlashSale";
import { ChevronRight, Lightning } from "@mobile/theme/icons";
import { useGuide, useGuideIsDark } from "@mobile/design/guide/useGuide";

/** The drawing's flash-sale pink and red; at night a deep pink wash under the same red. */
const FLASH_BG = "#FFF0F2";
const FLASH_BG_DARK = "#3A1E24";
const FLASH_RED = "#C8284A";

/**
 * Flash Sale bar on the guide Home: pink, a 36 white disc with the bolt, the
 * title and the promise, a red ticking pill, an arrow. Same sale, same page,
 * same "hidden" choice as the app's own bar.
 */
export function GuideFlashSaleBar() {
  const flagOn = isFlashSaleEnabled();
  const sale = useFlashSale({ enabled: flagOn });
  const shown = sale.view.kind === "live" || sale.view.kind === "upcoming" ? sale.view : null;
  const dismissal = useFlashSaleDismissal(shown?.campaign.id ?? null);
  if (!flagOn || !shown || !dismissal.ready || dismissal.dismissed) return null;
  return <FlashBody active={sale.active} offsetMs={sale.offsetMs} view={shown} />;
}

function FlashBody({
  active,
  offsetMs,
  view,
}: {
  active: boolean;
  offsetMs: number;
  view: Extract<ReturnType<typeof useFlashSale>["view"], { kind: "live" | "upcoming" }>;
}) {
  const g = useGuide();
  const dark = useGuideIsDark();
  const tc = useCopy();
  const { locale } = useLocale();
  const openLink = useOpenCustomerV2Link();
  const live = view.kind === "live";
  const remainingMs = useFlashSaleRemainingMs(live ? view.endsAtMs : null, offsetMs, "second", !active);
  const serverNowMs = Date.now() + offsetMs;
  const secondLine =
    view.kind === "upcoming"
      ? formatFlashSaleStart(view.startsAtMs, serverNowMs, locale, undefined, tc, "short")
      : flashSalePromise(view.campaign, serverNowMs, undefined, tc);
  return (
    <MotionPressable
      hoverLift={false}
      accessibilityLabel={live ? flashSaleBarAccessibilityLabel(remainingMs, tc) : tc(FLASH_SALE_COPY.barTitle)}
      accessibilityRole="link"
      onPress={() => openLink(FLASH_SALE_PAGE_HREF)}
      style={{
        alignItems: "center",
        backgroundColor: dark ? FLASH_BG_DARK : FLASH_BG,
        borderRadius: 16,
        flexDirection: "row",
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 12,
      }}
      testID="guide-home-flash-sale"
    >
      <View style={{ alignItems: "center", backgroundColor: g.card, borderRadius: GUIDE_ROUND, height: 36, justifyContent: "center", width: 36 }}>
        <Lightning color={FLASH_RED} size={20} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <GText bold numberOfLines={1} size={14}>
          {tc(FLASH_SALE_COPY.barTitle)}
        </GText>
        <GText color={g.ink2} numberOfLines={1} size={12}>
          {secondLine}
        </GText>
      </View>
      {live ? (
        <View style={{ backgroundColor: FLASH_RED, borderRadius: GUIDE_ROUND, paddingHorizontal: 8, paddingVertical: 4 }}>
          <GText bold color={g.white} size={12}>
            {formatFlashSaleCountdown(remainingMs)}
          </GText>
        </View>
      ) : null}
      <ChevronRight color={g.ink3} size={16} />
    </MotionPressable>
  );
}
