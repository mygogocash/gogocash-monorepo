import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveAppChrome } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  resolveCustomerServices,
  resolveHomeCustomerServices,
  type CustomerServiceEntry,
} from "@mobile/navigation/customerServiceRegistry";
import {
  groupCustomerServices,
  serviceDescription,
  serviceGroupTitle,
  serviceLabel,
  yourServices,
  type Translate,
} from "@mobile/screens/v2/services/serviceDirectory";

const chrome = resolveAppChrome([], "TH");
const tc: Translate = (english, values) => translateCopy(english, "en", values);
const everything = resolveCustomerServices({
  chrome: {
    ...chrome,
    features: { ...chrome.features, quest: "live", referral: "live" },
  },
  goLinkMode: "comingSoon",
  allowedProfileHrefs: ["/membership", "/gototrack", "/spend", "/credit-score"],
});

describe("v2 More > groups only what the registry resolved", () => {
  it("files every resolved service under one group, in registry order", () => {
    const groups = groupCustomerServices(everything);
    expect(groups.map((group) => [group.id, group.services.map((s) => s.id)])).toEqual([
      ["shop", ["shop", "travel", "deals", "favorite", "golink", "gototrack"]],
      ["rewards", ["quest", "membership", "referral"]],
      ["money", ["spend", "credit-score"]],
    ]);
    const listed = groups.flatMap((group) => group.services.map((s) => s.id));
    expect([...listed].sort()).toEqual(everything.map((s) => s.id).sort());
  });

  it("keeps hidden services absent and drops empty groups", () => {
    const minimal = resolveCustomerServices({
      chrome: { ...chrome, features: { ...chrome.features, quest: "hidden" } },
      goLinkMode: "hidden",
      allowedProfileHrefs: [],
    });
    const groups = groupCustomerServices(minimal);
    const ids = groups.flatMap((group) => group.services.map((s) => s.id));
    for (const hidden of ["golink", "quest", "membership", "gototrack", "spend", "credit-score"]) {
      expect(ids).not.toContain(hidden);
    }
    expect(groups.map((group) => group.id)).not.toContain("money");
  });

  it("never drops an unknown id silently", () => {
    const extra: CustomerServiceEntry = {
      href: "/new",
      id: "brand-new",
      label: "New",
      requiresAuth: false,
      state: "available",
    };
    const groups = groupCustomerServices([...everything, extra]);
    expect(groups.at(-1)?.id).toBe("other");
    expect(groups.at(-1)?.services.map((s) => s.id)).toEqual(["brand-new"]);
  });

  it("keeps GoLink coming-soon as its only visible disabled state", () => {
    const disabled = everything.filter((s) => s.state !== "available");
    expect(disabled.map((s) => s.id)).toEqual(["golink"]);
  });

  it("shows Home's service set as Your services, without the More tile", () => {
    const home = resolveHomeCustomerServices(everything)
      .map((s) => s.id)
      .filter((id) => id !== "more");
    expect(yourServices(everything).map((s) => s.id)).toEqual(home);
    expect(yourServices(everything).map((s) => s.id).slice(0, 6)).toEqual([
      "shop",
      "travel",
      "deals",
      "quest",
      "favorite",
      "golink",
    ]);
    expect(yourServices(everything).some((s) => s.id === "more")).toBe(false);
  });
});

describe("v2 More > labels and descriptions", () => {
  it("keeps product names as written and translates the rest", () => {
    const byId = new Map(everything.map((s) => [s.id, s]));
    expect(serviceLabel(byId.get("golink")!, tc)).toBe("GoLink");
    expect(serviceLabel(byId.get("gototrack")!, tc)).toBe("GoGoTrack");
    expect(serviceLabel(byId.get("referral")!, tc)).toBe("Invite friends");
    expect(serviceLabel(byId.get("shop")!, (english) => translateCopy(english, "th"))).toBe(
      translateCopy("Shop", "th"),
    );
  });

  it("describes every registry service with static copy and no numbers", () => {
    for (const service of everything) {
      const description = serviceDescription(service.id, tc);
      expect(description, service.id).toBeTruthy();
      expect(description, service.id).not.toMatch(/\d/);
    }
    expect(serviceDescription("brand-new", tc)).toBeNull();
  });

  it("names every group", () => {
    expect(serviceGroupTitle("shop", tc)).toBe("Shop and earn");
    expect(serviceGroupTitle("rewards", tc)).toBe("Rewards");
    expect(serviceGroupTitle("money", tc)).toBe("Money tools");
    expect(serviceGroupTitle("other", tc)).toBe("Other services");
  });
});

describe("v2 More copy speaks Thai and Vietnamese", () => {
  it.each([
    ["Your services", "บริการของคุณ", "Dịch vụ của bạn"],
    ["Shop and earn", "ช้อปและรับเงินคืน", "Mua sắm và nhận hoàn tiền"],
    ["Money tools", "เครื่องมือการเงิน", "Công cụ tài chính"],
    ["Other services", "บริการอื่น ๆ", "Dịch vụ khác"],
    ["Earn cashback at partner shops", "รับเงินคืนเมื่อช้อปกับร้านค้าพันธมิตร", "Nhận hoàn tiền khi mua sắm tại cửa hàng đối tác"],
    ["Cashback shops for trips and stays", "ร้านค้าเงินคืนสำหรับการเดินทางและที่พัก", "Cửa hàng hoàn tiền cho chuyến đi và nơi lưu trú"],
    ["Complete quests to earn rewards", "ทำภารกิจให้สำเร็จเพื่อรับรางวัล", "Hoàn thành nhiệm vụ để nhận thưởng"],
    ["Shops you saved", "ร้านค้าที่คุณบันทึกไว้", "Cửa hàng bạn đã lưu"],
    ["Paste a shop or product link to track cashback", "วางลิงก์ร้านค้าหรือสินค้าเพื่อติดตามเงินคืน", "Dán liên kết cửa hàng hoặc sản phẩm để theo dõi hoàn tiền"],
    ["Manage your membership", "จัดการสมาชิกของคุณ", "Quản lý gói thành viên của bạn"],
    ["Spot supported shops so you don't miss cashback", "ตรวจจับร้านค้าที่รองรับ เพื่อไม่ให้พลาดเงินคืน", "Nhận diện cửa hàng được hỗ trợ để không bỏ lỡ hoàn tiền"],
    ["Track your spending", "ติดตามรายจ่ายของคุณ", "Theo dõi chi tiêu của bạn"],
    ["See your rating score", "ดูคะแนนเรตติ้งของคุณ", "Xem điểm xếp hạng của bạn"],
    ["Share your invite link with friends", "แชร์ลิงก์ชวนเพื่อนของคุณ", "Chia sẻ liên kết mời với bạn bè"],
    ["Invite friends", "ชวนเพื่อน", "Mời bạn bè"],
  ])("pins %s", (english, thai, vietnamese) => {
    expect(translateCopy(english, "th")).toBe(thai);
    expect(translateCopy(english, "vi")).toBe(vietnamese);
  });

  it("every static tc() line the More files render resolves in th and vi", () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url));
    const dir = path.resolve(testDir, "../screens/v2/services");
    const sources = fs
      .readdirSync(dir)
      .map((file) => fs.readFileSync(path.join(dir, file), "utf8"))
      .join("\n");
    const lines = new Set<string>();
    for (const match of sources.matchAll(/tc\(\s*"((?:[^"\\]|\\.)*)"/g)) {
      lines.add(match[1]);
    }
    expect(lines.size).toBeGreaterThan(15);
    const untranslated = [...lines].filter(
      (line) =>
        translateCopy(line, "th") === line || translateCopy(line, "vi") === line,
    );
    expect(untranslated).toEqual([]);
  });

  it("every translated registry label resolves in th and vi", () => {
    const labels = everything
      .map((service) => serviceLabel(service, tc))
      .filter((label) => !["GoLink", "GoGoPass", "GoGoTrack", "GoGoSpend"].includes(label));
    const untranslated = labels.filter(
      (label) =>
        translateCopy(label, "th") === label || translateCopy(label, "vi") === label,
    );
    expect(untranslated).toEqual([]);
  });
});
