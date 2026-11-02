import { describe, expect, it } from "vitest";
import { translateCopy } from "@mobile/i18n/messages";

// #4430: a Google or Facebook sign-in refused because another GoGoCash
// account already holds that login. Thai and Vietnamese are drafts that need
// native review.
const HELD_LOGIN_COPY = [
  {
    en: "This Google account is already used by a GoGoCash account. Sign in with your original method, then link Google from Profile.",
    th: "บัญชี Google นี้ถูกใช้กับบัญชี GoGoCash อยู่แล้ว โปรดเข้าสู่ระบบด้วยวิธีเดิม แล้วเชื่อมต่อ Google จากโปรไฟล์",
    vi: "Tài khoản Google này đã được dùng cho một tài khoản GoGoCash. Hãy đăng nhập bằng phương thức ban đầu, sau đó liên kết Google từ Hồ sơ.",
  },
  {
    en: "This Facebook account is already used by a GoGoCash account. Sign in with your original method, then link Facebook from Profile.",
    th: "บัญชี Facebook นี้ถูกใช้กับบัญชี GoGoCash อยู่แล้ว โปรดเข้าสู่ระบบด้วยวิธีเดิม แล้วเชื่อมต่อ Facebook จากโปรไฟล์",
    vi: "Tài khoản Facebook này đã được dùng cho một tài khoản GoGoCash. Hãy đăng nhập bằng phương thức ban đầu, sau đó liên kết Facebook từ Hồ sơ.",
  },
  {
    en: "This sign-in is already used by a GoGoCash account. Sign in with your original method.",
    th: "วิธีเข้าสู่ระบบนี้ถูกใช้กับบัญชี GoGoCash อยู่แล้ว โปรดเข้าสู่ระบบด้วยวิธีเดิม",
    vi: "Cách đăng nhập này đã được dùng cho một tài khoản GoGoCash. Hãy đăng nhập bằng phương thức ban đầu.",
  },
];

describe("#4430 held-login copy for a social sign-in", () => {
  it.each(HELD_LOGIN_COPY)(
    "given $en > then Thai and Vietnamese return their translations",
    ({ en, th, vi }) => {
      expect(translateCopy(en, "th")).toBe(th);
      expect(translateCopy(en, "vi")).toBe(vi);
    },
  );
});
