import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Light: owner call 2026-08-12 ("Option B · mint bezel").
 * Dark: night pocket (2026-09-09) — the ENG.svg grey/#F7F8F7 panel read as a
 * flashlight on the dark page. Dark now uses the card/panelRaised ground and
 * ink type. The green band, mint id, notch and Withdraw pill stay in both
 * themes; light mint bezel is untouched.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const shell = readFileSync(resolve(root, "components/AccountPageShell.tsx"), "utf8");

function styleBlock(name: string): string {
  const start = shell.indexOf(`${name}: {`);
  if (start === -1) {
    throw new Error(`style "${name}" not found`);
  }
  const end = shell.indexOf("\n  },", start);
  return shell.slice(start, end === -1 ? undefined : end);
}

// Light, Option B.
const MINT_BEZEL = "#E3F4EC";
const MINT_EDGE = "#BFE3D4";
const MINT_SHADOW = "0 8px 24px rgba(0, 90, 66, 0.14)";
const MINT_PANEL_FALLBACK = "#E4F1EA";
/* The light fade's stops. Held as offset/colour PAIRS rather than one CSS string: the fade
   is painted with react-native-svg now, because `backgroundImage` is web-only and the shipped
   phone app was dropping it and rendering flat (see wallet-hero-gradient-native). The stops
   themselves are unchanged — option B still ends in mint, not at the page colour. */
const MINT_PANEL_STOPS = ['["0", "#A9DBC6"]', '["0.18", "#CFE9DE"]', '["0.55", "#E4F1EA"]', '["1", "#EDF6F1"]'];
const MINT_KICKER = "#2F4A41";
const MINT_AMOUNT = "#123B30";
const MINT_UPDATED = "rgba(47, 74, 65, 0.8)";

// Dark — night pocket. Not the ENG.svg grey/white panel.
const NIGHT_BEZEL = "colors.card";
const NIGHT_EDGE = "rgba(255,255,255,0.14)";
const NIGHT_SHADOW = "0 10px 30px rgba(12,20,18,0.22)";
const NIGHT_PANEL_FALLBACK = "colors.panelRaised";
const NIGHT_PANEL_STOPS = [
  '["0", "#1C3D32"]',
  '["0.22", "#1A2E28"]',
  '["0.55", "#1C2A25"]',
  '["1", "#1A1F1D"]',
];
const NIGHT_AMOUNT = "#E8ECEA";
const NIGHT_KICKER = "#9AA3A0";
const NIGHT_UPDATED = "rgba(232,236,234,0.72)";

describe("AC-1 AC-4 wallet hero card surface — light mint, dark card", () => {
  it("themes the bezel fill — mint on light, card ground on dark", () => {
    const card = styleBlock("walletHeroCard");
    expect(card).toContain(`pickThemed(colors, "${MINT_BEZEL}", ${NIGHT_BEZEL})`);
    expect(card).not.toContain("webProfileWalletHeroSurface.outerColor");
  });

  it("themes the bezel edge — the old white ring was invisible on a light page", () => {
    const card = styleBlock("walletHeroCard");
    expect(card).toContain(`pickThemed(colors, "${MINT_EDGE}", "${NIGHT_EDGE}")`);
  });

  it("themes the lift, so light gets a green-tinted shadow instead of the heavy neutral one", () => {
    const card = styleBlock("walletHeroCard");
    expect(card).toContain(MINT_SHADOW);
    expect(card).toContain(NIGHT_SHADOW);
  });
});

describe("AC-1 AC-4 wallet hero panel — mint fade on light, no white stop on dark", () => {
  it("ships both fades and picks by theme", () => {
    for (const stop of [...MINT_PANEL_STOPS, ...NIGHT_PANEL_STOPS]) {
      expect(shell, stop).toContain(stop);
    }
    expect(shell).not.toContain("#F7F8F7");
    expect(shell).not.toContain('["0.16", "#D3EAE0"]');
    // The pick still happens at the call site, now by handing the painter the theme flag.
    expect(shell).toMatch(/WALLET_HERO_PANEL_STOPS\[isDark \? "dark" : "light"\]/);
    expect(shell).toMatch(/<WalletHeroPanelFade isDark=\{colors\.isDark\} size=\{panelSize\}/);
  });

  it("themes the flat colour under the fade", () => {
    const body = styleBlock("walletHeroPanelBody");
    expect(body).toContain(
      `pickThemed(colors, "${MINT_PANEL_FALLBACK}", ${NIGHT_PANEL_FALLBACK})`,
    );
    expect(body).not.toContain("#EDF3EF");
  });
});

describe("AC-1 AC-4 wallet hero text — deep green on light, ink on dark", () => {
  it("themes the kicker", () => {
    expect(styleBlock("walletKicker")).toContain(
      `pickThemed(colors, "${MINT_KICKER}", colors.muted)`,
    );
  });

  it("themes the amount and its currency together", () => {
    expect(styleBlock("walletAmount")).toContain(
      `pickThemed(colors, "${MINT_AMOUNT}", colors.ink)`,
    );
    expect(styleBlock("walletCurrency")).toContain(
      `pickThemed(colors, "${MINT_AMOUNT}", colors.ink)`,
    );
  });

  it("themes the Last Updated line", () => {
    expect(styleBlock("walletUpdated")).toContain(
      `pickThemed(colors, "${MINT_UPDATED}", "${NIGHT_UPDATED}")`,
    );
  });
});

describe("wallet hero panel — sits inside the mint bezel, not over it", () => {
  it("shares the green band's 14pt inset so the 20pt corners pocket the band", () => {
    expect(shell).toMatch(/const WALLET_HERO_BEZEL_INSET\s*=\s*14/);
    expect(styleBlock("walletHeroTopBand")).toContain(
      "margin: WALLET_HERO_BEZEL_INSET",
    );
    const panel = styleBlock("walletHeroPanel");
    expect(panel).toContain("marginTop: -28");
    expect(panel).toContain("marginHorizontal: WALLET_HERO_BEZEL_INSET");
    expect(panel).toContain("marginBottom: WALLET_HERO_BEZEL_INSET");
  });

  it("rounds the inset panel's bottom so the bezel stays a frame", () => {
    const body = styleBlock("walletHeroPanelBody");
    expect(body).toContain("borderBottomLeftRadius: 16");
    expect(body).toContain("borderBottomRightRadius: 16");
    expect(body).toContain("borderTopLeftRadius: 20");
    expect(body).toContain("borderTopRightRadius: 20");
  });
});

describe("AC-2 wallet hero — band, id, notch, Withdraw stay", () => {
  it("keeps the ENG.svg green band, mint id and Withdraw pill in both themes", () => {
    expect(shell).toContain("webProfileWalletHeroSurface.headerColor");
    expect(shell).toContain('"#83F2D6"');
    expect(styleBlock("walletWithdrawButton")).toContain('backgroundColor: "#00CC99"');
  });

  it("keeps the reference notch", () => {
    expect(shell).toContain("M113.301 84.2969");
  });
});

describe("AC-4 contrast — the light palette against WCAG 2.2 AA", () => {
  function channel(value: number): number {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }

  function luminance(hex: string): number {
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  }

  function ratio(a: string, b: string): number {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  }

  it("the amount clears AA where the fade is lightest", () => {
    expect(ratio(MINT_AMOUNT, "#EDF6F1")).toBeGreaterThanOrEqual(4.5);
  });

  it("the kicker clears AA on the mid fade", () => {
    expect(ratio(MINT_KICKER, MINT_PANEL_FALLBACK)).toBeGreaterThanOrEqual(4.5);
  });

  it("the amount still clears AA at the darkest end of the fade", () => {
    // The gradient starts at #A9DBC6 under the green band; the amount sits
    // lower, but assert the worst case rather than trusting the layout.
    expect(ratio(MINT_AMOUNT, "#A9DBC6")).toBeGreaterThanOrEqual(4.5);
  });
});

describe("AC-3 contrast — the night pocket against WCAG 2.2 AA", () => {
  function channel(value: number): number {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }

  function luminance(hex: string): number {
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  }

  function ratio(a: string, b: string): number {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  }

  it("the amount clears AA on the fade end (card ground)", () => {
    expect(ratio(NIGHT_AMOUNT, "#1A1F1D")).toBeGreaterThanOrEqual(4.5);
  });

  it("the amount clears AA on the darkest fade stop under the band", () => {
    expect(ratio(NIGHT_AMOUNT, "#1C3D32")).toBeGreaterThanOrEqual(4.5);
  });

  it("the kicker clears AA on the panel fallback", () => {
    expect(ratio(NIGHT_KICKER, "#1C2A25")).toBeGreaterThanOrEqual(4.5);
  });
});
