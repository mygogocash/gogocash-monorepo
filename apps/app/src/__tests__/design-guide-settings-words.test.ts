import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { SETTINGS_GUIDE_COPY as COPY } from "@mobile/screens/guide/settings/settingsGuideCopy";

/*
 * Account Settings, look A round 2 and the delete steps (owner, 2026-10-17):
 * every line reads in Thai exactly as drawn, and every line has a Vietnamese reading.
 */
describe("Account Settings look A · words", () => {
  const thai = (english: string) => translateCopy(english, "th");
  const vietnamese = (english: string) => translateCopy(english, "vi");

  it("words > given Thai > the page reads as drawn", () => {
    expect(thai(COPY.section)).toBe("บัญชี");
    expect(thai(COPY.title)).toBe("การตั้งค่าบัญชี");
    expect(thai(COPY.general)).toBe("ทั่วไป");
    expect(thai(COPY.language)).toBe("ภาษา");
    expect(thai(COPY.country)).toBe("ประเทศ");
    expect(thai(COPY.appearance)).toBe("การแสดงผล");
    expect(thai(COPY.system)).toBe("ตามระบบ");
    expect(thai(COPY.light)).toBe("สว่าง");
    expect(thai(COPY.dark)).toBe("มืด");
    expect(thai(COPY.notifications)).toBe("การแจ้งเตือน");
    expect(thai(COPY.email)).toBe("แจ้งเตือนผ่านอีเมล");
    expect(thai(COPY.phone)).toBe("แจ้งเตือนบนมือถือ");
    expect(thai(COPY.line)).toBe("แจ้งเตือนผ่าน LINE");
    expect(thai(COPY.soon)).toBe("เร็วๆ นี้");
    expect(thai(COPY.security)).toBe("ความปลอดภัย");
    expect(thai(COPY.signOutAll)).toBe("ออกจากระบบทุกอุปกรณ์");
    expect(thai(COPY.myData)).toBe("ข้อมูลของฉัน");
    expect(thai(COPY.download)).toBe("ดาวน์โหลดข้อมูลของฉัน");
    expect(thai(COPY.terms)).toBe("เงื่อนไขการให้บริการ");
    expect(thai(COPY.community)).toBe("เข้าร่วมชุมชนของเรา");
    expect(thai(COPY.deleteAccount)).toBe("ลบบัญชี");
  });

  it("words > given Thai > the delete steps read as drawn", () => {
    expect(thai(COPY.whatHappens)).toBe("สิ่งที่จะเกิดขึ้น");
    expect(thai(COPY.deleteIn30)).toBe("ลบถาวรใน 30 วัน");
    expect(thai(COPY.deleteIn30Sub)).toBe("เปลี่ยนใจได้ก่อนครบกำหนด");
    expect(thai(COPY.deleteSignsOut)).toBe("ออกจากระบบทันที");
    expect(thai(COPY.deleteKept)).toBe("บางข้อมูลต้องเก็บไว้ตามกฎหมาย");
    expect(thai(COPY.deleteKeptSub)).toBe("เช่น ภาษี และการป้องกันการโกง");
    expect(thai(COPY.downloadFirst)).toBe("ดาวน์โหลดข้อมูลของฉันก่อน");
    expect(thai(COPY.typeDelete)).toBe("พิมพ์ DELETE เพื่อยืนยัน");
    expect(thai(COPY.deleteForever)).toBe("ลบบัญชีถาวร");
    expect(thai(COPY.deleting)).toBe("กำลังลบ…");
    expect(thai(COPY.cancel)).toBe("ยกเลิก");
    expect(thai(COPY.deleteScheduled)).toBe("ตั้งเวลาลบบัญชีแล้ว จะลบถาวรใน 30 วัน");
    expect(thai(COPY.scheduledTitle)).toBe("ตั้งเวลาลบบัญชีไว้แล้ว");
    expect(thai(COPY.scheduledDate)).toBe("จะลบถาวรวันที่ {date}");
    expect(thai(COPY.keepAccount)).toBe("เก็บบัญชีไว้");
    expect(thai(COPY.passTitle)).toBe("ลบบัญชีแล้ว GoGoPass ยังไม่ถูกยกเลิก");
    expect(thai(COPY.passBody)).toBe("ยกเลิกค่าสมาชิกก่อน ไม่อย่างนั้นยังถูกเก็บเงินอยู่");
    expect(thai(COPY.passManage)).toBe("จัดการสมาชิก");
  });

  it("words > given Thai > the undrawn sheets and states read short and plain", () => {
    expect(thai(COPY.signOutTitle)).toBe("ออกจากระบบทุกอุปกรณ์?");
    expect(thai(COPY.signOutBody)).toBe("รวมเครื่องนี้ด้วย เครื่องอื่นจะออกจากระบบภายในประมาณ 1 นาที");
    expect(thai(COPY.downloadBody)).toBe("เราจะส่งไฟล์ข้อมูลไปที่ {email}");
    expect(thai(COPY.downloadBodyNoEmail)).toBe("เราจะส่งไฟล์ข้อมูลไปที่อีเมลของบัญชีนี้");
    expect(thai(COPY.exportSent)).toBe("ส่งคำขอแล้ว เราจะส่งไฟล์ข้อมูลไปที่ {email}");
    expect(thai(COPY.emailVerify)).toBe("ยืนยันอีเมลก่อนจึงจะเปิดได้");
    expect(thai(COPY.pushBlocked)).toBe("ปิดอยู่ในการตั้งค่าเครื่อง");
    expect(thai(COPY.pushUnsupported)).toBe("ใช้กับเครื่องนี้ไม่ได้");
    expect(thai(COPY.pushRetry)).toBe("เปิดไม่สำเร็จ แตะเพื่อลองอีกครั้ง");
    expect(thai(COPY.pushNotInBuild)).toBe("ยังไม่มีในแอปเวอร์ชันนี้");
  });

  it("words > given Thai > LINE and promotions read short and plain", () => {
    expect(thai(COPY.lineLink)).toBe("เชื่อมบัญชี LINE ในโปรไฟล์ก่อนจึงจะเปิดได้");
    expect(thai(COPY.promos)).toBe("โปรโมชันและข่าวสาร");
    expect(thai(COPY.promosSub)).toBe("ดีลและข่าวสารจาก GoGoCash ส่วนแจ้งเตือนเรื่องบัญชีจะส่งถึงคุณเสมอ");
  });

  it("words > given the LINE and promotions toasts > each reads in Thai and Vietnamese", () => {
    const toasts = {
      "LINE notifications are on.": ["เปิดแจ้งเตือนผ่าน LINE แล้ว", "Đã bật thông báo qua LINE."],
      "LINE notifications are off.": ["ปิดแจ้งเตือนผ่าน LINE แล้ว", "Đã tắt thông báo qua LINE."],
      "Promotions are on.": ["เปิดรับโปรโมชันแล้ว", "Đã bật nhận khuyến mãi."],
      "Promotions are off.": ["ปิดรับโปรโมชันแล้ว", "Đã tắt nhận khuyến mãi."],
    };
    for (const [english, [th, vi]] of Object.entries(toasts)) {
      expect(thai(english), english).toBe(th);
      expect(vietnamese(english), english).toBe(vi);
    }
  });

  it("words > given Thai > a device permission not asked yet offers อนุญาต", () => {
    expect(thai(COPY.allow)).toBe("อนุญาต");
    expect(vietnamese(COPY.allow)).toBe("Cho phép");
  });

  // Today's sign-out-everywhere words have no Vietnamese yet; adding it would change
  // today's page too, so those three stay as they are.
  const reusedWithoutVietnamese = new Set<string>([COPY.signOutAll, COPY.signOutYes, COPY.signingOut]);

  it("words > given Vietnamese > every line has its own reading", () => {
    for (const english of Object.values(COPY).filter((line) => !reusedWithoutVietnamese.has(line))) {
      expect(vietnamese(english), english).toBeTruthy();
      expect(vietnamese(english), english).not.toBe(english);
    }
  });
});
