import { useState } from "react";
import { View } from "react-native";
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { pickThemed } from "@mobile/theme/colorPalettes";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import type { SocialProvider } from "./customerAuthModel";
import {
  createAuthScreenStyles,
  webSocialButtonRestStyle,
} from "./customerAuthStyles";

/**
 * The "or continue with" divider and the social provider buttons. Presentation
 * only: every tap goes to the screen's own `handleSocialSignIn`,
 * which owns the consent gate, locks and the sign-in itself.
 */
export function AuthSocialSection({
  authSocialProviders,
  consentBlockedHint,
  dividerText,
  handleSocialSignIn,
  socialConsentMissing,
  socialSignInDisabled,
  usesDesktopSocialLayout,
  usesMobileFormLayout,
  usesSoloSocialRow,
}: {
  authSocialProviders: readonly SocialProvider[];
  consentBlockedHint: string | undefined;
  dividerText: string;
  handleSocialSignIn: (provider: SocialProvider) => void;
  socialConsentMissing: boolean;
  socialSignInDisabled: boolean;
  usesDesktopSocialLayout: boolean;
  usesMobileFormLayout: boolean;
  usesSoloSocialRow: boolean;
}) {
  const styles = useThemedStyles(createAuthScreenStyles);
  const tc = useCopy();

  return (
    <View
      style={[
        styles.socialBlock,
        usesMobileFormLayout ? styles.socialBlockMobile : null,
      ]}
    >
      <View style={styles.dividerRow}>
        <View style={styles.dividerLine} />
        <Text
          style={[
            styles.dividerText,
            usesMobileFormLayout ? styles.dividerTextMobile : null,
          ]}
        >
          {tc(dividerText)}
        </Text>
        <View style={styles.dividerLine} />
      </View>
      {usesDesktopSocialLayout ? (
        <View style={styles.socialStackDesktop}>
          {authSocialProviders.map((provider) => (
            <SocialProviderButton
              blocked={socialConsentMissing}
              blockedHint={consentBlockedHint}
              disabled={socialSignInDisabled}
              key={provider.id}
              onPress={() => handleSocialSignIn(provider)}
              provider={provider}
              variant="row"
            />
          ))}
        </View>
      ) : (
        <View style={styles.socialGridMobile}>
          {authSocialProviders.map((provider) => (
            <SocialProviderButton
              blocked={socialConsentMissing}
              blockedHint={consentBlockedHint}
              disabled={socialSignInDisabled}
              isMobile
              key={provider.id}
              onPress={() => handleSocialSignIn(provider)}
              provider={provider}
              variant={usesSoloSocialRow ? "row" : "tile"}
            />
          ))}
        </View>
      )}
    </View>
  );
}

function SocialProviderButton({
  blocked = false,
  blockedHint,
  disabled = false,
  isMobile = false,
  onPress,
  provider,
  variant = "tile",
}: {
  // #1477 — `blocked` means "refused until consent is given": still pressable, so
  // the tap can explain itself. `disabled` means inert (an auth call in flight).
  blocked?: boolean;
  blockedHint?: string;
  disabled?: boolean;
  isMobile?: boolean;
  onPress: () => void;
  provider: SocialProvider;
  variant?: "tile" | "row";
}) {
  const styles = useThemedStyles(createAuthScreenStyles);
  const [hovered, setHovered] = useState(false);
  const isRow = variant === "row";
  const label = isRow ? `Continue with ${provider.label}` : provider.label;

  const handlePress = () => {
    if (disabled) {
      return;
    }
    onPress();
  };

  return (
    <MotionPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      // Native-only (RNW does not map it): says what is required BEFORE the user
      // spends a tap finding out. aria-invalid used to live here — dropped, it is
      // not a supported ARIA attribute on role="button" and RN ignores it outright.
      accessibilityHint={blocked ? blockedHint : undefined}
      disabled={disabled}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      onPress={handlePress}
      pressScale={motion.scale.subtlePress}
      style={[
        styles.socialButton,
        webSocialButtonRestStyle,
        isRow ? styles.socialButtonRow : null,
        isMobile ? styles.socialButtonMobile : null,
        // Order matters: the mobile block clears the row height and pins the
        // two-column basis, so the solo full-width geometry has to land after it.
        isRow && isMobile ? styles.socialButtonRowMobile : null,
        hovered ? styles.socialButtonHovered : null,
        // Only a TRULY inert control gets dimmed. A consent-blocked button is
        // interactive, so it loses WCAG's inactive-component exemption and its
        // label must keep full contrast — colors.muted on card is already only
        // 4.00:1, and opacity 0.55 drove it to ~1.95:1. It also should not look
        // dead when tapping it does something.
        disabled ? styles.socialButtonDisabled : null,
      ]}
    >
      <SocialProviderIcon provider={provider} />
      <Text
        numberOfLines={1}
        style={[styles.socialLabel, isRow ? styles.socialLabelRow : null]}
      >
        {label}
      </Text>
    </MotionPressable>
  );
}

export function SocialProviderIcon({ provider }: { provider: SocialProvider }) {
  const { colors } = useTheme();
  const monochromeBrandFill = (lightHex: string) =>
    pickThemed(colors, lightHex, colors.ink);

  if (provider.id === "facebook") {
    return <FacebookBrandIcon />;
  }

  if (provider.id === "google") {
    return <GoogleBrandIcon />;
  }

  if (provider.id === "line") {
    return <LineBrandIcon />;
  }

  if (provider.id === "telegram") {
    return <TelegramBrandIcon />;
  }

  if (provider.id === "apple") {
    return <AppleBrandIcon fill={monochromeBrandFill("#3B3B3B")} />;
  }

  if (provider.id === "x") {
    return <XBrandIcon fill={monochromeBrandFill("#000000")} />;
  }

  if (provider.id === "microsoft") {
    return <MicrosoftBrandIcon />;
  }

  return <WalletConnectBrandIcon />;
}

function FacebookBrandIcon() {
  return (
    <Svg height={24} viewBox="0 0 24 24" width={24}>
      <Path
        d="M24 12C24 17.9897 19.6116 22.9542 13.875 23.8542V15.4688H16.6711L17.2031 12H13.875V9.74906C13.875 8.79984 14.34 7.875 15.8306 7.875H17.3438V4.92188C17.3438 4.92188 15.9703 4.6875 14.6573 4.6875C11.9166 4.6875 10.125 6.34875 10.125 9.35625V12H7.07812V15.4688H10.125V23.8542C4.38844 22.9542 0 17.9897 0 12C0 5.37281 5.37281 0 12 0C18.6272 0 24 5.37281 24 12Z"
        fill="#1877F2"
      />
      <Path
        d="M16.6711 15.4688L17.2031 12H13.875V9.74902C13.875 8.80003 14.3399 7.875 15.8306 7.875H17.3438V4.92188C17.3438 4.92188 15.9705 4.6875 14.6576 4.6875C11.9165 4.6875 10.125 6.34875 10.125 9.35625V12H7.07812V15.4688H10.125V23.8542C10.736 23.95 11.3621 24 12 24C12.6379 24 13.264 23.95 13.875 23.8542V15.4688H16.6711Z"
        fill="#FFFFFF"
      />
    </Svg>
  );
}

function GoogleBrandIcon() {
  return (
    <Svg height={24} viewBox="0 0 24 24" width={24}>
      <Path
        d="M5.31891 14.5066L4.4835 17.6252L1.43011 17.6898C0.517594 15.9973 0 14.0609 0 12.0031C0 10.0132 0.483938 8.13667 1.34175 6.48438H1.34241L4.06078 6.98275L5.25159 9.68481C5.00236 10.4114 4.86652 11.1914 4.86652 12.0031C4.86661 12.8839 5.02617 13.7279 5.31891 14.5066Z"
        fill="#FBBB00"
      />
      <Path
        d="M23.7921 9.75781C23.93 10.4837 24.0018 11.2334 24.0018 11.9996C24.0018 12.8587 23.9115 13.6967 23.7394 14.5051C23.1553 17.2558 21.6289 19.6578 19.5144 21.3576L19.5137 21.3569L16.0898 21.1822L15.6052 18.1572C17.0083 17.3343 18.1048 16.0466 18.6823 14.5051H12.2656V9.75781H18.776H23.7921Z"
        fill="#518EF8"
      />
      <Path
        d="M19.5114 21.3538L19.5121 21.3545C17.4556 23.0074 14.8433 23.9965 11.9996 23.9965C7.42969 23.9965 3.45652 21.4422 1.42969 17.6833L5.31848 14.5C6.33187 17.2046 8.94089 19.1299 11.9996 19.1299C13.3143 19.1299 14.546 18.7745 15.6029 18.154L19.5114 21.3538Z"
        fill="#28B446"
      />
      <Path
        d="M19.6616 2.76262L15.7741 5.94525C14.6803 5.26153 13.3872 4.86656 12.002 4.86656C8.87408 4.86656 6.21627 6.88017 5.25364 9.68175L1.34441 6.48131H1.34375C3.34091 2.63077 7.36419 0 12.002 0C14.9136 0 17.5833 1.03716 19.6616 2.76262Z"
        fill="#F14336"
      />
    </Svg>
  );
}

function LineBrandIcon() {
  return (
    <Svg height={24} viewBox="0 0 24 24" width={24}>
      <Path
        d="M19.3627 9.86356C19.4475 9.86064 19.5319 9.8748 19.611 9.90521C19.6901 9.93561 19.7623 9.98163 19.8233 10.0405C19.8842 10.0994 19.9327 10.17 19.9658 10.248C19.9989 10.326 20.016 10.4099 20.016 10.4947C20.016 10.5794 19.9989 10.6633 19.9658 10.7414C19.9327 10.8194 19.8842 10.89 19.8233 10.9489C19.7623 11.0077 19.6901 11.0538 19.611 11.0842C19.5319 11.1146 19.4475 11.1287 19.3627 11.1258H17.6085V12.2508H19.3627C19.448 12.2466 19.5331 12.2598 19.6131 12.2896C19.6931 12.3193 19.7662 12.365 19.828 12.4238C19.8897 12.4827 19.9389 12.5535 19.9725 12.6319C20.0062 12.7103 20.0235 12.7947 20.0235 12.8801C20.0235 12.9654 20.0062 13.0498 19.9725 13.1282C19.9389 13.2067 19.8897 13.2774 19.828 13.3363C19.7662 13.3951 19.6931 13.4408 19.6131 13.4705C19.5331 13.5003 19.448 13.5135 19.3627 13.5093H16.98C16.8134 13.5087 16.6539 13.4422 16.5362 13.3243C16.4186 13.2063 16.3524 13.0466 16.3522 12.8801V8.11006C16.3522 7.76281 16.6335 7.47781 16.98 7.47781H19.3673C19.5292 7.48618 19.6817 7.55653 19.7932 7.67429C19.9047 7.79204 19.9666 7.94818 19.9662 8.11035C19.9657 8.27251 19.9028 8.42828 19.7906 8.54537C19.6784 8.66247 19.5255 8.73191 19.3635 8.73931H17.6092V9.86431L19.3627 9.86356ZM15.5123 12.8793C15.5109 13.0464 15.4436 13.2061 15.325 13.3238C15.2065 13.4415 15.0463 13.5076 14.8793 13.5078C14.7803 13.5088 14.6826 13.4867 14.5937 13.4434C14.5048 13.4 14.4272 13.3366 14.367 13.2581L11.9257 9.93781V12.8786C11.9257 13.0454 11.8595 13.2055 11.7414 13.3235C11.6234 13.4415 11.4634 13.5078 11.2965 13.5078C11.1296 13.5078 10.9696 13.4415 10.8516 13.3235C10.7335 13.2055 10.6672 13.0454 10.6672 12.8786V8.10856C10.6672 7.83931 10.8435 7.59781 11.097 7.51156C11.1598 7.49011 11.2257 7.47921 11.292 7.47931C11.487 7.47931 11.667 7.58506 11.7878 7.73356L14.2485 11.0613V8.10856C14.2485 7.76131 14.5297 7.47631 14.8778 7.47631C15.2257 7.47631 15.5107 7.76131 15.5107 8.10856L15.5123 12.8793ZM9.77025 12.8793C9.76946 13.0466 9.70239 13.2068 9.58375 13.3247C9.4651 13.4426 9.30454 13.5088 9.13725 13.5086C8.9712 13.5072 8.81242 13.4403 8.69543 13.3225C8.57843 13.2046 8.51269 13.0454 8.5125 12.8793V8.10931C8.5125 7.76206 8.79375 7.47706 9.14175 7.47706C9.48975 7.47706 9.771 7.76206 9.771 8.10931L9.77025 12.8793ZM7.305 13.5086H4.91775C4.75064 13.5082 4.59042 13.4419 4.4719 13.3241C4.35339 13.2062 4.28613 13.0464 4.28475 12.8793V8.10931C4.28475 7.76206 4.56975 7.47706 4.91775 7.47706C5.26575 7.47706 5.547 7.76206 5.547 8.10931V12.2501H7.305C7.47189 12.2501 7.63194 12.3164 7.74995 12.4344C7.86795 12.5524 7.93425 12.7124 7.93425 12.8793C7.93425 13.0462 7.86795 13.2063 7.74995 13.3243C7.63194 13.4423 7.47189 13.5086 7.305 13.5086ZM24 10.3121C24 4.94131 18.6128 0.570312 12 0.570312C5.38725 0.570312 0 4.94131 0 10.3121C0 15.1248 4.26975 19.1561 10.035 19.9218C10.4257 20.0036 10.9567 20.1798 11.094 20.5121C11.2148 20.8121 11.172 21.2771 11.133 21.5943L10.9688 22.6136C10.9215 22.9143 10.7265 23.7978 12.0157 23.2586C13.3088 22.7193 18.9338 19.1808 21.453 16.2813C23.1758 14.3951 24 12.4571 24 10.3121Z"
        fill="#00C500"
      />
    </Svg>
  );
}

function TelegramBrandIcon() {
  return (
    <Svg height={24} viewBox="0 0 24 24" width={24}>
      <Defs>
        <LinearGradient
          id="telegramBrandGradient"
          x1="12"
          x2="12"
          y1="0"
          y2="24"
        >
          <Stop stopColor="#2AABEE" />
          <Stop offset="1" stopColor="#229ED9" />
        </LinearGradient>
      </Defs>
      <Path
        d="M12 0C8.81812 0 5.76375 1.26506 3.51562 3.51469C1.2652 5.76522 0.000643966 8.81734 0 12C0 15.1813 1.26562 18.2357 3.51562 20.4853C5.76375 22.7349 8.81812 24 12 24C15.1819 24 18.2362 22.7349 20.4844 20.4853C22.7344 18.2357 24 15.1813 24 12C24 8.81869 22.7344 5.76431 20.4844 3.51469C18.2362 1.26506 15.1819 0 12 0Z"
        fill="url(#telegramBrandGradient)"
      />
      <Path
        d="M5.43477 11.876C8.93352 10.352 11.266 9.34723 12.4323 8.86173C15.766 7.47554 16.4579 7.23479 16.9098 7.22663C17.0091 7.22504 17.2304 7.2496 17.3748 7.36632C17.4948 7.46476 17.5285 7.59788 17.5454 7.69135C17.5604 7.78473 17.581 7.99754 17.5641 8.16367C17.3841 10.0612 16.6023 14.6658 16.2048 16.7911C16.0379 17.6904 15.706 17.9919 15.3854 18.0213C14.6879 18.0854 14.1591 17.5608 13.4841 17.1185C12.4285 16.426 11.8323 15.9952 10.8066 15.3196C9.62165 14.5389 10.3904 14.1097 11.0654 13.4084C11.2416 13.2249 14.3129 10.432 14.371 10.1787C14.3785 10.147 14.386 10.0289 14.3148 9.96666C14.2454 9.90423 14.1423 9.9256 14.0673 9.94248C13.9604 9.96648 12.2748 11.0817 9.00477 13.288C8.52665 13.6169 8.09352 13.7772 7.70352 13.7688C7.27602 13.7596 6.45102 13.5265 5.8379 13.3274C5.0879 13.0831 4.48977 12.9539 4.54227 12.539C4.56852 12.323 4.86665 12.1019 5.43477 11.876Z"
        fill="#FFFFFF"
      />
    </Svg>
  );
}

function AppleBrandIcon({ fill }: { fill: string }) {
  return (
    <Svg height={24} viewBox="0 0 24 24" width={24}>
      <Path
        d="M21.2798 18.424C20.932 19.2275 20.5203 19.9672 20.0433 20.6472C19.393 21.5743 18.8606 22.216 18.4503 22.5724C17.8143 23.1573 17.1329 23.4568 16.4031 23.4739C15.8792 23.4739 15.2475 23.3248 14.5121 23.0224C13.7742 22.7214 13.0962 22.5724 12.4762 22.5724C11.826 22.5724 11.1286 22.7214 10.3827 23.0224C9.63565 23.3248 9.03383 23.4824 8.5737 23.498C7.87393 23.5278 7.17643 23.2197 6.4802 22.5724C6.03583 22.1848 5.48002 21.5204 4.81417 20.5791C4.09977 19.5739 3.51244 18.4084 3.05231 17.0795C2.55953 15.6442 2.3125 14.2543 2.3125 12.9087C2.3125 11.3673 2.64556 10.0379 3.31269 8.92385C3.83698 8.029 4.53449 7.32312 5.40747 6.80493C6.28045 6.28674 7.2237 6.02267 8.23951 6.00578C8.79532 6.00578 9.5242 6.1777 10.43 6.51559C11.3332 6.85462 11.9131 7.02655 12.1674 7.02655C12.3575 7.02655 13.0018 6.82552 14.094 6.42473C15.1268 6.05305 15.9985 5.89916 16.7126 5.95978C18.6477 6.11595 20.1015 6.87876 21.0683 8.25303C19.3377 9.30163 18.4816 10.7703 18.4986 12.6544C18.5142 14.122 19.0466 15.3432 20.0929 16.3129C20.5671 16.7629 21.0967 17.1107 21.6859 17.3578C21.5581 17.7283 21.4232 18.0832 21.2798 18.424ZM16.8418 0.960131C16.8418 2.11039 16.4216 3.18439 15.5839 4.17847C14.5731 5.36023 13.3505 6.04311 12.0246 5.93536C12.0077 5.79736 11.9979 5.65213 11.9979 5.49951C11.9979 4.39526 12.4786 3.21349 13.3323 2.24724C13.7585 1.75801 14.3005 1.35122 14.9579 1.02671C15.6138 0.707053 16.2342 0.530273 16.8177 0.5C16.8347 0.653772 16.8418 0.807554 16.8418 0.960116V0.960131Z"
        fill={fill}
      />
    </Svg>
  );
}

function XBrandIcon({ fill }: { fill: string }) {
  return (
    <Svg height={24} viewBox="0 0 24 24" width={24}>
      <Path
        d="M13.9379 10.392L21.5324 1.5H19.7324L13.1399 9.2205L7.87188 1.5H1.79688L9.76188 13.176L1.79688 22.5H3.59688L10.5599 14.346L16.1234 22.5H22.1984L13.9379 10.392ZM11.4734 13.278L10.6664 12.1155L4.24488 2.865H7.00938L12.1904 10.3305L12.9974 11.493L19.7339 21.198H16.9694L11.4734 13.278Z"
        fill={fill}
      />
    </Svg>
  );
}

function MicrosoftBrandIcon() {
  return (
    <Svg height={18} viewBox="0 0 18 18" width={18}>
      <Path d="M8.55464 8.55464H0V0H8.55464V8.55464Z" fill="#F1511B" />
      <Path d="M17.9999 8.55464H9.44531V0H17.9999V8.55464Z" fill="#80CC28" />
      <Path d="M8.55443 18H0V9.44531H8.55443V18Z" fill="#00ADEF" />
      <Path d="M17.9999 18H9.44531V9.44531H17.9999V18Z" fill="#FBBC09" />
    </Svg>
  );
}

function WalletConnectBrandIcon() {
  return (
    <Svg height={18} viewBox="0 0 18 18" width={18}>
      <Rect fill="#3B99FC" height={18} rx={6} width={18} />
      <Path
        d="M3.6842 6.10975C6.6192 3.29675 11.3792 3.29675 14.3142 6.10975L14.6672 6.44875C14.702 6.48148 14.7298 6.52099 14.7487 6.56484C14.7677 6.6087 14.7775 6.65597 14.7775 6.70375C14.7775 6.75153 14.7677 6.7988 14.7487 6.84266C14.7298 6.88651 14.702 6.92602 14.6672 6.95875L13.4592 8.11675C13.4232 8.15064 13.3756 8.16952 13.3262 8.16952C13.2768 8.16952 13.2292 8.15064 13.1932 8.11675L12.7072 7.65075C10.6592 5.68775 7.3392 5.68775 5.2912 7.65075L4.7712 8.14875C4.73521 8.18264 4.68764 8.20152 4.6382 8.20152C4.58876 8.20152 4.54119 8.18264 4.5052 8.14875L3.2962 6.99175C3.26139 6.95902 3.23365 6.91951 3.21469 6.87566C3.19572 6.8318 3.18594 6.78453 3.18594 6.73675C3.18594 6.68897 3.19572 6.6417 3.21469 6.59784C3.23365 6.55399 3.26139 6.51448 3.2962 6.48175L3.6842 6.10975ZM16.8142 8.50575L17.8892 9.53575C17.924 9.56848 17.9518 9.60799 17.9707 9.65184C17.9897 9.6957 17.9995 9.74297 17.9995 9.79075C17.9995 9.83853 17.9897 9.8858 17.9707 9.92966C17.9518 9.97351 17.924 10.013 17.8892 10.0457L13.0392 14.6938C12.9671 14.7608 12.8722 14.7981 12.7737 14.7981C12.6752 14.7981 12.5804 14.7608 12.5082 14.6938L9.0652 11.3947C9.04726 11.3781 9.02368 11.3688 8.9992 11.3688C8.97472 11.3688 8.95114 11.3781 8.9332 11.3947L5.4912 14.6947C5.419 14.7621 5.32394 14.7995 5.2252 14.7995C5.12647 14.7995 5.03141 14.7621 4.9592 14.6947L0.109201 10.0448C0.0747049 10.012 0.0472318 9.97266 0.0284572 9.92899C0.00968253 9.88532 0 9.83828 0 9.79075C0 9.74322 0.00968253 9.69618 0.0284572 9.65251C0.0472318 9.60884 0.0747049 9.56945 0.109201 9.53675L1.1852 8.50575C1.25702 8.43803 1.35199 8.40031 1.4507 8.40031C1.54941 8.40031 1.64439 8.43803 1.7162 8.50575L5.1582 11.8047C5.1762 11.8217 5.19998 11.8311 5.2247 11.8311C5.24942 11.8311 5.27321 11.8217 5.2912 11.8047L8.7332 8.50475C8.80507 8.43674 8.90026 8.39884 8.9992 8.39884C9.09815 8.39884 9.19333 8.43674 9.2652 8.50475L12.7072 11.8047C12.7252 11.8217 12.749 11.8311 12.7737 11.8311C12.7984 11.8311 12.8222 11.8217 12.8402 11.8047L16.2822 8.50475C16.3544 8.43769 16.4492 8.40042 16.5477 8.40042C16.6462 8.40042 16.741 8.43769 16.8132 8.50475"
        fill="#FFFFFF"
      />
    </Svg>
  );
}
