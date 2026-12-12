import { useEffect, useRef, useState } from "react";

import type { ThaiPostcodeLookup } from "@mobile/data/thaiPostalLookupLoader";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { GuideButton } from "@mobile/design/guide/GuideControls";
import { GuideSheet, GuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { CalendarDays, ChevronDown } from "@mobile/theme/icons";

import { AgeWheel } from "../age/AgeWheel";
import { AGE_WHEEL_START, partsFromDmy, partsToDmy } from "../age/ageWheelModel";
import { PROFILE_INFO_GUIDE_COPY as COPY } from "./profileInfoGuideCopy";
import {
  PROFILE_GENDER_OPTIONS,
  birthdayWords,
  countryWords,
  genderLabel,
  placeNames,
  regionForPostcode,
  type ProfileGender,
} from "./profileInfoGuideModel";
import { ChoiceSheet, Field, FieldAlert, InfoCard, PickBox, SaveCancel, TypeBox } from "./ProfileInfoGuideParts";

export type MyInfoDraft = { username: string; birthdate: string; gender: ProfileGender };
export type AddressDraft = { country: string; zip: string; state: string; city: string; address: string };

/** The birthday pop-up: the age check's wheel under "วันเกิด", then ตกลง. */
function BirthdaySheet({ onClose, onPick, value }: { onClose(): void; onPick(dmy: string): void; value: string }) {
  const tc = useCopy();
  const [parts, setParts] = useState(() => partsFromDmy(value) ?? AGE_WHEEL_START);
  return (
    <GuideSheet onClose={onClose} testID="profile-info-birthday-sheet" title={tc(COPY.birthLabel)} visible>
      <AgeWheel onChange={setParts} value={parts} />
      <GuideButton label={tc(COPY.ok)} onPress={() => onPick(partsToDmy(parts))} style={{ marginTop: 8 }} />
    </GuideSheet>
  );
}

/** ข้อมูลของฉัน, editing (board H2): name, birthday (wheel), gender (pop-up, optional). */
export function MyInfoEditCard({
  busy,
  draft,
  onCancel,
  onChange,
  onSave,
}: {
  busy: boolean;
  /** What the card shows: the saved details with the member's typing on top. */
  draft: MyInfoDraft;
  onCancel(): void;
  /**
   * A change typed or picked. The page keeps the typing above its
   * desktop-line switch (D3), so it outlasts this card.
   */
  onChange(change: Partial<MyInfoDraft>): void;
  onSave(draft: MyInfoDraft): void;
}) {
  const tc = useCopy();
  const locale = useActiveLocale();
  const [sheet, setSheet] = useState<"birthday" | "gender" | null>(null);
  const set = onChange;
  return (
    <InfoCard editing testID="profile-info-my-info-edit" title={tc(COPY.myInfoTitle)}>
      <Field label={tc(COPY.nameLabel)}>
        <TypeBox accessibilityLabel={tc(COPY.nameLabel)} autoComplete="name" editable={!busy} onChangeText={(username) => set({ username })} placeholder={tc(COPY.nameLabel)} testID="profile-info-name-input" value={draft.username} />
      </Field>
      <Field label={tc(COPY.birthLabel)}>
        <PickBox
          accessibilityLabel={tc(COPY.birthLabel)}
          disabled={busy}
          icon={CalendarDays}
          onPress={() => setSheet("birthday")}
          placeholder={tc(COPY.birthLabel)}
          testID="profile-info-birthday-box"
          value={birthdayWords(draft.birthdate, locale)}
        />
      </Field>
      <Field label={tc(COPY.genderOptional)}>
        <PickBox
          accessibilityLabel={tc(COPY.genderOptional)}
          disabled={busy}
          icon={ChevronDown}
          onPress={() => setSheet("gender")}
          placeholder={tc(COPY.genderPlaceholder)}
          testID="profile-info-gender-box"
          value={draft.gender ? tc(genderLabel(draft.gender)) : ""}
        />
      </Field>
      <SaveCancel busy={busy} disabled={false} onCancel={onCancel} onSave={() => onSave(draft)} testID="profile-info-my-info" />
      <GuideSheetPresence>{sheet === "birthday" ? (
        <BirthdaySheet
          onClose={() => setSheet(null)}
          onPick={(birthdate) => {
            set({ birthdate });
            setSheet(null);
          }}
          value={draft.birthdate}
        />
      ) : null}</GuideSheetPresence>
      <GuideSheetPresence>{sheet === "gender" ? (
        <ChoiceSheet
          onClose={() => setSheet(null)}
          onPick={(gender) => {
            set({ gender: gender as ProfileGender });
            setSheet(null);
          }}
          options={PROFILE_GENDER_OPTIONS.map((value) => ({ label: tc(genderLabel(value)), value }))}
          testID="profile-info-gender-sheet"
          title={tc(COPY.genderLabel)}
          value={draft.gender}
        />
      ) : null}</GuideSheetPresence>
    </InfoCard>
  );
}

type AddressSheet = "country" | "state" | "city" | null;

/**
 * ที่อยู่ตามทะเบียน, editing (boards H6–H7): country, postcode, province,
 * district, street. A Thai postcode fills province and district from today's
 * list; one it does not know turns the box red with a line under it.
 */
export function AddressEditCard({
  busy,
  draft,
  lookup,
  onCancel,
  onChange,
  onNeedLookup,
  onSave,
}: {
  busy: boolean;
  /** What the card shows: the saved address with the member's typing on top. */
  draft: AddressDraft;
  /** Today's Thai postcode list once loaded, else null. */
  lookup: ThaiPostcodeLookup | null;
  onCancel(): void;
  /** A change typed, picked or filled from the postcode; the page keeps it (D3). */
  onChange(change: Partial<AddressDraft>): void;
  /** Ask for the postcode list (it loads on first use). */
  onNeedLookup(): void;
  onSave(draft: AddressDraft): void;
}) {
  const tc = useCopy();
  const locale = useActiveLocale();
  const [sheet, setSheet] = useState<AddressSheet>(null);
  const isThailand = draft.country === webAuthPage.defaultCountry.label;
  const region = regionForPostcode(lookup, isThailand, draft.zip);
  // A postcode typed before the list arrived is filled in when it does.
  const pendingZip = useRef<string | null>(null);
  const set = onChange;

  const fillFromPostcode = (country: string, zip: string, list: ThaiPostcodeLookup | null) => {
    const found = regionForPostcode(list, country === webAuthPage.defaultCountry.label, zip);
    set(found.kind === "found" ? { city: found.city, state: found.state } : { city: "", state: "" });
  };

  useEffect(() => {
    if (isThailand && draft.zip.trim() && !lookup) onNeedLookup();
  }, [draft.zip, isThailand, lookup, onNeedLookup]);
  useEffect(() => {
    if (!lookup || pendingZip.current === null) return;
    fillFromPostcode(draft.country, pendingZip.current, lookup);
    pendingZip.current = null;
    // Runs once the list arrives; the draft read here is the one on screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lookup]);

  const onZip = (raw: string) => {
    const zip = raw.replace(/\D/g, "").slice(0, 5);
    set({ zip });
    if (!lookup && isThailand) pendingZip.current = zip;
    fillFromPostcode(draft.country, zip, lookup);
  };

  const names = placeNames(lookup, draft.zip, draft.state, draft.city, locale);
  const provinces = region.kind === "found" ? region.provinces : [];
  const districts = region.kind === "found" ? region.districts.filter((district) => !draft.state || district.provinceEn === draft.state) : [];
  const local = (place: { en: string; th: string }) => (locale === "th" ? place.th : place.en);

  return (
    <InfoCard editing testID="profile-info-address-edit" title={tc(COPY.addressTitle)}>
      <Field label={tc(COPY.countryLabel)}>
        <PickBox accessibilityLabel={tc(COPY.countryLabel)} disabled={busy} icon={ChevronDown} onPress={() => setSheet("country")} placeholder={tc(COPY.countryLabel)} testID="profile-info-country-box" value={countryWords(draft.country, locale)} />
      </Field>
      <Field label={tc(COPY.postcodeLabel)}>
        <TypeBox
          accessibilityLabel={tc(COPY.postcodeLabel)}
          autoComplete="postal-code"
          editable={!busy}
          error={region.kind === "unknown"}
          inputMode="numeric"
          keyboardType="number-pad"
          maxLength={5}
          onChangeText={onZip}
          placeholder={tc(COPY.postcodeLabel)}
          testID="profile-info-zip-input"
          value={draft.zip}
        />
        {region.kind === "unknown" ? <FieldAlert text={tc(COPY.postcodeUnknown)} /> : null}
      </Field>
      <Field label={tc(COPY.stateLabel)}>
        <PickBox accessibilityLabel={tc(COPY.stateLabel)} disabled={busy || provinces.length === 0} icon={ChevronDown} onPress={() => setSheet("state")} placeholder={tc(COPY.statePlaceholder)} testID="profile-info-state-box" value={names.state} />
      </Field>
      <Field label={tc(COPY.cityLabel)}>
        <PickBox accessibilityLabel={tc(COPY.cityLabel)} disabled={busy || districts.length === 0} icon={ChevronDown} onPress={() => setSheet("city")} placeholder={tc(COPY.cityPlaceholder)} testID="profile-info-city-box" value={names.city} />
      </Field>
      <Field label={tc(COPY.streetLabel)}>
        <TypeBox accessibilityLabel={tc(COPY.streetLabel)} autoComplete="street-address" editable={!busy} onChangeText={(address) => set({ address })} placeholder={tc(COPY.streetLabel)} testID="profile-info-street-input" value={draft.address} />
      </Field>
      <SaveCancel busy={busy} disabled={false} onCancel={onCancel} onSave={() => onSave(draft)} testID="profile-info-address" />
      <GuideSheetPresence>{sheet === "country" ? (
        <ChoiceSheet
          onClose={() => setSheet(null)}
          onPick={(country) => {
            set({ country });
            fillFromPostcode(country, draft.zip, lookup);
            setSheet(null);
          }}
          options={webAuthPage.countries.map((entry) => ({ label: countryWords(entry.label, locale), value: entry.label }))}
          testID="profile-info-country-sheet"
          title={tc(COPY.countryLabel)}
          value={draft.country}
        />
      ) : null}</GuideSheetPresence>
      <GuideSheetPresence>{sheet === "state" ? (
        <ChoiceSheet
          onClose={() => setSheet(null)}
          onPick={(state) => {
            const inProvince = region.kind === "found" ? region.districts.filter((district) => district.provinceEn === state) : [];
            set({ city: inProvince.length === 1 ? inProvince[0].en : "", state });
            setSheet(null);
          }}
          options={provinces.map((province) => ({ label: local(province), value: province.en }))}
          testID="profile-info-state-sheet"
          title={tc(COPY.stateLabel)}
          value={draft.state}
        />
      ) : null}</GuideSheetPresence>
      <GuideSheetPresence>{sheet === "city" ? (
        <ChoiceSheet
          onClose={() => setSheet(null)}
          onPick={(city) => {
            const district = districts.find((entry) => entry.en === city);
            set({ city, state: district?.provinceEn ?? draft.state });
            setSheet(null);
          }}
          options={districts.map((district) => ({ label: local(district), value: district.en }))}
          testID="profile-info-city-sheet"
          title={tc(COPY.cityLabel)}
          value={draft.city}
        />
      ) : null}</GuideSheetPresence>
    </InfoCard>
  );
}
