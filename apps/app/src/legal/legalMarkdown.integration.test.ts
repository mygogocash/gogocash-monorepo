import { describe, expect, it } from "vitest";
import { parseLegalMarkdown } from "@mobile/legal/legalMarkdown";
import { bundledLegalDocuments } from "@mobile/legal/bundledLegalDocuments";
import { currentPrivacyNoticeMarkdown } from "@mobile/legal/currentPrivacyNoticeMarkdown";
import { currentTermsOfServiceMarkdown } from "@mobile/legal/currentTermsOfServiceMarkdown";

describe("full landing-page terms markdown", () => {
  it("matches the effective instant published by the live legal API", () => {
    expect(bundledLegalDocuments["terms-of-service"]).toMatchObject({
      effectiveAt: "2026-08-01T17:00:00.000Z",
      publishedAt: "2026-08-01T17:00:00.000Z",
    });
  });

  it("parses without crashing and yields a plausible block count", () => {
    const blocks = parseLegalMarkdown(currentTermsOfServiceMarkdown);
    // 375 lines with ~50 sections should produce well over 100 blocks
    expect(blocks.length).toBeGreaterThan(100);
    // No block is malformed
    for (const b of blocks) {
      expect(["heading", "hr", "list", "orderedList", "paragraph"]).toContain(
        b.kind,
      );
    }
  });

  it("captures all 22 ordered-list blocks (as counted by grep)", () => {
    const blocks = parseLegalMarkdown(currentTermsOfServiceMarkdown);
    const orderedItems = blocks
      .filter(
        (b): b is Extract<typeof b, { kind: "orderedList" }> =>
          b.kind === "orderedList",
      )
      .flatMap((b) => b.items);
    expect(orderedItems.length).toBe(22);
  });

  it("publishes the 2 August 2026 MyCashBack transition without waiving statutory rights", () => {
    expect(currentTermsOfServiceMarkdown).toContain("# Terms of Service");
    expect(currentTermsOfServiceMarkdown).not.toContain("Terms of Use");
    expect(currentTermsOfServiceMarkdown).toContain(
      "**Effective Date:** 2 August 2026",
    );
    expect(currentTermsOfServiceMarkdown).toContain("**Version:** 2.2");
    expect(currentTermsOfServiceMarkdown).toContain(
      "**วันที่มีผลบังคับใช้:** 2 สิงหาคม 2569",
    );
    expect(currentTermsOfServiceMarkdown).toContain("**เวอร์ชัน:** 2.2");
    expect(currentTermsOfServiceMarkdown).toContain(
      "### 5.7 MyCashBack transition",
    );
    expect(currentTermsOfServiceMarkdown).toContain(
      "no longer accepts new MyCashBack user registrations or new MyCashBack account-linking requests",
    );
    expect(currentTermsOfServiceMarkdown).toContain(
      "Nothing in this Section limits your statutory consumer rights",
    );
    expect(currentTermsOfServiceMarkdown).toContain(
      "The minimum withdrawal threshold for GoGoCash Cashback is THB 50",
    );
    expect(currentTermsOfServiceMarkdown).not.toContain("THB 100");
    expect(currentTermsOfServiceMarkdown).not.toContain(
      "ยอดถอนขั้นต่ำคือ 100 บาท",
    );
    expect(currentTermsOfServiceMarkdown).toContain(
      "ยอดถอนขั้นต่ำสำหรับเงินคืน GoGoCash คือ 50 บาท",
    );
    expect(currentTermsOfServiceMarkdown).toContain(
      "### 5.7 การเปลี่ยนผ่าน MyCashBack",
    );
    expect(currentTermsOfServiceMarkdown).not.toContain(
      "**Effective Date:** 1 August 2026",
    );
    expect(currentTermsOfServiceMarkdown).not.toContain("**Version:** 2.1");
  });

  it("publishes the MyCashBack legacy linked-account privacy disclosures", () => {
    const blocks = parseLegalMarkdown(currentPrivacyNoticeMarkdown);
    expect(blocks.length).toBeGreaterThan(100);
    expect(currentPrivacyNoticeMarkdown).toContain(
      "**Effective Date:** 5 September 2026",
    );
    expect(currentPrivacyNoticeMarkdown).toContain(
      "[Terms of Service](https://gogocash.co/terms-of-service)",
    );
    expect(currentPrivacyNoticeMarkdown).not.toContain(
      "https://gogocash.co/term-of-use",
    );
    expect(currentPrivacyNoticeMarkdown).not.toContain("Terms of Use");
    expect(currentPrivacyNoticeMarkdown).toContain(
      "**Last Updated:** 5 September 2026",
    );
    expect(currentPrivacyNoticeMarkdown).toContain("**Version:** 3.2");
    expect(currentPrivacyNoticeMarkdown).toContain(
      "**วันที่มีผลบังคับใช้:** 5 กันยายน 2569",
    );
    expect(currentPrivacyNoticeMarkdown).toContain("**เวอร์ชัน:** 3.2");
    expect(currentPrivacyNoticeMarkdown).toContain(
      "MyCashBack contact or account-linking identifiers, where you linked a MyCashBack account before 2 August 2026",
    );
    expect(currentPrivacyNoticeMarkdown).toContain(
      "Legacy MyCashBack linked-account status, linked balance, and linked withdrawal records",
    );
    expect(currentPrivacyNoticeMarkdown).toContain(
      "From MyCashBack or its provider",
    );
    expect(currentPrivacyNoticeMarkdown).toContain(
      "| 14 | Maintain legacy MyCashBack account-linking records",
    );
    expect(currentPrivacyNoticeMarkdown).toContain(
      "from the last linked-account transaction or dispute closure",
    );
    expect(currentPrivacyNoticeMarkdown).toContain("MyCashBack / its operator");
    expect(currentPrivacyNoticeMarkdown).toContain(
      "### 10.6 Legacy MyCashBack linked accounts",
    );
    expect(currentPrivacyNoticeMarkdown).toContain(
      "### 10.6 บัญชี MyCashBack ที่เชื่อมต่อไว้เดิม",
    );
    expect(currentPrivacyNoticeMarkdown).toContain(
      "| 14 | เก็บรักษาบันทึกการเชื่อมต่อบัญชี MyCashBack เดิม",
    );
    expect(currentPrivacyNoticeMarkdown).toContain(
      "MyCashBack / ผู้ดำเนินการ MyCashBack",
    );
    expect(currentPrivacyNoticeMarkdown).not.toContain(
      "**Effective Date:** 1 August 2026",
    );
    expect(currentPrivacyNoticeMarkdown).not.toContain("**Version:** 3.0");
  });

  it("floors the bundled Privacy Notice on live 3.2", () => {
    expect(currentPrivacyNoticeMarkdown).toContain("**Version:** 3.2");
    expect(currentPrivacyNoticeMarkdown).toContain("**เวอร์ชัน:** 3.2");
    expect(currentPrivacyNoticeMarkdown).toContain(
      "**Effective Date:** 5 September 2026",
    );
    expect(currentPrivacyNoticeMarkdown).not.toContain("GoGoSense");
    expect(currentPrivacyNoticeMarkdown).toContain("GoGoTrack");
    expect(currentPrivacyNoticeMarkdown).toContain("Google AdMob");
    expect(currentPrivacyNoticeMarkdown).toContain("RevenueCat");
    expect(currentPrivacyNoticeMarkdown).toContain("Accesstrade");
    expect(currentPrivacyNoticeMarkdown).toContain("Google Analytics 4");
    expect(currentPrivacyNoticeMarkdown).toContain("Salt Edge");
    expect(currentPrivacyNoticeMarkdown).toContain("Meta / Messenger");
    expect(currentPrivacyNoticeMarkdown).toContain("Google Cloud Storage");
    expect(currentPrivacyNoticeMarkdown).not.toContain(
      "90 days from the observation",
    );
    expect(currentPrivacyNoticeMarkdown).not.toContain(
      "The ClickID is the only link",
    );
    expect(currentPrivacyNoticeMarkdown).not.toContain(
      "ClickID เป็นตัวเชื่อมโยงเพียงอย่างเดียว",
    );
  });

  // Position recorded in docs/legal/thai-alignment/pdpa-section-41-dpo-assessment.md
  // (#2224). Invert these assertions only if that record changes to "appointed".
  it("uses a neutral privacy contact because GoGoCash has not appointed a DPO", () => {
    expect(currentPrivacyNoticeMarkdown).toContain("### 2.1 Privacy contact");
    expect(currentPrivacyNoticeMarkdown).toContain(
      "### 2.1 ช่องทางติดต่อด้านความเป็นส่วนตัว",
    );
    expect(currentPrivacyNoticeMarkdown).toContain("**dpo@gogocash.co**");
    expect(currentPrivacyNoticeMarkdown).not.toContain(
      "Data Protection Officer",
    );
    expect(currentPrivacyNoticeMarkdown).not.toContain(
      "appointed a Data Protection Officer",
    );
    expect(currentPrivacyNoticeMarkdown).not.toContain(
      "เจ้าหน้าที่คุ้มครองข้อมูลส่วนบุคคล (DPO)",
    );
    expect(currentPrivacyNoticeMarkdown).not.toContain(
      "เราได้แต่งตั้งเจ้าหน้าที่คุ้มครองข้อมูลส่วนบุคคล",
    );
  });
});
