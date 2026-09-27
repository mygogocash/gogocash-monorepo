import type { CountryPayoutRail } from "@gogocash/contracts";

import {
  Landmark,
  Smartphone,
  Wallet,
  type IconComponent,
} from "@mobile/theme/icons";

/**
 * Generic glyphs for the payout rails on the onboarding cards (brief §6):
 * never a wallet, bank or scheme mark. PromptPay is a phone-number transfer,
 * so it takes the phone glyph and its name as text; the icon adapter has no
 * QR glyph yet, and the PromptPay mark itself has brand rules.
 */
export const PAYOUT_RAIL_ICONS: Readonly<
  Record<CountryPayoutRail, IconComponent>
> = {
  bank: Landmark,
  promptpay: Smartphone,
  crypto: Wallet,
};
