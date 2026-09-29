import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { readCustomerAuthSources } from "../test-support/customerAuthSource";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function read(rel: string): string {
  return readFileSync(resolve(root, rel), "utf8");
}

/** Strip brand SVG / logo path fills so chrome-hex assertions stay honest. */
function withoutSvgFills(source: string): string {
  return source
    .replace(/<Path[\s\S]*?\/>/g, "")
    .replace(/<Rect[\s\S]*?\/>/g, "")
    .replace(/<Stop[\s\S]*?\/>/g, "")
    .replace(/fill="#[0-9A-Fa-f]+"/g, 'fill="TOKEN"')
    .replace(/stopColor="#[0-9A-Fa-f]+"/g, 'stopColor="TOKEN"');
}

describe("funnel theme Phase 3 (#1148)", () => {
  const auth = withoutSvgFills(readCustomerAuthSources(root));
  const goLink = read("src/screens/CustomerGoLinkScreen.tsx");
  const cookie = read("src/components/CustomerCookieConsentBanner.tsx");

  it("CustomerAuthScreen > chrome styles > use theme tokens (no light-only OTP/CTA hexes)", () => {
    expect(auth).not.toMatch(/otpIntro:\s*\{[\s\S]*?color:\s*"#555555"/);
    expect(auth).not.toMatch(/otpSentTo:\s*\{[\s\S]*?color:\s*"#777777"/);
    expect(auth).not.toMatch(/primaryAction:\s*\{[\s\S]*?backgroundColor:\s*"#55C99E"/);
    expect(auth).not.toMatch(/changePhoneText:\s*\{[\s\S]*?color:\s*"#55C99E"/);
    expect(auth).not.toContain('placeholderTextColor="#B9B9B9"');
    expect(auth).toMatch(/otpIntro:\s*\{[\s\S]*?color:\s*colors\.(ink|muted|textSoft)/);
    expect(auth).toMatch(/primaryAction:\s*\{[\s\S]*?backgroundColor:\s*colors\.primary/);
  });

  it("CustomerAuthScreen > Use email instead > hit target is at least 44pt tall", () => {
    expect(auth).toMatch(/changePhoneButton:\s*\{[\s\S]*?minHeight:\s*44/);
  });

  it("CustomerAuthScreen > consent rows > expose a >=44pt pressable hit target", () => {
    // Visual checkbox may stay 22px; the MotionPressable row must be tall enough.
    expect(auth).toMatch(/privacyWrapMobile:\s*\{[\s\S]*?minHeight:\s*6[4-9]/);
    expect(auth).toContain("MotionPressable");
  });

  it("CustomerGoLinkScreen > sheet chrome > uses theme tokens for close/handle/danger/success", () => {
    expect(goLink).not.toContain('CloseIcon color="#3D524C"');
    expect(goLink).not.toContain('placeholderTextColor="#93A8B5"');
    expect(goLink).not.toMatch(/handle:\s*\{[\s\S]*?backgroundColor:\s*"#C9CFCB"/);
    expect(goLink).not.toMatch(/borderColor:\s*"#EF4444"/);
    expect(goLink).not.toMatch(/color:\s*"#B91C1C"/);
    expect(goLink).not.toMatch(/backgroundColor:\s*"#D8F8EF"/);
    expect(goLink).toContain("CloseIcon color={colors.ink}");
    expect(goLink).toMatch(/placeholderTextColor=\{colors\.placeholder\}/);
  });

  it("CustomerCookieConsentBanner > legal overlay > uses palette tokens (no orphan #1D1929 slab)", () => {
    expect(cookie).not.toContain('backgroundColor: "#1D1929"');
    expect(cookie).not.toContain('color: "#D1D1D4"');
    expect(cookie).not.toContain('color: "#F3F3F5"');
    expect(cookie).toMatch(/backgroundColor:\s*(darkColors\.card|colors\.card)/);
  });
});
