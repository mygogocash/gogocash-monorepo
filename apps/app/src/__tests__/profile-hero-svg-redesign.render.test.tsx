import { createElement, type ReactElement } from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { ToastProvider } from "@mobile/components/Toast";
import { ProfileHeroCard } from "@mobile/components/ProfileHeroCard";
import { ProfileStatusPill } from "@mobile/components/ProfileStatusPill";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import type { MobileSession } from "@mobile/auth/session";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

/**
 * Owner redesign 2026-08-12 — GoGoCash_E2E_Customer_Card_Shadow.svg, previewed
 * and approved before build. Two owner amendments to the SVG:
 *   1. the row/copy glyphs come from the app's own icon set, not the SVG's
 *      hand-drawn paths, so the hero can never drift from every other screen;
 *   2. a paid member's pill reads only "GoGoPass" / "GoGoPass Pro".
 *
 * This suite renders the card. The numbers live in the spec suite next door.
 */
function withProviders(node: ReactElement): ReactElement {
  return createElement(
    ThemeProvider,
    {},
    createElement(LocaleProvider, {}, createElement(ToastProvider, {}, node)),
  );
}

function session(overrides: Partial<MobileSession> = {}): MobileSession {
  return {
    _id: "6a78a0fa0b79a708a0801115",
    email: "e2e@example.com",
    username: "E2E Customer",
    ...overrides,
  } as MobileSession;
}

function renderHero(overrides: Partial<MobileSession> = {}) {
  return render(withProviders(createElement(ProfileHeroCard, { session: session(overrides) })));
}

function renderPill(tier?: string) {
  return render(withProviders(createElement(ProfileStatusPill, { tier })));
}

describe("profile hero status pill (render)", () => {
  // GoGoPass fails closed (brief section 9): only "1" shows member wording.
  beforeEach(() => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("given a free member > then the pill reads GoGoCash User", () => {
    renderPill(undefined);
    expect(screen.getByText("GoGoCash User")).toBeTruthy();
  });

  it("given a gogopass member > then the pill reads only GoGoPass", () => {
    renderPill("gogopass");
    expect(screen.getByText("GoGoPass")).toBeTruthy();
    expect(screen.queryByText("GoGoCash User")).toBeNull();
  });

  it("given a gogopass-pro member > then the pill reads GoGoPass Pro", () => {
    renderPill("gogopass-pro");
    expect(screen.getByText("GoGoPass Pro")).toBeTruthy();
    expect(screen.queryByText("GoGoCash User")).toBeNull();
  });

  it('given the rollout flag off > then a paid tier shows no GoGoPass wording', () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "0");
    renderPill("gogopass");
    expect(screen.getByText("GoGoCash User")).toBeTruthy();
    expect(screen.queryByText("GoGoPass")).toBeNull();
  });

  it("given a paid member > then the pill is labelled as a membership for screen readers", () => {
    renderPill("gogopass");
    expect(screen.getByLabelText("GoGoPass member")).toBeTruthy();
  });

  it("given a free member > then there is no membership wording to read out", () => {
    renderPill(undefined);
    expect(screen.queryByLabelText("GoGoPass member")).toBeNull();
  });
});

describe("profile hero card (render)", () => {
  it("mounts the pill inside the hero, under the member name", () => {
    renderHero();
    expect(screen.getByText("E2E Customer")).toBeTruthy();
    expect(screen.getByText("GoGoCash User")).toBeTruthy();
  });

  it("still names both meta rows in words, not by icon alone", () => {
    // The icon badges are decorative — the row must stay identifiable to a
    // screen reader and to anyone who cannot tell the two glyphs apart.
    renderHero();
    expect(screen.getByText("User ID")).toBeTruthy();
    expect(screen.getByText("invite link")).toBeTruthy();
  });

  it("keeps both copy controls addressable and at an accessible size", () => {
    renderHero();
    const copyUserId = screen.getByLabelText("Copy User ID");
    const style = getComputedStyle(copyUserId);

    expect(copyUserId).toBeTruthy();
    expect(screen.getByLabelText("Copy invite link")).toBeTruthy();
    // WCAG 2.2 SC 2.5.8 floor. react-native-web 0.21 implements hitSlop only on
    // the legacy Touchable, so on web the painted box IS the tap target.
    expect(Number.parseFloat(style.height)).toBeGreaterThanOrEqual(24);
    expect(Number.parseFloat(style.width)).toBeGreaterThanOrEqual(24);
  });

  it("renders the member's real id, never the parity fixture", () => {
    // Field bug 2026-07-10: the fixture id showed on live accounts. The
    // redesign must not reintroduce it, so assert in backend mode.
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    renderHero();
    expect(screen.getByText("6a78a0fa0b79a708a0801115")).toBeTruthy();
    expect(screen.queryByText("204815963")).toBeNull();
    vi.unstubAllEnvs();
  });
});
