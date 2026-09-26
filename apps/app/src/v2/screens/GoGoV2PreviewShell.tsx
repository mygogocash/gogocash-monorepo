import { useState } from "react";
import { useRouter } from "expo-router";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GoGoV2BottomBar } from "@mobile/v2/components/GoGoV2BottomBar";
import { GoGoV2EarnScreen } from "@mobile/v2/screens/GoGoV2EarnScreen";
import { GoGoV2HomeScreen } from "@mobile/v2/screens/GoGoV2HomeScreen";
import { GoGoV2MeScreen } from "@mobile/v2/screens/GoGoV2MeScreen";
import { GoGoV2ShopScreen } from "@mobile/v2/screens/GoGoV2ShopScreen";
import { GoGoV2WalletScreen } from "@mobile/v2/screens/GoGoV2WalletScreen";
import type {
  GoGoV2DomainId,
  GoGoV2ShellKind,
} from "@mobile/v2/navigation/productDomains";

export function GoGoV2PreviewShell({
  shell = "native",
}: {
  shell?: GoGoV2ShellKind;
}) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [activeId, setActiveId] = useState<GoGoV2DomainId>("home");
  const [activeCategoryId, setActiveCategoryId] = useState("for-you");

  const home = (
    <GoGoV2HomeScreen
      cashback={{
        availableLabel: "฿428",
        pendingLabel: "฿180",
        onPressWallet: () => setActiveId("wallet"),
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
          onPress: () => setActiveId("shop"),
        },
        {
          id: "deals",
          icon: "deals",
          label: "Deals",
          onPress: () => setActiveId("shop"),
        },
        {
          id: "quests",
          icon: "quests",
          label: "Quests",
          onPress: () =>
            shell === "mini"
              ? router.push("/quest" as never)
              : setActiveId("earn"),
        },
        {
          id: "travel",
          icon: "travel",
          label: "Travel",
          onPress: () => setActiveId("shop"),
        },
        {
          id: "more",
          icon: "more",
          label: "More",
          onPress: () => setActiveId("me"),
        },
      ]}
      quest={{
        description: "Spend ฿200 more to unlock your bonus",
        onPress: () =>
          shell === "mini"
            ? router.push("/quest" as never)
            : setActiveId("earn"),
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
  );

  const shop = (
    <GoGoV2ShopScreen
      activeCategoryId={activeCategoryId}
      categories={[
        { id: "for-you", label: "For You" },
        { id: "electronics", label: "Electronics" },
        { id: "travel", label: "Travel" },
        { id: "fashion", label: "Fashion" },
        { id: "all", label: "All stores" },
      ]}
      merchants={[
        {
          id: "apple",
          cashbackLabel: "Up to 8%",
          kicker: "Electronics",
          name: "Apple",
          onPress: () => router.push("/discover" as never),
        },
        {
          id: "agoda",
          cashbackLabel: "Up to 10%",
          kicker: "Travel",
          name: "Agoda",
          onPress: () => router.push("/discover" as never),
        },
        {
          id: "shopee",
          cashbackLabel: "Up to 6%",
          kicker: "Marketplace",
          name: "Shopee",
          onPress: () => router.push("/discover" as never),
        },
        {
          id: "lazada",
          cashbackLabel: "Up to 7%",
          kicker: "Marketplace",
          name: "Lazada",
          onPress: () => router.push("/discover" as never),
        },
      ]}
      onPressCategory={setActiveCategoryId}
      onPressSearch={() => router.push("/search" as never)}
    />
  );

  const earn = (
    <GoGoV2EarnScreen
      levelLabel="GoGo Level 4"
      levelProgress={0.64}
      levelProgressLabel="640 XP · 360 XP to next level"
      quests={[
        {
          id: "shopping-streak",
          description: "Spend ฿200 more to unlock your bonus",
          onPress: () => router.push("/quest" as never),
          progress: 0.8,
          progressLabel: "฿800 of ฿1,000",
          rewardLabel: "+฿100",
          title: "Shopping streak",
        },
        {
          id: "travel-week",
          description: "Book one eligible travel merchant this week",
          onPress: () => router.push("/quest" as never),
          progress: 0.5,
          progressLabel: "1 of 2 tasks",
          rewardLabel: "+200 XP",
          title: "Travel week",
        },
      ]}
    />
  );

  const wallet = (
    <GoGoV2WalletScreen
      cashback={{
        availableLabel: "฿428",
        pendingLabel: "฿180",
        onPressWithdraw: () => router.push("/withdraw" as never),
      }}
      transactions={[
        {
          id: "shopee",
          amountLabel: "+฿42",
          merchant: "Shopee",
          meta: "Order cashback",
          status: "pending",
        },
        {
          id: "agoda",
          amountLabel: "+฿180",
          merchant: "Agoda",
          meta: "Travel cashback",
          status: "confirmed",
        },
        {
          id: "quest",
          amountLabel: "+฿100",
          merchant: "Quest reward",
          meta: "Shopping streak",
          status: "paid",
        },
      ]}
    />
  );

  const me = (
    <GoGoV2MeScreen
      initials="G"
      name="GoGoCash member"
      tierLabel="Premium-ready account"
      menuItems={[
        {
          id: "profile",
          icon: "profile",
          label: "Profile",
          onPress: () => router.push("/profile" as never),
        },
        {
          id: "premium",
          icon: "premium",
          label: "Membership",
          meta: "Benefits & boosts",
          onPress: () => router.push("/membership" as never),
        },
        {
          id: "favorites",
          icon: "favorites",
          label: "Favorites",
          onPress: () => router.push("/favorite" as never),
        },
        {
          id: "rewards",
          icon: "rewards",
          label: "Missing cashback",
          onPress: () => router.push("/missing-orders" as never),
        },
        {
          id: "support",
          icon: "support",
          label: "Support",
          onPress: () => router.push("/faqs" as never),
        },
        {
          id: "language",
          icon: "language",
          label: "Language",
          onPress: () => router.push("/language" as never),
        },
        {
          id: "settings",
          icon: "settings",
          label: "Settings",
          onPress: () => router.push("/profile" as never),
        },
      ]}
    />
  );

  const screen =
    activeId === "shop"
      ? shop
      : activeId === "earn" && shell === "native"
        ? earn
        : activeId === "wallet"
          ? wallet
          : activeId === "me"
            ? me
            : home;

  return (
    <View style={{ flex: 1 }}>
      {screen}
      <GoGoV2BottomBar
        activeId={activeId}
        bottomInset={insets.bottom}
        onSelect={setActiveId}
        shell={shell}
      />
    </View>
  );
}
