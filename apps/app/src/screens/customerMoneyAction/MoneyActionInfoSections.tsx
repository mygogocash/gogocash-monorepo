import { Link } from "expo-router";
import { Pressable, View } from "react-native";

import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import {
  Landmark as BankIcon,
  Plus as PlusIcon,
  Smartphone as PhoneIcon,
  Wallet as CryptoIcon,
} from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import type { PayoutMethod } from "@mobile/withdraw/payoutMethodModel";

import { createMoneyActionScreenStyles } from "./moneyActionStyles";

/** mode="method": the saved payout methods and the Add Payout Method link. */
export function PayoutMethodList({
  methods,
}: {
  methods: readonly PayoutMethod[];
}) {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();

  return (
    <View style={styles.sectionWrap}>
      <Text style={styles.infoTitle}>{tc("Payout Methods")}</Text>

      <View style={styles.methodListCard}>
        {methods.map((item) => (
          <View key={item.id} style={styles.methodItemRow}>
            <View style={styles.methodIconBox}>
              {item.type === "promptpay" ? (
                <PhoneIcon color={colors.primaryDark} size={20} />
              ) : item.type === "bank" ? (
                <BankIcon color={colors.primaryDark} size={20} />
              ) : (
                <CryptoIcon color={colors.primaryDark} size={20} />
              )}
            </View>
            <View style={styles.methodDetails}>
              <Text style={styles.methodRowTitle}>{item.bankName}</Text>
              <Text style={styles.methodRowSub}>{item.accountNo}</Text>
            </View>
            {item.isDefault ? (
              <View style={styles.defaultPill}>
                <Text style={styles.defaultPillText}>{tc("Default")}</Text>
              </View>
            ) : null}
          </View>
        ))}
      </View>

      <Link asChild href="/method/create">
        <Pressable style={styles.primaryAction}>
          <PlusIcon color={colors.onPrimary} size={16} />
          <Text style={styles.primaryActionText}>
            {tc("Add Payout Method")}
          </Text>
        </Pressable>
      </Link>
    </View>
  );
}

/**
 * mode="myCashback": the rewards hero and, only when the screen says the
 * fixture data source is active, the design-fixture summary card.
 */
export function MyCashbackOverview({
  showFixtureSummary,
}: {
  showFixtureSummary: boolean;
}) {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const tc = useCopy();

  return (
    <View style={styles.sectionWrap}>
      <View style={styles.hero}>
        <Text style={styles.kicker}>{tc("Rewards")}</Text>
        <Text style={styles.title}>{tc("My Cashback")}</Text>
        <Text style={styles.body}>
          {tc(
            "Track your reward collections, review pending validations, and proceed to withdrawal.",
          )}
        </Text>
        <Link asChild href="/withdraw">
          <Pressable style={styles.primaryAction}>
            <Text style={styles.primaryActionText}>
              {tc("View Wallet Options")}
            </Text>
          </Pressable>
        </Link>
      </View>

      {/* #810 — DESIGN FIXTURES. These three amounts have no request behind
          them, yet they rendered on every live account one tap from the
          withdraw form. A live build shows nothing here rather than a
          fabricated payout balance.
          FOLLOW-UP, deliberately not done here: there IS now a per-source
          endpoint. POST /withdraw/check-my-cashback is wired for the profile
          card (useLinkedMyCashbackAvailableTHB), which returns the real
          withdrawable linked balance, so these three could be replaced with
          backend figures instead of hidden. Doing it needs the same
          zero/negative handling the profile resolver documents —
          `availableTHB` is total-minus-withdrawn and can go negative — plus
          real copy for the two amounts that have no field in that payload. */}
      {showFixtureSummary ? (
        <View style={styles.card}>
          <View style={styles.row}>
            <Text style={styles.rowText}>{tc("Total Earning tracked")}</Text>
            <Text style={styles.rowValue}>3,504.60 THB</Text>
          </View>
          <View style={styles.row}>
            <Text style={styles.rowText}>{tc("Pending validation")}</Text>
            <Text style={styles.rowValue}>633.60 THB</Text>
          </View>
          <View style={styles.row}>
            <Text style={styles.rowText}>{tc("Available payout balance")}</Text>
            <Text style={styles.rowValue}>3,180.24 THB</Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}
