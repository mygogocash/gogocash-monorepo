import { describe, expect, it } from "vitest";
import * as contracts from "@gogocash/contracts";

const light = { background: "#FFFFFF", text: "#111111", accent: "#005A46" };
const dark = { background: "#111111", text: "#FFFFFF", accent: "#63E6BE" };

describe("shared engagement appearance", () => {
  it("accepts accessible custom palettes and rejects alpha, CSS and unreadable colors", () => {
    expect(
      contracts.validateFlashSaleAppearance({ preset: "custom", light, dark }),
    ).toEqual({ ok: true });
    for (const color of [
      "red",
      "#fff",
      "#FFFFFF00",
      "url(https://example.com)",
      "#GGGGGG",
    ]) {
      expect(
        contracts.validateFlashSaleAppearance({
          preset: "custom",
          light: { ...light, background: color },
          dark,
        }).ok,
      ).toBe(false);
    }
    expect(
      contracts.validateFlashSaleAppearance({
        preset: "custom",
        light: { ...light, text: "#888888" },
        dark,
      }).ok,
    ).toBe(false);
    expect(
      contracts.validateFlashSaleAppearance({
        preset: "custom",
        light: { ...light, accent: "#AAAAAA" },
        dark,
      }).ok,
    ).toBe(false);
    expect(
      contracts.validateFlashSaleAppearance({
        preset: "custom",
        light,
        dark: { ...dark, text: "#222222" },
      }).ok,
    ).toBe(false);
  });

  it("resolves solid custom colors and safe defaults for malformed or old payloads", () => {
    expect(
      contracts.resolveFlashSaleAppearance(
        { preset: "custom", light, dark },
        false,
      ),
    ).toMatchObject({ ...light, backgroundEnd: "#FFFFFF", solid: true });
    expect(
      contracts.resolveFlashSaleAppearance(
        { preset: "custom", light, dark },
        true,
      ),
    ).toMatchObject({ ...dark, backgroundEnd: "#111111", solid: true });
    for (const malformed of [
      undefined,
      null,
      {},
      { preset: "unknown" },
      { preset: "custom", light },
    ]) {
      expect(contracts.resolveFlashSaleAppearance(malformed, false)).toEqual(
        contracts.resolveFlashSaleAppearance({ preset: "coral" }, false),
      );
    }
  });

  it("keeps every preset legible at both gradient ends in both modes", () => {
    for (const preset of ["coral", "green", "blue"]) {
      for (const isDark of [false, true]) {
        const p = contracts.resolveFlashSaleAppearance({ preset }, isDark);
        for (const bg of [p.background, p.backgroundEnd]) {
          expect(
            contracts.opaqueHexContrast(p.text, bg),
          ).toBeGreaterThanOrEqual(4.5);
          expect(
            contracts.opaqueHexContrast(p.accent, bg),
          ).toBeGreaterThanOrEqual(3);
        }
        expect(
          contracts.opaqueHexContrast(p.onAccent, p.accent),
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("validates all supported widget geometry and rejects unsafe or partial values", () => {
    for (const size of [48, 64, 80])
      for (const shape of ["circle", "rounded-square", "artwork"])
        for (const corner of [
          "top-left",
          "top-right",
          "bottom-left",
          "bottom-right",
        ]) {
          const appearance = { size, shape, corner };
          expect(
            contracts.validateFloatingWidgetAppearance(appearance),
          ).toEqual({ ok: true });
          expect(contracts.resolveFloatingWidgetAppearance(appearance)).toEqual(
            appearance,
          );
        }
    for (const appearance of [
      { size: 49 },
      { size: 64, shape: "circle", corner: "center" },
      [],
      true,
    ]) {
      expect(contracts.validateFloatingWidgetAppearance(appearance).ok).toBe(
        false,
      );
      expect(contracts.resolveFloatingWidgetAppearance(appearance)).toEqual({
        size: 64,
        shape: "circle",
        corner: "bottom-right",
      });
    }
    expect(contracts.validateFloatingWidgetAppearance(null).ok).toBe(true);
    expect(contracts.validateFlashSaleAppearance(undefined).ok).toBe(true);
  });
});
