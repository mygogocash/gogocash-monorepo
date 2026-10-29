import { useEffect, useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { GuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import type { SocialLinkProvider } from "@mobile/auth/socialLinkClient";
import { ProfileSocialBrandIcon, type ProfileSocialBrand } from "@mobile/components/ProfileSocialBrandIcons";
import type { ThaiPostcodeLookup } from "@mobile/data/thaiPostalLookupLoader";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { Cake, GenderIntersex, Lock, Mail, MapPin, Phone, ShieldCheck, User, UserPlus } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { GUIDE_NAV_CLEARANCE } from "../wallet/WalletGuide";
import { PROFILE_INFO_GUIDE_COPY as COPY } from "./profileInfoGuideCopy";
import { ProfileInfoEmailChangeSheet, type ProfileInfoEmailChangeActions } from "./ProfileInfoEmailChangeSheet";
import { AddressEditCard, MyInfoEditCard, type AddressDraft, type MyInfoDraft } from "./ProfileInfoGuideEdit";
import { ProfileInfoGuideHeader, type ProfileInfoPhoto } from "./ProfileInfoGuideHeader";
import { PROFILE_INFO_CHANGE_READY, birthdayWords, contactAction, countryWords, genderLabel, placeNames, profileAddressLines } from "./profileInfoGuideModel";
import { GuideSwitch, InfoCard, LinkRow, ListDivider, ReadRow, TextAction } from "./ProfileInfoGuideParts";
import { ProfileInfoPasswordSheet, type ProfileInfoPasswordActions } from "./ProfileInfoPasswordSheet";
import { ProfileInfoPhoneChangeSheet, type ProfileInfoPhoneChangeActions } from "./ProfileInfoPhoneChangeSheet";

export type ProfileInfoSignInRow = {
  provider: SocialLinkProvider;
  brand: ProfileSocialBrand;
  /** The brand's own name ("Google"). */
  name: string;
  linked: boolean;
  /** Linked and the only way in: the switch stays on (the server would refuse). */
  locked: boolean;
  busy: boolean;
};

export type ProfileInfoGuideProps = {
  onBack(): void;
  name: string;
  initial: string;
  userId: string;
  statusLabel: string;
  photo: ProfileInfoPhoto;
  onCopyUserId(): void;
  myInfo: MyInfoDraft;
  address: AddressDraft;
  postcodeLookup: ThaiPostcodeLookup | null;
  onNeedPostcodeLookup(): void;
  saving: boolean;
  /** Resolve true once saved; the card then closes. */
  onSaveMyInfo(draft: MyInfoDraft): Promise<boolean>;
  onSaveAddress(draft: AddressDraft): Promise<boolean>;
  email: string;
  /** #3664 change email. Null hides เปลี่ยน on the email row, which shows it only while PROFILE_INFO_CHANGE_READY.email is on. */
  emailChange?: ProfileInfoEmailChangeActions | null;
  phone: string;
  /** #3665 change phone number. Null hides เปลี่ยน on the phone row, which shows it only while PROFILE_INFO_CHANGE_READY.phone is on. */
  phoneChange?: ProfileInfoPhoneChangeActions | null;
  onAddEmail(): void;
  onAddPhone(): void;
  /** Null hides the password row (no email password on this account). */
  password: ProfileInfoPasswordActions | null;
  signIn: readonly ProfileInfoSignInRow[];
  onToggleSignIn(provider: SocialLinkProvider): void;
  onPrivacy(): void;
  onTerms(): void;
  onInvite(): void;
  /** Today's LINE sign-in setup card, inside the LINE app only. */
  notice?: ReactNode;
};

/** A brand mark at 32: Google on a white circle with a Line edge, the others as they are. */
function BrandMark({ brand }: { brand: ProfileSocialBrand }) {
  const styles = useGuideStyles(createStyles);
  if (brand !== "google") return <ProfileSocialBrandIcon brand={brand} size={32} />;
  return (
    <View style={styles.googleDisc}>
      <ProfileSocialBrandIcon brand="google" size={18} />
    </View>
  );
}

/** The linked line shows no address: which Google account was linked is not known here. */
function SignInList({ onToggle, rows }: { onToggle(provider: SocialLinkProvider): void; rows: readonly ProfileInfoSignInRow[] }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <View style={styles.list}>
      {rows.map((row, index) => (
        <View key={row.provider}>
          {index > 0 ? <ListDivider /> : null}
          <MotionPressable
            hoverLift={false}
            pressScale={motion.scale.subtlePress}
            accessibilityLabel={row.name}
            accessibilityRole="switch"
            accessibilityState={{ busy: row.busy, checked: row.linked, disabled: row.locked || row.busy }}
            aria-checked={row.linked}
            disabled={row.locked || row.busy}
            onPress={() => onToggle(row.provider)}
            style={[styles.signInRow, row.busy ? styles.busyRow : null]}
            testID={`profile-info-signin-${row.provider}`}
          >
            <BrandMark brand={row.brand} />
            <View style={styles.signInWords}>
              <GText size={16}>{row.name}</GText>
              <GText color={row.linked ? g.greenText : g.ink3} numberOfLines={1} size={12}>
                {tc(row.linked ? COPY.linked : COPY.off)}
              </GText>
            </View>
            <GuideSwitch on={row.linked} />
          </MotionPressable>
        </View>
      ))}
    </View>
  );
}

/**
 * Personal Information, design H (canvas v200, approved 2026-10-15/16): the
 * Home band runs into a white sheet with the photo over its edge; three cards
 * (my information, registered address, contact details) each open in place
 * with แก้ไข; sign-in switches, the privacy line and two other pages below.
 */
export function ProfileInfoGuide(props: ProfileInfoGuideProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const { address, myInfo, onNeedPostcodeLookup, postcodeLookup } = props;
  const tc = useCopy();
  const locale = useActiveLocale();
  const [editing, setEditing] = useState<"info" | "address" | null>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [emailChangeOpen, setEmailChangeOpen] = useState(false);
  const [phoneChangeOpen, setPhoneChangeOpen] = useState(false);

  // Thai province and district names come from the postcode list, so a saved Thai address loads it.
  const needsLookup = address.country === webAuthPage.defaultCountry.label && address.zip.trim() !== "" && !postcodeLookup;
  useEffect(() => {
    if (needsLookup) onNeedPostcodeLookup();
  }, [needsLookup, onNeedPostcodeLookup]);

  const places = placeNames(postcodeLookup, address.zip, address.state, address.city, locale);
  const addressLines = profileAddressLines({ address: address.address, city: places.city, country: countryWords(address.country, locale), state: places.state, zip: address.zip });
  const birthday = birthdayWords(myInfo.birthdate, locale);
  const emailAction = contactAction(props.email, PROFILE_INFO_CHANGE_READY.email);
  const phoneAction = contactAction(props.phone, PROFILE_INFO_CHANGE_READY.phone);

  const save = async <T,>(draft: T, persist: (draft: T) => Promise<boolean>) => {
    if (await persist(draft)) setEditing(null);
  };

  return (
    <View style={styles.page} testID="profile-info-guide-screen">
      <ProfileInfoGuideHeader
        initial={props.initial}
        name={props.name}
        onBack={props.onBack}
        onCopyUserId={props.onCopyUserId}
        photo={props.photo}
        statusLabel={props.statusLabel}
        userId={props.userId}
      />
      <View style={styles.body}>
        {props.notice}
        {editing === "info" ? (
          <MyInfoEditCard busy={props.saving} initial={myInfo} onCancel={() => setEditing(null)} onSave={(draft) => void save(draft, props.onSaveMyInfo)} />
        ) : (
          <InfoCard onEdit={() => setEditing("info")} testID="profile-info-my-info" title={tc(COPY.myInfoTitle)}>
            <ReadRow icon={User} label={tc(COPY.nameLabel)} quiet={!myInfo.username} value={myInfo.username || tc(COPY.notAdded)} />
            <ReadRow icon={Cake} label={tc(COPY.birthLabel)} quiet={!birthday} value={birthday || tc(COPY.notAdded)} />
            <ReadRow icon={GenderIntersex} label={tc(COPY.genderLabel)} quiet={!myInfo.gender} testID="profile-info-gender-row" value={tc(genderLabel(myInfo.gender))} />
          </InfoCard>
        )}
        {editing === "address" ? (
          <AddressEditCard
            busy={props.saving}
            initial={address}
            lookup={postcodeLookup}
            onCancel={() => setEditing(null)}
            onNeedLookup={onNeedPostcodeLookup}
            onSave={(draft) => void save(draft, props.onSaveAddress)}
          />
        ) : (
          <InfoCard onEdit={() => setEditing("address")} testID="profile-info-address" title={tc(COPY.addressTitle)}>
            <ReadRow icon={MapPin} label={tc(COPY.addressLabel)} quiet={addressLines.length === 0} testID="profile-info-address-row" value={addressLines.join("\n") || tc(COPY.notAdded)} />
          </InfoCard>
        )}
        <InfoCard testID="profile-info-contact" title={tc(COPY.contactTitle)}>
          <ReadRow
            action={
              emailAction === "add" ? (
                <TextAction label={tc(COPY.add)} onPress={props.onAddEmail} />
              ) : emailAction === "change" && props.emailChange ? (
                <TextAction accessibilityLabel={tc(COPY.emailChangeTitle)} label={tc(COPY.change)} onPress={() => setEmailChangeOpen(true)} />
              ) : null
            }
            icon={Mail}
            label={tc(COPY.emailLabel)}
            quiet={!props.email}
            testID="profile-info-email-row"
            value={props.email || tc(COPY.notAdded)}
          />
          {props.password ? (
            <ReadRow
              action={<TextAction accessibilityLabel={tc(COPY.passwordTitle)} label={tc(COPY.change)} onPress={() => setPasswordOpen(true)} />}
              icon={Lock}
              label={tc(COPY.passwordLabel)}
              testID="profile-info-password-row"
              value="••••••••"
            />
          ) : null}
          <ReadRow
            action={
              phoneAction === "add" ? (
                <TextAction label={tc(COPY.add)} onPress={props.onAddPhone} />
              ) : phoneAction === "change" && props.phoneChange ? (
                <TextAction accessibilityLabel={tc(COPY.phoneChangeTitle)} label={tc(COPY.change)} onPress={() => setPhoneChangeOpen(true)} />
              ) : null
            }
            icon={Phone}
            label={tc(COPY.phoneLabel)}
            quiet={!props.phone}
            testID="profile-info-phone-row"
            value={props.phone || tc(COPY.notAdded)}
          />
        </InfoCard>
        <View style={styles.section}>
          <GText accessibilityRole="header" bold size={16}>
            {tc(COPY.signInTitle)}
          </GText>
          <GText color={g.ink2} size={14} style={styles.sectionLine}>
            {tc(COPY.signInLine)}
          </GText>
          <SignInList onToggle={props.onToggleSignIn} rows={props.signIn} />
        </View>
        <View style={styles.privacy}>
          <ShieldCheck color={g.ink3} size={16} />
          <GText color={g.ink2} size={12} style={styles.grow}>
            {`${tc(COPY.privacyLine)} `}
            <GText accessibilityRole="link" color={g.greenText} onPress={props.onPrivacy} size={12} style={styles.underline} testID="profile-info-privacy-link">
              {tc(COPY.privacyLink)}
            </GText>
          </GText>
        </View>
        <View style={styles.section}>
          <GText accessibilityRole="header" bold size={16}>
            {tc(COPY.otherPagesTitle)}
          </GText>
          <View style={styles.list}>
            <LinkRow icon={ShieldCheck} label={tc(COPY.termsRow)} onPress={props.onTerms} />
            <ListDivider />
            <LinkRow icon={UserPlus} label={tc(COPY.inviteRow)} onPress={props.onInvite} />
          </View>
        </View>
      </View>
      <GuideSheetPresence>{passwordOpen && props.password ? <ProfileInfoPasswordSheet actions={props.password} onClose={() => setPasswordOpen(false)} /> : null}</GuideSheetPresence>
      <GuideSheetPresence>{emailChangeOpen && props.emailChange ? <ProfileInfoEmailChangeSheet actions={props.emailChange} onClose={() => setEmailChangeOpen(false)} /> : null}</GuideSheetPresence>
      <GuideSheetPresence>{phoneChangeOpen && props.phoneChange ? <ProfileInfoPhoneChangeSheet actions={props.phoneChange} onClose={() => setPhoneChangeOpen(false)} onVerifyPhone={props.onAddPhone} /> : null}</GuideSheetPresence>
    </View>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    body: { gap: 16, paddingBottom: 40, paddingHorizontal: 16, paddingTop: 24 },
    busyRow: { opacity: 0.6 },
    googleDisc: {
      alignItems: "center",
      backgroundColor: g.card,
      borderColor: g.line,
      borderRadius: GUIDE_ROUND,
      borderWidth: 1,
      height: 32,
      justifyContent: "center",
      width: 32,
    },
    grow: { flex: 1 },
    list: { borderColor: g.line, borderRadius: 16, borderWidth: 1, marginTop: 12, overflow: "hidden" },
    page: { backgroundColor: g.page, paddingBottom: GUIDE_NAV_CLEARANCE },
    privacy: { alignItems: "flex-start", flexDirection: "row", gap: 8, marginTop: 8 },
    section: { marginTop: 16 },
    sectionLine: { marginTop: 4 },
    signInRow: { alignItems: "center", flexDirection: "row", gap: 12, minHeight: 64, paddingHorizontal: 16, paddingVertical: 6 },
    signInWords: { flex: 1, gap: 2, minWidth: 0 },
    underline: { textDecorationLine: "underline" },
  });
