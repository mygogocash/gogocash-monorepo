import { useCallback, useEffect, useRef, useState } from "react";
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

import { ProfileInfoGuide, type ProfileInfoSignInRow } from "./ProfileInfoGuide";
import { useProfileInfoEmailChange } from "./useProfileInfoEmailChange";
import { useProfileInfoPassword } from "./useProfileInfoPassword";
import { useProfileInfoPhoneChange } from "./useProfileInfoPhoneChange";
import { useProfileInfoSave } from "./useProfileInfoSave";
import { useAddSignInStepUp } from "./useAddSignInStepUp";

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

/**
 * Personal Information, design H, on the real /profile/info page: today's
 * profile, save, photo upload, sign-in links and change password behind the
 * drawn page. Keyed on the account by its caller, so nothing typed for one
 * account carries over to the next.
 */
export function ProfileInfoGuideRoute({ profileResource, session }: { profileResource: ProfileResourceSnapshot; session: MobileSession }) {
  const styles = useGuideStyles(createStyles);
  const router = useRouter();
  const tc = useCopy();
  const toast = useToast();
  const { save, saving, values } = useProfileInfoSave(session, profileResource);
  const password = useProfileInfoPassword(session);
  const emailChange = useProfileInfoEmailChange(session);
  const phoneChange = useProfileInfoPhoneChange(session);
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
          email={resolveProfileEmail(session)}
          emailChange={emailChange}
          initial={(resolveProfileInitials(session) ?? "").charAt(0)}
          myInfo={{ birthdate: values.birthdate, gender: values.gender, username: values.username }}
          name={name}
          notice={<LineMiniAppSignInSetupCard inLineMiniApp={detectLineMiniAppRuntime()} phone={phone} />}
          onAddEmail={() => router.push("/profile/link-email" as never)}
          onAddPhone={() => router.push("/profile/verify-phone" as never)}
          onBack={() => goBackOr(router, "/profile")}
          onCopyUserId={() => {
            void copyToClipboard(userId).then((copied) => {
              toast.show(tc(copied ? webProfileHeroCard.userIdCopiedToast : webProfileHeroCard.copyFailedToast));
              if (copied) playHaptic("valueCopied");
            });
          }}
          onInvite={() => router.push("/referral" as never)}
          onNeedPostcodeLookup={postcode.request}
          onPrivacy={() => router.push("/privacy-notice" as never)}
          onSaveAddress={(draft) => save({ ...values, ...draft })}
          onSaveMyInfo={(draft) => save({ ...values, ...draft })}
          onTerms={() => router.push("/terms-of-service" as never)}
          onToggleSignIn={signIn.toggle}
          password={password}
          phone={phone}
          phoneChange={phoneChange}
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
