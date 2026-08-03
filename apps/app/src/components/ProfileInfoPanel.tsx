import { useEffect, useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import {
  AlertCircle as AlertIcon,
  CheckCircle2 as SuccessIcon,
  ChevronDown,
  Edit2 as EditIcon,
  Save as SaveIcon,
  WalletCards as WalletIcon,
} from "@mobile/theme/icons";
import { Link } from "expo-router";

import {
  resolveProfileDisplayName,
  resolveProfileEmail,
  resolveProfilePhone,
} from "@mobile/account/profileIdentity";
import {
  isMyCashbackLinkFlowAvailable,
  resolveLinkedMyCashbackAccounts,
} from "@mobile/account/myCashbackSurfaces";
import { socialLinkFailureCopy } from "@mobile/account/socialLinkOutcome";
import { useSocialLinks } from "@mobile/account/useSocialLinks";
import type { SocialLinkProvider } from "@mobile/auth/socialLinkClient";
import {
  formatProfileWalletAmountTHB,
  resolveProfileCashbackBreakdownRows,
  resolveProfileCashbackTotalTHB,
} from "@mobile/account/resolveProfileWalletAmount";
import { useLinkedMyCashbackAccountRows } from "@mobile/account/useLinkedMyCashbackAccountRows";
import {
  useLinkedMyCashbackAvailableTHB,
  useProfileWalletAmount,
} from "@mobile/account/useProfileWalletAmount";
import { BirthDateField } from "@mobile/components/BirthDateField";
import { ProfileHeroCard } from "@mobile/components/ProfileHeroCard";
import { getMobileEnv } from "@mobile/config/env";
import {
  ProfileSocialBrandIcon,
  type ProfileSocialBrand,
} from "@mobile/components/ProfileSocialBrandIcons";
import type { MobileSession } from "@mobile/auth/session";
import { haptics } from "@mobile/lib/haptics";
import {
  collectProfileSaveErrors,
  type ProfileEditableFields,
} from "@mobile/lib/profileSaveValidation";
import { useCopy } from "@mobile/i18n/useCopy";
import { useToast } from "@mobile/hooks/useToast";
import {
  mobileShellLayout,
  webProfileInfoCashbackCard,
} from "@mobile/design/webDesignParity";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";

// Re-export validators for CustomerProfileDetailScreen / existing test imports.
export {
  collectProfileSaveErrors,
  isValidBirthdate,
  isValidPassportId,
  type ProfileEditableFields,
} from "@mobile/lib/profileSaveValidation";

/**
 * Shared rich profile panel (web `ProfileInfo` parity). Renders, in order:
 * the `ProfileHeroCard` (avatar + name + User ID/invite copy), the cashback
 * breakdown card, and the editable personal-information section. Used by both
 * `/profile/info` (CustomerProfileDetailScreen) and `/profile` on desktop so the
 * two surfaces share one source and cannot drift.
 */
export function ProfileInfoPanel({ session }: { session: MobileSession }) {
  const [isEditing, setIsEditing] = useState(false);
  // `session` hydrates AFTER mount: useMobileSessionSnapshot starts at null and
  // fills in from an effect, and CustomerProfileDetailScreen renders this panel
  // ungated as `session={session ?? {}}`. So the first render always sees an
  // empty session and the real one arrives on a later render, WITHOUT a remount.
  // Anything seeded from a one-shot useState initializer therefore freezes at
  // its empty-session value forever — that was issue #411, where Link Email
  // showed a fixture (and then, once the fixture was removed, nothing at all).
  const resolvedUsername = resolveProfileDisplayName(session);
  const [username, setUsername] = useState(resolvedUsername);
  // Adopt the real name once the session lands. Keyed on the resolved value, not
  // on `isEditing`, so leaving edit mode never reverts what the user just typed.
  useEffect(() => {
    setUsername(resolvedUsername);
  }, [resolvedUsername]);
  const [idType, setIdType] = useState<"national" | "passport">("national");
  const [idNumber, setIdNumber] = useState("");
  const [address, setAddress] = useState("");
  const [country] = useState("");
  const [state] = useState("");
  const [city] = useState("");
  const [zip, setZip] = useState("");
  const [gender] = useState("");
  const [birthdate, setBirthdate] = useState("");
  // Baseline captured when entering edit — dirty/empty scope for #958 saves.
  const [editBaseline, setEditBaseline] = useState<ProfileEditableFields>({
    username: "",
    idType: "national",
    idNumber: "",
    address: "",
    zip: "",
    birthdate: "",
  });
  // Read-only display values — derived straight from the session on every render
  // rather than held in state, so they cannot get stuck on the pre-hydration
  // empty session (see the note above).
  const email = resolveProfileEmail(session);
  const phone = resolveProfilePhone(session);
  const [errors, setErrors] = useState<string[]>([]);
  const [successMsg, setSuccessMsg] = useState("");

  const validateAndSave = () => {
    setSuccessMsg("");
    const current: ProfileEditableFields = {
      username,
      idType,
      idNumber,
      address,
      zip,
      birthdate,
    };
    const nextErrors = collectProfileSaveErrors(current, editBaseline);

    if (nextErrors.length > 0) {
      setErrors(nextErrors);
      // Error haptic on the validation-rejection branch (cosmetic, never throws).
      void haptics.error();
      return;
    }

    setErrors([]);
    setSuccessMsg("Personal information updated successfully!");
    setIsEditing(false);
    // Success haptic on a clean save (cosmetic, never throws).
    void haptics.success();
  };

  return (
    <>
      <ProfileHeroCard session={session} />
      <ProfilePersonalInformationPanel
        address={address}
        birthdate={birthdate}
        city={city}
        country={country}
        email={email}
        errors={errors}
        gender={gender}
        idNumber={idNumber}
        idType={idType}
        isEditing={isEditing}
        onEditOrSave={() => {
          if (isEditing) {
            validateAndSave();
          } else {
            setEditBaseline({
              username,
              idType,
              idNumber,
              address,
              zip,
              birthdate,
            });
            setIsEditing(true);
            setSuccessMsg("");
          }
        }}
        phone={phone}
        setAddress={setAddress}
        setBirthdate={setBirthdate}
        setIdNumber={setIdNumber}
        setIdType={setIdType}
        setUsername={setUsername}
        setZip={setZip}
        state={state}
        successMsg={successMsg}
        username={username}
        zip={zip}
      />
      <ProfileMyCashbackSetupEntry />
      <ProfileSocialLinkSection />
    </>
  );
}

// Launch set matches auth: Apple / X stay dormant (founder 2026-07-12). Keep brand
// icons + types available for when those providers are re-enabled.
const PROFILE_SOCIAL_PROVIDERS: {
  brand: ProfileSocialBrand;
  label: string;
  provider: SocialLinkProvider;
}[] = [
  // #1225 — "Gmail" named the wrong thing: the provider is Google OAuth, and
  // linking grants a Google identity, not a mailbox.
  { brand: "google", label: "Link with Google", provider: "google" },
  { brand: "facebook", label: "Link with Facebook", provider: "facebook" },
  { brand: "line", label: "Link with Line", provider: "line" },
  { brand: "telegram", label: "Link with Telegram", provider: "telegram" },
];

/**
 * #1119 — prominent entry to MyCashBack Setup (full link/unlink UI lives there).
 */
function ProfileMyCashbackSetupEntry() {
  const styles = useThemedStyles(createProfileInfoPanelStyles);
  const tc = useCopy();
  const accountDataSource = getMobileEnv().accountDataSource;
  const liveLinkedAccounts = useLinkedMyCashbackAccountRows();
  const linkedAccounts = resolveLinkedMyCashbackAccounts(
    accountDataSource,
    [{ id: "mc-5678", masked: "***5678" }],
    liveLinkedAccounts,
  );
  if (
    !isMyCashbackLinkFlowAvailable(accountDataSource) &&
    linkedAccounts.length === 0
  ) {
    return null;
  }
  const statusLabel =
    linkedAccounts.length > 0 ? tc("Connected") : tc("Not linked yet");
  const statusDetail =
    linkedAccounts.length > 0
      ? linkedAccounts
          .map((account) => `MyCashBack ${account.masked}`)
          .join(", ")
      : tc("Recover your MyCashBack balance from any sign-in method.");

  return (
    <Link asChild href="/profile/mycashback">
      <Pressable
        accessibilityHint={tc("Open MyCashBack Setup")}
        accessibilityRole="link"
        style={styles.linkSectionCard}
      >
        <View style={styles.myCashbackHeaderRow}>
          <Text style={styles.myCashbackQuestion}>
            {tc("MyCashBack Setup")}
          </Text>
          <Text style={styles.myCashbackLinkCta}>{statusLabel}</Text>
        </View>
        <Text style={styles.myCashbackDescription}>{statusDetail}</Text>
      </Pressable>
    </Link>
  );
}

/**
 * "Link to your Social Media for Easy in One-click!" — one row per provider with the brand
 * mark + a green Link pill, or a Linked pill with Unlink once attached. 2-col on desktop.
 *
 * Linking runs the provider's own credential flow and then POSTs it to
 * `/auth/link/*` with the backend JWT (see `useSocialLinks`). In a fixtures build
 * — or on native, where none of the three credential flows exist yet — the rows
 * keep the web demo's coming-soon toast rather than offering a button that
 * cannot work.
 */
function ProfileSocialLinkSection() {
  const styles = useThemedStyles(createProfileInfoPanelStyles);
  const tc = useCopy();
  const toast = useToast();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const { busyProvider, isSupported, link, state, unlink } = useSocialLinks();

  const handlePress = async (provider: SocialLinkProvider) => {
    if (!isSupported) {
      toast.show(
        `${tc("This sign-in method is not available yet.")} ${tc("Try another option or check back later.")}`,
      );
      return;
    }
    if (busyProvider) {
      return;
    }

    const outcome = state.links[provider]
      ? await unlink(provider)
      : await link(provider);

    if (outcome.status === "linked") {
      toast.show(tc("Account linked."));
      void haptics.success();
      return;
    }
    if (outcome.status === "unlinked") {
      toast.show(tc("Account unlinked."));
      void haptics.success();
      return;
    }
    // "cancelled" (member closed the popup) and "redirecting" (LINE handoff in
    // flight) are both non-events — a toast for either would read as a failure.
    if (outcome.status === "failed") {
      toast.show(tc(socialLinkFailureCopy[outcome.code]));
      void haptics.error();
    }
  };

  return (
    <View style={styles.linkSectionCard}>
      <Text style={styles.socialHeading}>
        {tc("Link your accounts for one-click sign-in")}
      </Text>
      <View style={styles.socialGrid}>
        {PROFILE_SOCIAL_PROVIDERS.map((provider) => {
          const isLinked = state.links[provider.provider];
          const isBusy = busyProvider === provider.provider;
          // A provider that IS the account's only (or primary) sign-in method
          // reports can_unlink: false — showing Unlink there would offer a
          // lockout the API is going to refuse anyway.
          const canUnlink = state.canUnlink[provider.provider];
          return (
            <View
              key={provider.brand}
              style={[
                styles.socialRow,
                isDesktop ? styles.socialRowDesktop : null,
              ]}
            >
              <View style={styles.socialRowLeft}>
                <ProfileSocialBrandIcon brand={provider.brand} />
                <Text numberOfLines={1} style={styles.socialRowLabel}>
                  {tc(provider.label)}
                </Text>
              </View>
              {isLinked ? (
                <View style={styles.linkedAccountActions}>
                  <View style={styles.linkedPill}>
                    <Text style={styles.linkedPillText}>{tc("Linked")}</Text>
                  </View>
                  {canUnlink ? (
                    <Pressable
                      accessibilityLabel={`${tc("Unlink")} ${tc(provider.label)}`}
                      accessibilityRole="button"
                      disabled={isBusy}
                      hitSlop={8}
                      onPress={() => void handlePress(provider.provider)}
                      style={styles.unlinkButton}
                    >
                      <Text style={styles.unlinkText}>
                        {isBusy ? tc("Unlinking…") : tc("Unlink")}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : (
                <Pressable
                  accessibilityLabel={tc(provider.label)}
                  accessibilityRole="button"
                  disabled={isBusy}
                  onPress={() => void handlePress(provider.provider)}
                  style={[
                    styles.socialLinkButton,
                    isBusy ? styles.socialLinkButtonBusy : null,
                  ]}
                >
                  <Text style={styles.socialLinkButtonText}>
                    {isBusy ? tc("Linking…") : tc("Link")}
                  </Text>
                </Pressable>
              )}
            </View>
          );
        })}
      </View>
    </View>
  );
}

const MYCASHBACK_WITHDRAWAL_CONDITIONS = [
  "Have at least 50 THB available in GoGoCash.",
  "Withdraw at least 25 THB from each balance; the MyCashback amount cannot exceed the GoGoCash amount.",
  "The available GoGoCash balance must cover the MyCashback amount, and the GoGoCash withdrawal must cover the fee.",
] as const;

/**
 * #1158 — financial frame lives on MyCashBack Setup (not Personal Information).
 * CustomerMyCashbackSetupScreen renders this card only for a linked account, so
 * the conditions notice cannot imply MyCashback access to an unlinked member.
 */
export function ProfileCashbackSummaryCard() {
  const styles = useThemedStyles(createProfileInfoPanelStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const { width } = useWindowDimensions();
  const isCompact = width < 560;

  // Field bug 2026-07-10: this card rendered the fixture "3,180.24 THB
  // AVAILABLE TO WITHDRAW" (and a fixture source breakdown) on a LIVE account
  // whose real balance was 0.00. Backend mode renders the same live wallet
  // resource the header/Wallet screen use; the breakdown hides until a real
  // per-source endpoint exists. Fixtures mode keeps design parity untouched.
  const accountDataSource = getMobileEnv().accountDataSource;
  const { amount: liveAmount, netAmountTHB } = useProfileWalletAmount();
  // POST /withdraw/check carries GoGoCash money only — `checkWithdraw` has no
  // MyCashback in it. A member linked by scripts/backfill-mycashback-links.ts has
  // withdrawable MyCashback that this card showed nowhere until it was summed in
  // from POST /withdraw/check-my-cashback.
  const linkedMyCashbackTHB = useLinkedMyCashbackAvailableTHB();
  const liveTotalAmount =
    netAmountTHB === null || linkedMyCashbackTHB === null
      ? // No numeric GoGoCash figure (payload fell back to session.wallet), or
        // nothing linked — keep exactly the previous behaviour rather than
        // partially summing.
        liveAmount
      : formatProfileWalletAmountTHB(
          resolveProfileCashbackTotalTHB(netAmountTHB, linkedMyCashbackTHB),
        );
  const availableAmount =
    accountDataSource === "backend"
      ? liveTotalAmount
      : webProfileInfoCashbackCard.amount;
  const breakdownRows = resolveProfileCashbackBreakdownRows(
    accountDataSource,
    webProfileInfoCashbackCard.rows,
    netAmountTHB === null
      ? undefined
      : { gogocashTHB: netAmountTHB, linkedMyCashbackTHB },
  );

  const withdrawButton = (
    <Link asChild href="/withdraw">
      <Pressable
        style={StyleSheet.flatten([
          styles.profileCashbackWithdrawButton,
          isCompact ? styles.profileCashbackWithdrawButtonCompact : null,
        ])}
      >
        <Text style={styles.profileCashbackWithdrawText}>
          {tc(webProfileInfoCashbackCard.actionLabel)}
        </Text>
      </Pressable>
    </Link>
  );

  return (
    <View style={styles.profileCashbackCard}>
      <View
        style={[
          styles.profileCashbackTop,
          isCompact ? styles.profileCashbackTopCompact : null,
        ]}
      >
        <View
          style={styles.profileCashbackConditionsNotice}
          testID="mycashback-withdrawal-conditions"
        >
          <View style={styles.profileCashbackConditionsHeader}>
            <AlertIcon color={colors.accent} size={20} />
            <Text style={styles.profileCashbackConditionsTitle}>
              {tc("MyCashback withdrawal conditions")}
            </Text>
          </View>
          {MYCASHBACK_WITHDRAWAL_CONDITIONS.map((condition) => (
            <Text key={condition} style={styles.profileCashbackConditionsLine}>
              • {tc(condition)}
            </Text>
          ))}
        </View>
        <View
          style={[
            styles.profileCashbackHeader,
            isCompact ? styles.profileCashbackHeaderCompact : null,
          ]}
        >
          <View style={styles.profileCashbackHeaderMain}>
            <View style={styles.profileCashbackIconBubble}>
              <WalletIcon
                color={colors.primaryDark}
                size={22}
                strokeWidth={typography.iconStrokeWidth}
              />
            </View>
            <View style={styles.profileCashbackTitleCopy}>
              <Text style={styles.profileCashbackTitle}>
                {tc(webProfileInfoCashbackCard.title)}
              </Text>
              {!isCompact ? (
                <Text style={styles.profileCashbackHint}>
                  {tc(webProfileInfoCashbackCard.hint)}
                </Text>
              ) : null}
            </View>
            {!isCompact ? withdrawButton : null}
          </View>
          {isCompact ? (
            <>
              <Text style={styles.profileCashbackHint}>
                {tc(webProfileInfoCashbackCard.hint)}
              </Text>
              {withdrawButton}
            </>
          ) : null}
        </View>
        <View
          accessibilityLabel={tc("AVAILABLE TO WITHDRAW")}
          style={[
            styles.profileCashbackAvailableBox,
            isCompact ? styles.profileCashbackAvailableBoxCompact : null,
          ]}
        >
          <Text style={styles.profileCashbackAvailableLabel}>
            {tc(webProfileInfoCashbackCard.availableLabel)}
          </Text>
          <View style={styles.profileCashbackAvailableAmountRow}>
            <Text
              style={[
                styles.profileCashbackAvailableAmount,
                isCompact ? styles.profileCashbackAvailableAmountCompact : null,
              ]}
            >
              {availableAmount}
            </Text>
            <Text style={styles.profileCashbackCurrencyPill}>
              {webProfileInfoCashbackCard.currency}
            </Text>
          </View>
        </View>
      </View>
      {breakdownRows.length === 0 ? null : (
        <View style={styles.profileCashbackBreakdown}>
          <Text style={styles.profileCashbackBreakdownTitle}>
            {tc(webProfileInfoCashbackCard.breakdownTitle)}
          </Text>
          {breakdownRows.map((row) => (
            <View key={row.label} style={styles.profileCashbackBreakdownRow}>
              <View style={styles.profileCashbackBreakdownCopy}>
                <Text style={styles.profileCashbackBreakdownLabel}>
                  {tc(row.label)}
                </Text>
                <Text style={styles.profileCashbackBreakdownSubtitle}>
                  {tc(row.subtitle)}
                </Text>
              </View>
              <View style={styles.profileCashbackBreakdownAmountWrap}>
                <Text style={styles.profileCashbackBreakdownAmount}>
                  {row.amount}
                </Text>
                <Text style={styles.profileCashbackBreakdownCurrency}>
                  {webProfileInfoCashbackCard.currency}
                </Text>
              </View>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

function ProfilePersonalInformationPanel({
  address,
  birthdate,
  city,
  country,
  email,
  errors,
  gender,
  idNumber,
  idType,
  isEditing,
  onEditOrSave,
  phone,
  setAddress,
  setBirthdate,
  setIdNumber,
  setIdType,
  setUsername,
  setZip,
  state,
  successMsg,
  username,
  zip,
}: {
  address: string;
  birthdate: string;
  city: string;
  country: string;
  email: string;
  errors: readonly string[];
  gender: string;
  idNumber: string;
  idType: "national" | "passport";
  isEditing: boolean;
  onEditOrSave: () => void;
  phone: string;
  setAddress: (value: string) => void;
  setBirthdate: (value: string) => void;
  setIdNumber: (value: string) => void;
  setIdType: (value: "national" | "passport") => void;
  setUsername: (value: string) => void;
  setZip: (value: string) => void;
  state: string;
  successMsg: string;
  username: string;
  zip: string;
}) {
  const styles = useThemedStyles(createProfileInfoPanelStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const cellStyle = isDesktop ? styles.gridCellHalf : styles.gridCellFull;
  const [focusedField, setFocusedField] = useState<string | null>(null);

  return (
    <View style={styles.personalInfoPanel}>
      <View style={styles.headerRow}>
        <Text style={styles.infoTitle}>{tc("Personal Information")}</Text>
        <Pressable
          onPress={onEditOrSave}
          style={[
            styles.editBtn,
            isEditing ? styles.saveBtnActive : styles.editBtnActive,
          ]}
        >
          <Text
            style={[
              styles.editBtnText,
              isEditing ? styles.saveBtnTextActive : styles.editBtnTextActive,
            ]}
          >
            {isEditing ? tc("Save") : tc("Edit")}
          </Text>
          {isEditing ? (
            <SaveIcon color={colors.white} size={14} />
          ) : (
            <EditIcon color={colors.primary} size={14} />
          )}
        </Pressable>
      </View>

      {errors.length > 0 ? (
        <View style={styles.errorBanner}>
          <AlertIcon color={colors.danger} size={18} />
          <View style={styles.errorContent}>
            {errors.map((error) => (
              <Text key={error} style={styles.errorText}>
                {"- "}
                {tc(error)}
              </Text>
            ))}
          </View>
        </View>
      ) : null}

      {successMsg ? (
        <View style={styles.successBanner}>
          <SuccessIcon color={colors.primaryDark} size={18} />
          <Text style={styles.successText}>{tc(successMsg)}</Text>
        </View>
      ) : null}

      <View style={styles.formCard}>
        {/* #1339 — default is VIEW mode: plain read-only rows. Input-box styling
            before tapping Edit made the section look editable and confused
            members, even though `editable={isEditing}` already blocked typing.
            The edit branch below keeps the original controls and validation. */}
        {isEditing ? (
          <>
            {/* Name — placeholder-only input, no label, no icon */}
            <View
              style={[
                styles.inputBox,
                focusedField === "name" ? styles.inputBoxFocused : null,
              ]}
            >
              <TextInput
                editable={isEditing}
                onBlur={() => setFocusedField(null)}
                onChangeText={setUsername}
                onFocus={() => setFocusedField("name")}
                placeholder={tc("Name")}
                placeholderTextColor={colors.muted}
                style={styles.textInput}
                value={username}
              />
            </View>

            {/* National ID / Passport ID radio row */}
            <View style={styles.idTypeRow}>
              <Pressable
                disabled={!isEditing}
                onPress={() => setIdType("national")}
                style={styles.idTypeBtn}
              >
                <View
                  style={[
                    styles.radioOuter,
                    idType === "national" && styles.radioOuterActive,
                  ]}
                >
                  {idType === "national" ? (
                    <View style={styles.radioInner} />
                  ) : null}
                </View>
                <Text style={styles.idTypeBtnText}>{tc("National ID")}</Text>
              </Pressable>
              <Pressable
                disabled={!isEditing}
                onPress={() => setIdType("passport")}
                style={styles.idTypeBtn}
              >
                <View
                  style={[
                    styles.radioOuter,
                    idType === "passport" && styles.radioOuterActive,
                  ]}
                >
                  {idType === "passport" ? (
                    <View style={styles.radioInner} />
                  ) : null}
                </View>
                <Text style={styles.idTypeBtnText}>{tc("Passport ID")}</Text>
              </Pressable>
            </View>

            {/* Citizen or Passport ID — placeholder-only input */}
            <View
              style={[
                styles.inputBox,
                focusedField === "id" ? styles.inputBoxFocused : null,
              ]}
            >
              <TextInput
                editable={isEditing}
                onBlur={() => setFocusedField(null)}
                onChangeText={setIdNumber}
                onFocus={() => setFocusedField("id")}
                placeholder={tc("Citizen or Passport ID")}
                placeholderTextColor={colors.muted}
                style={styles.textInput}
                value={idNumber}
              />
            </View>

            {/* Legal Address — placeholder-only input */}
            <View
              style={[
                styles.inputBox,
                focusedField === "address" ? styles.inputBoxFocused : null,
              ]}
            >
              <TextInput
                editable={isEditing}
                onBlur={() => setFocusedField(null)}
                onChangeText={setAddress}
                onFocus={() => setFocusedField("address")}
                placeholder={tc("Legal Address")}
                placeholderTextColor={colors.muted}
                style={styles.textInput}
                value={address}
              />
            </View>

            {/* Country & region grouped box */}
            <View style={styles.regionSection}>
              <Text style={styles.regionHeading}>{tc("Country & region")}</Text>
              <View style={styles.regionBox}>
                <View style={styles.regionGrid}>
                  <View style={[styles.regionCell, cellStyle]}>
                    <Text style={styles.regionLabel}>{tc("Country")}</Text>
                    <ProfileDropdownDisplay
                      placeholder={tc("Country")}
                      value={country}
                    />
                  </View>
                  <View style={[styles.regionCell, cellStyle]}>
                    <Text style={styles.regionLabel}>{tc("State")}</Text>
                    <ProfileDropdownDisplay
                      placeholder={tc("State")}
                      value={state}
                    />
                  </View>
                  <View style={[styles.regionCell, cellStyle]}>
                    <Text style={styles.regionLabel}>{tc("City")}</Text>
                    <ProfileDropdownDisplay
                      placeholder={tc("City")}
                      value={city}
                    />
                  </View>
                  <View style={[styles.regionCell, cellStyle]}>
                    <Text style={styles.regionLabel}>{tc("Zip Code")}</Text>
                    <View
                      style={[
                        styles.inputBox,
                        focusedField === "zip" ? styles.inputBoxFocused : null,
                      ]}
                    >
                      <TextInput
                        editable={isEditing}
                        onBlur={() => setFocusedField(null)}
                        onChangeText={setZip}
                        onFocus={() => setFocusedField("zip")}
                        placeholder={tc("Zip Code")}
                        placeholderTextColor={colors.muted}
                        style={styles.textInput}
                        value={zip}
                      />
                    </View>
                  </View>
                </View>
              </View>
            </View>

            {/* Link Email / Link Phone Number */}
            <View style={styles.linkGrid}>
              <View style={[styles.linkCell, cellStyle]}>
                <Link asChild href="/profile/info">
                  <Text style={styles.linkText}>{tc("Link Email")}</Text>
                </Link>
                <View style={styles.inputBox}>
                  <TextInput
                    editable={false}
                    placeholder={tc("Email")}
                    placeholderTextColor={colors.muted}
                    style={styles.textInput}
                    value={email}
                  />
                </View>
              </View>
              <View style={[styles.linkCell, cellStyle]}>
                <Link asChild href="/profile/verify-phone">
                  <Text style={styles.linkText}>{tc("Link Phone Number")}</Text>
                </Link>
                <View style={styles.inputBox}>
                  <TextInput
                    editable={false}
                    placeholder={tc("Phone Number")}
                    placeholderTextColor={colors.muted}
                    style={styles.textInput}
                    value={phone}
                  />
                </View>
              </View>
            </View>

            {/* Gender / Birthdate */}
            <View style={styles.linkGrid}>
              <View style={cellStyle}>
                <ProfileDropdownDisplay
                  placeholder={tc("Gender (Optional)")}
                  value={gender}
                />
              </View>
              <View style={cellStyle}>
                <View
                  style={[
                    styles.inputBox,
                    focusedField === "birthdate"
                      ? styles.inputBoxFocused
                      : null,
                  ]}
                >
                  <BirthDateField
                    accessibilityLabel={tc("Birthdate")}
                    editable={isEditing}
                    onBlur={() => setFocusedField(null)}
                    onChange={setBirthdate}
                    onFocus={() => setFocusedField("birthdate")}
                    value={birthdate}
                  />
                </View>
              </View>
            </View>
          </>
        ) : (
          <View style={styles.readOnlyList} testID="personal-information-view">
            <ProfileReadOnlyRow label={tc("Name")} value={username} />
            <ProfileReadOnlyRow
              label={tc("ID type")}
              value={
                idType === "passport" ? tc("Passport ID") : tc("National ID")
              }
            />
            <ProfileReadOnlyRow
              label={tc("Citizen or Passport ID")}
              value={idNumber}
            />
            <ProfileReadOnlyRow label={tc("Legal Address")} value={address} />
            <ProfileReadOnlyRow label={tc("Country")} value={country} />
            <ProfileReadOnlyRow label={tc("State")} value={state} />
            <ProfileReadOnlyRow label={tc("City")} value={city} />
            <ProfileReadOnlyRow label={tc("Zip Code")} value={zip} />

            {/* Linking stays reachable in view mode — it is navigation, not editing. */}
            <View style={styles.readOnlyRow}>
              <Link asChild href="/profile/info">
                <Text style={styles.linkText}>{tc("Link Email")}</Text>
              </Link>
              <Text
                style={email ? styles.readOnlyValue : styles.readOnlyValueEmpty}
              >
                {email || tc("Not provided")}
              </Text>
            </View>
            <View style={styles.readOnlyRow}>
              <Link asChild href="/profile/verify-phone">
                <Text style={styles.linkText}>{tc("Link Phone Number")}</Text>
              </Link>
              <Text
                style={phone ? styles.readOnlyValue : styles.readOnlyValueEmpty}
              >
                {phone || tc("Not provided")}
              </Text>
            </View>

            <ProfileReadOnlyRow label={tc("Gender")} value={gender} />
            <ProfileReadOnlyRow label={tc("Birthdate")} value={birthdate} />
          </View>
        )}

        <Text style={styles.privacyDisclaimer}>
          {tc(
            "We use this information only to verify your identity and process withdrawals, as described in our Privacy Notice.",
          )}
        </Text>
      </View>
    </View>
  );
}

/**
 * #1339 — read-only presentation for Personal Information before Edit.
 *
 * Deliberately borderless and label-above-value: the reported confusion was
 * that input-box chrome READS as editable, so disabling the control was not
 * enough. Anything that looks like a form field belongs in the edit branch.
 */
function ProfileReadOnlyRow({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  const styles = useThemedStyles(createProfileInfoPanelStyles);
  const tc = useCopy();
  return (
    <View style={styles.readOnlyRow}>
      <Text style={styles.readOnlyLabel}>{label}</Text>
      <Text style={value ? styles.readOnlyValue : styles.readOnlyValueEmpty}>
        {value || tc("Not provided")}
      </Text>
    </View>
  );
}

function ProfileDropdownDisplay({
  placeholder,
  value,
}: {
  placeholder: string;
  value: string;
}) {
  const styles = useThemedStyles(createProfileInfoPanelStyles);
  const { colors } = useTheme();
  return (
    <View style={styles.dropdownBox}>
      <Text style={value ? styles.dropdownValue : styles.dropdownPlaceholder}>
        {value || placeholder}
      </Text>
      <ChevronDown color={colors.muted} size={20} />
    </View>
  );
}

function createProfileInfoPanelStyles(colors: ThemeColors) {
  return StyleSheet.create({
    profileCashbackCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 24,
      borderWidth: 1,
      overflow: "hidden",
    },
    profileCashbackConditionsNotice: {
      backgroundColor: pickThemed(colors, "#FFF8E1", colors.primarySoft),
      borderColor: pickThemed(colors, "#F4C95D", colors.primary),
      borderRadius: 16,
      borderWidth: 1,
      gap: 6,
      padding: spacing.md,
    },
    profileCashbackConditionsHeader: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.sm,
    },
    profileCashbackConditionsTitle: {
      color: colors.accent,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
      lineHeight: 21,
      minWidth: 0,
    },
    profileCashbackConditionsLine: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 19,
      paddingLeft: 28,
    },
    profileCashbackTop: {
      backgroundColor: pickThemed(colors, "#F3FCF9", colors.primarySoft),
      borderBottomColor: pickThemed(colors, "#E8F5EF", colors.border),
      borderBottomWidth: 1,
      gap: spacing.lg,
      padding: spacing.lg,
    },
    profileCashbackTopCompact: {
      gap: spacing.md,
      padding: spacing.md,
    },
    profileCashbackHeader: {
      gap: spacing.md,
    },
    profileCashbackHeaderCompact: {
      gap: spacing.sm,
    },
    profileCashbackHeaderMain: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.md,
    },
    profileCashbackIconBubble: {
      alignItems: "center",
      backgroundColor: pickThemed(
        colors,
        "rgba(255,255,255,0.82)",
        colors.card,
      ),
      borderColor: pickThemed(colors, "#D1FAE5", colors.border),
      borderRadius: 16,
      borderWidth: 1,
      boxShadow: "0 2px 8px rgba(16,53,34,0.08)",
      height: 42,
      justifyContent: "center",
      width: 42,
    },
    profileCashbackTitleCopy: {
      flex: 1,
      gap: 6,
      minWidth: 0,
    },
    profileCashbackTitle: {
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: 18,
      fontWeight: "600",
    },
    profileCashbackHint: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 14,
      lineHeight: 20,
    },
    profileCashbackWithdrawButton: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      flexShrink: 0,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: 22,
    },
    profileCashbackWithdrawButtonCompact: {
      alignSelf: "stretch",
      width: "100%",
    },
    profileCashbackWithdrawText: {
      color: colors.white,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "500",
    },
    profileCashbackAvailableBox: {
      backgroundColor: pickThemed(colors, "rgba(255,255,255,0.9)", colors.card),
      borderColor: pickThemed(colors, "rgba(209,250,229,0.8)", colors.border),
      borderRadius: 16,
      borderWidth: 1,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.md,
    },
    profileCashbackAvailableBoxCompact: {
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.sm,
    },
    profileCashbackAvailableLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 12,
      fontWeight: "700",
    },
    profileCashbackAvailableAmountRow: {
      alignItems: "baseline",
      flexDirection: "row",
      gap: spacing.sm,
      marginTop: 4,
    },
    profileCashbackAvailableAmount: {
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: 34,
      fontWeight: "600",
      letterSpacing: 0,
    },
    profileCashbackAvailableAmountCompact: {
      fontSize: 28,
      lineHeight: 32,
    },
    profileCashbackCurrencyPill: {
      backgroundColor: pickThemed(colors, "#E7F8EE", colors.primarySoft),
      borderRadius: radii.chip,
      color: pickThemed(colors, "#0F5132", colors.accent),
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "600",
      overflow: "hidden",
      paddingHorizontal: 10,
      paddingVertical: 3,
    },
    profileCashbackBreakdown: {
      gap: spacing.sm,
      padding: spacing.lg,
    },
    profileCashbackBreakdownTitle: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 12,
      fontWeight: "700",
    },
    profileCashbackBreakdownRow: {
      alignItems: "center",
      backgroundColor: colors.fieldMuted,
      borderColor: colors.border,
      borderRadius: 16,
      borderWidth: 1,
      flexDirection: "row",
      gap: spacing.md,
      justifyContent: "space-between",
      paddingHorizontal: spacing.md,
      paddingVertical: 14,
    },
    profileCashbackBreakdownCopy: {
      flex: 1,
      gap: 4,
      minWidth: 0,
    },
    profileCashbackBreakdownLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "500",
    },
    profileCashbackBreakdownSubtitle: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 12,
    },
    profileCashbackBreakdownAmountWrap: {
      alignItems: "flex-end",
    },
    profileCashbackBreakdownAmount: {
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: 16,
      fontWeight: "600",
    },
    profileCashbackBreakdownCurrency: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 12,
    },
    personalInfoPanel: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 24,
      borderWidth: 1,
      gap: spacing.lg,
      padding: spacing.lg,
    },
    // --- MyCashBack link + social link sections (web ProfileDesktopPersonalPanel parity) ---
    linkSectionCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 24,
      borderWidth: 1,
      gap: spacing.md,
      padding: spacing.lg,
    },
    myCashbackHeaderRow: {
      alignItems: "center",
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 12,
      justifyContent: "space-between",
    },
    myCashbackQuestion: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 16,
      fontWeight: "500",
      minWidth: 220,
    },
    myCashbackLinkCta: {
      color: colors.link,
      fontFamily: typography.family,
      fontSize: 16,
      fontWeight: "500",
      textDecorationLine: "underline",
    },
    myCashbackDescription: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 14,
      lineHeight: 21,
    },
    linkedAccountRow: {
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "column",
      gap: spacing.sm,
      minHeight: 56,
      paddingHorizontal: 16,
      paddingVertical: 12,
    },
    linkedAccountInfo: {
      alignItems: "center",
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 8,
      minWidth: 0,
    },
    linkedAccountName: {
      color: colors.ink,
      flexShrink: 0,
      fontFamily: typography.family,
      fontSize: 16,
      fontWeight: "600",
    },
    linkedAccountMasked: {
      color: colors.muted,
      flexShrink: 1,
      fontFamily: typography.family,
      fontSize: 16,
      fontVariant: ["tabular-nums"],
      fontWeight: "500",
      minWidth: 0,
    },
    linkedAccountActions: {
      // #1225 — no alignSelf: "flex-end". It bottom-aligned this group inside the
      // 48px row while the unlinked rows' Link pill centred, so linked providers
      // visibly sat lower than their neighbours. The row's alignItems governs.
      alignItems: "center",
      flexDirection: "row",
      flexShrink: 0,
      gap: 8,
    },
    // #1225 — status, not a CTA. This used to be the same solid `colors.primary`
    // pill as the Link button, so a state and an action were indistinguishable
    // apart from the word inside them.
    linkedPill: {
      backgroundColor: colors.primarySoft,
      borderRadius: radii.chip,
      paddingHorizontal: 12,
      paddingVertical: 6,
    },
    linkedPillText: {
      // Neutral ink, not primaryDark: on the light `primarySoft` (#D8F8EF) tint
      // #00AA80 lands at 2.63:1, under the 4.5:1 AA floor for 13px text. The tint
      // itself carries the "linked" semantic; ink passes in both themes (9.9:1
      // light, 9.7:1 dark).
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
    },
    // #1225 — a real secondary control. Was `colors.link` + underline, i.e. a
    // stray blue hyperlink beside a green pill, sharing its colour with the
    // unrelated `Connected` link on the MyCashBack card above.
    unlinkButton: {
      alignItems: "center",
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: 32,
      // Web: suppress the orange UA focus outline; the border carries the affordance.
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingHorizontal: 12,
    },
    unlinkText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 12,
      fontWeight: "600",
    },
    socialHeading: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 20,
      fontWeight: "500",
    },
    socialGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 8,
    },
    socialRow: {
      alignItems: "center",
      backgroundColor: colors.field,
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: 48,
      paddingLeft: 12,
      paddingRight: 8,
      width: "100%",
    },
    // #1225 — was a hardcoded `width: "48%"` inside a `gap: 8` container, which
    // left a ragged ~4% + 8px gutter matching no spacing token and stopped the
    // pair filling the card. Basis 50% minus half the gap, then grow to fill.
    socialRowDesktop: {
      flexBasis: "48%",
      flexGrow: 1,
      // Overrides socialRow's `width: "100%"`, which would otherwise force one row
      // per line. No calc() here — Yoga on native does not parse it.
      width: "auto",
    },
    socialRowLeft: {
      alignItems: "center",
      flex: 1,
      flexDirection: "row",
      gap: 12,
      minWidth: 0,
    },
    socialRowLabel: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "500",
    },
    socialLinkButton: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 32,
      // Web: suppress the orange UA focus outline; the green pill conveys the action.
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingHorizontal: 18,
    },
    // Mid-flight: the pill stays in place (no layout shift) and reads as inactive
    // while the provider popup / API call is outstanding.
    socialLinkButtonBusy: {
      opacity: 0.6,
    },
    socialLinkButtonText: {
      color: colors.white,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
    },
    headerRow: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: 42,
    },
    infoTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 24,
      fontWeight: "500",
    },
    editBtn: {
      alignItems: "center",
      borderRadius: radii.chip,
      flexDirection: "row",
      gap: 6,
      height: 32,
      justifyContent: "center",
      paddingHorizontal: 16,
    },
    editBtnActive: {
      backgroundColor: "transparent",
      borderColor: colors.primary,
      borderWidth: 1,
    },
    saveBtnActive: {
      backgroundColor: colors.primaryDark,
    },
    editBtnText: {
      fontFamily: typography.family,
      fontSize: 12,
    },
    editBtnTextActive: {
      color: colors.primary,
      fontWeight: "500",
    },
    saveBtnTextActive: {
      color: colors.white,
      fontWeight: "600",
    },
    formCard: {
      gap: spacing.lg,
    },
    inputBox: {
      alignItems: "center",
      backgroundColor: colors.field,
      borderColor: colors.border,
      borderRadius: 16,
      borderWidth: 1,
      flexDirection: "row",
      minHeight: 56,
      // Clip to the radius so the rounded corners don't rasterize "horns" under the focus layer.
      overflow: "hidden",
      paddingHorizontal: 16,
    },
    inputBoxFocused: {
      // Focus highlights the rounded wrapper (web parity) — the green border follows the box,
      // instead of a phantom border on the square inner <TextInput>.
      borderColor: colors.primary,
    },
    textInput: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 16,
      minHeight: 52,
      outlineColor: "transparent",
      outlineWidth: 0,
    },
    idTypeRow: {
      flexDirection: "row",
      gap: 40,
    },
    idTypeBtn: {
      alignItems: "center",
      flexDirection: "row",
      gap: 8,
      minHeight: 28,
    },
    radioOuter: {
      alignItems: "center",
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      height: 20,
      justifyContent: "center",
      width: 20,
    },
    radioOuterActive: {
      borderColor: colors.primaryDark,
    },
    radioInner: {
      backgroundColor: colors.primaryDark,
      borderRadius: radii.chip,
      height: 12,
      width: 12,
    },
    idTypeBtnText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 16,
    },
    regionSection: {
      gap: 12,
    },
    regionHeading: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 16,
      fontWeight: "600",
    },
    regionBox: {
      backgroundColor: colors.fieldMuted,
      borderColor: colors.border,
      borderRadius: 16,
      borderWidth: 1,
      padding: 16,
    },
    regionGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      columnGap: spacing.lg,
      rowGap: spacing.lg,
    },
    regionCell: {
      gap: 6,
      minWidth: 0,
    },
    gridCellFull: {
      width: "100%",
    },
    gridCellHalf: {
      flexBasis: 0,
      flexGrow: 1,
      minWidth: 0,
    },
    regionLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "500",
    },
    dropdownBox: {
      alignItems: "center",
      backgroundColor: colors.field,
      borderColor: colors.border,
      borderRadius: 16,
      borderWidth: 1,
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: 56,
      // Clip to the radius (same fix as inputBox) so rounded corners render cleanly.
      overflow: "hidden",
      paddingHorizontal: 16,
    },
    dropdownValue: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 16,
    },
    dropdownPlaceholder: {
      color: colors.muted,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 16,
    },
    linkGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      columnGap: spacing.md,
      rowGap: spacing.md,
    },
    linkCell: {
      gap: 4,
    },
    linkText: {
      color: colors.link,
      fontFamily: typography.family,
      fontSize: 14,
      textAlign: "right",
    },
    readOnlyList: {
      gap: 14,
    },
    readOnlyRow: {
      gap: 4,
    },
    readOnlyLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 18,
    },
    readOnlyValue: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 16,
      lineHeight: 22,
    },
    readOnlyValueEmpty: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 16,
      lineHeight: 22,
    },
    privacyDisclaimer: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 14,
      lineHeight: 20,
    },
    errorBanner: {
      backgroundColor: "rgba(205,13,13,0.06)",
      borderColor: "rgba(205,13,13,0.2)",
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: 12,
      padding: spacing.md,
    },
    errorContent: {
      flex: 1,
      gap: 4,
    },
    errorText: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "500",
    },
    successBanner: {
      alignItems: "center",
      backgroundColor: "rgba(0,170,128,0.06)",
      borderColor: "rgba(0,170,128,0.2)",
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: 12,
      padding: spacing.md,
    },
    successText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "600",
    },
  });
}
