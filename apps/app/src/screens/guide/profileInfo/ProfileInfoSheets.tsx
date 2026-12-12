import { useCallback, useState } from "react";

import { GuideSheetPresence } from "@mobile/design/guide/GuideSheet";

import { ProfileInfoEmailChangeSheet, type ProfileInfoEmailChangeActions } from "./ProfileInfoEmailChangeSheet";
import { ProfileInfoPasswordSheet, type ProfileInfoPasswordActions } from "./ProfileInfoPasswordSheet";
import { ProfileInfoPhoneChangeSheet, type ProfileInfoPhoneChangeActions } from "./ProfileInfoPhoneChangeSheet";

/** Personal Information's pop-ups: change password, change email (#3664) and change phone number (#3665). */
export type ProfileInfoSheetName = "password" | "emailChange" | "phoneChange";

/** The open pop-up, and which opening it is: each Change press is a new one. */
type OpenProfileInfoSheet = { name: ProfileInfoSheetName; opening: number };

/**
 * Which pop-up is open. A close names the opening it came from, so a close
 * from an earlier opening leaves the open one as it is: another pop-up, or the
 * same pop-up opened again since. That earlier close can be a change or a
 * refresh that answers after its pop-up was closed.
 */
export function useProfileInfoSheetState() {
  const [sheets, setSheets] = useState<{ open: OpenProfileInfoSheet | null; openings: number }>({ open: null, openings: 0 });
  const setOpen = useCallback(
    (name: ProfileInfoSheetName) => setSheets(({ openings }) => ({ open: { name, opening: openings + 1 }, openings: openings + 1 })),
    [],
  );
  const close = useCallback(
    (opening: number) => setSheets((current) => (current.open?.opening === opening ? { ...current, open: null } : current)),
    [],
  );
  return { close, open: sheets.open, setOpen };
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
  open: OpenProfileInfoSheet | null;
  /** Closes the opening named, only while it is still the open one. */
  onClose(opening: number): void;
  password: ProfileInfoPasswordActions | null;
  emailChange?: ProfileInfoEmailChangeActions | null;
  phoneChange?: ProfileInfoPhoneChangeActions | null;
  /** The change-phone pop-up's way to today's Verify Phone page. */
  onVerifyPhone(): void;
}) {
  // Each drawn pop-up keeps the close of its own opening, also while it slides out.
  const opening = open?.opening ?? 0;
  const close = () => onClose(opening);
  return (
    <>
      <GuideSheetPresence>{open?.name === "password" && password ? <ProfileInfoPasswordSheet actions={password} onClose={close} /> : null}</GuideSheetPresence>
      <GuideSheetPresence>{open?.name === "emailChange" && emailChange ? <ProfileInfoEmailChangeSheet actions={emailChange} onClose={close} /> : null}</GuideSheetPresence>
      <GuideSheetPresence>
        {open?.name === "phoneChange" && phoneChange ? <ProfileInfoPhoneChangeSheet actions={phoneChange} onClose={close} onVerifyPhone={onVerifyPhone} /> : null}
      </GuideSheetPresence>
    </>
  );
}
