import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { View } from "react-native";

import { GoGoV2BottomBar } from "@mobile/v2/components/GoGoV2BottomBar";
import { GoGoV2HomeScreen } from "@mobile/v2/screens/GoGoV2HomeScreen";
import {
  getGoGoV2Domain,
  type GoGoV2DomainId,
} from "@mobile/v2/navigation/productDomains";

/**
 * Internal GoGoCash 2.0 preview route.
 *
 * This intentionally does not replace production Home yet. It lets product,
 * design, QA, and engineering validate the new system against real devices
 * before individual legacy screens are migrated behind measured rollouts.
 */
export default function GoGoV2PreviewRoute() {
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const goTo = (id: GoGoV2DomainId) => {
    const domain = getGoGoV2Domain(id);
    if (domain) {
      router.push(domain.href as never);
    }
  };

  return (
    <View style={{ flex: 1 }}>
      <GoGoV2HomeScreen
        cashback={{
          availableLabel: "฿428",
          pendingLabel: "฿180",
          onPressWallet: () => router.push("/wallet" as never),
          onPressWithdraw: () => router.push("/withdraw" as never),
        }}
        greeting="Make today's shopping count"
        onPressNotifications={() => router.push("/activity" as never)}
        onPressSearch={() => router.push("/search" as never)}
        quickActions={[
          {
            id: "shop",
            icon: "shop",
            label: "Shop",
            onPress: () => router.push("/discover" as never),
          },
          {
            id: "deals",
            icon: "deals",
            label: "Deals",
            onPress: () => router.push("/discover" as never),
          },
          {
            id: "quests",
            icon: "quests",
            label: "Quests",
            onPress: () => router.push("/quest" as never),
          },
          {
            id: "travel",
            icon: "travel",
            label: "Travel",
            onPress: () => router.push("/discover" as never),
          },
          {
            id: "more",
            icon: "more",
            label: "More",
            onPress: () => router.push("/profile" as never),
          },
        ]}
        quest={{
          description: "Spend ฿200 more to unlock your bonus",
          onPress: () => router.push("/quest" as never),
          progress: 0.8,
          progressLabel: "฿800 of ฿1,000",
          rewardLabel: "+฿100",
          title: "Shopping streak",
        }}
        recommendations={[
          {
            id: "apple",
            cashbackLabel: "Up to 8%",
            kicker: "Cashback up today",
            name: "Apple",
            onPress: () => router.push("/discover" as never),
          },
          {
            id: "agoda",
            cashbackLabel: "Up to 10%",
            kicker: "Travel pick",
            name: "Agoda",
            onPress: () => router.push("/discover" as never),
          },
          {
            id: "shopee",
            cashbackLabel: "Up to 6%",
            kicker: "Popular",
            name: "Shopee",
            onPress: () => router.push("/discover" as never),
          },
        ]}
      />
      <GoGoV2BottomBar
        activeId="home"
        bottomInset={insets.bottom}
        onSelect={goTo}
      />
    </View>
  );
}
