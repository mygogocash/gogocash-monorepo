import { Link } from "expo-router";
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { detectLineMiniAppRuntime } from "@mobile/account/lineAppSignInCompleteness";
import { resolveProfilePhone } from "@mobile/account/profileIdentity";
import { LineMiniAppSignInSetupCard } from "@mobile/components/LineMiniAppSignInSetupCard";
import { ProfileInfoPanel } from "@mobile/components/ProfileInfoPanel";
import { ShortcutCardGroup } from "@mobile/components/ShortcutCardGroup";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useCopy } from "@mobile/i18n/useCopy";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { resolveMobileSessionAccountScope } from "@mobile/auth/session";
import { isDesignMixOn } from "@mobile/design/designMix";
import { ProfileInfoGuideRoute, ProfileInfoSheetHost } from "@mobile/screens/guide/profileInfo/ProfileInfoGuideRoute";
import { useProfileInfoEditDraft } from "@mobile/screens/guide/profileInfo/profileInfoEditDraft";
import { mobileShellLayout, profileHubSubNavItems } from "@mobile/design/webDesignParity";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { Text } from "@mobile/theme/AppText";
import { radii, spacing, typography } from "@mobile/theme/tokens";

// Re-exported from the shared panel (which now owns the personal-info form) so existing
// unit tests can keep importing the validator from this screen module. The passport
// validator went with the field — collection of `id_card` / `passport` was withdrawn.
export { isValidBirthdate } from "@mobile/components/ProfileInfoPanel";

/**
 * Header name for this page, read from the profile menu row that opens it. Tapping
 * "Personal Information" and landing on a page headed "Profile" reads as the wrong page
 * having opened, so the two share one source rather than two literals that can drift.
 */
const PROFILE_INFO_TITLE =
  profileHubSubNavItems.find((item) => item.href === "/profile/info")?.label ??
  "Personal Information";

type ProfileDetailMode =
  | "favorite"
  | "info"
  | "language"
  | "offer"
  | "phone"
  | "privacy"
  | "rating"
  | "referral"
  | "verifyPhone";

const models: Record<
  ProfileDetailMode,
  {
    action: string;
    body: string;
    rows: readonly string[];
    title: string;
  }
> = {
  favorite: {
    action: "Explore brands",
    body: "Save merchants you visit often and return to their cashback offers quickly.",
    rows: ["No favorite brands yet", "Browse partners", "Save cashback picks"],
    title: "Favorite Brands",
  },
  info: {
    action: "Save profile",
    body: "Keep your customer profile aligned with reward and verification records.",
    rows: ["Email", "Username", "Mobile number"],
    title: "Personal Information",
  },
  language: {
    action: "Save language",
    body: "Choose the app language used across GoGoCash customer surfaces.",
    rows: ["English", "Thai", "Device default"],
    title: "Language",
  },
  offer: {
    action: "Browse offers",
    body: "Review saved and activated cashback offers from your account.",
    rows: ["Activated offers", "Saved offers", "Expired offers"],
    title: "My Offers",
  },
  phone: {
    action: "Send code",
    body: "Add a reachable phone number for account and payout verification.",
    rows: ["Phone number", "Country code", "SMS consent"],
    title: "Confirm Phone",
  },
  privacy: {
    action: "Update preferences",
    body: "Manage consent, data access, and GoGoCash privacy preferences.",
    rows: ["Consent status", "Data requests", "GoGoTrack history"],
    title: "Privacy Center",
  },
  rating: {
    action: "View details",
    body: "Check account progress and reward eligibility signals.",
    rows: ["Account score", "Cashback activity", "Quest progress"],
    title: "My Rating",
  },
  referral: {
    action: "Share invite",
    body: "Share GoGoCash and track referral rewards from one place.",
    rows: ["Invite link", "Pending rewards", "Completed referrals"],
    title: "Refer Your Friends",
  },
  verifyPhone: {
    action: "Verify",
    body: "Enter the verification code sent to your mobile number.",
    rows: ["Verification code", "Resend code", "Change number"],
    title: "Verify Phone",
  },
};

export function CustomerProfileDetailScreen({ mode }: { mode: ProfileDetailMode }) {
  const styles = useThemedStyles(createProfileDetailScreenStyles);
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const session = useMobileSessionSnapshot();
  const profileResource = useCustomerAccountResource({
    enabled: mode === "info",
    fixtureData: {},
    resourceId: "profile",
  });
  const model = models[mode];
  const { width } = useWindowDimensions();
  // D3: Personal Information's open edit, kept here above the page switch below.
  const profileEdit = useProfileInfoEditDraft(resolveMobileSessionAccountScope(session));

  if (mode === "info") {
    const todaysPage = (
      // `keyboardAware` because this page is the only sub-page with text inputs.
      <ProfileSubPageFrame
        keyboardAware
        title={tc(PROFILE_INFO_TITLE)}
      >
        <LineMiniAppSignInSetupCard
          inLineMiniApp={detectLineMiniAppRuntime()}
          phone={resolveProfilePhone(session)}
        />
        <ProfileInfoPanel
          profileResource={profileResource}
          session={session ?? {}}
        />
        {/* Owner placement 2026-08-15. Below the form, never above it: someone here
            came to correct their details, and the shortcuts are what they might want
            NEXT. Same position the Missing Orders cards hold under its claim form. */}
        <ShortcutCardGroup cards={["terms", "inviteFriends"]} />
      </ProfileSubPageFrame>
    );
    if (!isDesignMixOn("guideProfileInfo")) {
      return todaysPage;
    }
    // Design mix (owner, 2026-10-16): on a phone, Personal Information is the drawn page (design H).
    const drawn = width < mobileShellLayout.desktopBreakpoint;
    return (
      <>
        {drawn ? null : todaysPage}
        {/* D3 (the founder, 12 Dec 2026): the pop-ups and the open edit sit above the
            switch between the two pages, so a fold or a rotation across the desktop line
            keeps an open one and what is typed in it. A new account starts afresh:
            nothing typed for one account carries over. */}
        <ProfileInfoSheetHost
          drawn={drawn}
          key={resolveMobileSessionAccountScope(session) ?? "signed-out"}
          session={session ?? {}}
        >
          {(sheets) =>
            drawn ? (
              <ProfileInfoGuideRoute
                edit={profileEdit}
                profileResource={profileResource}
                session={session ?? {}}
                sheets={sheets}
              />
            ) : null
          }
        </ProfileInfoSheetHost>
      </>
    );
  }

  return (
    <View style={styles.viewport}>
      <View style={styles.phoneFrame}>
        <ScrollView
          contentContainerStyle={[
            styles.page,
            { paddingTop: Math.max(spacing.md, insets.top + spacing.md) },
          ]}
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.hero}>
            <Text style={styles.kicker}>{tc("Profile")}</Text>
            <Text style={styles.title}>{tc(model.title)}</Text>
            <Text style={styles.body}>{tc(model.body)}</Text>
            <Pressable style={styles.primaryAction}>
              <Text style={styles.primaryActionText}>{tc(model.action)}</Text>
            </Pressable>
          </View>

          <View style={styles.card}>
            {model.rows.map((row) => (
              <View key={row} style={styles.row}>
                <Text style={styles.rowText}>{tc(row)}</Text>
                <Text style={styles.rowArrow}>{">"}</Text>
              </View>
            ))}
          </View>

          <Link asChild href="/profile">
            <Pressable style={styles.secondaryAction}>
              <Text style={styles.secondaryActionText}>{tc("Back to Profile")}</Text>
            </Pressable>
          </Link>
        </ScrollView>
      </View>
    </View>
  );
}

function createProfileDetailScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
  viewport: {
    alignItems: "center",
    backgroundColor: colors.background,
    flex: 1,
  },
  phoneFrame: {
    backgroundColor: colors.background,
    flex: 1,
    maxWidth: mobileShellLayout.contentMaxWidth,
    width: "100%",
  },
  page: {
    gap: spacing.homeStackGap,
    paddingBottom: mobileShellLayout.bottomNavClearance,
    paddingHorizontal: mobileShellLayout.contentHorizontalPadding,
  },
  hero: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.lg,
    borderWidth: 1,
    gap: spacing.md,
    padding: spacing.lg,
  },
  kicker: {
    color: colors.primaryDark,
    fontSize: typography.caption,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  title: {
    color: colors.ink,
    fontSize: typography.headline,
    fontWeight: "700",
  },
  body: {
    color: colors.muted,
    fontSize: typography.body,
    lineHeight: 22,
  },
  primaryAction: {
    alignItems: "center",
    backgroundColor: colors.primary,
    borderRadius: radii.chip,
    justifyContent: "center",
    minHeight: 48,
  },
  primaryActionText: {
    color: colors.onPrimary,
    fontSize: typography.body,
    fontWeight: "700",
  },
  card: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.md,
    borderWidth: 1,
    overflow: "hidden",
  },
  row: {
    alignItems: "center",
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 52,
    paddingHorizontal: spacing.md,
  },
  rowText: {
    color: colors.ink,
    fontSize: typography.body,
    fontWeight: "800",
  },
  rowArrow: {
    color: colors.primaryDark,
    fontSize: typography.body,
    fontWeight: "700",
  },
  secondaryAction: {
    alignItems: "center",
    borderColor: colors.borderStrong,
    borderRadius: radii.chip,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 44,
  },
  secondaryActionText: {
    color: colors.accent,
    fontSize: typography.body,
    fontWeight: "700",
  },
});
}
