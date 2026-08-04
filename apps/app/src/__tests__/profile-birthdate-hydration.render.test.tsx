import { createElement, type ReactElement } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@mobile/components/Toast";
import { ProfileInfoPanel } from "@mobile/components/ProfileInfoPanel";
import type { MobileSession } from "@mobile/auth/session";

// Same seams the sibling ProfileInfoPanel render suite mocks.
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ accountDataSource: "backend" }),
}));
vi.mock("@mobile/account/useLinkedMyCashbackAccountRows", () => ({
  useLinkedMyCashbackAccountRows: () => [],
}));

const storedAgeVerification = vi.hoisted(() => ({
  current: { isLoading: false, verifiedBirthdate: null as string | null },
}));

vi.mock("@mobile/account/useStoredAgeVerification", () => ({
  useStoredAgeVerification: () => storedAgeVerification.current,
}));

const VERIFIED_BIRTHDATE = "14-03-1994";

/*
 * #1425 asks to "move the birth date to the Personal Information page". It is
 * ALREADY there — `ProfileReadOnlyRow label={tc("Birthdate")}` — and has never
 * shown anything: the panel seeds it with `useState("")` and nothing ever fills
 * it, so the row renders the empty-value dash for every member, including one
 * who has completed age verification.
 *
 * So the work is HYDRATION, not relocation.
 *
 * The trap it has to avoid is the one this file's subject already documents for
 * #411: the session and the profile read behind useStoredAgeVerification land
 * AFTER mount with no remount, so a one-shot useState initializer freezes at its
 * empty value forever. `username` handles that with an effect keyed on the
 * resolved value; birthdate had no effect at all.
 */
function renderPanel(
  session: MobileSession = { username: "Mock User" },
): ReturnType<typeof render> {
  const panel: ReactElement = createElement(ProfileInfoPanel, { session });
  return render(createElement(ToastProvider, {}, panel));
}

beforeEach(() => {
  storedAgeVerification.current = { isLoading: false, verifiedBirthdate: null };
});

describe("profile > Personal Information birthdate", () => {
  it("shows the stored birth date once the profile read lands", () => {
    storedAgeVerification.current = {
      isLoading: false,
      verifiedBirthdate: VERIFIED_BIRTHDATE,
    };

    renderPanel();

    expect(screen.getAllByText(VERIFIED_BIRTHDATE).length).toBeGreaterThan(0);
  });

  it("adopts a birth date that arrives after the first render (the #411 freeze)", () => {
    // The real failure mode. A useState initializer would pass the test above
    // and still fail here, because the value lands on a LATER render.
    const { rerender } = renderPanel();
    expect(screen.queryAllByText(VERIFIED_BIRTHDATE)).toHaveLength(0);

    storedAgeVerification.current = {
      isLoading: false,
      verifiedBirthdate: VERIFIED_BIRTHDATE,
    };
    rerender(
      createElement(
        ToastProvider,
        {},
        createElement(ProfileInfoPanel, { session: { username: "Mock User" } }),
      ),
    );

    expect(screen.getAllByText(VERIFIED_BIRTHDATE).length).toBeGreaterThan(0);
  });

  it("leaves the row empty when nothing is stored, rather than inventing a date", () => {
    renderPanel();

    expect(screen.queryAllByText(VERIFIED_BIRTHDATE)).toHaveLength(0);
  });
});
