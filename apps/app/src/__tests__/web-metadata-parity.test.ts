import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const publicDir = path.join(mobileRoot, "public");

function readPublicFile(fileName: string) {
  return fs.readFileSync(path.join(publicDir, fileName));
}

function readPublicText(fileName: string) {
  return readPublicFile(fileName).toString("utf8");
}

/** Read IHDR width/height from a PNG buffer (no native deps). */
function pngSize(bytes: Buffer): { width: number; height: number } {
  expect(bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(
    true,
  );
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}

/** Read the frame size from a JPEG's SOF segment (no native deps). */
function jpegSize(bytes: Buffer): { width: number; height: number } {
  expect([...bytes.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
  for (let offset = 2; offset + 9 <= bytes.length; ) {
    const marker = bytes[offset + 1];
    // SOF0-SOF15 carry the size; C4 (DHT), C8 (JPG) and CC (DAC) do not.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return {
        width: bytes.readUInt16BE(offset + 7),
        height: bytes.readUInt16BE(offset + 5),
      };
    }
    offset += 2 + bytes.readUInt16BE(offset + 2);
  }
  throw new Error("No SOF segment: not a complete JPEG");
}

/**
 * COMMITTED public assets only — icons, the manifest, the HTML shell. The
 * generated per-environment files (robots.txt, sitemap.xml) moved to
 * web-metadata-content.test.ts, which asserts the generator instead of reading
 * whatever the last `export:web` happened to leave on disk.
 */
describe("GoGoCash Expo web metadata parity", () => {
  it("web metadata parity > given the Next.js browser identity contract > then Expo public files expose matching GoGoCash icons and manifest", () => {
    const expectedFiles = [
      "favicon.ico",
      "favicon-16x16.png",
      "favicon-32x32.png",
      "apple-touch-icon.png",
      "android-chrome-192x192.png",
      "android-chrome-512x512.png",
      "site.webmanifest",
      "index.html",
      "home/banner.webp",
      "home/og-overview.webp",
      "home/og-overview.jpg",
    ];
    // robots.txt, sitemap.xml, sitemap.md, llms.txt, skills.md, and rss.xml
    // are generated per-environment at build time and gitignored, so they do
    // not exist in a fresh checkout. Their content is asserted in
    // web-metadata-content.test.ts.

    for (const fileName of expectedFiles) {
      expect(fs.existsSync(path.join(publicDir, fileName)), fileName).toBe(true);
    }

    expect([...readPublicFile("favicon.ico").subarray(0, 4)]).toEqual([0, 0, 1, 0]);

    const manifest = JSON.parse(readPublicText("site.webmanifest")) as {
      background_color: string;
      display: string;
      icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
      id?: string;
      lang?: string;
      name: string;
      scope?: string;
      short_name: string;
      start_url: string;
      theme_color: string;
    };

    expect(manifest).toMatchObject({
      background_color: "#ffffff",
      display: "standalone",
      id: "/",
      lang: "th",
      name: "GoGoCash",
      scope: "/",
      short_name: "GoGoCash",
      start_url: "/",
      theme_color: "#00B14F",
    });
    expect(manifest.icons).toEqual([
      {
        src: "/android-chrome-192x192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/android-chrome-512x512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
    ]);

    // Pixel sizes must match filenames so iOS/Android home-screen installs stay sharp.
    expect(pngSize(readPublicFile("favicon-16x16.png"))).toEqual({ width: 16, height: 16 });
    expect(pngSize(readPublicFile("favicon-32x32.png"))).toEqual({ width: 32, height: 32 });
    expect(pngSize(readPublicFile("apple-touch-icon.png"))).toEqual({
      width: 180,
      height: 180,
    });
    expect(pngSize(readPublicFile("android-chrome-192x192.png"))).toEqual({
      width: 192,
      height: 192,
    });
    expect(pngSize(readPublicFile("android-chrome-512x512.png"))).toEqual({
      width: 512,
      height: 512,
    });
    // The link-preview fallback: JPEG bytes (every chat app draws them, not
    // all draw WebP) at the 1200x630 the og:image:width/height tags declare.
    expect(jpegSize(readPublicFile("home/og-overview.jpg"))).toEqual({
      width: 1200,
      height: 630,
    });

    const html = readPublicText("index.html");
    expect(html).toContain("<html lang=\"th\">");
    expect(html).toContain(
      "<title>GoGoCash — Earn Cashback on Every Spend</title>",
    );
    expect(html).toContain('name="description"');
    expect(html).toContain("Cashback on shopping at Shopee");
    expect(html).toContain("แพลตฟอร์มแคชแบ็ก");
    expect(html).toContain('name="keywords"');
    expect(html).toContain("แคชแบ็ก");
    expect(html).toContain('<meta name="theme-color" content="#00B14F"');
    expect(html).toContain('<meta name="color-scheme" content="light dark"');
    expect(html).toContain("color-scheme: light dark");
    expect(html).toContain('<meta name="mobile-web-app-capable" content="yes"');
    expect(html).toContain('<link rel="manifest" href="/site.webmanifest"');
    expect(html).toContain(
      '<link rel="alternate" type="application/rss+xml" title="GoGoCash" href="/rss.xml"',
    );
    expect(html).toContain(
      '<link rel="describedby" type="text/plain" title="llms.txt" href="/llms.txt"',
    );
    expect(html).toContain('<link rel="icon" href="/favicon.ico" sizes="any"');
    expect(html).toContain('<link rel="canonical" href="https://gogocash.co/"');
    expect(html).toContain('<meta property="og:site_name" content="GoGoCash"');
    expect(html).toContain('<meta property="og:url" content="https://gogocash.co/"');
    expect(html).toContain('<meta property="og:locale" content="th_TH"');
    expect(html).toContain('<meta property="og:locale:alternate" content="en_US"');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image"');
    expect(html).toContain(
      '<meta property="og:image" content="https://gogocash.co/home/og-overview.jpg"',
    );
    expect(html).toContain('<meta property="og:image:type" content="image/jpeg"');
    expect(html).toContain(
      '<meta name="twitter:image" content="https://gogocash.co/home/og-overview.jpg"',
    );
    expect(html).toContain(
      '<meta property="og:title" content="GoGoCash — Earn Cashback on Every Spend"',
    );
    expect(html).toContain(
      '<meta name="twitter:title" content="GoGoCash — Earn Cashback on Every Spend"',
    );
    expect(html).not.toContain("Save Cash on Every Spend");
    expect(html).toContain('<meta property="og:image:width" content="1200"');
    expect(html).toContain('<meta property="og:image:height" content="630"');
    expect(html).toContain(
      '<meta property="og:image:alt" content="GoGoCash — Earn Cashback on Every Spend"',
    );
    expect(html).toContain('<meta property="og:type" content="website"');
    expect(html).toContain("application/ld+json");
    expect(html).toContain('"@type": "Organization"');
    expect(html).toContain('"@type": "WebSite"');
    expect(html).toContain('"@type": "SoftwareApplication"');
    expect(html).toContain('"sameAs": ["https://docs.gogocash.co/"]');
    expect(html).not.toContain("learn.gogocash.co");
  });
});
