import { render, screen, fireEvent, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * The three-card surface. `onboarding-seen.test.ts` owns the decision table and
 * the copy catalogue; this owns what a member can actually see and press.
 * The cards are the real per-market ones (the render config stubs their
 * bundled WebP marks).
 */
vi.mock("expo-image", () => ({ Image: () => null }));

import { legacyOnboardingCards } from "@mobile/onboarding/onboardingCards";
import { OnboardingScreen } from "@mobile/onboarding/OnboardingScreen";
import { ThemePreferenceOverride } from "@mobile/theme/ThemeProvider";

const TH = legacyOnboardingCards("TH", { dappStore: false });

/** react-native-web writes colours as `rgba(r, g, b, a)`; hex is accepted too. */
function channels(color: string): [number, number, number] {
  const rgb = /rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/.exec(color);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (hex) {
    const value = Number.parseInt(hex[1], 16);
    return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  }
  throw new Error(`unparsed colour: "${color}"`);
}

function luminance(color: string): number {
  const [r, g, b] = channels(color).map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground: string, background: string): number {
  const [hi, lo] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

/** The nearest painted surface behind a label: the first opaque ancestor background. */
function paintedBehind(node: HTMLElement): string {
  for (let el: HTMLElement | null = node; el; el = el.parentElement) {
    const fill = getComputedStyle(el).backgroundColor;
    if (fill && fill !== "transparent" && !/rgba\([^)]*,\s*0(\.0+)?\)$/.test(fill)) {
      return fill;
    }
  }
  throw new Error("no painted surface behind the label");
}

describe("OnboardingScreen", () => {
  it("given a first launch > then all three cards are mounted, in order", () => {
    render(<OnboardingScreen cards={TH} onFinish={vi.fn()} />);
    for (const id of ["brands", "payouts", "golink"]) {
      expect(screen.getByTestId(`onboarding-card-${id}`)).toBeTruthy();
    }
  });

  it("given the first card > then the CTA offers the next one, not the exit", () => {
    render(<OnboardingScreen cards={TH} onFinish={vi.fn()} />);
    expect(screen.getByTestId("onboarding-cta").textContent).toContain("Next");
  });

  it("given Skip > then it finishes without walking the cards", () => {
    // The escape hatch matters more than the tour: a member who wants in
    // should never have to swipe three times to get there.
    const onFinish = vi.fn();
    render(<OnboardingScreen cards={TH} onFinish={onFinish} />);
    fireEvent.click(screen.getByTestId("onboarding-skip"));
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it("given the CTA on the last card > then it finishes", () => {
    const onFinish = vi.fn();
    render(<OnboardingScreen cards={TH} onFinish={onFinish} />);
    const cta = screen.getByTestId("onboarding-cta");
    fireEvent.click(cta); // -> payouts
    fireEvent.click(cta); // -> golink
    expect(cta.textContent).toContain("Start earning");
    fireEvent.click(cta);
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it("given every logo > then it carries a label a screen reader can announce", () => {
    // The marks are images with no text of their own.
    render(<OnboardingScreen cards={TH} onFinish={vi.fn()} />);
    const shopee = screen.getByTestId("onboarding-logo-shopee");
    expect(shopee.getAttribute("aria-label")).toBe("Shopee");
  });

  it("given the brands card > then it makes no count claim", () => {
    render(<OnboardingScreen cards={TH} onFinish={vi.fn()} />);
    const brands = screen.getByTestId("onboarding-card-brands");
    expect(brands.textContent).toContain("Cashback every time you shop");
    expect(brands.textContent).not.toMatch(/\d+\+/);
  });

  it("given Thailand > then the payouts card names bank, PromptPay and crypto as text, and no wallet or messenger mark", () => {
    render(<OnboardingScreen cards={TH} onFinish={vi.fn()} />);
    const payouts = screen.getByTestId("onboarding-card-payouts");
    expect(payouts.textContent).toContain(
      "Withdraw to a bank account, PromptPay or a crypto wallet.",
    );
    expect(screen.getByTestId("onboarding-rail-bank").textContent).toBe("Bank Account");
    expect(screen.getByTestId("onboarding-rail-promptpay").textContent).toBe("PromptPay");
    expect(screen.getByTestId("onboarding-rail-crypto").textContent).toBe("Crypto Wallet");
    expect(payouts.textContent).not.toMatch(/LINE Pay|MetaMask|Telegram|World|Base/);
    expect(payouts.querySelector('[data-testid^="onboarding-logo-"]')).toBeNull();
  });

  it("given dark mode > then the payout pills and the CTA keep their labels readable (>= 4.5:1)", () => {
    // The green ground is theme-invariant, so the white pills and the white
    // CTA on it must be too: a themed card turns near-black in dark mode and
    // the deep-ink label on it drops to about 1:1.
    render(
      <ThemePreferenceOverride preference="dark">
        <OnboardingScreen cards={TH} onFinish={vi.fn()} />
      </ThemePreferenceOverride>,
    );
    for (const [rail, text] of [
      ["bank", "Bank Account"],
      ["promptpay", "PromptPay"],
      ["crypto", "Crypto Wallet"],
    ]) {
      const label = within(screen.getByTestId(`onboarding-rail-${rail}`)).getByText(text);
      const ratio = contrast(getComputedStyle(label).color, paintedBehind(label));
      expect(ratio, rail).toBeGreaterThanOrEqual(4.5);
    }
    const ctaLabel = within(screen.getByTestId("onboarding-cta")).getByText("Next");
    expect(
      contrast(getComputedStyle(ctaLabel).color, paintedBehind(ctaLabel)),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("given Vietnam > then the payouts card names a crypto wallet only", () => {
    render(<OnboardingScreen cards={legacyOnboardingCards("VN", { dappStore: false })} onFinish={vi.fn()} />);
    const payouts = screen.getByTestId("onboarding-card-payouts");
    expect(payouts.textContent).toContain("Withdraw to a crypto wallet.");
    expect(screen.getByTestId("onboarding-rail-crypto")).toBeTruthy();
    expect(screen.queryByTestId("onboarding-rail-bank")).toBeNull();
    expect(screen.queryByTestId("onboarding-rail-promptpay")).toBeNull();
  });

  it("given one payout rail > then the title offers no choice; given several > then it does", () => {
    // "Get paid your way" promises options. A crypto-only market has one.
    const { unmount } = render(
      <OnboardingScreen cards={legacyOnboardingCards("VN", { dappStore: false })} onFinish={vi.fn()} />,
    );
    const single = screen.getByTestId("onboarding-card-payouts");
    expect(single.textContent).toContain("Withdraw your cashback");
    expect(single.textContent).not.toContain("Get paid your way");
    unmount();

    render(<OnboardingScreen cards={TH} onFinish={vi.fn()} />);
    expect(screen.getByTestId("onboarding-card-payouts").textContent).toContain(
      "Get paid your way",
    );
  });

  it("given a market with no payout rails > then the payouts card is left out rather than guessed", () => {
    render(<OnboardingScreen cards={legacyOnboardingCards("US", { dappStore: false })} onFinish={vi.fn()} />);
    expect(screen.queryByTestId("onboarding-card-payouts")).toBeNull();
    expect(screen.getByTestId("onboarding-dots").children).toHaveLength(2);
  });

  it("given the GoGoLink card > then it shows a tracked result instead of a logo cloud", () => {
    render(<OnboardingScreen cards={TH} onFinish={vi.fn()} />);
    const stage = screen.getByTestId("onboarding-golink-stage");
    expect(stage.textContent).toContain("https://shopee.co.th/");
    expect(stage.textContent).toContain("Cashback tracked");
  });

  it("given a dot per card > then the pager advertises how far the tour runs", () => {
    render(<OnboardingScreen cards={TH} onFinish={vi.fn()} />);
    expect(screen.getByTestId("onboarding-dots").children).toHaveLength(3);
  });

  it("given the cards settle > then each one is reported once, the first on mount", () => {
    const onStepViewed = vi.fn();
    render(<OnboardingScreen cards={TH} onFinish={vi.fn()} onStepViewed={onStepViewed} />);
    expect(onStepViewed.mock.calls).toEqual([[0]]);
    fireEvent.click(screen.getByTestId("onboarding-cta"));
    expect(onStepViewed.mock.calls).toEqual([[0], [1]]);
  });
});
