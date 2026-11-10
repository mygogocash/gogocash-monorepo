"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut, useSession } from "next-auth/react";
import { useEffect, useId, useRef, useState } from "react";

import { isAdminDirectApiEnabled } from "@/lib/adminDirectApi";
import { performAdminSignOut } from "@/lib/adminSignOut";
import { apiClient } from "@/lib/api";

import Dialog from "../ui/Dialog";
import { ACCOUNT_PAGES, frameLabel } from "./frameNav";
import FrameThemeSwitch from "./FrameThemeSwitch";
import { isPhoneWindow } from "./phoneWindow";
import { isPlainClick } from "./plainClick";
import { clearRecentRecords } from "./recentPaletteRecords";

/** The profile menu as page 80 · 1D draws it (owner, 28 Oct 2026). */
const ENTRIES = [
  { label: frameLabel("/support"), href: "/support" },
  { label: ACCOUNT_PAGES["/profile"], href: "/profile" },
  { label: ACCOUNT_PAGES["/account-settings"], href: "/account-settings" },
] as const;

/**
 * Without matchMedia the menu is the popover, as it was before the sheet: a
 * sheet on a wide window would cover the page for a three-line menu.
 */
const SHEET_WITHOUT_MATCH_MEDIA = false;

/** "AD" for Admin, "SJ" for Somchai Jaidee: two letters for the button. */
function initials(name: string | null | undefined): string {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const letters =
    words.length > 1
      ? words[0].charAt(0) + words[1].charAt(0)
      : words[0].slice(0, 2);
  return letters.toUpperCase();
}

const ROW =
  "rounded-ggc-md text-ggc-body focus-visible:outline-ggc-accent flex items-center gap-2.5 px-2 focus-visible:outline-2 focus-visible:outline-offset-2";
/** A row that is not the current page. */
const ROW_INK = "text-ggc-ink hover:bg-ggc-line";
/** The current page, drawn as the section menu draws its current item. */
const ROW_CURRENT = "bg-ggc-accent-soft text-ggc-accent-strong font-bold";

/**
 * The frame's account button and its menu (#4354). Escape closes the menu and
 * returns focus to the button; a press outside or following an entry closes
 * it. Sign out is the classic header's transport-aware sign-out. Light and
 * dark are chosen with the frame's own switch (the rail, under Settings; the
 * phone dock's More sheet), on Account settings and on the sign-in page
 * (pages 83 and 81), and the frame follows the choice (D2, #4358; #5705 S5b).
 * The menu carries that switch only on a phone whose dock has no More, a role
 * with five sections or fewer (`phoneThemeSwitch`, review L1); from 768px the
 * rail has it, so the menu's copy is hidden there.
 *
 * Under 640px the menu is the kit Dialog's bottom sheet (#5707, UX review
 * P1-5). The 260px popover hangs from the avatar's right edge, and on a 360px
 * phone it opened mostly off-screen to the left, so Sign out could not be
 * reached. The sheet is the window's width, clear of the home bar, with 44px
 * rows, and the Dialog keeps focus, Escape and the scrim. The sheet and the
 * popover draw the same body, so the theme switch is in both. From 640px
 * nothing changes.
 */
export default function FrameProfileMenu({
  className,
  phoneThemeSwitch = false,
}: {
  /** Added to the button's wrapper: the top bar hides it on a phone while the search is open. */
  className?: string;
  /** Below 768px, draw the day and night switch above Sign out. */
  phoneThemeSwitch?: boolean;
}) {
  const { data: session } = useSession();
  const [open, setOpen] = useState(false);
  // Decided as the menu opens: a bottom sheet on a phone, else the popover.
  const [asSheet, setAsSheet] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const pathname = usePathname();

  useEffect(() => {
    // The sheet is a Dialog: it keeps its own Escape, focus and scrim.
    if (!open || asSheet) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    const onMouseDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onMouseDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onMouseDown);
    };
  }, [open, asSheet]);

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutError("");
    try {
      await performAdminSignOut({
        directApi: isAdminDirectApiEnabled(),
        revokeDirectSession: () => apiClient.logoutDirectAdminSession(),
        revokeBffSession: () => apiClient.logoutBffAdminSession(),
        nextAuthSignOut: async () => {
          // The server session is already revoked. A sign-out that cannot be
          // confirmed never reaches here, so the recent ids stay (#5796).
          clearRecentRecords(session?.user?.id ?? "");
          await signOut({ callbackUrl: "/signin" });
        },
        clearMockSession: () =>
          window.localStorage.removeItem("mock_authenticated"),
        redirectToSignIn: () => {
          clearRecentRecords(session?.user?.id ?? "");
          window.location.href = "/signin";
        },
      });
    } catch {
      setSignOutError(
        "Sign-out could not be confirmed. Your session is still active; try again.",
      );
    } finally {
      setSigningOut(false);
    }
  }

  // 36px rows in the popover as drawn, 44px touch targets in the sheet.
  const rowSize = asSheet ? "min-h-11" : "py-[7px]";

  const menuBody = (
    <>
      <div className="flex min-w-0 flex-col px-2 pt-1 pb-2">
        <span className="text-ggc-body text-ggc-ink truncate font-bold">
          {session?.user?.name}
        </span>
        <span className="text-ggc-caption text-ggc-ink-muted truncate">
          {session?.user?.email}
        </span>
      </div>
      <ul className="border-ggc-line flex flex-col gap-0.5 border-t pt-1">
        {ENTRIES.map((entry) => {
          const current = pathname === entry.href;
          return (
            <li key={entry.href}>
              <Link
                href={entry.href}
                aria-current={current ? "page" : undefined}
                // A new tab or window leaves this page, and the menu, as
                // they are (#5707 review round 2 L2).
                onClick={(event) => {
                  if (isPlainClick(event)) setOpen(false);
                }}
                // The current page is drawn as the section menu draws its
                // current item, not for screen readers alone (#5705
                // review round 1, L5).
                className={`${ROW} ${rowSize} ${current ? ROW_CURRENT : ROW_INK}`}
              >
                {entry.label}
              </Link>
            </li>
          );
        })}
      </ul>
      {phoneThemeSwitch ? (
        <div className="border-ggc-line border-t pt-1 md:hidden">
          <FrameThemeSwitch variant="row" />
        </div>
      ) : null}
      {signOutError ? (
        <p role="alert" className="text-ggc-caption text-ggc-danger m-0 px-2">
          {signOutError}
        </p>
      ) : null}
      <button
        type="button"
        disabled={signingOut}
        onClick={() => void handleSignOut()}
        className={`${ROW} ${ROW_INK} ${rowSize} text-left disabled:opacity-60`}
      >
        {signingOut ? "Signing out…" : "Sign out"}
      </button>
    </>
  );

  return (
    <div
      ref={rootRef}
      className={`relative${className ? ` ${className}` : ""}`}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-label="Open account menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => {
          if (!open) setAsSheet(isPhoneWindow(SHEET_WITHOUT_MATCH_MEDIA));
          setOpen((was) => !was);
        }}
        // design-ok: the frame's account button (AdminShell board), the same classes UserDropdown's frame look used. Below 640px it is the only way to Sign out, so it is a 44px target beside the 44px search icon (#5707 review round 1 L4).
        className="rounded-ggc-pill bg-ggc-ink font-ggc text-ggc-caption text-ggc-surface focus-visible:outline-ggc-focus flex h-9 w-9 flex-[0_0_36px] items-center justify-center p-0 font-bold focus-visible:outline-2 focus-visible:outline-offset-2 max-sm:h-11 max-sm:w-11 max-sm:flex-[0_0_44px]"
      >
        {initials(session?.user?.name)}
      </button>
      {open && asSheet ? (
        <Dialog
          title="Account"
          placement="sheet"
          closeLabel="Close"
          onClose={() => setOpen(false)}
          returnFocus={() => buttonRef.current}
        >
          <div id={menuId} className="flex flex-col gap-1">
            {menuBody}
          </div>
        </Dialog>
      ) : null}
      {open && !asSheet ? (
        <div
          id={menuId}
          className="rounded-ggc-xl border-ggc-line bg-ggc-surface shadow-ggc-panel absolute top-full right-0 z-50 mt-2 flex w-[260px] flex-col gap-1 border p-2"
        >
          {menuBody}
        </div>
      ) : null}
    </div>
  );
}
