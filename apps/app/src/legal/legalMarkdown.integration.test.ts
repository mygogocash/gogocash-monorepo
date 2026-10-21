import { describe, expect, it } from "vitest";
import { parseLegalMarkdown } from "@mobile/legal/legalMarkdown";
import { bundledLegalDocuments } from "@mobile/legal/bundledLegalDocuments";
import { splitBilingualLegalDocument } from "@mobile/legal/bilingualLegalDocument";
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
      "**Effective Date:** 21 October 2026",
    );
    expect(currentPrivacyNoticeMarkdown).toContain(
      "[Terms of Service](https://gogocash.co/terms-of-service)",
    );
    expect(currentPrivacyNoticeMarkdown).not.toContain(
      "https://gogocash.co/term-of-use",
    );
    expect(currentPrivacyNoticeMarkdown).not.toContain("Terms of Use");
    expect(currentPrivacyNoticeMarkdown).toContain(
      "**Last Updated:** 21 October 2026",
    );
    expect(currentPrivacyNoticeMarkdown).toContain("**Version:** 3.3");
    expect(currentPrivacyNoticeMarkdown).toContain(
      "**วันที่มีผลบังคับใช้:** 21 ตุลาคม 2569",
    );
    expect(currentPrivacyNoticeMarkdown).toContain("**เวอร์ชัน:** 3.3");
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

  it("keeps the Privacy Notice 3.2 disclosures in the bundled 3.3", () => {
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

  describe("Privacy Notice 3.3: invitation-link visitors (#2819)", () => {
    const EN_HEADING = "### 4.8 Opening an invitation link without an account";
    const TH_HEADING = "### 4.8 การเปิดลิงก์คำเชิญโดยยังไม่มีบัญชี";
    const { en, th } = splitBilingualLegalDocument(
      currentPrivacyNoticeMarkdown,
    );
    const thai = th ?? "";

    /** The 4.8 body: from its heading to the next section heading. */
    function section48(half: string, heading: string): string {
      const start = half.indexOf(heading);
      const end = half.indexOf("\n## 5.", start);
      return start === -1 || end === -1 ? "" : half.slice(start, end);
    }

    function occurrences(haystack: string, needle: string): number {
      return haystack.split(needle).length - 1;
    }

    it("bumps the bundled notice to 3.3, effective 21 October 2026 in both languages", () => {
      expect(bundledLegalDocuments["privacy-notice"]).toMatchObject({
        effectiveAt: "2026-10-20T17:00:00.000Z",
        publishedAt: "2026-10-20T17:00:00.000Z",
        version: "3.3",
      });
      expect(en).toContain("**Version:** 3.3");
      expect(en).toContain("**Effective Date:** 21 October 2026");
      expect(en).toContain("**Last Updated:** 21 October 2026");
      expect(en).toContain(
        "**Supersedes:** Privacy Notice 3.2 (Effective 5 September 2026)",
      );
      expect(thai).toContain("**เวอร์ชัน:** 3.3");
      expect(thai).toContain("**วันที่มีผลบังคับใช้:** 21 ตุลาคม 2569");
      expect(thai).toContain(
        "**ใช้แทน:** ประกาศความเป็นส่วนตัว ฉบับที่ 3.2 (มีผลบังคับใช้ 5 กันยายน 2569)",
      );
      expect(currentPrivacyNoticeMarkdown).not.toContain("**Version:** 3.2");
      expect(currentPrivacyNoticeMarkdown).not.toContain("**เวอร์ชัน:** 3.2");
    });

    it("adds section 4.8 exactly once per language, after 4.7 and before section 5", () => {
      expect(occurrences(currentPrivacyNoticeMarkdown, EN_HEADING)).toBe(1);
      expect(occurrences(currentPrivacyNoticeMarkdown, TH_HEADING)).toBe(1);
      expect(en).toContain(EN_HEADING);
      expect(thai).toContain(TH_HEADING);

      expect(en.indexOf("### 4.7 Rewarded advertisements")).toBeLessThan(
        en.indexOf(EN_HEADING),
      );
      expect(en.indexOf(EN_HEADING)).toBeLessThan(
        en.indexOf("## 5. Sources of Personal Data"),
      );
      expect(thai.indexOf("### 4.7 โฆษณาแบบให้รางวัล")).toBeLessThan(
        thai.indexOf(TH_HEADING),
      );
      expect(thai.indexOf(TH_HEADING)).toBeLessThan(
        thai.indexOf("## 5. แหล่งที่มาของข้อมูลส่วนบุคคล"),
      );
    });

    it("keeps the English and Thai 4.8 in step: same items, paragraphs, and references", () => {
      const enBody = section48(en, EN_HEADING);
      const thBody = section48(thai, TH_HEADING);
      expect(enBody).not.toBe("");
      expect(thBody).not.toBe("");

      const bullets = (body: string) => body.match(/^- /gm)?.length ?? 0;
      const boldLeads = (body: string) =>
        body.match(/^\*\*[^*]+\*\*/gm)?.length ?? 0;
      expect(bullets(enBody)).toBe(7);
      expect(bullets(thBody)).toBe(bullets(enBody));
      expect(boldLeads(enBody)).toBe(5);
      expect(boldLeads(thBody)).toBe(boldLeads(enBody));

      for (const shared of [
        "https://gogocash.co/privacy-center",
        "**dpo@gogocash.co**",
        "PostHog",
        "Railway",
        "LINE",
        "90",
        "50",
      ]) {
        expect(enBody).toContain(shared);
        expect(thBody).toContain(shared);
      }
      // The Privacy center label the visitor actually sees, per language.
      expect(enBody).toContain('"Your invite visit"');
      expect(thBody).toContain('"การเข้าชมจากคำเชิญของคุณ"');
      expect(enBody).toContain("row 16 of Section 6");
      expect(thBody).toContain("ลำดับ 16 ของข้อ 6");
    });

    it("adds processing row 16 once per language and lists it as legitimate interest", () => {
      expect(occurrences(en, "\n| 16 | ")).toBe(1);
      expect(occurrences(thai, "\n| 16 | ")).toBe(1);
      expect(en).toContain(
        "| 16 | Record visits to invitation links by people without an account;",
      );
      expect(thai).toContain(
        "| 16 | บันทึกการเปิดลิงก์คำเชิญของบุคคลที่ยังไม่มีบัญชี",
      );
      // Row 16 sits directly under row 15, inside the same table.
      expect(en).toMatch(/\n\| 15 \| [^\n]+\n\| 16 \| /);
      expect(thai).toMatch(/\n\| 15 \| [^\n]+\n\| 16 \| /);
      expect(en).toContain(
        "Where we rely on legitimate interest (rows 4, 8, 9, 11, 14, 16)",
      );
      expect(thai).toContain(
        "ในกรณีที่เราอาศัยฐานประโยชน์โดยชอบด้วยกฎหมาย (ลำดับ 4, 8, 9, 11, 14 และ 16)",
      );
      expect(en).toContain(
        "- Referral relationships, where you use a referral feature, including any invitation-link record linked to your Account under Section 4.8",
      );
      expect(thai).toContain(
        "รวมถึงบันทึกการเปิดลิงก์คำเชิญที่เชื่อมโยงกับบัญชีของท่านตามข้อ 4.8",
      );
    });

    it("parses into one heading for 4.8 in each language", () => {
      const headings = parseLegalMarkdown(currentPrivacyNoticeMarkdown)
        .filter((block) => block.kind === "heading")
        .map((block) => ("text" in block ? block.text : ""));
      expect(headings.filter((text) => text.startsWith("4.8 "))).toHaveLength(
        2,
      );
    });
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
