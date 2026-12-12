import { useCallback, useState } from "react";

import { GuideSheetPresence } from "@mobile/design/guide/GuideSheet";

import { ProfileInfoEmailChangeSheet, type ProfileInfoEmailChangeActions } from "./ProfileInfoEmailChangeSheet";
import { ProfileInfoPasswordSheet, type ProfileInfoPasswordActions } from "./ProfileInfoPasswordSheet";
import { ProfileInfoPhoneChangeSheet, type ProfileInfoPhoneChangeActions } from "./ProfileInfoPhoneChangeSheet";

/** Personal Information's pop-ups: change password, change email (#3664) and change phone number (#3665). */
export type ProfileInfoSheetName = "password" | "emailChange" | "phoneChange";

/** Which pop-up is open. A pop-up that asks to close once another is open leaves that one open. */
export function useProfileInfoSheetState() {
  const [open, setOpen] = useState<ProfileInfoSheetName | null>(null);
  const close = useCallback((sheet: ProfileInfoSheetName) => setOpen((current) => (current === sheet ? null : current)), []);
  return { close, open, setOpen };
}

/**
 * The three pop-ups, each sliding out when it closes. Each shows only with its
 * actions, as its Change on the page does.
 */
export function ProfileInfoSheets({
  emailChange,
  onClose,
  onVerifyPhone,
  open,
  password,
  phoneChange,
}: {
  open: ProfileInfoSheetName | null;
  onClose(sheet: ProfileInfoSheetName): void;
  password: ProfileInfoPasswordActions | null;
  emailChange?: ProfileInfoEmailChangeActions | null;
  phoneChange?: ProfileInfoPhoneChangeActions | null;
  /** The change-phone pop-up's way to today's Verify Phone page. */
  onVerifyPhone(): void;
}) {
  return (
    <>
      <GuideSheetPresence>{open === "password" && password ? <ProfileInfoPasswordSheet actions={password} onClose={() => onClose("password")} /> : null}</GuideSheetPresence>
      <GuideSheetPresence>{open === "emailChange" && emailChange ? <ProfileInfoEmailChangeSheet actions={emailChange} onClose={() => onClose("emailChange")} /> : null}</GuideSheetPresence>
      <GuideSheetPresence>
        {open === "phoneChange" && phoneChange ? <ProfileInfoPhoneChangeSheet actions={phoneChange} onClose={() => onClose("phoneChange")} onVerifyPhone={onVerifyPhone} /> : null}
      </GuideSheetPresence>
    </>
  );
}
