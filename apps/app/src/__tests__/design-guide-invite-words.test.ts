import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { INVITE_GUIDE_COPY } from "@mobile/screens/guide/invite/inviteGuideCopy";

/*
 * Invite friends, from the owner's own draft (canvas "GGC ชวนเพื่อน", boards
 * InvMy1–5, approved 2026-10-14): every line reads in Thai exactly as drawn.
 */
describe("Invite friends design · words", () => {
  const thai = (english: string) => translateCopy(english, "th");
  const vietnamese = (english: string) => translateCopy(english, "vi");

  it("words > given Thai > the page reads as drawn", () => {
    expect(thai(INVITE_GUIDE_COPY.heroTitle)).toBe("ชวนเพื่อนรับโบนัส");
    expect(thai(INVITE_GUIDE_COPY.heroLine)).toBe("ทุกครั้งที่ชวนเพื่อนมีแต่ได้กับได้");
    expect(thai(INVITE_GUIDE_COPY.heroFine)).toBe("เพื่อนช้อป เพื่อนได้เงินคืน คุณได้โบนัส");
    expect(thai(INVITE_GUIDE_COPY.tabInvite)).toBe("ชวนเพื่อน");
    expect(thai(INVITE_GUIDE_COPY.tabFriends)).toBe("เพื่อนของฉัน");
    // Re-briefed 2026-10-15: the bonus row and the invite card, word for word.
    expect(thai(INVITE_GUIDE_COPY.bonusTitle)).toBe("เพื่อนช้อป คุณได้โบนัส {percent}%");
    expect(thai(INVITE_GUIDE_COPY.bonusLine)).toBe("จากเงินคืนเพื่อน ของ {limit} คำสั่งซื้อแรกที่อนุมัติ");
    expect(thai(INVITE_GUIDE_COPY.giftTitle)).toBe("ชวนเพื่อน รับโบนัส");
    expect(thai(INVITE_GUIDE_COPY.giftLine)).toBe("เพื่อนรับเงินคืนเต็มจำนวน GGC จ่ายเอง");
    expect(thai(INVITE_GUIDE_COPY.inviteButton)).toBe("ชวนเพื่อน");
    expect(thai(INVITE_GUIDE_COPY.stepsRow)).toBe("วิธีชวนเพื่อนง่ายๆ");
    expect(thai(INVITE_GUIDE_COPY.faqRow)).toBe("คำถามที่พบบ่อย");
    expect(thai(INVITE_GUIDE_COPY.missingRow)).toBe("แจ้งเพื่อนที่หายไป");
    expect(thai(INVITE_GUIDE_COPY.missingLine)).toBe("เพื่อนสมัครแล้วแต่ไม่ขึ้นในรายชื่อ");
    expect(thai(INVITE_GUIDE_COPY.codeRow)).toBe("มีรหัสเชิญไหม?");
    expect(thai(INVITE_GUIDE_COPY.codeLine)).toBe("ใส่รหัสของเพื่อนที่ชวนคุณ");
  });

  it("words > given Thai > the QR pop-up reads as drawn", () => {
    expect(thai(INVITE_GUIDE_COPY.shareTitle)).toBe("ชวนเพื่อน");
    expect(thai(INVITE_GUIDE_COPY.codeLabel)).toBe("รหัสชวนเพื่อน");
    expect(thai(INVITE_GUIDE_COPY.linkLabel)).toBe("ลิงก์ชวนเพื่อน");
    expect(thai(INVITE_GUIDE_COPY.copyCode)).toBe("คัดลอกรหัสชวนเพื่อน");
    expect(thai(INVITE_GUIDE_COPY.copyLink)).toBe("คัดลอกลิงก์ชวนเพื่อน");
    expect(thai(INVITE_GUIDE_COPY.saveQr)).toBe("บันทึก QR");
    expect(thai(INVITE_GUIDE_COPY.shareTo)).toBe("แชร์ไปที่");
    expect(thai(INVITE_GUIDE_COPY.copied)).toBe("คัดลอกแล้ว");
  });

  it("words > given Thai > the how-to pop-up reads as drawn", () => {
    expect(thai(INVITE_GUIDE_COPY.step1)).toBe("แชร์ลิงก์หรือรหัสให้เพื่อน");
    expect(thai(INVITE_GUIDE_COPY.step1Line)).toBe("ผ่านแชท อีเมล หรือโซเชียลมีเดีย");
    expect(thai(INVITE_GUIDE_COPY.step2)).toBe("เพื่อนสมัครแล้วช้อปผ่าน GoGoCash");
    expect(thai(INVITE_GUIDE_COPY.step2Line)).toBe("เพื่อนได้เงินคืนเต็มจำนวน ไม่ลดลง");
    expect(thai(INVITE_GUIDE_COPY.step3)).toBe("คุณได้ {percent}% ของเงินคืนเพื่อน");
    expect(thai(INVITE_GUIDE_COPY.step3Line)).toBe(
      "นับ {limit} คำสั่งซื้อแรกที่อนุมัติแล้วของเพื่อนแต่ละคน เข้ากระเป๋าเงินของคุณหลังร้านค้ายืนยัน",
    );
    expect(thai(INVITE_GUIDE_COPY.understood)).toBe("เข้าใจแล้ว");
  });

  it("words > given the friends tab > today's chip and row words stay as they are", () => {
    expect(thai("All Invitations")).toBe("คำเชิญทั้งหมด");
    expect(thai("Created Account")).toBe("สร้างบัญชีแล้ว");
    expect(thai("Shopped with Us")).toBe("ช้อปกับเรา");
    expect(thai("Joined {date}")).toBe("เข้าร่วม {date}");
    expect(thai("Not shopped")).toBe("ยังไม่ได้ช้อป");
    expect(thai("earned")).toBe("ที่ได้รับ");
  });

  it("words > given Vietnamese > no new line is left in English", () => {
    const english = Object.values(INVITE_GUIDE_COPY);
    expect(english.filter((line) => vietnamese(line) === line)).toEqual([]);
  });
});
