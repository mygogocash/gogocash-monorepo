import { describe, expect, it } from "vitest";
import { translateCopy } from "@mobile/i18n/messages";

// Home v2 (Gojek-pattern) copy: new strings are pinned in all three locales so
// a later English edit cannot silently drop the Thai or Vietnamese.
describe("Home v2 translated copy", () => {
  it.each([
    ["Hi, {name}", "สวัสดี {name}", "Chào {name}"],
    ["Invite", "ชวนเพื่อน", "Mời bạn"],
    // The registry's referral tile label (Home launcher) had no Vietnamese.
    ["Invite Friends", "ชวนเพื่อน", "Mời bạn bè"],
  ])("pins Thai and Vietnamese for %s", (english, thai, vietnamese) => {
    expect(translateCopy(english, "th")).toBe(thai);
    expect(translateCopy(english, "vi")).toBe(vietnamese);
  });

  it("keeps the homepage CTA's locked Thai (homepage-cta policy) on the v2 band and grid CTA", () => {
    expect(translateCopy("Pick a shop, then tap Shop Now", "th")).toBe("เลือกร้าน แล้วกดช้อปเลย");
    expect(translateCopy("Pick a shop, then tap Shop Now", "vi")).toBe(
      "Chọn cửa hàng, rồi nhấn Mua ngay",
    );
  });

  it("names the header profile button with the existing Profile copy", () => {
    expect(translateCopy("Profile", "th")).toBe("โปรไฟล์");
    expect(translateCopy("Profile", "vi")).toBe("Hồ sơ");
  });

  it("moves the member's name where each language puts it", () => {
    expect(translateCopy("Hi, {name}", "th", { name: "Ana" })).toBe("สวัสดี Ana");
    expect(translateCopy("Hi, {name}", "vi", { name: "Ana" })).toBe("Chào Ana");
  });

  it.each([
    "Every shop starts here.",
    "Find your next shop",
    "Profile avatar",
    "Loading…",
    "Showing deals for",
    "Change",
    "Available cashback",
    "Pending",
    "Pending {amount}",
    "View cashback activity",
    "Coming soon",
    "Withdraw",
    "History",
    "Soon",
    "Explore GoGoPass",
    "Top Brands",
    "View all",
    "Up to {rate}",
    "Sign in",
  ])("reuses an existing translated string: %s", (english) => {
    expect(translateCopy(english, "th")).not.toBe(english);
    expect(translateCopy(english, "vi")).not.toBe(english);
  });
});
