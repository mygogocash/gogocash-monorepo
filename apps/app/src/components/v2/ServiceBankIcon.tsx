import { StyleSheet, View } from "react-native";

import { designMixBankPlate } from "@mobile/design/designMixBank";
import { useTheme } from "@mobile/theme/ThemeProvider";
import {
  AirplaneTilt,
  BadgePercent,
  CreditCard,
  Heart,
  Link2,
  MapPin,
  SquaresFour,
  Storefront,
  Trophy,
  UserPlus,
  Wallet,
  type IconComponent,
} from "@mobile/theme/icons";

const ICON_SIZE = 28;
/** Krungthai NEXT menu circle, measured (owner, 2026-10-07). */
export const SERVICE_BANK_PLATE = 48;

const BANK_ICON_BY_SERVICE: Readonly<Record<string, IconComponent>> = {
  shop: Storefront,
  travel: AirplaneTilt,
  deals: BadgePercent,
  quest: Trophy,
  favorite: Heart,
  golink: Link2,
  gototrack: MapPin,
  referral: UserPlus,
  membership: CreditCard,
  spend: Wallet,
  more: SquaresFour,
};

/**
 * Local design mix "icons B" (owner pick, 2026-10-07): a simple line icon on a
 * round plate, the way the Thai bank apps draw their menu, in place of the
 * coloured service art.
 */
export function ServiceBankIcon({ id, disabled = false }: { readonly id: string; readonly disabled?: boolean }) {
  const { colors } = useTheme();
  const plate = designMixBankPlate(colors, disabled);
  const Icon = BANK_ICON_BY_SERVICE[id] ?? SquaresFour;
  return (
    <View
      style={[
        styles.plate,
        { backgroundColor: plate.background, borderColor: plate.border, boxShadow: plate.shadow },
      ]}
      testID={`service-bank-icon-${id}`}
    >
      <Icon color={plate.icon} size={ICON_SIZE} weight="regular" />
    </View>
  );
}

const styles = StyleSheet.create({
  plate: {
    width: SERVICE_BANK_PLATE,
    height: SERVICE_BANK_PLATE,
    borderRadius: SERVICE_BANK_PLATE / 2,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
});
