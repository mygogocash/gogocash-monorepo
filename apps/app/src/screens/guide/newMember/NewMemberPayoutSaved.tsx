import { StyleSheet, View } from "react-native";

import { GuideButton } from "@mobile/design/guide/GuideControls";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE, GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { Check } from "@mobile/theme/icons";

/**
 * After a new member saves their first payout method on the real page
 * (canvas NewMember4): the saved line and one way on, "Go to Home". Shown
 * only when they came from the new-member page; any close also goes Home.
 */
export function NewMemberPayoutSaved({
  onHome,
  visible,
}: {
  onHome(): void;
  visible: boolean;
}) {
  const tc = useCopy();
  return (
    <GuideSheet
      onClose={onHome}
      testID="new-member-payout-saved"
      visible={visible}
    >
      <View style={styles.disc}>
        <Check color={GUIDE.greenText} size={32} weight="bold" />
      </View>
      <GText bold size={20} style={styles.centre}>
        {tc("Payout method saved successfully!")}
      </GText>
      <GText color={GUIDE.ink2} size={14} style={[styles.centre, styles.sub]}>
        {tc("Use it when you withdraw your cashback")}
      </GText>
      <GuideButton
        label={tc("Go to Home")}
        onPress={onHome}
        testID="new-member-go-home"
      />
    </GuideSheet>
  );
}

const styles = StyleSheet.create({
  centre: { alignSelf: "center", textAlign: "center" },
  disc: {
    alignItems: "center",
    alignSelf: "center",
    backgroundColor: GUIDE.tint,
    borderRadius: GUIDE_ROUND,
    height: 64,
    justifyContent: "center",
    marginBottom: 16,
    width: 64,
  },
  sub: { marginBottom: 24, marginTop: 4 },
});
