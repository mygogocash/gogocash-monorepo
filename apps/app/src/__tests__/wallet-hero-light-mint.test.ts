import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Owner call 2026-08-12 ("Option B · mint bezel", previewed and approved).
 *
 * The wallet hero was drawn from ENG.svg as ONE fixed palette for both themes.
 * That grey bezel (#E4E4E4) reads well on the dark page but has no edge on the
 * light one: it sits barely a step away from the light page grey, and the
 * panel faded out into it. The card dissolved.
 *
 * Option B keeps every dark value and gives light a mint bezel, a mint edge and
 * a fade that stops in mint, so the card reads as one branded object instead of
 * a grey frame around a white panel. The green band, avatar, masked id and
 * Withdraw pill are untouched in both themes.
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

// Dark, unchanged — asserted so the light work cannot quietly move them.
const GREY_BEZEL = "webProfileWalletHeroSurface.outerColor";
const GREY_EDGE = "rgba(255,255,255,0.85)";
const GREY_SHADOW = "0 10px 30px rgba(12,20,18,0.22)";
const GREY_PANEL_STOPS = ['["0", "#A9DBC6"]', '["0.16", "#D3EAE0"]', '["0.45", "#EDF3EF"]', '["1", "#F7F8F7"]'];
const INK = "#3B3B3B";

describe("wallet hero card surface — light gets the mint bezel", () => {
  it("themes the bezel fill, keeping the ENG.svg grey for dark", () => {
    const card = styleBlock("walletHeroCard");
    expect(card).toContain(`pickThemed(colors, "${MINT_BEZEL}", ${GREY_BEZEL})`);
  });

  it("themes the bezel edge — the old white ring was invisible on a light page", () => {
    const card = styleBlock("walletHeroCard");
    expect(card).toContain(`pickThemed(colors, "${MINT_EDGE}", "${GREY_EDGE}")`);
  });

  it("themes the lift, so light gets a green-tinted shadow instead of the heavy neutral one", () => {
    const card = styleBlock("walletHeroCard");
    expect(card).toContain(MINT_SHADOW);
    expect(card).toContain(GREY_SHADOW);
  });
});

describe("wallet hero panel — the fade stops in mint, not at the page colour", () => {
  it("ships both fades and picks by theme", () => {
    for (const stop of [...MINT_PANEL_STOPS, ...GREY_PANEL_STOPS]) {
      expect(shell, stop).toContain(stop);
    }
    // The pick still happens at the call site, now by handing the painter the theme flag.
    expect(shell).toMatch(/WALLET_HERO_PANEL_STOPS\[isDark \? "dark" : "light"\]/);
    expect(shell).toMatch(/<WalletHeroPanelFade isDark=\{colors\.isDark\} size=\{panelSize\}/);
  });

  it("themes the flat colour under the fade", () => {
    const body = styleBlock("walletHeroPanelBody");
    expect(body).toContain(`pickThemed(colors, "${MINT_PANEL_FALLBACK}", "#EDF3EF")`);
  });
});

describe("wallet hero text — deep green on light, unchanged on dark", () => {
  it("themes the kicker", () => {
    expect(styleBlock("walletKicker")).toContain(
      `pickThemed(colors, "${MINT_KICKER}", "${INK}")`,
    );
  });

  it("themes the amount and its currency together", () => {
    expect(styleBlock("walletAmount")).toContain(
      `pickThemed(colors, "${MINT_AMOUNT}", "${INK}")`,
    );
    expect(styleBlock("walletCurrency")).toContain(
      `pickThemed(colors, "${MINT_AMOUNT}", "${INK}")`,
    );
  });

  it("themes the Last Updated line", () => {
    expect(styleBlock("walletUpdated")).toContain(
      `pickThemed(colors, "${MINT_UPDATED}", "rgba(59,59,59,0.8)")`,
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

describe("wallet hero — what Option B must NOT change", () => {
  it("keeps the ENG.svg green band, mint id and Withdraw pill in both themes", () => {
    expect(shell).toContain("webProfileWalletHeroSurface.headerColor");
    expect(shell).toContain('"#83F2D6"');
    expect(styleBlock("walletWithdrawButton")).toContain('backgroundColor: "#00CC99"');
  });

  it("keeps the reference notch", () => {
    expect(shell).toContain("M113.301 84.2969");
  });
});

describe("contrast — the light palette against WCAG 2.2 AA", () => {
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
