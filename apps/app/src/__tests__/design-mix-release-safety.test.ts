import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { addDesignMixLightFontLink, DESIGN_MIX_LIGHT_FONT_HREF, loadDesignMixLightFont } from "@mobile/design/designMixFonts";

/**
 * The local design mix must leave a release build exactly as main had it (owner,
 * 2026-10-02: "NEVER GO LIVE"). isDesignMixOn() is false there; these guard the
 * parts that cannot sit behind it: the web page shell and the launch fonts.
 */
const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relativePath: string) => fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

describe("design mix > release builds load what main loads", () => {
  it("web page shell > given a release export > then it has no DM Sans Light stylesheet", () => {
    expect(read("public/index.html")).not.toContain("wght@300");
  });

  it("launch fonts > given any build > then the always-loaded set has no DM Sans Light and only the mix set adds it", () => {
    const source = read("src/theme/appFonts.ts");
    const always = source.match(/export const gogoCashRuntimeFonts = \{([\s\S]*?)\} as const;/)?.[1] ?? "";
    expect(always).toContain("DMSans_400Regular");
    expect(always).not.toContain("DMSans_300Light");
    expect(source).toMatch(/export const designMixOnlyFonts = \{\s*DMSans_300Light,?\s*\} as const;/);
  });

  it("launch fonts > given the app providers > then launch waits for main's set and the Light face loads only when the mix text rules are on", () => {
    const providers = read("src/providers/AppProviders.tsx");
    expect(providers).toContain("useFonts(gogoCashRuntimeFonts)");
    expect(providers).toMatch(/if \(!isDesignMixTextRulesOn\(\)\) return;[\s\S]{0,400}?loadAsync\(designMixOnlyFonts\)/);
  });

  it("web Light stylesheet > given the mix asks twice > then one link is added", () => {
    const added: { href: string; rel: string }[] = [];
    const doc = {
      createElement: () => ({ href: "", rel: "" }),
      head: { appendChild: (link: { href: string; rel: string }) => added.push(link) },
      querySelector: (selector: string) => added.find((link) => selector.includes(link.href)) ?? null,
    };
    addDesignMixLightFontLink(doc as never);
    addDesignMixLightFontLink(doc as never);
    expect(added).toEqual([{ href: DESIGN_MIX_LIGHT_FONT_HREF, rel: "stylesheet" }]);
  });

  it("Light face > given the font loads > then nothing is reported", async () => {
    const warn = vi.fn();
    await loadDesignMixLightFont({ load: () => Promise.resolve(), warn });
    expect(warn).not.toHaveBeenCalled();
  });

  it("Light face > given the font fails to load > then the error is reported and start-up carries on", async () => {
    const warn = vi.fn();
    const failure = new Error("offline");
    await expect(loadDesignMixLightFont({ load: () => Promise.reject(failure), warn })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith("[AppProviders] design mix Light font failed to load", failure);
  });

  it("Light face > given web > then the stylesheet is added before the face loads", async () => {
    const added: string[] = [];
    const doc = {
      createElement: () => ({ href: "", rel: "" }),
      head: { appendChild: (link: { href: string }) => added.push(link.href) },
      querySelector: () => null,
    };
    await loadDesignMixLightFont({ doc: doc as never, load: () => Promise.resolve(), warn: vi.fn() });
    expect(added).toEqual([DESIGN_MIX_LIGHT_FONT_HREF]);
  });
});
