"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut, useSession } from "next-auth/react";
import { useEffect, useId, useRef, useState } from "react";

import { isAdminDirectApiEnabled } from "@/lib/adminDirectApi";
import { performAdminSignOut } from "@/lib/adminSignOut";
import { apiClient } from "@/lib/api";

import { ACCOUNT_PAGES, frameLabel } from "./frameNav";
import FrameThemeSwitch from "./FrameThemeSwitch";
import { isPlainClick } from "./plainClick";

/** The profile menu as page 80 · 1D draws it (owner, 28 Oct 2026). */
const ENTRIES = [
  { label: frameLabel("/support"), href: "/support" },
  { label: ACCOUNT_PAGES["/profile"], href: "/profile" },
  { label: ACCOUNT_PAGES["/account-settings"], href: "/account-settings" },
] as const;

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
 */
export default function FrameProfileMenu({
  phoneThemeSwitch = false,
}: {
  /** Below 768px, draw the day and night switch above Sign out. */
  phoneThemeSwitch?: boolean;
}) {
  const { data: session } = useSession();
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const pathname = usePathname();

  useEffect(() => {
    if (!open) return;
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
  }, [open]);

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
          await signOut({ callbackUrl: "/signin" });
        },
        clearMockSession: () =>
          window.localStorage.removeItem("mock_authenticated"),
        redirectToSignIn: () => {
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

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-label="Open account menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((was) => !was)}
        // design-ok: the frame's account button (AdminShell board), the same classes UserDropdown's frame look used.
        className="rounded-ggc-pill bg-ggc-ink font-ggc text-ggc-caption text-ggc-surface focus-visible:outline-ggc-focus flex h-9 w-9 flex-[0_0_36px] items-center justify-center p-0 font-bold focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        {initials(session?.user?.name)}
      </button>
      {open ? (
        <div
          id={menuId}
          className="rounded-ggc-xl border-ggc-line bg-ggc-surface shadow-ggc-panel absolute top-full right-0 z-50 mt-2 flex w-[260px] flex-col gap-1 border p-2"
        >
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
                    className={`rounded-ggc-md text-ggc-body focus-visible:outline-ggc-accent flex items-center gap-2.5 px-2 py-[7px] focus-visible:outline-2 focus-visible:outline-offset-2 ${
                      current
                        ? "bg-ggc-accent-soft text-ggc-accent-strong font-bold"
                        : "text-ggc-ink hover:bg-ggc-line"
                    }`}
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
            <p
              role="alert"
              className="text-ggc-caption text-ggc-danger m-0 px-2"
            >
              {signOutError}
            </p>
          ) : null}
          <button
            type="button"
            disabled={signingOut}
            onClick={() => void handleSignOut()}
            className="rounded-ggc-md text-ggc-body focus-visible:outline-ggc-accent text-ggc-ink hover:bg-ggc-line flex items-center gap-2.5 px-2 py-[7px] text-left focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60"
          >
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
