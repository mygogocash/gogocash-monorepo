import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { GoGoPassSubscriptionStatusResponse } from "@mobile/api/billingTypes";
import { filterHiddenProfileMenuItems } from "@mobile/config/featureFlags";
import { profileHubMenuItems, profileHubSubNavItems } from "@mobile/design/webDesignParity";
import { translateCopy } from "@mobile/i18n/messages";
import {
  groupLegalProfileMenuItems,
  mergeLegalProfileMenuItems,
} from "@mobile/legal/legalNavigation";
import type { LegalDocumentSummary } from "@mobile/legal/runtimeLegalDocuments";
import { filterChromeProfileMenuItems } from "@mobile/navigation/bottomNavMarketItems";
import { resolveCustomerV2PrimaryItems } from "@mobile/navigation/customerShellVariant";
import {
  ME_V2_GROUP_TITLES,
  ME_V2_SUPPORT_CHAT_ITEM,
  buildMeBenefitLines,
  isMeGoGoPassCardNavigable,
  listMeV2Destinations,
  maskEmailForDisplay,
  maskPhoneForDisplay,
  meGoGoPassSurface,
  resolveMeGoGoPassView,
  resolveMeSecondaryIdentity,
  resolveMeV2Menu,
  type MeV2MenuItem,
} from "@mobile/screens/v2/me/meV2Model";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (p: string) => fs.readFileSync(path.join(mobileRoot, p), "utf8");

type ChromeFeatures = Parameters<typeof filterHiddenProfileMenuItems>[1];

const ALL_LIVE: NonNullable<ChromeFeatures> = {
  gogopass: "live",
  gototrack: "live",
  credit_score: "live",
  missing_order: "live",
  spend: "live",
  compare: "live",
};

function publishedDocument(slug: string, labelEn: string): LegalDocumentSummary {
  return {
    slug,
    navigation: { footer: false, labelEn, labelTh: labelEn, profile: true },
  } as unknown as LegalDocumentSummary;
}

/**
 * The legacy hub pipeline, step for step: useLegalProfileMenuItems (merge ->
 * group -> chrome quest-history filter), then filterHiddenProfileMenuItems and
 * the "Profile" exclusion in CustomerProfileScreen, plus the hero's Withdraw.
 */
function legacyVisible(input: {
  features: ChromeFeatures;
  access: { spend: boolean; compare: boolean };
  questHistory: boolean;
  documents?: LegalDocumentSummary[];
}) {
  const menu = filterChromeProfileMenuItems(
    groupLegalProfileMenuItems(
      mergeLegalProfileMenuItems(profileHubMenuItems, input.documents ?? [], "en"),
    ).items,
    { profile_quest_history: input.questHistory } as never,
  );
  const subNavItems = filterHiddenProfileMenuItems(
    profileHubSubNavItems,
    input.features,
    input.access,
  ) as readonly MeV2MenuItem[];
  const menuItems = (
    filterHiddenProfileMenuItems(menu, input.features, input.access) as readonly MeV2MenuItem[]
  ).filter((item) => item.label !== "Profile");
  const hrefs = [
    ...subNavItems.map((item) => item.href),
    ...menuItems.map((item) => item.href),
    "/withdraw",
  ];
  return { subNavItems, menuItems, hrefs };
}

const SESSIONS = [
  { name: "all live", features: ALL_LIVE, access: { spend: true, compare: true }, questHistory: true },
  {
    name: "GoGoPass + GoGoSpend hidden, no quest history",
    features: { ...ALL_LIVE, gogopass: "hidden", spend: "hidden" } as ChromeFeatures,
    access: { spend: false, compare: false },
    questHistory: false,
  },
  {
    name: "extra published legal document",
    features: ALL_LIVE,
    access: { spend: true, compare: true },
    questHistory: true,
    documents: [publishedDocument("cookie-notice", "Cookies Notice")],
  },
] as const;

describe("resolveMeV2Menu — FE-080 reachability", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  for (const session of SESSIONS) {
    for (const membershipCardNavigable of [true, false]) {
      it(`${session.name} (card navigable: ${membershipCardNavigable}) > every legacy destination is reachable in v2`, () => {
        const legacy = legacyVisible({ ...session, documents: "documents" in session ? [...session.documents] : [] });
        const menu = resolveMeV2Menu({
          subNavItems: legacy.subNavItems,
          menuItems: legacy.menuItems,
          membershipCardNavigable,
        });
        // The v2 bottom bar is always on screen: Home, GoGoLink, Quest and
        // Message=/wallet (whose module also holds Promos=/coupons).
        const reachable = new Set([
          ...listMeV2Destinations(menu, { membershipCardNavigable }),
          ...resolveCustomerV2PrimaryItems().map((item) => item.href),
        ]);
        const missing = legacy.hrefs.filter((href) => !reachable.has(href));
        expect(missing).toEqual([]);
        expect(legacy.hrefs.length).toBeGreaterThan(8);
      });
    }
  }

  it("keeps the GoGoPass row when the card is not navigable, and drops it when the card opens /membership", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
    const legacy = legacyVisible(SESSIONS[0]);
    const rows = (navigable: boolean) =>
      resolveMeV2Menu({ ...legacy, membershipCardNavigable: navigable }).groups.flatMap((group) =>
        group.rows.map((row) => row.href),
      );
    expect(rows(false)).toContain("/membership");
    expect(rows(true)).not.toContain("/membership");
  });

  it("maps tiles, groups and order the way the spec lays them out", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
    const legacy = legacyVisible(SESSIONS[0]);
    const menu = resolveMeV2Menu({ ...legacy, membershipCardNavigable: false });
    expect(menu.invite?.href).toBe("/referral");
    expect(menu.favorite?.href).toBe("/favorite");
    const byGroup = Object.fromEntries(
      menu.groups.map((group) => [group.id, group.rows.map((row) => row.href)]),
    );
    expect(byGroup.shopping).toEqual(["/gototrack", "/missing-orders", "/quest/history", "/spend"]);
    expect(byGroup.money).toEqual(["/method", "/credit-score", "/membership"]);
    expect(byGroup.account).toEqual(["/profile/info", "/language", "/activity", "/age-verification"]);
    expect(byGroup.help?.slice(0, 2)).toEqual(["/faqs", "/legal-terms"]);
    // Externals keep their flag and are never turned into in-app routes.
    const externals = menu.groups.flatMap((group) => group.rows).filter((row) => row.external);
    expect(externals.map((row) => row.label)).toEqual(["Help Center", "Connect with GoGoCash"]);
    // /wallet (the bar's Message tab + cashback strip) and /profile (this page) get no row.
    const all = menu.groups.flatMap((group) => group.rows.map((row) => row.href));
    expect(all).not.toContain("/wallet");
    expect(all).not.toContain("/profile");
  });

  it("never drops an unknown row: it joins Help & privacy", () => {
    const menu = resolveMeV2Menu({
      subNavItems: [],
      menuItems: [{ href: "/legal/new-thing", label: "New Thing" }],
      membershipCardNavigable: false,
    });
    expect(menu.groups).toEqual([
      { id: "help", rows: [expect.objectContaining({ href: "/legal/new-thing", icon: "legal" })] },
    ]);
  });

  it("support chat on: one Help & chat row leads Help & privacy, and Help Center folds into it", () => {
    const legacy = legacyVisible(SESSIONS[0]);
    const menu = resolveMeV2Menu({
      ...legacy,
      membershipCardNavigable: false,
      supportChatEnabled: true,
    });
    const help = menu.groups.find((group) => group.id === "help")?.rows ?? [];
    expect(help.slice(0, 2).map((row) => row.href)).toEqual(["/wallet/support?src=me_row", "/faqs"]);
    expect(help[0]).toMatchObject({ label: "Help & chat", icon: "chat", external: false });
    // The LINE Help Center link now points in-app, so it is the same row.
    expect(help.some((row) => row.label === "Help Center")).toBe(false);
    expect(help.filter((row) => row.href.startsWith("/wallet/support"))).toHaveLength(1);
    expect(help.find((row) => row.label === "Connect with GoGoCash")?.external).toBe(true);
    // Every other destination is still reachable.
    const reachable = new Set([
      ...listMeV2Destinations(menu, { membershipCardNavigable: false }),
      ...resolveCustomerV2PrimaryItems().map((item) => item.href),
    ]);
    const helpCenter = legacy.menuItems.find((item) => item.label === "Help Center")?.href;
    expect(legacy.hrefs.filter((href) => href !== helpCenter && !reachable.has(href))).toEqual([]);
    expect(reachable.has(ME_V2_SUPPORT_CHAT_ITEM.href)).toBe(true);
  });

  it("support chat off (the default): no Help & chat row, Help Center stays the LINE link", () => {
    const legacy = legacyVisible(SESSIONS[0]);
    for (const supportChatEnabled of [undefined, false]) {
      const menu = resolveMeV2Menu({ ...legacy, membershipCardNavigable: false, supportChatEnabled });
      const rows = menu.groups.flatMap((group) => group.rows);
      expect(rows.some((row) => row.href.startsWith("/wallet/support"))).toBe(false);
      expect(rows.find((row) => row.label === "Help Center")?.external).toBe(true);
    }
  });

  it("the GoGoPass env flag hides the row in v2 through the same filter as legacy", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "0");
    const legacy = legacyVisible(SESSIONS[0]);
    const menu = resolveMeV2Menu({ ...legacy, membershipCardNavigable: false });
    expect(legacy.hrefs).not.toContain("/membership");
    expect(listMeV2Destinations(menu, { membershipCardNavigable: false })).not.toContain(
      "/membership",
    );
  });
});

describe("identity masking", () => {
  it("shows only the last four digits of a phone", () => {
    expect(maskPhoneForDisplay("+66812345678")).toBe("•••• 5678");
    expect(maskPhoneForDisplay("081-234-5678")).toBe("•••• 5678");
    expect(maskPhoneForDisplay("12")).toBe("");
    expect(maskPhoneForDisplay(null)).toBe("");
  });

  it("masks an email's local part and ignores non-addresses", () => {
    expect(maskEmailForDisplay("somchai@gmail.com")).toBe("so••••@gmail.com");
    expect(maskEmailForDisplay("ab@x.co")).toBe("a••••@x.co");
    expect(maskEmailForDisplay("not-an-email")).toBe("");
    expect(maskEmailForDisplay("@x.co")).toBe("");
  });

  it("prefers the phone, then the email", () => {
    expect(resolveMeSecondaryIdentity({ phone: "+66812345678", email: "a@b.co" })).toBe("•••• 5678");
    expect(resolveMeSecondaryIdentity({ phone: "", email: "somchai@gmail.com" })).toBe(
      "so••••@gmail.com",
    );
    expect(resolveMeSecondaryIdentity({ phone: "", email: "" })).toBe("");
  });
});

const BASE_STATUS: GoGoPassSubscriptionStatusResponse = {
  enabled: true,
  status: "active",
  isActive: true,
  appUserId: "user-1",
  entitlementId: "gogopass",
  allowedProductIds: ["gogopass_monthly"],
};

/** Runtime inputs the card resolver needs; states are covered in me-gogopass-card.test.ts. */
const RUNTIME = { platform: "ios", now: Date.parse("2026-09-27T05:00:00.000Z") } as const;

describe("resolveMeGoGoPassView — billing response only", () => {
  it("hides when not visible, idle (fixtures/no session), disabled, or closed", () => {
    expect(resolveMeGoGoPassView({ ...RUNTIME, visible: false, state: "ready", data: BASE_STATUS }).kind).toBe("hidden");
    expect(resolveMeGoGoPassView({ ...RUNTIME, visible: true, state: "idle", data: null }).kind).toBe("hidden");
    expect(
      resolveMeGoGoPassView({ ...RUNTIME, visible: true, state: "ready", data: { ...BASE_STATUS, enabled: false } }).kind,
    ).toBe("hidden");
    expect(
      resolveMeGoGoPassView({
        ...RUNTIME,
        visible: true,
        state: "ready",
        data: { ...BASE_STATUS, isActive: false, enrollment: { enrollmentOpen: false, maxMembers: 10 } },
      }).kind,
    ).toBe("hidden");
    expect(
      resolveMeGoGoPassView({
        ...RUNTIME,
        visible: true,
        state: "ready",
        data: {
          ...BASE_STATUS,
          isActive: false,
          enrollment: { enrollmentOpen: true, maxMembers: 10 },
          purchaseBlockedReason: "pilot_not_invited",
        },
      }).kind,
    ).toBe("hidden");
  });

  it("rollback (offer gated off by app-chrome) > a paying member keeps the card; only offers hide", () => {
    const hidden = { ...RUNTIME, visible: true, offerVisible: false } as const;
    // Billing issue: the one card a paying member must still see.
    expect(
      resolveMeGoGoPassView({
        ...hidden,
        state: "ready",
        data: {
          ...BASE_STATUS,
          billingIssue: true,
          managementUrl: "https://apps.apple.com/account/subscriptions",
          store: "app_store",
        },
      }),
    ).toEqual({
      kind: "billingIssue",
      store: "app_store",
      manageUrl: "https://apps.apple.com/account/subscriptions",
    });
    expect(
      resolveMeGoGoPassView({
        ...hidden,
        state: "ready",
        data: { ...BASE_STATUS, currentPeriodEnd: "2026-10-27T00:00:00.000Z", periodType: "trial" },
      }).kind,
    ).toBe("trial");
    // Non-members: promo and win-back are offers, so they stay hidden.
    const prospect = {
      ...BASE_STATUS,
      isActive: false,
      status: "none",
      enrollment: { enrollmentOpen: true, maxMembers: 10 },
    };
    expect(resolveMeGoGoPassView({ ...hidden, state: "ready", data: prospect }).kind).toBe("hidden");
    expect(
      resolveMeGoGoPassView({
        ...hidden,
        state: "ready",
        data: { ...prospect, status: "expired", currentPeriodEnd: "2026-09-20T00:00:00.000Z" },
      }).kind,
    ).toBe("hidden");
    // Unknown yet (may be a non-member): no skeleton or retry card flashes.
    expect(resolveMeGoGoPassView({ ...hidden, state: "loading", data: null }).kind).toBe("hidden");
    expect(resolveMeGoGoPassView({ ...hidden, state: "error", data: null }).kind).toBe("hidden");
    // Offer visible: the promo is back.
    expect(
      resolveMeGoGoPassView({ ...RUNTIME, visible: true, offerVisible: true, state: "ready", data: prospect }).kind,
    ).toBe("promo");
  });

  it("maps loading and error, and treats loading as holding the card's place", () => {
    const loading = resolveMeGoGoPassView({ ...RUNTIME, visible: true, state: "loading", data: null });
    const error = resolveMeGoGoPassView({ ...RUNTIME, visible: true, state: "error", data: null });
    expect(loading.kind).toBe("loading");
    expect(error.kind).toBe("error");
    expect(isMeGoGoPassCardNavigable(loading)).toBe(true);
    expect(isMeGoGoPassCardNavigable(error)).toBe(false);
  });

  it("active: benefit lines only while benefits.active, zeros skipped, at most two", () => {
    const benefits = {
      active: true,
      questBoostPercent: 20,
      ratingBoostPercent: 15,
      withdrawFeeWaiverCapThb: 0,
      withdrawFeeWaiversPerMonth: 2,
    };
    const view = resolveMeGoGoPassView({
      ...RUNTIME,
      visible: true,
      state: "ready",
      data: { ...BASE_STATUS, benefits, currentPeriodEnd: "2026-10-27T00:00:00.000Z", willRenew: true },
    });
    expect(view).toEqual({
      kind: "active",
      benefits: [
        { template: "{percent}% boost for GoGoQuest", values: { percent: "20" } },
        { template: "{percent}% boost for My Rating Score", values: { percent: "15" } },
      ],
      renewsIso: "2026-10-27T00:00:00.000Z",
      pendingChangeIso: null,
    });
    const paused = resolveMeGoGoPassView({
      ...RUNTIME,
      visible: true,
      state: "ready",
      data: { ...BASE_STATUS, benefits: { ...benefits, active: false } },
    });
    expect(paused).toEqual({ kind: "active", benefits: [], renewsIso: null, pendingChangeIso: null });
  });

  it("willRenew false is the cancelled-still-active state; no renew line when the API does not say", () => {
    const ends = resolveMeGoGoPassView({
      ...RUNTIME,
      visible: true,
      state: "ready",
      data: { ...BASE_STATUS, currentPeriodEnd: "2026-10-27T00:00:00.000Z", willRenew: false },
    });
    expect(ends).toEqual({ kind: "cancelled", endsIso: "2026-10-27T00:00:00.000Z" });
    const unknown = resolveMeGoGoPassView({
      ...RUNTIME,
      visible: true,
      state: "ready",
      data: { ...BASE_STATUS, currentPeriodEnd: "2026-10-27T00:00:00.000Z" },
    });
    expect(unknown.kind === "active" && unknown.renewsIso).toBeNull();
  });

  it("promo: open enrollment, one benefit line from the returned numbers, no price", () => {
    const view = resolveMeGoGoPassView({
      ...RUNTIME,
      visible: true,
      state: "ready",
      data: {
        ...BASE_STATUS,
        isActive: false,
        enrollment: { enrollmentOpen: true, maxMembers: 100 },
        benefits: {
          questBoostPercent: 20,
          ratingBoostPercent: 20,
          withdrawFeeWaiverCapThb: 20,
          withdrawFeeWaiversPerMonth: 2,
        },
      },
    });
    expect(view).toEqual({
      kind: "promo",
      benefits: [
        {
          template: "Up to ฿{cap} off {count} withdrawals each membership month",
          values: { cap: "20", count: "2" },
        },
      ],
    });
  });

  it("builds no lines without benefits data", () => {
    expect(buildMeBenefitLines(undefined)).toEqual([]);
  });
});

function luminance(hex: string): number {
  const channel = (index: number) => {
    const value = parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("GoGoPass card surface contrast", () => {
  for (const isDark of [false, true]) {
    it(`${isDark ? "dark" : "light"}: white text and the gold pill clear AA`, () => {
      const surface = meGoGoPassSurface({ isDark });
      for (const [, stop] of surface.gradient) {
        expect(contrast(surface.text, stop)).toBeGreaterThanOrEqual(4.5);
        // The gold check/sparkle graphics against the card: >= 3:1 (WCAG 1.4.11).
        expect(contrast(surface.gold, stop)).toBeGreaterThanOrEqual(3);
      }
      expect(contrast(surface.onGold, surface.gold)).toBeGreaterThanOrEqual(4.5);
    });
  }
});

describe("Me v2 copy keeps Thai and Vietnamese", () => {
  it.each([
    ["Shopping & tracking", "ช้อปปิ้งและการติดตาม", "Mua sắm và theo dõi"],
    ["Money", "การเงิน", "Tài chính"],
    ["Help & chat", "ความช่วยเหลือและแชท", "Trợ giúp và trò chuyện"],
    ["Help & privacy", "ความช่วยเหลือและความเป็นส่วนตัว", "Trợ giúp và quyền riêng tư"],
    ["Manage account", "จัดการบัญชี", "Quản lý tài khoản"],
    ["Edit profile", "แก้ไขโปรไฟล์", "Chỉnh sửa hồ sơ"],
    ["Delete account", "ลบบัญชี", "Xóa tài khoản"],
    [
      "Removes your personal data after a 30-day grace period",
      "ลบข้อมูลส่วนบุคคลของคุณหลังพ้นระยะผ่อนผัน 30 วัน",
      "Xóa dữ liệu cá nhân của bạn sau thời gian ân hạn 30 ngày",
    ],
    ["Sign out of GoGoCash on this device", "ออกจากระบบ GoGoCash บนอุปกรณ์นี้", "Đăng xuất GoGoCash trên thiết bị này"],
    ["{count} invited", "ชวนแล้ว {count} คน", "Đã mời {count} người"],
    ["Share your invite link", "แชร์ลิงก์ชวนเพื่อนของคุณ", "Chia sẻ liên kết mời của bạn"],
    ["Brands you saved", "แบรนด์ที่คุณบันทึกไว้", "Thương hiệu bạn đã lưu"],
    ["Ends on {date}", "สิ้นสุดวันที่ {date}", "Kết thúc vào {date}"],
    ["Couldn't check GoGoPass status", "ตรวจสอบสถานะ GoGoPass ไม่ได้", "Không kiểm tra được trạng thái GoGoPass"],
    ["Couldn't load your balance", "โหลดยอดเงินของคุณไม่ได้", "Không tải được số dư của bạn"],
    ["Version {version}", "เวอร์ชัน {version}", "Phiên bản {version}"],
    ["Pending {amount}", "รอยืนยัน {amount}", "Đang chờ {amount}"],
    [
      "Up to ฿{cap} off {count} withdrawals each membership month",
      "ลดค่าธรรมเนียมได้สูงสุด ฿{cap} สำหรับการถอนเงิน {count} ครั้งในแต่ละเดือนสมาชิก",
      "Giảm tối đa ฿{cap} phí cho {count} lần rút tiền mỗi tháng thành viên",
    ],
    ["{percent}% boost for GoGoQuest", "เพิ่ม GoGoQuest {percent}%", "Tăng {percent}% cho GoGoQuest"],
    ["{percent}% boost for My Rating Score", "เพิ่ม My Rating Score {percent}%", "Tăng {percent}% cho My Rating Score"],
  ])("%s", (english, thai, vietnamese) => {
    expect(translateCopy(english, "th")).toBe(thai);
    expect(translateCopy(english, "vi")).toBe(vietnamese);
  });

  it("every group title and reused label resolves to Thai", () => {
    const reused = [
      ...Object.values(ME_V2_GROUP_TITLES),
      "Me",
      "Available cashback",
      "Withdraw",
      "Try again",
      "Active",
      "Renews on {date}",
      "See benefits",
      "Log out",
      "Loading cashback…",
      "Checking your GoGoPass status…",
    ];
    expect(reused.filter((english) => translateCopy(english, "th") === english)).toEqual([]);
  });
});

describe("Me v2 source guards", () => {
  const dir = "src/screens/v2/me";
  const sources = fs
    .readdirSync(path.join(mobileRoot, dir))
    .filter((name) => name.endsWith(".tsx") || name.endsWith(".ts"))
    .map((name) => ({ name, text: read(`${dir}/${name}`) }));

  it("never hardcodes a currency code, a zero balance, or a count-up", () => {
    for (const { name, text } of sources) {
      // A THB literal inside a string on one line (" THB", "THB") — comments may name the unit.
      expect(`${name}: ${/["'`][^"'`\n]*\bTHB\b[^"'`\n]*["'`]/.test(text)}`).toBe(`${name}: false`);
      expect(`${name}: ${text.includes("0.00")}`).toBe(`${name}: false`);
    }
  });

  it("reads money only from backend wallet responses (fixtureData null)", () => {
    const screen = read(`${dir}/CustomerMeV2Screen.tsx`);
    expect(screen).toMatch(/fixtureData: null,\s*resourceId: "wallet"/);
    expect(screen).toMatch(/fixtureData: null,\s*resourceId: "walletTransactions"/);
    const strip = read(`${dir}/MeCashbackStrip.tsx`);
    expect(strip).toContain('wallet.source === "backend" && isCheckWithdrawResponse(walletData)');
    expect(strip).toContain('accessibilityRole="progressbar"');
  });

  it("reuses the legacy visibility filters and the existing logout + deletion flows", () => {
    const screen = read(`${dir}/CustomerMeV2Screen.tsx`);
    expect(screen).toContain("filterHiddenProfileMenuItems(profileHubSubNavItems, chrome.features, access)");
    expect(screen).toContain("filterHiddenProfileMenuItems(legalMenuItems, chrome.features, access)");
    expect(screen).toContain('item.label !== "Profile"');
    expect(screen).toContain("useMobileLogout");
    expect(screen).toContain("<LogoutConfirmCard");
    expect(screen).toContain("ME_V2_FIXED_DESTINATIONS.accountDeletion");
    expect(screen).toContain('useHostedActiveTabPress(handleActiveTabPress, "profile")');
  });

  it("the route branches once on the shell variant and keeps legacy intact", () => {
    const route = read("app/(tabs)/profile.tsx");
    expect(route).toContain("useCustomerShellVariant()");
    expect(route).toContain(
      '{shellVariant === "v2" ? <CustomerMeV2Screen /> : <CustomerProfileScreen />}',
    );
    expect(route.match(/shellVariant === "v2"/g)).toHaveLength(1);
    expect(route).toContain("if (!ready)");
    expect(route).toContain("if (!isAuthed)");
    expect(route).toContain("router.replace");
  });

  it("motion stays transform/opacity, Reduce-Motion aware, with no loops", () => {
    for (const { name, text } of sources) {
      expect(`${name}: ${text.includes("withRepeat")}`).toBe(`${name}: false`);
      expect(`${name}: ${/useNativeDriver: (true|false)/.test(text)}`).toBe(`${name}: false`);
    }
    const card = read(`${dir}/MeGoGoPassCard.tsx`);
    expect(card).toContain("useReducedMotion");
    expect(card).toContain('Platform.OS === "web" ? [width] : undefined');
  });
});

describe("resolveMeGoGoPassView — a trial the trial policy grants nothing", () => {
  it("keeps the neutral trial card (no benefit lines) when the server turns benefits off", () => {
    const trial = {
      ...BASE_STATUS,
      benefits: {
        active: false,
        questBoostPercent: 20,
        ratingBoostPercent: 20,
        withdrawFeeWaiverCapThb: 20,
        withdrawFeeWaiversPerMonth: 2,
      },
      currentPeriodEnd: "2026-10-27T00:00:00.000Z",
      lastVerifiedAt: "2026-09-27T04:59:00.000Z",
      periodType: "trial" as const,
      trialFeeWaiverAllowance: 0,
      willRenew: true,
    };
    expect(resolveMeGoGoPassView({ ...RUNTIME, visible: true, state: "ready", data: trial })).toEqual({
      kind: "trial",
      endsIso: "2026-10-27T00:00:00.000Z",
    });
  });
});
