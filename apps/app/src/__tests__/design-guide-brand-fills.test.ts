import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Brand palette (owner, 2026-10-15): deep green #005D46 is for green WORDS; anything filled
// green (buttons, chips, tick boxes, badges) uses the main green, GUIDE.button / GUIDE.green.
const ROOTS = ["src/screens/guide", "src/design/guide"];
const DEEP_FILL = /backgroundColor:[^,\n}]*GUIDE\.greenText/g;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

// Greens a designed page may draw: the brand palette, the icon-disc mint, the Home band and ช้อปเลย stops the owner
// kept (first version, 2026-10-15) and LINE's own green. Bank logos keep their banks' colours (thaiBanks.ts).
const BRAND_GREENS = ["#00CC98", "#B8F2E5", "#00AA80", "#005D46", "#E6FAF5", "#006B52", "#009D78", "#20C7A1", "#22D6A6", "#007A5A", "#06C755"];
const THIRD_PARTY = /thaiBanks\.ts$/;

function isGreen(hex: string): boolean {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min || max !== g) return false;
  const light = (max + min) / 2;
  const sat = (max - min) / (1 - Math.abs(2 * light - 1));
  const hue = 60 * ((b - r) / (max - min) + 2);
  return hue >= 120 && hue <= 185 && sat >= 0.2 && light >= 0.12 && light <= 0.97;
}

describe("design guide > brand fills (owner, 2026-10-15)", () => {
  it("brand greens > given a designed page > then every green it draws is a brand green (owner: fix only the designed pages)", () => {
    const hits = ROOTS.flatMap(files)
      .filter((path) => !THIRD_PARTY.test(path))
      .flatMap((path) =>
        (readFileSync(path, "utf8").match(/#[0-9A-Fa-f]{6}\b/g) ?? [])
          .map((hex) => hex.toUpperCase())
          .filter((hex) => isGreen(hex) && !BRAND_GREENS.includes(hex))
          .map((hex) => `${path}: ${hex}`),
      );
    expect(hits).toEqual([]);
  });

  it("brand fills > given any guide box filled green > then it uses the main green, never the deep word green", () => {
    const hits = ROOTS.flatMap(files).flatMap((path) =>
      (readFileSync(path, "utf8").match(DEEP_FILL) ?? []).map((hit) => `${path}: ${hit}`),
    );
    expect(hits).toEqual([]);
  });
});
