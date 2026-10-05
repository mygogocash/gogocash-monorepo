import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { welcomeCards, type OnboardingCard } from "@mobile/onboarding/onboardingCards";
import { WelcomeCarouselV2 } from "@mobile/onboarding/v2/WelcomeCarouselV2";
import { buildWelcomeModel } from "@mobile/onboarding/v2/welcomeModel";

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: 390 }),
  };
});

const motion = vi.hoisted(() => ({ reduced: false }));
vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => motion.reduced,
}));

afterEach(() => {
  motion.reduced = false;
});

/*
 * The v2 welcome's three mascot slides (owner mockup 2026-09-30), as the
 * member sees them in WelcomeCarouselV2: the art is transparent mascot
 * scenes on a mint band, and the app draws the claims that must stay true
 * per market (the partner logos, the brand count, the quests mention, the
 * cashback chip).
 */
function renderWelcome(cards: readonly OnboardingCard[]) {
  return render(
    <WelcomeCarouselV2
      cards={cards}
      onLogIn={vi.fn()}
      onOpenLanguage={vi.fn()}
      onSignUp={vi.fn()}
    />,
  );
}

const th = (overrides: Partial<Parameters<typeof buildWelcomeModel>[0]> = {}) =>
  welcomeCards(
    buildWelcomeModel({ market: "TH", questsLive: true, brandCount: 104, ...overrides }),
  );

describe("WelcomeCarouselV2 > mascot scenes", () => {
  it("given Thailand > then the three scenes sit on the mint band, in order", () => {
    renderWelcome(th());
    expect(screen.getByTestId("onboarding-band")).toBeTruthy();
    for (const id of ["cashback", "brands", "rewards"]) {
      expect(screen.getByTestId(`onboarding-scene-${id}`)).toBeTruthy();
    }
    expect(
      screen.getAllByTestId(/^onboarding-card-/).map((node) => node.getAttribute("data-testid")),
    ).toEqual(["onboarding-card-hook", "onboarding-card-brands_wall", "onboarding-card-rewards"]);
  });

  it("given Thailand's live count of 104 > then the brands slide claims 100+ and rings real Thai partners", () => {
    renderWelcome(th());
    const brands = screen.getByTestId("onboarding-card-brands_wall");
    expect(brands.textContent).toContain("Shop all your favourite brands");
    expect(brands.textContent).toContain("Deals from 100+ leading partners.");
    expect(screen.getByTestId("onboarding-logo-shopee")).toBeTruthy();
    // One spoken element names every brand; the tiles carry no text.
    expect(
      screen.getByTestId("onboarding-brands_wall-logos").getAttribute("aria-label"),
    ).toContain("Shopee");
  });

  it("given no count yet (loading, offline or a small catalogue) > then no number is claimed", () => {
    renderWelcome(th({ brandCount: null }));
    const brands = screen.getByTestId("onboarding-card-brands_wall").textContent ?? "";
    expect(brands).toContain("Deals from leading partners, all in one app.");
    expect(brands).not.toMatch(/\d/);
  });

  it("given Vietnam > then no Thai partner is borrowed and the count is Vietnam's own", () => {
    renderWelcome(
      welcomeCards(buildWelcomeModel({ market: "VN", questsLive: false, brandCount: 69 })),
    );
    expect(screen.queryAllByTestId(/^onboarding-logo-/)).toEqual([]);
    expect(screen.getByTestId("onboarding-card-brands_wall").textContent).toContain(
      "Deals from 60+ leading partners.",
    );
  });

  it("given Thailand > then the cashback scene's three bubbles carry Shopee, Lazada and Klook, hidden from screen readers", () => {
    renderWelcome(th());
    const hook = screen.getByTestId("onboarding-card-hook");
    const bubbles = within(hook).getAllByTestId(/^onboarding-bubble-/);
    expect(bubbles.map((node) => node.getAttribute("data-testid"))).toEqual([
      "onboarding-bubble-shopee",
      "onboarding-bubble-lazada",
      "onboarding-bubble-klook",
    ]);
    // Placed where the helper maps each disc: left to right Shopee, Klook,
    // Lazada; top to bottom Klook, Shopee, Lazada (the art's disc centres).
    const at = (id: string, side: "left" | "top") =>
      parseFloat((within(hook).getByTestId(`onboarding-bubble-${id}`) as HTMLElement).style[side]);
    expect(at("shopee", "left")).toBeLessThan(at("klook", "left"));
    expect(at("klook", "left")).toBeLessThan(at("lazada", "left"));
    expect(at("klook", "top")).toBeLessThan(at("shopee", "top"));
    expect(at("shopee", "top")).toBeLessThan(at("lazada", "top"));
    for (const bubble of bubbles) {
      // Decorative, like the mascot: the slide's text carries the claim.
      expect(bubble.closest('[aria-hidden="true"]')).not.toBeNull();
    }
    // The other scenes have no empty bubbles to fill.
    expect(
      within(screen.getByTestId("onboarding-card-brands_wall")).queryAllByTestId(/^onboarding-bubble-/),
    ).toEqual([]);
  });

  it("given Vietnam > then the bubbles get neutral icons and never a Thai partner's mark", () => {
    renderWelcome(
      welcomeCards(buildWelcomeModel({ market: "VN", questsLive: false, brandCount: 69 })),
    );
    expect(screen.queryAllByTestId(/^onboarding-bubble-(shopee|lazada|klook)$/)).toEqual([]);
    expect(
      screen.getAllByTestId(/^onboarding-bubble-/).map((node) => node.getAttribute("data-testid")),
    ).toEqual([
      "onboarding-bubble-storefront",
      "onboarding-bubble-cart",
      "onboarding-bubble-ticket",
    ]);
  });

  it("given the rewards slide > then the chip says cashback arrived and never shows an amount", () => {
    renderWelcome(th());
    const chip = screen.getByTestId("onboarding-rewards-chip");
    expect(chip.textContent).toBe("Cashback received!");
    expect(chip.textContent).not.toMatch(/\d|฿/);
    expect(screen.getByTestId("onboarding-card-rewards").textContent).toContain(
      "cashback, quests and perks",
    );
  });

  it("given quests not live > then the rewards slide does not name them", () => {
    renderWelcome(th({ questsLive: false }));
    const rewards = screen.getByTestId("onboarding-card-rewards").textContent ?? "";
    expect(rewards).toContain("cashback and perks");
    expect(rewards).not.toMatch(/quest/i);
  });

  describe("given a scene with a loop", () => {
    const withLoop = () =>
      th().map((card) =>
        card.scene ? { ...card, scene: { ...card.scene, animated: card.scene.still } } : card,
      );

    it("> then only the slide on screen plays it", () => {
      renderWelcome(withLoop());
      expect(screen.getByTestId("onboarding-scene-cashback-loop")).toBeTruthy();
      expect(screen.getByTestId("onboarding-scene-brands")).toBeTruthy();
      expect(screen.queryByTestId("onboarding-scene-brands-loop")).toBeNull();
    });

    it("> and Reduce Motion is on > then every slide shows the still", () => {
      motion.reduced = true;
      renderWelcome(withLoop());
      expect(screen.queryAllByTestId(/^onboarding-scene-.*-loop$/)).toEqual([]);
      expect(screen.getByTestId("onboarding-scene-cashback")).toBeTruthy();
    });
  });
});
