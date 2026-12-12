import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";

import { detectLineMiniAppRuntime } from "@mobile/account/lineAppSignInCompleteness";
import type { ProfileResourceSnapshot } from "@mobile/account/profileFormHydration";
import {
  resolveProfileDisplayName,
  resolveProfileEmail,
  resolveProfileInitials,
  resolveProfilePhone,
  resolveProfileUserId,
} from "@mobile/account/profileIdentity";
import { resolveProfileStatusLabel } from "@mobile/account/profileStatusLabel";
import { socialLinkFailureCopy } from "@mobile/account/socialLinkOutcome";
import { useSocialLinks } from "@mobile/account/useSocialLinks";
import type { MobileSession } from "@mobile/auth/session";
import type { SocialLinkProvider } from "@mobile/auth/socialLinkClient";
import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { LineMiniAppSignInSetupCard } from "@mobile/components/LineMiniAppSignInSetupCard";
import type { ProfileSocialBrand } from "@mobile/components/ProfileSocialBrandIcons";
import { getLoadedThaiPostcodeLookup, loadThaiPostcodeLookup, type ThaiPostcodeLookup } from "@mobile/data/thaiPostalLookupLoader";
import { type GuidePalette } from "@mobile/design/guide/guideTokens";
import { webProfileHeroCard } from "@mobile/design/webDesignParity";
import { useProfileAvatarUpload } from "@mobile/hooks/useProfileAvatarUpload";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { readMembershipTier } from "@mobile/lib/membershipTier";
import { useGuideStyles } from "@mobile/design/guide/useGuide";
import { goBackOr } from "@mobile/navigation/goBackOr";

import type { ProfileInfoEmailChangeActions } from "./ProfileInfoEmailChangeSheet";
import { ProfileInfoGuide, type ProfileInfoSignInRow } from "./ProfileInfoGuide";
import type { ProfileInfoEditDraftControl } from "./profileInfoEditDraft";
import type { ProfileInfoPasswordActions } from "./ProfileInfoPasswordSheet";
import type { ProfileInfoPhoneChangeActions } from "./ProfileInfoPhoneChangeSheet";
import { ProfileInfoSheets, useProfileInfoSheetState, type ProfileInfoSheetName } from "./ProfileInfoSheets";
import { useProfileInfoEmailChange } from "./useProfileInfoEmailChange";
import { useProfileInfoPassword } from "./useProfileInfoPassword";
import { useProfileInfoPhoneChange } from "./useProfileInfoPhoneChange";
import { useProfileInfoSave } from "./useProfileInfoSave";
import { useAddSignInStepUp } from "./useAddSignInStepUp";

/** Today's Verify Phone page: Add on the phone row, and the change-phone pop-up's way there. */
const VERIFY_PHONE = "/profile/verify-phone";

/** Today's four ways in, by their own brand names (Apple and X stay dormant, as today). */
const SIGN_IN: ReadonlyArray<{ brand: ProfileSocialBrand; name: string; provider: SocialLinkProvider }> = [
  { brand: "google", name: "Google", provider: "google" },
  { brand: "facebook", name: "Facebook", provider: "facebook" },
  { brand: "line", name: "LINE", provider: "line" },
  { brand: "telegram", name: "Telegram", provider: "telegram" },
];

function useSignInRows() {
  const tc = useCopy();
  const toast = useToast();
  const stepUp = useAddSignInStepUp();
  const { busyProvider, isProviderSupported, link, state, unlink } = useSocialLinks({ requestProof: stepUp.requestProof, requestTelegramAgain: stepUp.requestTelegramAgain });
  const rows: ProfileInfoSignInRow[] = SIGN_IN.map((entry) => ({
    ...entry,
    busy: busyProvider === entry.provider,
    linked: state.links[entry.provider],
    // The only way in reports can_unlink false: the server would refuse to switch it off.
    locked: state.links[entry.provider] && !state.canUnlink[entry.provider],
  }));
  const toggle = async (provider: SocialLinkProvider) => {
    if (!state.links[provider] && !isProviderSupported(provider)) {
      toast.show(`${tc("This sign-in method is not available yet.")} ${tc("Try another option or check back later.")}`);
      // Refused short of failure: nothing was tried, and the toast says why.
      playHaptic("refused");
      return;
    }
    if (busyProvider) return;
    const outcome = state.links[provider] ? await unlink(provider) : await link(provider);
    if (outcome.status === "linked" || outcome.status === "unlinked") {
      toast.show(tc(outcome.status === "linked" ? "Account linked." : "Account unlinked."));
      playHaptic("saveLanded");
      return;
    }
    // "cancelled" and "redirecting" (the LINE hand-off) are not failures, so they say nothing.
    if (outcome.status === "failed") {
      toast.show(tc(socialLinkFailureCopy[outcome.code]));
      playHaptic("saveFailed");
    }
  };
  return { rows, sheet: stepUp.sheet, toggle: (provider: SocialLinkProvider) => void toggle(provider) };
}

/** Today's postcode list loads on first use; the page asks for it and gets it once. */
function usePostcodeLookup() {
  const [lookup, setLookup] = useState<ThaiPostcodeLookup | null>(getLoadedThaiPostcodeLookup);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const request = useCallback(() => {
    loadThaiPostcodeLookup().then(
      (loaded) => {
        if (mounted.current) setLookup(() => loaded);
      },
      () => {
        // Province and district stay as saved; the next request tries again.
      },
    );
  }, []);
  return { lookup, request };
}

/** What the pop-up host hands the drawn page: each pop-up's actions (null hides its Change) and a way to open one. */
type ProfileInfoSheetControl = {
  emailChange: ProfileInfoEmailChangeActions | null;
  open(sheet: ProfileInfoSheetName): void;
  password: ProfileInfoPasswordActions | null;
  phoneChange: ProfileInfoPhoneChangeActions | null;
};

/**
 * Personal Information's change-password, change-email and change-phone
 * pop-ups, with their actions, above the screen's desktop-line switch (D3, the
 * founder, 12 Dec 2026: "Above the layout switch, keep typing"). The screen
 * swaps design H's page for today's at the desktop line; a pop-up drawn inside
 * design H's page closed on a fold or a rotation across it, and the typed
 * password, the code and the flow that holds the proof went with it. Here an
 * open pop-up stays open over either page. Today's page has no Change, so a
 * pop-up closed there opens again from design H's page only. Keyed on the
 * account by its caller, so nothing typed for one account carries over to the
 * next.
 */
export function ProfileInfoSheetHost({
  children,
  drawn,
  session,
}: {
  children(sheets: ProfileInfoSheetControl): ReactNode;
  /**
   * Whether design H's page, the one with the Change rows, shows. A crossing
   * used to start the password hook afresh, which looked for the password's
   * owner again; this host keeps the hook, so it hands the hook this value to
   * look again after a look that found nobody. That first look can come before
   * Firebase has restored its user.
   */
  drawn: boolean;
  session: MobileSession;
}) {
  const router = useRouter();
  const password = useProfileInfoPassword(session, drawn);
  const emailChange = useProfileInfoEmailChange(session);
  const phoneChange = useProfileInfoPhoneChange(session);
  const sheets = useProfileInfoSheetState();

  return (
    <>
      {children({ emailChange, open: sheets.setOpen, password, phoneChange })}
      <ProfileInfoSheets
        emailChange={emailChange}
        onClose={sheets.close}
        onVerifyPhone={() => router.push(VERIFY_PHONE as never)}
        open={sheets.open}
        password={password}
        phoneChange={phoneChange}
      />
    </>
  );
}

/**
 * Personal Information, design H, on the real /profile/info page: today's
 * profile, save, photo upload and sign-in links behind the drawn page, and the
 * pop-ups' Change from ProfileInfoSheetHost, which draws the pop-ups. Drawn
 * inside that host, so it starts afresh with the host for a new account. The
 * open edit comes from the screen, which keeps it above its desktop-line
 * switch (D3).
 */
export function ProfileInfoGuideRoute({
  edit,
  profileResource,
  session,
  sheets,
}: {
  edit: ProfileInfoEditDraftControl;
  profileResource: ProfileResourceSnapshot;
  session: MobileSession;
  sheets: ProfileInfoSheetControl;
}) {
  const styles = useGuideStyles(createStyles);
  const router = useRouter();
  const tc = useCopy();
  const toast = useToast();
  const { save, saving, values } = useProfileInfoSave(session, profileResource);
  const signIn = useSignInRows();
  const postcode = usePostcodeLookup();
  const storedPhoto = typeof session.avatar_url === "string" && session.avatar_url.trim() ? session.avatar_url.trim() : null;
  const photo = useProfileAvatarUpload(storedPhoto);
  const name = resolveProfileDisplayName(session);
  const userId = resolveProfileUserId(session);
  const phone = resolveProfilePhone(session);

  return (
    <View style={styles.root}>
      <KeyboardAwareScreen showsVerticalScrollIndicator={false}>
        <ProfileInfoGuide
          address={{ address: values.address, city: values.city, country: values.country, state: values.state, zip: values.zip }}
          edit={edit}
          email={resolveProfileEmail(session)}
          emailChange={sheets.emailChange}
          initial={(resolveProfileInitials(session) ?? "").charAt(0)}
          myInfo={{ birthdate: values.birthdate, gender: values.gender, username: values.username }}
          name={name}
          notice={<LineMiniAppSignInSetupCard inLineMiniApp={detectLineMiniAppRuntime()} phone={phone} />}
          onAddEmail={() => router.push("/profile/link-email" as never)}
          onAddPhone={() => router.push(VERIFY_PHONE as never)}
          onBack={() => goBackOr(router, "/profile")}
          onCopyUserId={() => {
            void copyToClipboard(userId).then((copied) => {
              toast.show(tc(copied ? webProfileHeroCard.userIdCopiedToast : webProfileHeroCard.copyFailedToast));
              if (copied) playHaptic("valueCopied");
            });
          }}
          onInvite={() => router.push("/referral" as never)}
          onNeedPostcodeLookup={postcode.request}
          onOpenSheet={sheets.open}
          onPrivacy={() => router.push("/privacy-notice" as never)}
          onSaveAddress={(draft) => save({ ...values, ...draft })}
          onSaveMyInfo={(draft) => save({ ...values, ...draft })}
          onTerms={() => router.push("/terms-of-service" as never)}
          onToggleSignIn={signIn.toggle}
          password={sheets.password}
          phone={phone}
          phoneChange={sheets.phoneChange}
          photo={{
            busy: photo.uploading,
            // After a Terms refusal the same tap opens the Terms prompt, as today's photo does.
            onPress: photo.termsRequired ? photo.reviewTerms : () => void photo.pickAndUpload(),
            url: photo.avatarUrl ?? storedPhoto,
          }}
          postcodeLookup={postcode.lookup}
          saving={saving}
          signIn={signIn.rows}
          statusLabel={tc(resolveProfileStatusLabel(readMembershipTier(session.membership_tier)))}
          userId={userId}
        />
      </KeyboardAwareScreen>
      {signIn.sheet}
    </View>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    root: { backgroundColor: g.page, flex: 1 },
  });
