import { screen } from "@testing-library/react";
import type { SharedValue } from "react-native-reanimated";
import { describe, expect, it, vi } from "vitest";

import { BurstField } from "@mobile/launch/intro/BurstField";
import { GoCoin } from "@mobile/launch/intro/GoCoin";
import { Halo } from "@mobile/launch/intro/Halo";
import { ZoomDisc } from "@mobile/launch/intro/ZoomDisc";

/*
 * The intro's cast (brief §4.1), each piece on its own: size, testID, and that
 * it is decoration hidden from assistive technology. Values are passed as the
 * boxes the Reanimated stub uses, so each style is the frame those values give.
 */

const { render } = await vi.importActual<typeof import("@testing-library/react")>(
  "@testing-library/react",
);

const box = <T,>(value: T) => ({ value }) as unknown as SharedValue<T>;

function style(testId: string) {
  return getComputedStyle(screen.getByTestId(testId));
}

function expectDecorative(testId: string) {
  expect(screen.getByTestId(testId).getAttribute("aria-hidden"), testId).toBe("true");
}

describe("GoCoin", () => {
  it("is a 96 dp coin with the GO mark, hidden from assistive technology", () => {
    render(<GoCoin flip={box(0)} float={box(0)} opacity={box(1)} scale={box(0.66)} />);
    expect(style("launch-intro-coin").width).toBe("96px");
    expect(style("launch-intro-coin").height).toBe("96px");
    // The mark and its 1 dp highlight.
    expect(screen.getAllByText("GO")).toHaveLength(2);
    expectDecorative("launch-intro-coin");
  });

  it("pops and floats with transforms only", () => {
    render(<GoCoin flip={box(1)} float={box(3)} opacity={box(0.5)} scale={box(0.66)} />);
    const coin = style("launch-intro-coin");
    expect(coin.opacity).toBe("0.5");
    expect(coin.transform).toContain("translateY(3px)");
    expect(coin.transform).toContain("scale(0.66)");
  });

  it("is edge-on at the flip's midpoint", () => {
    render(<GoCoin flip={box(0.5)} float={box(0)} opacity={box(1)} scale={box(0.5)} />);
    expect(style("launch-intro-coin").transform).toContain("scaleX(0.01)");
  });
});

describe("Halo", () => {
  it("is a 176 dp glow, invisible and at 0.70 before the bloom", () => {
    render(<Halo bloom={box(0)} dim={box(1)} squeeze={box(1)} />);
    const halo = style("launch-intro-halo");
    expect(halo.width).toBe("176px");
    expect(halo.height).toBe("176px");
    expect(halo.opacity).toBe("0");
    expect(halo.transform).toContain("scale(0.7)");
    expectDecorative("launch-intro-halo");
  });

  it("blooms to full size and opacity, then squeezes and dims by its factors", () => {
    render(<Halo bloom={box(1)} dim={box(0.6)} squeeze={box(0.55)} />);
    const halo = style("launch-intro-halo");
    expect(halo.opacity).toBe("0.6");
    expect(halo.transform).toContain("scale(0.55)");
  });
});

describe("BurstField", () => {
  it("has a 96 dp brand-green ring and eight sparkles, all decoration", () => {
    render(
      <BurstField
        opacity={box(0)}
        ringOpacity={box(0)}
        ringScale={box(1)}
        scale={box(0.4)}
        travel={box(0)}
      />,
    );
    const ring = style("launch-intro-ring");
    expect(ring.width).toBe("96px");
    expect(ring.borderTopWidth).toBe("2px");
    expect(ring.borderTopColor).toBe("rgba(0, 204, 153, 1.00)");
    expect(screen.getAllByTestId(/^launch-intro-sparkle-\d$/)).toHaveLength(8);
    expectDecorative("launch-intro-burst");
  });

  it("flies each sparkle out along its own direction", () => {
    render(
      <BurstField
        opacity={box(1)}
        ringOpacity={box(0.8)}
        ringScale={box(2.6)}
        scale={box(1)}
        travel={box(72)}
      />,
    );
    expect(style("launch-intro-ring").transform).toContain("scale(2.6)");
    // 22.5°: right and slightly down (RN's y axis points down).
    const first = style("launch-intro-sparkle-0").transform;
    expect(first).toMatch(/translateX\(66\.5\d*px\)/);
    expect(first).toMatch(/translateY\(27\.5\d*px\)/);
    // 202.5°: the mirror image.
    const opposite = style("launch-intro-sparkle-4").transform;
    expect(opposite).toMatch(/translateX\(-66\.5\d*px\)/);
    expect(opposite).toMatch(/translateY\(-27\.5\d*px\)/);
  });
});

describe("ZoomDisc", () => {
  it("is a 60 dp disc, gold over the handoff ground, hidden until the zoom", () => {
    render(<ZoomDisc gold={box(1)} opacity={box(0)} scale={box(1)} />);
    const disc = style("launch-intro-disc");
    expect(disc.width).toBe("60px");
    expect(disc.height).toBe("60px");
    expect(disc.opacity).toBe("0");
    expect(style("launch-intro-disc-gold").backgroundColor).toBe("rgba(255, 194, 26, 1.00)");
    expectDecorative("launch-intro-disc");
  });

  it("scales up and lets the gold go", () => {
    render(<ZoomDisc gold={box(0)} opacity={box(1)} scale={box(19)} />);
    expect(style("launch-intro-disc").transform).toContain("scale(19)");
    expect(style("launch-intro-disc-gold").opacity).toBe("0");
  });
});
