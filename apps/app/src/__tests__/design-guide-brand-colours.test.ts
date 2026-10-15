import { describe, expect, it } from "vitest";

import { GUIDE, GUIDE_BAND_STOPS, guideButtonIcon, guideButtonWords } from "@mobile/design/guide/guideTokens";

// The owner's brand palette (2026-10-15): #00CC98 is the main colour; the 8 Oct guide greens were off-brand.
describe("design guide > brand colours (owner, 2026-10-15)", () => {
  it("brand colours > given the main button > then its fill is the main colour #00CC98", () => {
    expect(GUIDE.button).toBe("#00CC98");
  });

  it("icon shade 3 (owner, 2026-10-15) > given icons, the active nav tab, bars and switches > then they use mid green #00AA80", () => {
    expect(GUIDE.green).toBe("#00AA80");
  });

  it("brand colours > given green words on white > then they use deep green #005D46 (the main green is too light to read)", () => {
    expect(GUIDE.greenText).toBe("#005D46");
  });

  it("icon shade 3 (owner, 2026-10-15) > given icon discs and soft fills > then they use the very pale mint #E6FAF5", () => {
    expect(GUIDE.tint).toBe("#E6FAF5");
  });

  it("brand colours > given lines > then grey #E4E4E4", () => {
    expect(GUIDE.line).toBe("#E4E4E4");
  });

  it("top bands (owner kept the first version, 2026-10-15) > given a guide band or money card > then it matches the Home band", () => {
    // The Home band's own stops (screens/home/homeAssets.ts, mobileTabletHeaderGradientStops).
    expect(GUIDE_BAND_STOPS.map(([, colour]) => colour)).toEqual(["#006B52", "#009D78", "#20C7A1"]);
  });

  it("main button words > given white words on the main green > then a soft deep-green edge at 48% shapes them (pick 1)", () => {
    // Tests run as web: web gets the CSS shorthand (react-native-web warns on textShadow*).
    expect(guideButtonWords()).toEqual({ color: "#FFFFFF", textShadow: "0px 0px 1.5px rgba(0, 93, 70, 0.48)" });
  });

  it("main button icon (owner, 2026-10-15) > given an icon beside the white words > then it gets the same soft deep-green edge", () => {
    expect(guideButtonIcon()).toEqual({ filter: "drop-shadow(0px 0px 1.5px rgba(0, 93, 70, 0.48))" });
  });
});
