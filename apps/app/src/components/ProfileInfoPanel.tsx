import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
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
import {
  mobileSessionMatchesIdentity,
  resolveMobileSessionIdentity,
  type MobileSession,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { haptics } from "@mobile/lib/haptics";
import { collectProfileSaveErrors } from "@mobile/lib/profileSaveValidation";
import { useCopy } from "@mobile/i18n/useCopy";
import { minimumTapTargetStyle } from "@mobile/theme/tapTarget";
import { useToast } from "@mobile/hooks/useToast";
import { persistProfileUpdate } from "@mobile/account/persistProfileUpdate";
import {
  emptyProfileFormValues,
  mapUserProfileToProfileFormValues,
  resolveOwnedProfileFormValues,
  type ProfileResourceSnapshot,
} from "@mobile/account/profileFormHydration";
import {
  cancelCustomerProfileQueriesForIdentity,
  invalidateCustomerProfileQueriesForIdentity,
  setCustomerProfileQueryData,
} from "@mobile/account/invalidateCustomerProfileQueries";
import {
  buildProfileUpdatePayload,
  type ProfileFormValues,
} from "@mobile/account/profileUpdatePayload";
import { lookupThaiPostcode } from "@mobile/data/thaiPostalLookup";
import {
  mobileShellLayout,
  webAuthPage,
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
 * How long the "updated successfully" confirmation stays on screen.
 *
 * Long enough to read at an unhurried pace, short enough that it is gone before
 * the member moves on to something else on the page.
 */
const SUCCESS_BANNER_VISIBLE_MS = 4_000;

/**
 * Shared rich profile panel (web `ProfileInfo` parity). Renders, in order:
 * the `ProfileHeroCard` (avatar + name + User ID/invite copy), the cashback
 * breakdown card, and the editable personal-information section. Used by both
 * `/profile/info` (CustomerProfileDetailScreen) and `/profile` on desktop so the
 * two surfaces share one source and cannot drift.
 */
export function ProfileInfoPanel({
  profileResource,
  session,
}: {
  profileResource?: ProfileResourceSnapshot;
  session: MobileSession;
}) {
  const queryClient = useQueryClient();
  const [isEditing, setIsEditing] = useState(false);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const saveGenerationRef = useRef(0);
  // `session` hydrates AFTER mount: useMobileSessionSnapshot starts at null and
  // fills in from an effect, and CustomerProfileDetailScreen renders this panel
  // ungated as `session={session ?? {}}`. So the first render always sees an
  // empty session and the real one arrives on a later render, WITHOUT a remount.
  // Anything seeded from a one-shot useState initializer therefore freezes at
  // its empty-session value forever — that was issue #411, where Link Email
  // showed a fixture (and then, once the fixture was removed, nothing at all).
  const resolvedUsername = resolveProfileDisplayName(session);
  const [username, setUsername] = useState(resolvedUsername);
  const [idType, setIdType] = useState<"national" | "passport">("national");
  const [idNumber, setIdNumber] = useState("");
  const [address, setAddress] = useState("");
  // These three had no setters at all before the Country & region rework —
  // permanently empty, unpickable and absent from the save payload, even though
  // the API has accepted `country` / `state` / `city` all along.
  const [country, setCountry] = useState("");
  const [state, setState] = useState("");
  const [city, setCity] = useState("");
  const [zip, setZip] = useState("");
  const [gender] = useState("");
  const [birthdate, setBirthdate] = useState("");
  // Baseline captured when entering edit — dirty/empty scope for #958 saves,
  // and the diff base for the PUT body (only changed fields are sent).
  const [editBaseline, setEditBaseline] = useState<ProfileFormValues>({
    address: "",
    birthdate: "",
    city: "",
    country: "",
    idNumber: "",
    idType: "national",
    state: "",
    username: "",
    zip: "",
  });
  const [saving, setSaving] = useState(false);
  const [formOwnerIdentity, setFormOwnerIdentity] =
    useState<MobileSessionIdentity | null>(() =>
      resolveMobileSessionIdentity(session),
    );
  const [editOwnerIdentity, setEditOwnerIdentity] =
    useState<MobileSessionIdentity | null>(null);
  // Read-only display values — derived straight from the session on every render
  // rather than held in state, so they cannot get stuck on the pre-hydration
  // empty session (see the note above).
  const email = resolveProfileEmail(session);
  const phone = resolveProfilePhone(session);
  const [errors, setErrors] = useState<string[]>([]);
  const [successMsg, setSuccessMsg] = useState("");
  // The confirmation is a transient acknowledgement, not a permanent row: clear
  // it after a few seconds so the page settles back to the member's details.
  // Until this it only ever cleared on the NEXT edit, so a stale "updated
  // successfully!" could sit above unrelated content for the rest of the visit.
  //
  // Errors are deliberately NOT on a timer — they need acting on, so they stay
  // until the next save attempt.
  //
  // Keyed on the message, which every save path blanks first, so a second save
  // restarts the countdown instead of inheriting what was left of the first.
  useEffect(() => {
    if (!successMsg) {
      return;
    }
    const timer = setTimeout(() => setSuccessMsg(""), SUCCESS_BANNER_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [successMsg]);
  const hydratedProfileRef = useRef<unknown>(null);

  const ownedProfile = resolveOwnedProfileFormValues(
    profileResource,
    session,
    resolvedUsername,
  );

  // Adopt the account-owned profile only while the form is clean. A ref keeps
  // the same cached response from resetting local state after each panel render.
  useEffect(() => {
    if (
      isEditing ||
      saving ||
      !ownedProfile ||
      hydratedProfileRef.current === ownedProfile.profile
    ) {
      return;
    }
    const values = ownedProfile.values;
    setUsername(values.username);
    setIdType(values.idType);
    setIdNumber(values.idNumber);
    setAddress(values.address);
    setCountry(values.country);
    setState(values.state);
    setCity(values.city);
    setZip(values.zip);
    setBirthdate(values.birthdate);
    setEditBaseline(values);
    setFormOwnerIdentity(ownedProfile.ownerIdentity);
    hydratedProfileRef.current = ownedProfile.profile;
  }, [isEditing, ownedProfile, saving]);

  // Fixture/slow-session fallback. Never let a session refresh overwrite a
  // dirty edit or outrank an owned profile response.
  useEffect(() => {
    if (!isEditing && !saving && !ownedProfile) {
      setUsername(resolvedUsername);
    }
  }, [isEditing, ownedProfile, resolvedUsername, saving]);

  // All local form state belongs to one account, including read-only values
  // after Save/Cancel. Drop it on every account transition so account A's PII
  // cannot surface in account B's view or become B's next edit baseline.
  useEffect(() => {
    const nextIdentity = resolveMobileSessionIdentity(session);
    if (!formOwnerIdentity && nextIdentity) {
      setFormOwnerIdentity(nextIdentity);
      return;
    }
    if (
      (!formOwnerIdentity && !nextIdentity) ||
      (formOwnerIdentity &&
        nextIdentity &&
        mobileSessionMatchesIdentity(session, formOwnerIdentity))
    ) {
      return;
    }

    // Invalidate any request from the prior account. Its catch/finally/success
    // continuation must not mutate a newer account's form.
    saveGenerationRef.current += 1;
    setUsername(resolvedUsername);
    setIdType("national");
    setIdNumber("");
    setAddress("");
    setCountry("");
    setState("");
    setCity("");
    setZip("");
    setBirthdate("");
    setErrors(["Your account changed. Please edit your information again."]);
    setSuccessMsg("");
    setSaving(false);
    setIsEditing(false);
    setEditOwnerIdentity(null);
    setFormOwnerIdentity(nextIdentity);
    hydratedProfileRef.current = null;
  }, [formOwnerIdentity, resolvedUsername, session]);

  const currentFormValues = (): ProfileFormValues => ({
    address,
    birthdate,
    city,
    country,
    idNumber,
    idType,
    state,
    username,
    zip,
  });

  // "Changed" is defined by the payload builder, so the button state and the
  // request body can never disagree: if Save is enabled, something will be sent.
  const hasUnsavedChanges =
    Object.keys(buildProfileUpdatePayload(currentFormValues(), editBaseline))
      .length > 0;

  const cancelEdit = () => {
    // Restore the values captured when edit opened, so abandoned typing does
    // not linger into the next edit session.
    setUsername(editBaseline.username);
    setIdType(editBaseline.idType);
    setIdNumber(editBaseline.idNumber);
    setAddress(editBaseline.address);
    setCountry(editBaseline.country);
    setState(editBaseline.state);
    setCity(editBaseline.city);
    setZip(editBaseline.zip);
    setBirthdate(editBaseline.birthdate);
    setErrors([]);
    setSuccessMsg("");
    setIsEditing(false);
    setEditOwnerIdentity(null);
  };

  const validateAndSave = async () => {
    setSuccessMsg("");
    const requestIdentity = editOwnerIdentity;
    if (
      !requestIdentity ||
      !mobileSessionMatchesIdentity(sessionRef.current, requestIdentity)
    ) {
      setErrors(["Your account changed. Please edit your information again."]);
      setIsEditing(false);
      setEditOwnerIdentity(null);
      return;
    }
    const current = currentFormValues();
    const nextErrors = collectProfileSaveErrors(current, editBaseline);

    if (nextErrors.length > 0) {
      setErrors(nextErrors);
      // Error haptic on the validation-rejection branch (cosmetic, never throws).
      void haptics.error();
      return;
    }
    setErrors([]);

    // Only changed fields travel so partial/legacy profile responses cannot
    // blank fields that were absent from the read.
    const payload = buildProfileUpdatePayload(current, editBaseline);
    if (Object.keys(payload).length === 0) {
      setIsEditing(false);
      setEditOwnerIdentity(null);
      return;
    }

    setSaving(true);
    const saveGeneration = ++saveGenerationRef.current;
    const ownsActiveSave = () =>
      saveGenerationRef.current === saveGeneration &&
      mobileSessionMatchesIdentity(sessionRef.current, requestIdentity);
    try {
      // Fence any pre-write GET for this exact account. Without this, its late
      // response can replace the updated document in the shared query cache.
      await cancelCustomerProfileQueriesForIdentity(
        queryClient,
        requestIdentity,
      );
      if (!ownsActiveSave()) {
        return;
      }
      const updatedProfile = await persistProfileUpdate(
        getMobileEnv().apiUrl,
        payload,
        requestIdentity,
      );
      if (!ownsActiveSave()) {
        await invalidateCustomerProfileQueriesForIdentity(
          queryClient,
          requestIdentity,
        );
        return;
      }

      // A focus/refetch can start while the PUT is pending, so close that
      // second race immediately before seeding the authoritative response.
      await cancelCustomerProfileQueriesForIdentity(
        queryClient,
        requestIdentity,
      );
      if (!ownsActiveSave()) {
        await invalidateCustomerProfileQueriesForIdentity(
          queryClient,
          requestIdentity,
        );
        return;
      }

      setCustomerProfileQueryData(
        queryClient,
        requestIdentity,
        updatedProfile,
      );
      const updatedValues = mapUserProfileToProfileFormValues(
        updatedProfile,
        current.username,
      );
      setUsername(updatedValues.username);
      setIdType(updatedValues.idType);
      setIdNumber(updatedValues.idNumber);
      setAddress(updatedValues.address);
      setCountry(updatedValues.country);
      setState(updatedValues.state);
      setCity(updatedValues.city);
      setZip(updatedValues.zip);
      setBirthdate(updatedValues.birthdate);
      setEditBaseline(updatedValues);
      setFormOwnerIdentity(requestIdentity);
      hydratedProfileRef.current = updatedProfile;
    } catch {
      if (!ownsActiveSave()) {
        return;
      }
      // Never claim success we did not get. The member keeps their typing and
      // stays in edit mode so a retry costs nothing.
      setErrors(["We couldn't save your changes. Please try again."]);
      void haptics.error();
      return;
    } finally {
      if (ownsActiveSave()) {
        setSaving(false);
      }
    }

    if (!ownsActiveSave()) {
      return;
    }
    setSuccessMsg("Personal information updated successfully!");
    setIsEditing(false);
    setEditOwnerIdentity(null);
    // Success haptic on a clean save (cosmetic, never throws).
    void haptics.success();
  };

  const canRenderOwnedForm =
    !formOwnerIdentity ||
    mobileSessionMatchesIdentity(session, formOwnerIdentity);
  const visibleForm = canRenderOwnedForm
    ? currentFormValues()
    : emptyProfileFormValues(resolvedUsername);

  return (
    <>
      <ProfileHeroCard session={session} />
      <ProfilePersonalInformationPanel
        address={visibleForm.address}
        birthdate={visibleForm.birthdate}
        city={visibleForm.city}
        country={visibleForm.country}
        email={email}
        errors={canRenderOwnedForm ? errors : []}
        gender={gender}
        idNumber={visibleForm.idNumber}
        idType={visibleForm.idType}
        isEditing={canRenderOwnedForm && isEditing}
        onEditOrSave={() => {
          if (canRenderOwnedForm && isEditing) {
            void validateAndSave();
          } else {
            const requestIdentity = resolveMobileSessionIdentity(session);
            if (!requestIdentity) {
              setErrors(["Please sign in again before editing your information."]);
              void haptics.error();
              return;
            }
            if (
              formOwnerIdentity &&
              !mobileSessionMatchesIdentity(session, formOwnerIdentity)
            ) {
              saveGenerationRef.current += 1;
              setErrors([
                "Your account changed. Please edit your information again.",
              ]);
              return;
            }
            setEditBaseline({
              address,
              birthdate,
              city,
              country,
              idNumber,
              idType,
              state,
              username,
              zip,
            });
            setEditOwnerIdentity(requestIdentity);
            setFormOwnerIdentity(requestIdentity);
            setIsEditing(true);
            setErrors([]);
            setSuccessMsg("");
          }
        }}
        hasUnsavedChanges={hasUnsavedChanges}
        onCancelEdit={cancelEdit}
        phone={phone}
        saving={saving}
        setAddress={setAddress}
        setBirthdate={setBirthdate}
        setCity={setCity}
        setCountry={setCountry}
        setIdNumber={setIdNumber}
        setIdType={setIdType}
        setState={setState}
        setUsername={setUsername}
        setZip={setZip}
        state={visibleForm.state}
        successMsg={canRenderOwnedForm ? successMsg : ""}
        username={visibleForm.username}
        zip={visibleForm.zip}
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
    linkedAccounts.length > 0
      ? tc("Connected")
      : tc("Not linked yet");
  const statusDetail =
    linkedAccounts.length > 0
      ? linkedAccounts.map((account) => `MyCashBack ${account.masked}`).join(", ")
      : tc("Recover your MyCashBack balance from any sign-in method.");

  return (
    <Link asChild href="/profile/mycashback">
      <Pressable
        accessibilityHint={tc("Open MyCashBack Setup")}
        accessibilityRole="link"
        style={styles.linkSectionCard}
      >
        <View style={styles.myCashbackHeaderRow}>
          <Text style={styles.myCashbackQuestion}>{tc("MyCashBack Setup")}</Text>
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
  const { busyProvider, isProviderSupported, link, state, unlink } = useSocialLinks();

  const handlePress = async (provider: SocialLinkProvider) => {
    if (!state.links[provider] && !isProviderSupported(provider)) {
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
              style={[styles.socialRow, isDesktop ? styles.socialRowDesktop : null]}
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
                  style={[styles.socialLinkButton, isBusy ? styles.socialLinkButtonBusy : null]}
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
    accountDataSource === "backend" ? liveTotalAmount : webProfileInfoCashbackCard.amount;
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
      <View style={[styles.profileCashbackTop, isCompact ? styles.profileCashbackTopCompact : null]}>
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
              <WalletIcon color={colors.primaryDark} size={22} strokeWidth={typography.iconStrokeWidth} />
            </View>
            <View style={styles.profileCashbackTitleCopy}>
              <Text style={styles.profileCashbackTitle}>{tc(webProfileInfoCashbackCard.title)}</Text>
              {!isCompact ? (
                <Text style={styles.profileCashbackHint}>{tc(webProfileInfoCashbackCard.hint)}</Text>
              ) : null}
            </View>
            {!isCompact ? withdrawButton : null}
          </View>
          {isCompact ? (
            <>
              <Text style={styles.profileCashbackHint}>{tc(webProfileInfoCashbackCard.hint)}</Text>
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
              <Text style={styles.profileCashbackBreakdownLabel}>{tc(row.label)}</Text>
              <Text style={styles.profileCashbackBreakdownSubtitle}>{tc(row.subtitle)}</Text>
            </View>
            <View style={styles.profileCashbackBreakdownAmountWrap}>
              <Text style={styles.profileCashbackBreakdownAmount}>{row.amount}</Text>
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
  hasUnsavedChanges,
  onCancelEdit,
  phone,
  saving,
  setAddress,
  setBirthdate,
  setCity,
  setCountry,
  setIdNumber,
  setIdType,
  setState,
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
  hasUnsavedChanges: boolean;
  onCancelEdit: () => void;
  saving: boolean;
  setCity: (value: string) => void;
  setCountry: (value: string) => void;
  setState: (value: string) => void;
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

  // --- Country & region ------------------------------------------------
  // The postcode is the source of truth: editing it re-derives State and City.
  // A manual pick afterwards stands until the postcode changes again, which is
  // the rule people already expect from address forms.
  const isThailand = country === webAuthPage.defaultCountry.label;
  const postcodeMatch = useMemo(
    () => (isThailand ? lookupThaiPostcode(zip) : null),
    [isThailand, zip],
  );
  const cityOptions = useMemo(
    () =>
      (postcodeMatch?.districts ?? [])
        .filter(
          (district) =>
            !postcodeMatch?.provinceAmbiguous ||
            (Boolean(state) && district.provinceEn === state),
        )
        .map((district) => ({
          label: district.en,
          value: district.en,
        })),
    [postcodeMatch, state],
  );
  const deriveRegionForInput = (nextCountry: string, nextZip: string) => {
    const nextMatch =
      nextCountry === webAuthPage.defaultCountry.label
        ? lookupThaiPostcode(nextZip)
        : null;
    if (!nextMatch) {
      setState("");
      setCity("");
      return;
    }
    // Ambiguous province -> leave both blank rather than put the wrong
    // province on a legal address (8 Thai postcodes span two provinces).
    setState(nextMatch.province?.en ?? "");
    setCity(
      nextMatch.districts.length === 1 ? nextMatch.districts[0].en : "",
    );
  };

  const countryOptions = useMemo(
    () =>
      webAuthPage.countries.map((entry) => ({
        label: entry.label,
        value: entry.label,
      })),
    [],
  );
  const stateOptions = useMemo(() => {
    const names = new Set(
      (postcodeMatch?.districts ?? []).map((district) => district.provinceEn),
    );
    return [...names].map((name) => ({ label: name, value: name }));
  }, [postcodeMatch]);

  return (
    <View style={styles.personalInfoPanel}>
      <View style={styles.headerRow}>
        <Text style={styles.infoTitle}>{tc("Personal Information")}</Text>
        {/* Only the mode switch lives up here. Commit actions sit at the foot
            of the section — see editActionsRow below. */}
        {isEditing ? null : (
          <Pressable
            accessibilityLabel={tc("Edit")}
            accessibilityRole="button"
            onPress={onEditOrSave}
            style={[styles.editBtn, styles.editBtnActive]}
          >
            <Text style={[styles.editBtnText, styles.editBtnTextActive]}>
              {tc("Edit")}
            </Text>
            <EditIcon color={colors.primary} size={14} />
          </Pressable>
        )}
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
        {/* #1339 — default is VIEW mode. Input-box chrome before tapping Edit
            read as editable and confused members, even though the controls were
            already non-editable. Fields are ABSENT here, not disabled. */}
        {isEditing ? (
          <>
        {/* Name — placeholder-only input, no label, no icon */}
        <View style={[styles.inputBox, isDesktop ? styles.inputBoxDesktop : null, focusedField === "name" ? styles.inputBoxFocused : null]}>
          <TextInput
            editable={isEditing && !saving}
            onBlur={() => setFocusedField(null)}
            onChangeText={setUsername}
            onFocus={() => setFocusedField("name")}
            placeholder={tc("Name")}
            placeholderTextColor={colors.placeholder}
            style={styles.textInput}
            value={username}
          />
        </View>

        {/* National ID / Passport ID radio row */}
        <View style={styles.idTypeRow}>
          <Pressable
            accessibilityLabel={tc("National ID")}
            accessibilityRole="radio"
            accessibilityState={{ checked: idType === "national", disabled: !isEditing || saving }}
            disabled={!isEditing || saving}
            onPress={() => setIdType("national")}
            style={styles.idTypeBtn}
          >
            <View style={[styles.radioOuter, idType === "national" && styles.radioOuterActive]}>
              {idType === "national" ? <View style={styles.radioInner} /> : null}
            </View>
            <Text style={styles.idTypeBtnText}>{tc("National ID")}</Text>
          </Pressable>
          <Pressable
            accessibilityLabel={tc("Passport ID")}
            accessibilityRole="radio"
            accessibilityState={{ checked: idType === "passport", disabled: !isEditing || saving }}
            disabled={!isEditing || saving}
            onPress={() => setIdType("passport")}
            style={styles.idTypeBtn}
          >
            <View style={[styles.radioOuter, idType === "passport" && styles.radioOuterActive]}>
              {idType === "passport" ? <View style={styles.radioInner} /> : null}
            </View>
            <Text style={styles.idTypeBtnText}>{tc("Passport ID")}</Text>
          </Pressable>
        </View>

        {/* Citizen or Passport ID — placeholder-only input */}
        <View style={[styles.inputBox, isDesktop ? styles.inputBoxDesktop : null, focusedField === "id" ? styles.inputBoxFocused : null]}>
          <TextInput
            editable={isEditing && !saving}
            onBlur={() => setFocusedField(null)}
            onChangeText={setIdNumber}
            onFocus={() => setFocusedField("id")}
            placeholder={tc("Citizen or Passport ID")}
            placeholderTextColor={colors.placeholder}
            style={styles.textInput}
            value={idNumber}
          />
        </View>

        {/* Country & region — delimited by hairlines, not a nested card.
            Order is Country -> Zip -> State -> City -> Legal Address: the
            postcode is entered early because it derives the two below it, and
            the street address closes the block it belongs to. */}
        <View style={styles.regionSection}>
          <View style={styles.regionRule} />
          <Text style={styles.regionHeading}>{tc("Country & region")}</Text>
          <View style={styles.regionBox}>
            <View style={styles.regionGrid}>
              {/* No visible label: each control already states its own name
                  through the placeholder. accessibilityLabel carries that name
                  for assistive tech, which the placeholder cannot once a value
                  replaces it. */}
              <View style={[styles.regionCell, cellStyle]}>
                <ProfileDropdownDisplay
                  accessibilityLabel={tc("Country")}
                  onSelect={
                    isEditing && !saving
                      ? (nextCountry) => {
                          setCountry(nextCountry);
                          deriveRegionForInput(nextCountry, zip);
                        }
                      : undefined
                  }
                  options={countryOptions}
                  placeholder={tc("Country")}
                  value={country}
                />
              </View>
              <View style={[styles.regionCell, cellStyle]}>
                <View
                  style={[styles.inputBox, isDesktop ? styles.inputBoxDesktop : null, focusedField === "zip" ? styles.inputBoxFocused : null]}
                >
                  <TextInput
                    accessibilityLabel={tc("Zip Code")}
                    editable={isEditing && !saving}
                    onBlur={() => setFocusedField(null)}
                    onChangeText={(nextZip) => {
                      setZip(nextZip);
                      deriveRegionForInput(country, nextZip);
                    }}
                    onFocus={() => setFocusedField("zip")}
                    placeholder={tc("Zip Code")}
                    placeholderTextColor={colors.placeholder}
                    style={styles.textInput}
                    value={zip}
                  />
                </View>
              </View>
              <View style={[styles.regionCell, cellStyle]}>
                <ProfileDropdownDisplay
                  accessibilityLabel={tc("State")}
                  onSelect={
                    isEditing && !saving
                      ? (nextState) => {
                          setState(nextState);
                          setCity("");
                        }
                      : undefined
                  }
                  options={stateOptions}
                  placeholder={tc("State")}
                  value={state}
                />
              </View>
              <View style={[styles.regionCell, cellStyle]}>
                <ProfileDropdownDisplay
                  accessibilityLabel={tc("City")}
                  onSelect={isEditing && !saving ? setCity : undefined}
                  options={cityOptions}
                  placeholder={tc("City")}
                  value={city}
                />
              </View>
              <View style={[styles.regionCell, styles.gridCellFull]}>
                <View
                  style={[styles.inputBox, isDesktop ? styles.inputBoxDesktop : null, focusedField === "address" ? styles.inputBoxFocused : null]}
                >
                  <TextInput
                    accessibilityLabel={tc("Legal Address")}
                    editable={isEditing && !saving}
                    onBlur={() => setFocusedField(null)}
                    onChangeText={setAddress}
                    onFocus={() => setFocusedField("address")}
                    placeholder={tc("Legal Address")}
                    placeholderTextColor={colors.placeholder}
                    style={styles.textInput}
                    value={address}
                  />
                </View>
              </View>
            </View>
          </View>
          <View style={styles.regionRule} />
        </View>

        {/* Link Email / Link Phone Number */}
        <View style={styles.linkGrid}>
          <View style={[styles.linkCell, cellStyle]}>
            <Link asChild href="/profile/info">
              <Text style={styles.linkText}>{tc("Link Email")}</Text>
            </Link>
            <View
              style={[
                styles.inputBox,
                isDesktop ? styles.inputBoxDesktop : null,
                styles.inputBoxLocked,
              ]}
            >
              <TextInput
                editable={false}
                placeholder={tc("Email")}
                placeholderTextColor={colors.placeholder}
                style={[styles.textInput, styles.lockedTextInput]}
                value={email}
              />
              <View style={styles.lockedTag}>
                <Text style={styles.lockedTagText}>{tc("Locked")}</Text>
              </View>
            </View>
          </View>
          <View style={[styles.linkCell, cellStyle]}>
            <Link asChild href="/profile/verify-phone">
              <Text style={styles.linkText}>{tc("Link Phone Number")}</Text>
            </Link>
            <View
              style={[
                styles.inputBox,
                isDesktop ? styles.inputBoxDesktop : null,
                styles.inputBoxLocked,
              ]}
            >
              <TextInput
                editable={false}
                placeholder={tc("Phone Number")}
                placeholderTextColor={colors.placeholder}
                style={[styles.textInput, styles.lockedTextInput]}
                value={phone}
              />
              <View style={styles.lockedTag}>
                <Text style={styles.lockedTagText}>{tc("Locked")}</Text>
              </View>
            </View>
          </View>
        </View>

        {/* Gender / Birthdate */}
        <View style={styles.linkGrid}>
          <View style={cellStyle}>
            <ProfileDropdownDisplay placeholder={tc("Gender (Optional)")} value={gender} />
          </View>
          <View style={cellStyle}>
            <View
              style={[styles.inputBox, isDesktop ? styles.inputBoxDesktop : null, focusedField === "birthdate" ? styles.inputBoxFocused : null]}
            >
              <BirthDateField
                accessibilityLabel={tc("Birthdate")}
                editable={isEditing && !saving}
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
            {/* `idType` defaults to "national" even when nothing was entered, so
                labelling an empty row "National ID" would assert a choice the
                member never made. Only name the type once an ID exists. */}
            <ProfileReadOnlyRow
              label={idNumber ? (idType === "passport" ? tc("Passport ID") : tc("National ID")) : tc("Citizen or Passport ID")}
              value={idNumber}
            />
            <ProfileReadOnlyRow label={tc("Legal Address")} value={address} />
            <ProfileReadOnlyRow label={tc("Country")} value={country} />
            <ProfileReadOnlyRow label={tc("State")} value={state} />
            <ProfileReadOnlyRow label={tc("City")} value={city} />
            <ProfileReadOnlyRow label={tc("Zip Code")} value={zip} />
            {/* Linking stays reachable: navigation, not editing. */}
            <ProfileReadOnlyRow
              action={
                <Link asChild href="/profile/info">
                  <Text style={styles.linkText}>{tc("Link Email")}</Text>
                </Link>
              }
              label={tc("Email")}
              value={email}
            />
            <ProfileReadOnlyRow
              action={
                <Link asChild href="/profile/verify-phone">
                  <Text style={styles.linkText}>{tc("Link Phone Number")}</Text>
                </Link>
              }
              label={tc("Phone Number")}
              value={phone}
            />
            <ProfileReadOnlyRow label={tc("Gender")} value={gender} />
            <ProfileReadOnlyRow label={tc("Birthdate")} value={birthdate} />
          </View>
        )}

        <Text style={styles.privacyDisclaimer}>
          {tc(
            "We use this information only to verify your identity and process withdrawals, as described in our Privacy Notice.",
          )}
        </Text>

        {/* Commit row at the foot of the section: you fill top-to-bottom and
            commit where your hands already are. Measured before the move —
            Save sat 520px above the viewport when the last field was in view. */}
        {isEditing ? (
          <View style={styles.editActionsRow}>
            <Pressable
              accessibilityLabel={tc("Cancel")}
              accessibilityRole="button"
              disabled={saving}
              onPress={onCancelEdit}
              style={styles.cancelBtn}
            >
              <Text style={styles.cancelBtnText}>{tc("Cancel")}</Text>
            </Pressable>
            <Pressable
              accessibilityLabel={tc("Save")}
              accessibilityRole="button"
              accessibilityState={{
                busy: saving,
                disabled: saving || !hasUnsavedChanges,
              }}
              disabled={saving || !hasUnsavedChanges}
              onPress={onEditOrSave}
              style={[
                styles.editBtn,
                styles.saveBtnActive,
                !hasUnsavedChanges ? styles.editBtnDisabled : null,
              ]}
            >
              <Text style={[styles.editBtnText, styles.saveBtnTextActive]}>
                {tc("Save")}
              </Text>
              {/* Matches saveBtnTextActive — the glyph reads as part of the
                  label, so a white icon beside dark text is the same failure. */}
              <SaveIcon color={colors.onPrimaryDark} size={14} />
            </Pressable>
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** Locale-neutral placeholder: a word would need catalog + overlay entries. */
const EMPTY_VALUE_DASH = "\u2014";

/** #1339 — borderless read-only row. Anything that looks like a form field belongs in the edit branch. */
/**
 * #1424 — every row carries its title, including the two with an action.
 *
 * Email and Phone Number used to be hand-rolled copies of this markup in which
 * the LABEL SLOT held the navigation link instead of a title, so those two rows
 * alone had no "Email" / "Phone Number" heading and broke the pattern the other
 * nine follow. An optional action keeps both the title and the link, and means
 * there is one row component rather than a bespoke variant that can drift.
 */
function ProfileReadOnlyRow({
  action,
  label,
  value,
}: {
  action?: ReactNode;
  label: string;
  value: string;
}) {
  const styles = useThemedStyles(createProfileInfoPanelStyles);
  return (
    <View style={styles.readOnlyRow}>
      <View style={styles.readOnlyLabelRow}>
        <Text style={styles.readOnlyLabel}>{label}</Text>
        {action}
      </View>
      <Text style={value ? styles.readOnlyValue : styles.readOnlyValueEmpty}>{value || EMPTY_VALUE_DASH}</Text>
    </View>
  );
}

export type ProfileSelectOption = { label: string; value: string };

/**
 * The region controls were display-only Views: no press handler, no options,
 * nothing could ever set them. This makes them real selects while keeping the
 * exact same box styling, and stays inert (no chevron affordance change) when
 * there is nothing to choose from — an empty list means the postcode has not
 * resolved yet.
 */
function ProfileDropdownDisplay({
  accessibilityLabel,
  onSelect,
  options,
  placeholder,
  value,
}: {
  accessibilityLabel?: string;
  onSelect?: (value: string) => void;
  options?: readonly ProfileSelectOption[];
  placeholder: string;
  value: string;
}) {
  const styles = useThemedStyles(createProfileInfoPanelStyles);
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const [open, setOpen] = useState(false);
  const selectable = Boolean(onSelect && options?.length);

  return (
    <View>
      <Pressable
        accessibilityLabel={accessibilityLabel ?? placeholder}
        accessibilityRole={selectable ? "button" : undefined}
        accessibilityState={{ disabled: !selectable, expanded: open }}
        disabled={!selectable}
        onPress={() => setOpen((previous) => !previous)}
        style={[
          styles.dropdownBox,
          isDesktop ? styles.dropdownBoxDesktop : null,
        ]}
      >
        <Text style={value ? styles.dropdownValue : styles.dropdownPlaceholder}>
          {value || placeholder}
        </Text>
        <ChevronDown color={colors.muted} size={20} />
      </Pressable>
      {open && selectable ? (
        <View style={styles.dropdownMenu}>
          {options?.map((option) => (
            <Pressable
              accessibilityLabel={option.label}
              accessibilityRole="button"
              accessibilityState={{ selected: option.value === value }}
              key={option.value}
              onPress={() => {
                onSelect?.(option.value);
                setOpen(false);
              }}
              style={styles.dropdownOption}
            >
              <Text style={styles.dropdownOptionText}>{option.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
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
    backgroundColor: pickThemed(colors, "rgba(255,255,255,0.82)", colors.card),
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
    // Shares the app-wide card token with every other section frame. This
    // briefly carried a darker override to escape the field edges; Set A solved
    // that by lifting the fields to #46524E instead, so the override only made
    // this one card look different from the cards around it.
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
  /** Commit row at the foot of the section, right-aligned to the card edge. */
  editActionsRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.sm,
    justifyContent: "flex-end",
  },
  /** Save greys out until the form actually differs from what was opened. */
  editBtnDisabled: {
    opacity: 0.45,
  },
  /**
   * Outline pill, sized to the filled Save it sits beside. Neutral rather than
   * brand green: a green outline next to a green fill reads as two primary
   * actions, and Cancel is the one that must NOT be pressed by accident.
   */
  cancelBtn: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderColor: colors.border,
    borderRadius: radii.chip,
    borderWidth: 1,
    height: 32,
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  cancelBtnText: {
    // Light grey: readable against the card without pulling attention from
    // the primary action beside it. `muted` read as dim rather than secondary.
    color: pickThemed(colors, colors.muted, "#C9D1CE"),
    fontFamily: typography.family,
    fontSize: 12,
    fontWeight: "600",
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
    color: colors.onPrimaryDark,
    fontWeight: "600",
  },
  formCard: {
    gap: spacing.lg,
  },
  inputBox: {
    alignItems: "center",
    // Set A "available": lifts off the card with a lighter fill and a clearly
    // brighter edge, so "I can type here" reads at a glance.
    backgroundColor: pickThemed(colors, colors.field, "#171E1C"),
    borderColor: pickThemed(colors, colors.border, "#46524E"),
    borderRadius: 16,
    // 44/1.5 mirrors the sign-in page (CustomerAuthScreen `phoneInput` +
    // `phoneInputMobile`). The two screens previously disagreed — 56 at 1px
    // here against 48/44 at 1.5 there — and read as different apps.
    borderWidth: 1.5,
    flexDirection: "row",
    minHeight: 44,
    // Clip to the radius so the rounded corners don't rasterize "horns" under the focus layer.
    overflow: "hidden",
    paddingHorizontal: 16,
  },
  /**
   * Set A "locked" — Email and Phone are `editable={false}`; before this they
   * were pixel-identical to an editable field. Recedes toward the card and
   * pairs with the `lockedTag` chip so the meaning survives without colour.
   */
  inputBoxLocked: {
    backgroundColor: pickThemed(colors, colors.fieldMuted, "#141817"),
    borderColor: pickThemed(colors, colors.border, "#1E2422"),
  },
  lockedTag: {
    backgroundColor: pickThemed(colors, colors.fieldMuted, "rgba(255,255,255,0.06)"),
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  lockedTagText: {
    color: pickThemed(colors, colors.muted, "#7C8A85"),
    fontFamily: typography.family,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  lockedTextInput: {
    color: pickThemed(colors, colors.muted, "#6E7B77"),
  },
  /** Sign-in grows its field to 48 above the desktop breakpoint; match it. */
  inputBoxDesktop: {
    minHeight: 48,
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
    fontSize: typography.label,
    // Must stay under the 44 shell or it forces the box back open.
    minHeight: 40,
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
  /**
   * Owner call 2026-08-12: this used to be a bordered, filled card. Nested
   * inside the panel card and wrapping bordered fields, it made three frames
   * deep. A hairline above and below the section groups it just as clearly
   * with nothing boxed except the fields themselves.
   */
  regionBox: {
    paddingVertical: 4,
  },
  regionRule: {
    // Its own value, deliberately between the card frame (#202624) and a field
    // edge (#46524E): bright enough that the grouping actually reads, dim
    // enough that a section line is never mistaken for a field outline — the
    // collision this whole pass exists to remove.
    backgroundColor: pickThemed(colors, colors.border, "#3A433F"),
    // hairlineWidth resolves to 0.5 on retina, which is what made these vanish.
    height: 1,
    width: "100%",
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
  dropdownBox: {
    alignItems: "center",
    // Owner call: dropdowns are styled the same as any other input box.
    backgroundColor: pickThemed(colors, colors.field, "#171E1C"),
    borderColor: pickThemed(colors, colors.border, "#46524E"),
    borderRadius: 16,
    // Matches inputBox exactly — a dropdown and a text field share rows, so a
    // 1px difference in either dimension reads as a misaligned form.
    borderWidth: 1.5,
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 44,
    // Clip to the radius (same fix as inputBox) so rounded corners render cleanly.
    overflow: "hidden",
    paddingHorizontal: 16,
  },
  dropdownBoxDesktop: {
    minHeight: 48,
  },
  // Inline list rather than a modal: the panel already scrolls, and a portal
  // would need its own web/native branch for one short list of options.
  dropdownMenu: {
    backgroundColor: pickThemed(colors, colors.field, "#171E1C"),
    borderColor: pickThemed(colors, colors.border, "#46524E"),
    borderRadius: 16,
    borderWidth: 1.5,
    marginTop: 6,
    overflow: "hidden",
  },
  dropdownOption: {
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 16,
  },
  dropdownOptionText: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 14,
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
    // #1749 — standalone controls in a grid, not links inline in a sentence, so
    // SC 2.5.8's inline exception does not cover them. They painted 19pt boxes.
    // The painted box carries the whole target here: these are `Link asChild`
    // over a Text with no Pressable to hang hitSlop on, so native gets 24pt
    // rather than the 44pt HIG ideal. Restructuring the grid for the extra
    // 20pt is not worth the churn; 24 is the accessibility floor and is met.
    ...minimumTapTargetStyle,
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
  // #1424 — title on the left, optional action on the right, sharing one line
  // so the value below stays the row's only full-width element.
  readOnlyLabelRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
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
