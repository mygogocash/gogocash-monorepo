/**
 * Shared shapes for the GoGoCash Wallet home-screen widget.
 *
 * TYPES ONLY. The widget layouts (`walletWidget.ios.tsx`,
 * `walletWidget.android.tsx`) import from here with `import type`, which is
 * erased before the widget function is serialized. A runtime value exported
 * from this file would not reach the widget process anyway: the `'widget'`
 * directive serializes the function body alone and drops module scope.
 */

/** The member's chosen look. `auto` follows the phone's light or dark setting. */
export type WidgetStyle = "green" | "light" | "dark" | "auto";

/** Device-wide widget preferences ("Settings apply to every GoGoCash widget on this phone"). */
export type WidgetSettings = {
  readonly style: WidgetStyle;
  /** When true the widget shows a fixed mask and the props carry no amount at all. */
  readonly hideAmounts: boolean;
};

/**
 * Colours for one card. Every value is a `#RRGGBB` string so both renderers
 * (SwiftUI on iOS, Glance on Android) can read it without conversion.
 */
export type WalletWidgetPalette = {
  /** Card ground. */
  readonly background: string;
  /** Amounts and the signed-out headline. */
  readonly ink: string;
  /** Labels, the pending line and the "Updated" time. */
  readonly soft: string;
  /** The "GoGoCash" word beside the mark. */
  readonly brandLabel: string;
  /** The rounded square behind the "G" mark. */
  readonly mark: string;
  /** The "G" itself. White on brand green is an owner decision (see colorPalettes `onPrimary`). */
  readonly markInk: string;
  /** Hairline between Cashback ready and Pending on the medium card. */
  readonly divider: string;
  /** Fill of the "Latest" strip on the medium card. */
  readonly strip: string;
};

/** Which card the widget draws. */
export type WalletWidgetCardState = "wallet" | "signedOut";

/**
 * Finished props for the wallet widget.
 *
 * Every visible string is already translated and formatted by the app, because
 * the widget process can neither call `tc()` nor format money. The shape is
 * flat and JSON-safe (it is stored as JSON in the app group on iOS and in
 * SharedPreferences on Android).
 *
 * PRIVACY CONTRACT, enforced by tests:
 *   - no access token, account id, email, phone number or other identifier;
 *   - when the member hides amounts, no amount string appears anywhere;
 *   - a signed-out card carries no wallet data at all.
 * Fields that do not apply to the current card are empty strings rather than
 * absent, so both layouts can read them without existence checks.
 */
export type WalletWidgetProps = {
  readonly state: WalletWidgetCardState;
  /** "GoGoCash". A brand name, not translated. */
  readonly brandName: string;
  /** "G", the letter inside the mark. */
  readonly brandMark: string;
  /** Translated "Cashback ready". */
  readonly readyLabel: string;
  /** "฿1,240.50", or the fixed mask when amounts are hidden. */
  readonly readyAmount: string;
  /** Translated "Pending". */
  readonly pendingLabel: string;
  /** "฿312.00", or the fixed mask when amounts are hidden. */
  readonly pendingAmount: string;
  /** Translated "Pending ฿312.00" for the small card. */
  readonly pendingLine: string;
  /** Spoken in place of a masked amount; empty when amounts are shown. */
  readonly amountHiddenLabel: string;
  /** Translated "Latest · Orbit Airways"; empty when there is no line to show. */
  readonly latestLabel: string;
  /** "+42.00 THB"; empty when there is no line to show. */
  readonly latestAmount: string;
  /** Translated status of that cashback, e.g. "Pending". */
  readonly latestStatus: string;
  /** Translated "Updated 09:30" in Asia/Bangkok time; empty on the signed-out card. */
  readonly updatedLabel: string;
  /** Translated "Sign in to see your cashback"; empty on the wallet card. */
  readonly signedOutMessage: string;
  /** Where a tap goes (iOS only in expo-widgets 58.0.15; see the Android layout). */
  readonly openUrl: string;
  /** Colours for the chosen style, or the light half of `auto`. */
  readonly colors: WalletWidgetPalette;
  /** The dark half of `auto`; null for a fixed style. */
  readonly colorsDark: WalletWidgetPalette | null;
};
