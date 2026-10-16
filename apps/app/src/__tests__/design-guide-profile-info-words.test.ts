import { describe, expect, it } from "vitest";

import { EN_VALUE_TO_KEY, translateCopy } from "@mobile/i18n/messages";
import { PROFILE_INFO_GUIDE_COPY as COPY } from "@mobile/screens/guide/profileInfo/profileInfoGuideCopy";
import { countryWords } from "@mobile/screens/guide/profileInfo/profileInfoGuideModel";

/*
 * Personal Information, design H (canvas v200, approved 2026-10-15/16), the
 * Home band header and change password option 1: every line reads in Thai
 * exactly as drawn, and every line has a Vietnamese reading.
 */
describe("Personal Information design · words", () => {
  const thai = (english: string) => translateCopy(english, "th");
  const vietnamese = (english: string) => translateCopy(english, "vi");

  it("words > given Thai > the header and the my-information card read as drawn", () => {
    expect(thai(COPY.userId)).toBe("รหัสผู้ใช้ {id}");
    expect(thai(COPY.edit)).toBe("แก้ไข");
    expect(thai(COPY.myInfoTitle)).toBe("ข้อมูลของฉัน");
    expect(thai(COPY.nameLabel)).toBe("ชื่อ");
    expect(thai(COPY.birthLabel)).toBe("วันเกิด");
    expect(thai(COPY.genderLabel)).toBe("เพศ");
    expect(thai(COPY.genderOptional)).toBe("เพศ (ไม่บังคับ)");
    expect(thai(COPY.genderPlaceholder)).toBe("เลือกเพศ");
    expect(thai(COPY.genderMale)).toBe("ชาย");
    expect(thai(COPY.genderFemale)).toBe("หญิง");
    expect(thai(COPY.genderUnspecified)).toBe("ไม่ระบุ");
    expect(thai(COPY.save)).toBe("บันทึก");
    expect(thai(COPY.cancel)).toBe("ยกเลิก");
    expect(thai(COPY.saved)).toBe("บันทึกข้อมูลแล้ว");
    expect(thai(COPY.ok)).toBe("ตกลง");
  });

  it("words > given Thai > the address card reads as drawn", () => {
    expect(thai(COPY.addressTitle)).toBe("ที่อยู่ตามทะเบียน");
    expect(thai(COPY.addressLabel)).toBe("ที่อยู่");
    expect(thai(COPY.countryLabel)).toBe("ประเทศ");
    expect(thai(COPY.postcodeLabel)).toBe("รหัสไปรษณีย์");
    expect(thai(COPY.stateLabel)).toBe("รัฐ/จังหวัด");
    expect(thai(COPY.statePlaceholder)).toBe("เลือกจังหวัด");
    expect(thai(COPY.cityLabel)).toBe("เมือง/อำเภอ");
    expect(thai(COPY.cityPlaceholder)).toBe("เลือกเขต/อำเภอ");
    expect(thai(COPY.streetLabel)).toBe("ที่อยู่ (บ้านเลขที่ ถนน)");
    expect(thai(COPY.postcodeUnknown)).toBe("ไม่พบรหัสไปรษณีย์นี้ ลองตรวจสอบอีกครั้ง");
  });

  it("countryWords > given Thailand > ไทย for a Thai reader, as drawn; other countries keep today's names", () => {
    expect(countryWords("Thailand", "th")).toBe("ไทย");
    expect(countryWords("Thailand", "en")).toBe("Thailand");
    expect(countryWords("Japan", "th")).toBe("ญี่ปุ่น");
    expect(countryWords("", "th")).toBe("");
  });

  it("words > given Thai > contact, sign-in, privacy and other pages read as drawn", () => {
    expect(thai(COPY.contactTitle)).toBe("ช่องทางติดต่อ");
    expect(thai(COPY.emailLabel)).toBe("อีเมล");
    expect(thai(COPY.passwordLabel)).toBe("รหัสผ่าน");
    expect(thai(COPY.phoneLabel)).toBe("หมายเลขโทรศัพท์");
    expect(thai(COPY.notAdded)).toBe("ยังไม่ได้เพิ่ม");
    expect(thai(COPY.add)).toBe("เพิ่ม");
    expect(thai(COPY.change)).toBe("เปลี่ยน");
    expect(thai(COPY.signInTitle)).toBe("เข้าสู่ระบบด้วย");
    expect(thai(COPY.signInLine)).toBe("เชื่อมบัญชีของคุณเพื่อเข้าสู่ระบบด้วยคลิกเดียว");
    expect(thai(COPY.linked)).toBe("เชื่อมแล้ว");
    expect(thai(COPY.off)).toBe("ปิดอยู่");
    expect(thai(COPY.privacyLine)).toBe("เราใช้ข้อมูลนี้เพื่อยืนยันตัวตนและการถอนเงินเท่านั้น ตาม");
    expect(thai(COPY.privacyLink)).toBe("ประกาศความเป็นส่วนตัว");
    expect(thai(COPY.otherPagesTitle)).toBe("ไปที่หน้าอื่น");
    expect(thai(COPY.termsRow)).toBe("เงื่อนไขการให้บริการ");
    expect(thai(COPY.inviteRow)).toBe("ชวนเพื่อน");
  });

  it("words > given Thai > the change-password pop-ups read as drawn", () => {
    expect(thai(COPY.passwordTitle)).toBe("เปลี่ยนรหัสผ่าน");
    expect(thai(COPY.passwordStep1)).toBe("ขั้นที่ 1 จาก 2 · ยืนยันตัวตน");
    expect(thai(COPY.currentPassword)).toBe("รหัสผ่านปัจจุบัน");
    expect(thai(COPY.forgotPassword)).toBe("ลืมรหัสผ่าน?");
    expect(thai(COPY.confirm)).toBe("ยืนยัน");
    expect(thai(COPY.wrongPassword)).toBe("รหัสผ่านไม่ถูกต้อง");
    expect(thai(COPY.passwordStep2)).toBe("ขั้นที่ 2 จาก 2 · รหัสผ่านใหม่");
    expect(thai(COPY.newPassword)).toBe("รหัสผ่านใหม่");
    expect(thai(COPY.passwordHint)).toBe("อย่างน้อย 6 ตัวอักษร");
    expect(thai(COPY.confirmNewPassword)).toBe("ยืนยันรหัสผ่านใหม่");
  });

  it("words > given Thai or Vietnamese > every line has a reading, and none is left in English in Thai", () => {
    for (const english of Object.values(COPY)) {
      expect(EN_VALUE_TO_KEY.has(english), english).toBe(true);
      expect(thai(english), english).not.toBe(english);
      // Vietnamese keeps some words as they are ("Email"), so only a missing reading counts.
      expect(vietnamese(english), english).toBeTruthy();
    }
  });
});
