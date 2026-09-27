import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { resolveAppChrome } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import { resolveServiceArt } from "@mobile/components/v2/serviceArt/resolveServiceArt";
import {
  SERVICE_ART,
  SERVICE_ART_TILE,
  resolveServiceArtId,
  serviceArtShapes,
} from "@mobile/components/v2/serviceArt/serviceArtShapes";
import {
  gatedCustomerServices,
  resolveCustomerServices,
} from "@mobile/navigation/customerServiceRegistry";
import {
  getServiceArtPalette,
  type ServiceArtPalette,
} from "@mobile/theme/serviceColors";
import { v2Shape } from "@mobile/theme/v2Tokens";

/*
 * v2 service art: every service a member can see draws its OWN colourful
 * illustration (Gojek-pattern tiles), from tokenised colours only, identical
 * in light and dark, with a neutral, accent-free silhouette when disabled.
 */

const ART_DIR = path.resolve(__dirname, "../components/v2/serviceArt");

/** Every id the registry can hand a ServiceTile, with every gate open, plus More. */
function everyRegistryServiceId(): readonly string[] {
  const chrome = resolveAppChrome([], "TH");
  const services = resolveCustomerServices({
    chrome: {
      ...chrome,
      features: { ...chrome.features, quest: "live", referral: "live" },
    },
    goLinkMode: "enabled",
    allowedProfileHrefs: gatedCustomerServices.map((service) => service.href),
  });
  return [...services.map((service) => service.id), "more"];
}

function paletteColors(palette: ServiceArtPalette): Set<string> {
  return new Set(Object.values(palette));
}

/** Colours an art may use: its own palette plus any hue it borrows (More grid). */
function allowedColors(id: string, disabled: boolean): Set<string> {
  const allowed = paletteColors(getServiceArtPalette(id, { disabled }));
  for (const shape of serviceArtShapes(id, { disabled })) {
    const dot = shape.paint.indexOf(".");
    if (dot < 0) continue;
    for (const color of paletteColors(
      getServiceArtPalette(shape.paint.slice(0, dot), { disabled }),
    )) {
      allowed.add(color);
    }
  }
  return allowed;
}

function usedColors(id: string, disabled = false): string[] {
  const art = resolveServiceArt(id, { disabled });
  return [
    ...art.paths.flatMap((p) => (p.fill.kind === "color" ? [p.fill.color] : [])),
    ...art.gradients.flatMap((g) => [g.from, g.to]),
  ];
}

describe("v2 service art", () => {
  const ids = everyRegistryServiceId();

  it("given the registry > then it still offers the twelve services the art set covers", () => {
    expect([...ids].sort()).toEqual(
      [
        "credit-score",
        "deals",
        "favorite",
        "golink",
        "gototrack",
        "membership",
        "more",
        "quest",
        "referral",
        "shop",
        "spend",
        "travel",
      ].sort(),
    );
  });

  it("given every registry service id > then each draws its own, distinct illustration", () => {
    const signatures = new Map<string, string>();
    for (const id of ids) {
      const art = resolveServiceArt(id);
      expect(art.artId, id).toBe(id);
      expect(art.paths.length, id).toBeGreaterThan(4);
      signatures.set(id, art.paths.map((p) => p.d).join("|"));
    }
    expect(new Set(signatures.values()).size).toBe(ids.length);
  });

  it("given an unknown service id > then it falls back to the neutral More art", () => {
    expect(resolveServiceArtId("not-a-service")).toBe("more");
    expect(resolveServiceArt("not-a-service")).toEqual(resolveServiceArt("more"));
  });

  it("given any art > then it is multi-colour and every colour comes from the service palette or the shared accents", () => {
    for (const id of ids) {
      const used = usedColors(id);
      expect(new Set(used).size, `${id} colour count`).toBeGreaterThanOrEqual(3);
      const allowed = allowedColors(id, false);
      expect(used.filter((color) => !allowed.has(color)), id).toEqual([]);
    }
  });

  it("given the art palette > then it ignores the theme (Gojek keeps art identical in dark mode)", () => {
    // getServiceArtPalette takes no theme; the art source never reads one.
    expect(getServiceArtPalette.length).toBeLessThanOrEqual(2);
    const source = readdirSync(ART_DIR)
      .map((file) => readFileSync(path.join(ART_DIR, file), "utf8"))
      .join("\n");
    expect(source).not.toMatch(/useTheme|isDark|colorPalettes/);
  });

  it("given the art sources > then no colour literal is scattered in them (tokens live in serviceColors)", () => {
    for (const file of readdirSync(ART_DIR)) {
      const source = readFileSync(path.join(ART_DIR, file), "utf8");
      expect(source.match(/#[0-9a-f]{3,8}\b|rgba?\(/gi) ?? [], file).toEqual([]);
    }
  });

  it("given a disabled tile > then its art keeps the silhouette in the neutral palette and drops the gold accent", () => {
    const neutral = paletteColors(getServiceArtPalette("shop", { disabled: true }));
    for (const id of ids) {
      const full = serviceArtShapes(id);
      const muted = serviceArtShapes(id, { disabled: true });
      expect(muted.some((shape) => shape.accent), id).toBe(false);
      expect(muted, id).toEqual(full.filter((shape) => !shape.accent));
      expect(usedColors(id, true).filter((color) => !neutral.has(color)), id).toEqual([]);
    }
    // The gold flourish is what disappears — never the object itself.
    expect(serviceArtShapes("golink").some((shape) => shape.accent)).toBe(true);
    expect(serviceArtShapes("golink", { disabled: true }).length).toBeGreaterThan(4);
    expect(getServiceArtPalette("golink", { disabled: true })).toEqual(
      getServiceArtPalette("shop", { disabled: true }),
    );
  });

  it("given the tile geometry > then the art pops past the plate like Gojek's without leaving the cell", () => {
    expect(SERVICE_ART_TILE.radius).toBe(v2Shape.tile + 4);
    expect(SERVICE_ART_TILE.overflow).toBeGreaterThan(0);
    // Gojek art breaks its tile by at most ~8dp top/right.
    expect(SERVICE_ART_TILE.overflow).toBeLessThanOrEqual(8);
    expect(SERVICE_ART_TILE.art).toBeGreaterThanOrEqual(46);
    expect(SERVICE_ART_TILE.disabledOpacity).toBeGreaterThanOrEqual(0.6);
  });

  it("given one art > then its gradient keys are unique so each paints its own fill", () => {
    for (const id of Object.keys(SERVICE_ART)) {
      const keys = resolveServiceArt(id).gradients.map((g) => g.key);
      expect(new Set(keys).size, id).toBe(keys.length);
    }
  });
});
