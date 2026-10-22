import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { isHomeWidgetsEnabled } from "@mobile/config/featureFlags";
import { profileHubMenuItems } from "@mobile/design/webDesignParity";
import { translateCopy } from "@mobile/i18n/messages";
import { groupGuideProfileItems } from "@mobile/screens/guide/profile/ProfileGuide";
import { WIDGET_CUSTOMIZE_COPY, WIDGET_CUSTOMIZE_HREF } from "@mobile/widgets/widgetCustomizeCopy";

/*
 * Where the widget Customize screen is reached, and that it is reached only
 * where the widget exists: the phone Profile row and the /widget route both
 * follow EXPO_PUBLIC_ENABLE_HOME_WIDGETS, which is off on every release lane.
 * The row is added on the phone only, never to the web-parity menu list.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const readMobileFile = (p: string) => fs.readFileSync(path.resolve(testDir, "../..", p), "utf8");

const FLAG = "EXPO_PUBLIC_ENABLE_HOME_WIDGETS";

describe("widget Customize entry", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("shared menu > given the web-parity Profile list > then it never carries the phone-only row", () => {
    expect(profileHubMenuItems.map((item) => item.href)).not.toContain(WIDGET_CUSTOMIZE_HREF);
  });

  it("phone Profile > given both the drawn and the current page > then each adds the row only where the widget exists", () => {
    const profile = readMobileFile("src/screens/CustomerProfileScreen.tsx");
    expect(profile).toMatch(
      /if \(isHomeWidgetsEnabled\(\)\) guideItems\.push\(\{ beta: false, external: false, href: WIDGET_CUSTOMIZE_HREF, label: WIDGET_CUSTOMIZE_COPY\.title \}\);/,
    );
    expect(profile).toMatch(/\{isHomeWidgetsEnabled\(\) \? \(\s*<ProfileNavRow[\s\S]*?href=\{WIDGET_CUSTOMIZE_HREF\}/);
    expect(WIDGET_CUSTOMIZE_HREF).toBe("/widget");
  });

  it("flag > given the widget flag is off > then the helper both rows read is off", () => {
    vi.stubEnv(FLAG, "0");
    expect(isHomeWidgetsEnabled()).toBe(false);
  });

  it("design-mix Profile > given the entry > then it sits in Account, after Account Setting", () => {
    const groups = groupGuideProfileItems([
      { beta: false, external: false, href: "/language", label: "Account Setting" },
      { beta: false, external: false, href: "/widget", label: "Home screen widget" },
    ]);
    expect(groups.map((group) => [group.title, group.rows.map((row) => row.label)])).toEqual([
      ["Account", ["Account Setting", "Home screen widget"]],
    ]);
  });

  it("route > given /widget > then it sends anyone without the widget back to Profile", () => {
    const route = readMobileFile("app/widget.tsx");
    expect(route).toMatch(/isHomeWidgetsEnabled\(\)/);
    expect(route).toMatch(/<Redirect href="\/profile" \/>/);
    expect(route).toMatch(/<WidgetCustomizeScreen \/>/);
  });

  it("copy > given every string the screen shows > then each has reviewed Thai and Vietnamese", () => {
    for (const english of Object.values(WIDGET_CUSTOMIZE_COPY)) {
      const th = translateCopy(english, "th");
      const vi = translateCopy(english, "vi");
      expect(th, `th for "${english}"`).not.toBe(english);
      expect(vi, `vi for "${english}"`).not.toBe(english);
    }
    expect(translateCopy(WIDGET_CUSTOMIZE_COPY.title, "th")).toBe("วิดเจ็ตหน้าจอหลัก");
    expect(translateCopy(WIDGET_CUSTOMIZE_COPY.title, "vi")).toBe("Tiện ích màn hình chính");
    expect(translateCopy(WIDGET_CUSTOMIZE_COPY.auto, "th")).toBe("ตามโทรศัพท์");
    expect(translateCopy(WIDGET_CUSTOMIZE_COPY.hideAmounts, "vi")).toBe("Ẩn số tiền");
  });
});
