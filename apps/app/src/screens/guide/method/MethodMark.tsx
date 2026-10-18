import { StyleSheet, View } from "react-native";

import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { useBankName } from "@mobile/screens/guide/method/MethodFields";
import { findBankBySavedName } from "@mobile/screens/guide/method/thaiBanks";
import { DeviceMobile, Landmark, Wallet, type IconComponent } from "@mobile/theme/icons";
import { maskAccountNumber, type PayoutMethod } from "@mobile/withdraw/payoutMethodModel";
import { useGuide } from "@mobile/design/guide/useGuide";

/** How a saved method reads: its bank (or PromptPay) and its masked number. */
export function useMethodWords() {
  const tc = useCopy();
  const bankName = useBankName();
  return (method: PayoutMethod) => {
    const bank = method.type === "bank" ? findBankBySavedName(method.bankName) : null;
    const name = method.type === "promptpay" ? tc("PromptPay") : bank ? bankName(bank) : method.bankName;
    const masked = method.maskedAccount ?? maskAccountNumber(method.accountNo);
    return { masked, name, place: `${name} ${masked}` };
  };
}

/** The method's round mark: a Thai bank's short name on its colour, else an icon on Surface. */
export function MethodMark({ method, size = 40 }: { method: PayoutMethod; size?: 24 | 40 }) {
  const g = useGuide();
  const bank = method.type === "bank" ? findBankBySavedName(method.bankName) : null;
  const box = { borderRadius: GUIDE_ROUND, height: size, width: size };
  if (bank) {
    return (
      <View style={[styles.mark, box, { backgroundColor: bank.colour }]}>
        <GText bold color={bank.colour === "#FEC43B" ? g.ink : g.white} size={size === 40 ? 14 : 10}>
          {bank.short}
        </GText>
      </View>
    );
  }
  const Icon: IconComponent = method.type === "promptpay" ? DeviceMobile : method.type === "crypto" ? Wallet : Landmark;
  return (
    <View style={[styles.mark, box, { backgroundColor: g.surface }]}>
      <Icon color={g.ink2} size={size === 40 ? 20 : 14} />
    </View>
  );
}

const styles = StyleSheet.create({
  mark: { alignItems: "center", flexShrink: 0, justifyContent: "center" },
});
