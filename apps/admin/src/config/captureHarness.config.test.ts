import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PLANTED,
  PLANTED_NEEDLES,
  captureHarnessBaseUrl,
  decodedBytes,
  distinctColours,
  drawnWords,
  hasColour,
  leaked,
} from "../../e2e/width-harness/capture";
import { CAPTURE_CONFIG_PROJECTS } from "../../playwright.capture.config";
import { makePng } from "../redesign/testing/pngFixture";

/**
 * The masked screenshot check's config (#5710 E4). It reuses the width harness
 * server and sign-in, so both API URLs stay blank and the design mix stays on,
 * and it runs one test at a time. Not part of `npm run test:e2e`, which skips
 * `width-harness/`, and not in CI.
 */

async function loadConfig() {
  vi.resetModules();
  return (await import("../../playwright.capture.config")).default;
}

describe("masked capture config", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("starts the mock admin with both API URLs blanked and the redesign on", async () => {
    vi.stubEnv("CAPTURE_HARNESS_URL", "");
    vi.stubEnv("API_URL", "http://localhost:8080");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://localhost:8080");
    const config = await loadConfig();
    const server = config.webServer as { env?: Record<string, string> };
    expect(server.env?.NEXT_PUBLIC_API_URL).toBe("");
    expect(server.env?.API_URL).toBe("");
    expect(server.env?.NEXT_PUBLIC_ADMIN_DESIGN_MIX).toBe("all");
    expect(server.env?.NEXT_PUBLIC_ENABLE_MASKED_CAPTURE).toBe("1");
    expect(String(config.use?.baseURL)).toContain("3127");
  });

  it("refuses a CAPTURE_HARNESS_URL that is not on this machine", async () => {
    vi.stubEnv("CAPTURE_HARNESS_URL", "https://admin.example.com");
    await expect(loadConfig()).rejects.toThrow(/on this machine/);
  });

  it("uses a server that is already running only when told to", async () => {
    vi.stubEnv("CAPTURE_HARNESS_URL", "http://localhost:3999");
    const config = await loadConfig();
    expect(config.webServer).toBeUndefined();
    expect(config.use?.baseURL).toBe("http://localhost:3999");
  });

  it("runs a phone in dark mode and a desktop in light, one test at a time", async () => {
    vi.stubEnv("CAPTURE_HARNESS_URL", "");
    const config = await loadConfig();
    expect(config.projects?.map((project) => project.name)).toEqual([
      ...CAPTURE_CONFIG_PROJECTS,
    ]);
    expect(CAPTURE_CONFIG_PROJECTS).toEqual(["1280-light", "390-dark"]);
    const [desktop, phone] = config.projects ?? [];
    expect(desktop.use?.viewport).toMatchObject({ width: 1280 });
    expect(desktop.use?.colorScheme).toBe("light");
    expect(phone.use?.viewport).toMatchObject({ width: 390 });
    expect(phone.use?.colorScheme).toBe("dark");
    expect(config.workers).toBe(1);
    expect(config.fullyParallel).toBe(false);
    expect(String(config.testMatch)).toContain("masked-capture");
  });

  it("signs in once through the width harness, so the mock password never meets a real API", async () => {
    vi.stubEnv("CAPTURE_HARNESS_URL", "");
    const config = await loadConfig();
    expect(String(config.globalSetup)).toContain("width-harness/global-setup");
    expect(String(config.use?.storageState)).toContain("admin-width-storage");
  });
});

describe("captureHarnessBaseUrl", () => {
  it("opens the mock admin it starts, or one on this machine, and nothing else", () => {
    expect(captureHarnessBaseUrl(undefined, 3127)).toBe(
      "http://localhost:3127",
    );
    expect(captureHarnessBaseUrl("", 3127)).toBe("http://localhost:3127");
    for (const local of [
      "http://localhost:3999",
      "http://127.0.0.1:3999",
      "http://[::1]:3999",
    ]) {
      expect(captureHarnessBaseUrl(local, 3127)).toBe(local);
    }
    for (const elsewhere of [
      "https://admin.example.com",
      "http://localhost.example.com:3999",
      "http://10.0.0.5:3000",
      "localhost:3999",
      "not a url",
    ]) {
      expect(() => captureHarnessBaseUrl(elsewhere, 3127)).toThrow(
        /on this machine/,
      );
    }
  });
});

describe("how a picture is judged", () => {
  it("counts the colours in a region: one for a solid block, many for text", () => {
    const solid = new Uint8ClampedArray(4 * 9).fill(107);
    expect(distinctColours(solid)).toBe(1);

    const text = new Uint8ClampedArray([
      255, 255, 255, 255, 20, 20, 20, 255, 128, 128, 128, 255, 200, 200, 200,
      255,
    ]);
    expect(distinctColours(text)).toBe(4);
    expect(distinctColours([])).toBe(0);
  });

  it("tells two colours that differ only in alpha apart", () => {
    expect(distinctColours([10, 20, 30, 255, 10, 20, 30, 128])).toBe(2);
  });

  it("finds a colour anywhere in a region, and only that colour", () => {
    const region = [255, 255, 255, 255, 200, 20, 20, 255, 0, 0, 0, 255];
    expect(hasColour(region, [200, 20, 20])).toBe(true);
    expect(hasColour(region, [200, 20, 21])).toBe(false);
    expect(hasColour([], [0, 0, 0])).toBe(false);
  });

  it("reads the words a canvas drew, letters joined, and finds what leaked in any case", () => {
    const drawn = [
      "M",
      "e",
      "m",
      "b",
      "e",
      "r",
      "S",
      "o",
      "m",
      "c",
      "h",
      "a",
      "i",
    ];
    expect(drawnWords(drawn)).toBe("MemberSomchai");
    expect(leaked(drawnWords(drawn), PLANTED_NEEDLES)).toEqual(["Somchai"]);
    expect(leaked("SOMCHAI and jaidee", PLANTED_NEEDLES)).toEqual([
      "Somchai",
      "Jaidee",
    ]);
    expect(leaked("Control text stays visible", PLANTED_NEEDLES)).toEqual([]);
  });

  it("plants words a pattern could not find, and needles that name every one of them", () => {
    for (const word of [
      ...PLANTED.name.split(" "),
      PLANTED.phone.split(" ")[0],
      PLANTED.typed.split("@")[1].split(".")[0],
    ]) {
      expect(
        PLANTED_NEEDLES.some((needle) =>
          word.toLowerCase().includes(needle.toLowerCase()),
        ),
        word,
      ).toBe(true);
    }
    // The control line holds none of them: it must be drawn.
    expect(leaked(PLANTED.control, PLANTED_NEEDLES)).toEqual([]);
  });

  it("reads a data URL's decoded size from its text", () => {
    for (const total of [45, 46, 47, 1000]) {
      const png = makePng({ totalBytes: total });
      expect(
        decodedBytes(`data:image/png;base64,${png.toString("base64")}`),
      ).toBe(png.length);
    }
  });
});
