import { describe, expect, it } from "vitest";

import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { brandCouponEnds, brandCouponHeadline, brandGuideSampleCoupons } from "@mobile/screens/guide/brand/brandGuideModel";

const base = { discount: null, discountCurrency: null, discountType: null, endDate: null, name: "Hotels" } as unknown as ShopCoupon;

describe("brand guide model (owner approved the Brand drawing, 2026-10-08)", () => {
  it("coupon headline > given 200 baht off > then '฿200' is the amount", () => {
    expect(brandCouponHeadline({ ...base, discount: 200, discountCurrency: "THB", discountType: "cash" })).toEqual({ kind: "amount", value: "฿200" });
  });

  it("coupon headline > given 8 percent off > then '8%'", () => {
    expect(brandCouponHeadline({ ...base, discount: 8, discountType: "percent" })).toEqual({ kind: "percent", value: "8" });
  });

  it("coupon headline > given no discount figure > then the coupon's own name leads", () => {
    expect(brandCouponHeadline(base)).toEqual({ kind: "name", value: "Hotels" });
  });

  it("coupon end > given 2026-10-12 > then 12 Oct; given none > then nothing", () => {
    const end = brandCouponEnds({ ...base, endDate: "2026-10-12" });
    expect([end?.getFullYear(), end?.getMonth(), end?.getDate()]).toEqual([2026, 9, 12]);
    expect(brandCouponEnds(base)).toBeNull();
  });

  it("preview coupons > given the preview build > then the drawing's two coupons, ฿200 and 8%", () => {
    const coupons = brandGuideSampleCoupons(new Date(2026, 9, 8));
    expect(coupons.map(brandCouponHeadline).map((h) => h.value)).toEqual(["฿200", "8"]);
    expect(coupons.map((c) => c.endDate)).toEqual(["2026-10-12", "2026-10-20"]);
    // #3130: a code-less coupon says whether Use can mint a link; the drawing's are usable.
    expect(coupons.map((c) => c.linkAvailable)).toEqual([true, true]);
  });
});

describe("Brand page option A · words (owner, 2026-10-18)", () => {
  it("words > given Thai and Vietnamese > the two buttons and the Shop now bar each have their own reading", async () => {
    const { translateCopy } = await import("@mobile/i18n/messages");
    const lines: Record<string, [string, string]> = {
      "Rates and terms": ["อัตราเงินคืนและเงื่อนไข", "Tỷ lệ và điều khoản"],
      "Every order starts from this page": ["ทุกคำสั่งซื้อ เริ่มจากหน้านี้", "Mọi đơn hàng đều bắt đầu từ trang này"],
      "{brand} confirms": ["{brand} ยืนยัน", "{brand} xác nhận"],
      "{brand} confirms or rejects your cashback": ["{brand} เป็นผู้ยืนยันหรือปฏิเสธเงินคืน", "{brand} là bên xác nhận hoặc từ chối tiền hoàn"],
      "{brand} reserves the right to change cashback rates, terms and conditions, or suspend promotions without prior notice.": [
        "{brand} ขอสงวนสิทธิ์ในการเปลี่ยนแปลงอัตราเงินคืน ข้อกำหนดและเงื่อนไข หรือระงับโปรโมชั่น โดยไม่ต้องแจ้งให้ทราบล่วงหน้า",
        "{brand} có quyền thay đổi tỷ lệ hoàn tiền, điều khoản và điều kiện, hoặc tạm ngừng khuyến mãi mà không cần báo trước.",
      ],
      "Before you pay": ["ก่อนจ่ายเงิน", "Trước khi thanh toán"],
      "After you order": ["หลังสั่งซื้อ", "Sau khi đặt hàng"],
      "Always start from GoGoCash. One click earns cashback on one order.": [
        "เริ่มจาก GoGoCash ทุกครั้ง 1 คลิก ได้เงินคืน 1 คำสั่งซื้อ",
        "Luôn bắt đầu từ GoGoCash. Mỗi lần nhấn chỉ hoàn tiền cho 1 đơn hàng.",
      ],
      "Don't use ad blockers or click another affiliate's link": [
        "อย่าใช้ตัวบล็อกโฆษณา หรือคลิกลิงก์ของนายหน้าคนอื่น",
        "Không dùng trình chặn quảng cáo hoặc nhấn liên kết của bên tiếp thị khác",
      ],
      "A discount code from elsewhere may mean no cashback": [
        "โค้ดส่วนลดจากที่อื่นอาจทำให้ไม่ได้เงินคืน",
        "Mã giảm giá từ nơi khác có thể khiến bạn không được hoàn tiền",
      ],
      "No cashback: items from Live/Videos, bill and credit card payments": [
        "ไม่มีเงินคืน: สินค้าจาก Live/Videos, จ่ายบิลและหนี้บัตรเครดิต",
        "Không hoàn tiền: sản phẩm từ Live/Videos, thanh toán hóa đơn và nợ thẻ tín dụng",
      ],
      "{brand} can take cashback back even after confirming it": [
        "{brand} เรียกเงินคืนกลับได้ แม้ยืนยันแล้ว",
        "{brand} có thể thu hồi tiền hoàn kể cả khi đã xác nhận",
      ],
      "You can withdraw once {brand} finishes processing the payment": [
        "ถอนได้เมื่อ {brand} ทำเรื่องการจ่ายเงินเสร็จ",
        "Bạn rút được khi {brand} xử lý thanh toán xong",
      ],
      "Earn cashback on this shop": ["รับเงินคืนเมื่อช้อปร้านนี้", "Nhận hoàn tiền khi mua ở cửa hàng này"],
    };
    for (const [english, [th, vi]] of Object.entries(lines)) {
      expect(translateCopy(english, "th"), english).toBe(th);
      expect(translateCopy(english, "vi"), english).toBe(vi);
    }
    expect(translateCopy("{count} coupons", "th")).not.toBe("{count} coupons");
  });
});
