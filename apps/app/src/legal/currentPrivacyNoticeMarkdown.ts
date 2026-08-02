import { privacyNoticeMarkdown as basePrivacyNoticeMarkdown } from "./privacyNoticeMarkdown";

const MYCASHBACK_DISCLOSURE_EN = `### 10.6 Legacy MyCashBack linked accounts

From 2 August 2026, we no longer collect personal data for new MyCashBack registrations or new MyCashBack account-linking requests through the Service.

If you linked a MyCashBack account before that date, we may retain and process limited linked-account data to show linked status, support withdrawals or linked features, handle support requests or disputes, prevent fraud, and meet accounting or legal obligations.`;

const MYCASHBACK_DISCLOSURE_TH = `### 10.6 บัญชี MyCashBack ที่เชื่อมต่อไว้เดิม

ตั้งแต่วันที่ 2 สิงหาคม 2569 เป็นต้นไป เราจะไม่เก็บรวบรวมข้อมูลส่วนบุคคลเพื่อการลงทะเบียนผู้ใช้งาน MyCashBack รายใหม่ หรือคำขอเชื่อมต่อบัญชี MyCashBack รายใหม่ผ่านบริการ

หากท่านได้เชื่อมต่อบัญชี MyCashBack ก่อนวันดังกล่าว เราอาจเก็บรักษาและประมวลผลข้อมูลบัญชีที่เชื่อมต่อในขอบเขตจำกัด เพื่อแสดงสถานะการเชื่อมต่อ สนับสนุนการถอนเงินหรือฟีเจอร์ที่เกี่ยวข้อง จัดการคำขอรับการสนับสนุนหรือข้อพิพาท ป้องกันการฉ้อโกง และปฏิบัติตามหน้าที่ทางบัญชีหรือกฎหมาย`;

function replaceOnce(
  source: string,
  search: string,
  replacement: string,
): string {
  const markerIndex = source.indexOf(search);
  if (markerIndex === -1) {
    throw new Error(
      `Current Privacy Notice update marker not found: ${search}`,
    );
  }
  if (source.indexOf(search, markerIndex + search.length) !== -1) {
    throw new Error(
      `Current Privacy Notice update marker is not unique: ${search}`,
    );
  }
  return source.replace(search, replacement);
}

function insertBeforeOnce(
  source: string,
  marker: string,
  insertion: string,
): string {
  const markerIndex = source.indexOf(marker);
  if (markerIndex === -1) {
    throw new Error(
      `Current Privacy Notice insertion marker not found: ${marker}`,
    );
  }
  if (source.indexOf(marker, markerIndex + marker.length) !== -1) {
    throw new Error(
      `Current Privacy Notice insertion marker is not unique: ${marker}`,
    );
  }
  return source.replace(marker, `${insertion}${marker}`);
}

function buildCurrentPrivacyNoticeMarkdown() {
  let document = basePrivacyNoticeMarkdown;

  document = replaceOnce(
    document,
    "**Effective Date:** 1 August 2026",
    "**Effective Date:** 2 August 2026",
  );
  document = replaceOnce(
    document,
    "**Last Updated:** 1 August 2026",
    "**Last Updated:** 2 August 2026",
  );
  document = replaceOnce(document, "**Version:** 3.0", "**Version:** 3.1");
  document = replaceOnce(
    document,
    "Your use of the Service is also governed by our [Terms of Use](https://gogocash.co/term-of-use). Where the Terms of Use and this Notice conflict on a matter of personal data protection, **this Notice prevails**.",
    "Your use of the Service is also governed by our [Terms of Service](https://gogocash.co/terms-of-service). Where the Terms of Service and this Notice conflict on a matter of personal data protection, **this Notice prevails**.",
  );
  document = replaceOnce(
    document,
    "- **Consent is separate.** We obtain your explicit consent in-app, distinctly from your acceptance of this Notice or the Terms of Use.",
    "- **Consent is separate.** We obtain your explicit consent in-app, distinctly from your acceptance of this Notice or the Terms of Service.",
  );
  document = replaceOnce(
    document,
    "The Service is intended for persons aged **20 years or over**, being the age of majority under the Civil and Commercial Code, and the Terms of Use require this.",
    "The Service is intended for persons aged **20 years or over**, being the age of majority under the Civil and Commercial Code, and the Terms of Service require this.",
  );
  document = replaceOnce(
    document,
    "การใช้บริการของท่านอยู่ภายใต้ [เงื่อนไขการให้บริการ](https://gogocash.co/term-of-use) ด้วย",
    "การใช้บริการของท่านอยู่ภายใต้ [เงื่อนไขการให้บริการ](https://gogocash.co/terms-of-service) ด้วย",
  );
  document = replaceOnce(
    document,
    "**วันที่มีผลบังคับใช้:** 1 สิงหาคม 2569",
    "**วันที่มีผลบังคับใช้:** 2 สิงหาคม 2569",
  );
  document = replaceOnce(document, "**เวอร์ชัน:** 3.0", "**เวอร์ชัน:** 3.1");
  document = replaceOnce(
    document,
    "### 2.1 Data Protection Officer",
    "### 2.1 Privacy contact",
  );
  document = replaceOnce(
    document,
    "We have appointed a Data Protection Officer under PDPA section 41. You may contact the DPO directly at **dpo@gogocash.co** or at the registered address above, marked for the attention of the Data Protection Officer.",
    "For privacy and data subject requests, contact us at **dpo@gogocash.co** or at the registered address above, marked for the attention of the privacy contact.",
  );
  document = replaceOnce(
    document,
    "### 2.1 เจ้าหน้าที่คุ้มครองข้อมูลส่วนบุคคล (DPO)",
    "### 2.1 ช่องทางติดต่อด้านความเป็นส่วนตัว",
  );
  document = replaceOnce(
    document,
    "เราได้แต่งตั้งเจ้าหน้าที่คุ้มครองข้อมูลส่วนบุคคลตามมาตรา 41 แห่ง พ.ร.บ. คุ้มครองข้อมูลส่วนบุคคล ท่านสามารถติดต่อ DPO ได้โดยตรงที่ **dpo@gogocash.co** หรือตามที่อยู่จดทะเบียนข้างต้น โดยระบุถึงเจ้าหน้าที่คุ้มครองข้อมูลส่วนบุคคล",
    "สำหรับเรื่องความเป็นส่วนตัวและการใช้สิทธิของเจ้าของข้อมูล โปรดติดต่อเราที่ **dpo@gogocash.co** หรือตามที่อยู่จดทะเบียนข้างต้น โดยระบุถึงผู้รับผิดชอบด้านความเป็นส่วนตัว",
  );

  document = replaceOnce(
    document,
    "- Withdrawal details — bank account, PromptPay identifier, or e-wallet identifier\n- Support requests, complaints, and correspondence",
    "- Withdrawal details — bank account, PromptPay identifier, or e-wallet identifier\n- MyCashBack contact or account-linking identifiers, where you linked a MyCashBack account before 2 August 2026\n- Support requests, complaints, and correspondence",
  );
  document = replaceOnce(
    document,
    "- ข้อมูลการถอนเงิน ได้แก่ บัญชีธนาคาร รหัส PromptPay หรือรหัส e-wallet\n- คำขอรับการสนับสนุน ข้อร้องเรียน และการติดต่อสื่อสาร",
    "- ข้อมูลการถอนเงิน ได้แก่ บัญชีธนาคาร รหัส PromptPay หรือรหัส e-wallet\n- ข้อมูลติดต่อหรือรหัสการเชื่อมต่อบัญชี MyCashBack ในกรณีที่ท่านได้เชื่อมต่อบัญชี MyCashBack ก่อนวันที่ 2 สิงหาคม 2569\n- คำขอรับการสนับสนุน ข้อร้องเรียน และการติดต่อสื่อสาร",
  );
  document = replaceOnce(
    document,
    "- Withdrawal history and payout status\n- Referral relationships, where you use a referral feature",
    "- Withdrawal history and payout status\n- Legacy MyCashBack linked-account status, linked balance, and linked withdrawal records, where available in the Service\n- Referral relationships, where you use a referral feature",
  );
  document = replaceOnce(
    document,
    "- ประวัติการถอนเงินและสถานะการจ่ายเงิน\n- ความสัมพันธ์การแนะนำเพื่อน ในกรณีที่ท่านใช้ฟีเจอร์แนะนำเพื่อน",
    "- ประวัติการถอนเงินและสถานะการจ่ายเงิน\n- สถานะบัญชี MyCashBack ที่เชื่อมต่อไว้เดิม ยอดคงเหลือที่เชื่อมต่อ และประวัติการถอนเงินที่เชื่อมต่อ เท่าที่มีอยู่ในบริการ\n- ความสัมพันธ์การแนะนำเพื่อน ในกรณีที่ท่านใช้ฟีเจอร์แนะนำเพื่อน",
  );
  document = replaceOnce(
    document,
    "- **From social login providers** — where you sign in using Google or another supported provider, the identifier and basic profile fields that provider releases to us under your authorisation\n- **From fraud and security tooling** — risk signals relating to your account or device",
    "- **From social login providers** — where you sign in using Google or another supported provider, the identifier and basic profile fields that provider releases to us under your authorisation\n- **From MyCashBack or its provider** — where you requested account linking before 2 August 2026, limited linked-account status, balance, and transaction references needed to operate or evidence the legacy linked-account feature\n- **From fraud and security tooling** — risk signals relating to your account or device",
  );
  document = replaceOnce(
    document,
    "- **จากผู้ให้บริการเข้าสู่ระบบผ่านโซเชียล** — ในกรณีที่ท่านเข้าสู่ระบบด้วย Google หรือผู้ให้บริการอื่นที่รองรับ ได้แก่ รหัสประจำตัวและข้อมูลโปรไฟล์พื้นฐานที่ผู้ให้บริการนั้นเปิดเผยแก่เราภายใต้การอนุญาตของท่าน\n- **จากเครื่องมือป้องกันการฉ้อโกงและความมั่นคงปลอดภัย** — สัญญาณความเสี่ยงที่เกี่ยวข้องกับบัญชีหรืออุปกรณ์ของท่าน",
    "- **จากผู้ให้บริการเข้าสู่ระบบผ่านโซเชียล** — ในกรณีที่ท่านเข้าสู่ระบบด้วย Google หรือผู้ให้บริการอื่นที่รองรับ ได้แก่ รหัสประจำตัวและข้อมูลโปรไฟล์พื้นฐานที่ผู้ให้บริการนั้นเปิดเผยแก่เราภายใต้การอนุญาตของท่าน\n- **จาก MyCashBack หรือผู้ให้บริการของ MyCashBack** — ในกรณีที่ท่านเคยขอเชื่อมต่อบัญชีก่อนวันที่ 2 สิงหาคม 2569 ได้แก่ สถานะบัญชีที่เชื่อม ยอดคงเหลือ และหมายเลขอ้างอิงธุรกรรมเท่าที่จำเป็นเพื่อให้บริการหรือเก็บหลักฐานฟีเจอร์บัญชีที่เชื่อมต่อไว้เดิม\n- **จากเครื่องมือป้องกันการฉ้อโกงและความมั่นคงปลอดภัย** — สัญญาณความเสี่ยงที่เกี่ยวข้องกับบัญชีหรืออุปกรณ์ของท่าน",
  );
  document = replaceOnce(
    document,
    "4. From social login and authentication providers you choose to use;\n5. From our processors, in the course of them providing services to us.",
    "4. From social login and authentication providers you choose to use;\n5. From MyCashBack or its provider, where you linked a MyCashBack account before 2 August 2026 and processing is necessary to operate or evidence the legacy linked-account feature;\n6. From our processors, in the course of them providing services to us.",
  );
  document = replaceOnce(
    document,
    "4. จากผู้ให้บริการเข้าสู่ระบบและยืนยันตัวตนที่ท่านเลือกใช้\n5. จากผู้ประมวลผลของเรา ในระหว่างการให้บริการแก่เรา",
    "4. จากผู้ให้บริการเข้าสู่ระบบและยืนยันตัวตนที่ท่านเลือกใช้\n5. จาก MyCashBack หรือผู้ให้บริการของ MyCashBack ในกรณีที่ท่านได้เชื่อมต่อบัญชี MyCashBack ก่อนวันที่ 2 สิงหาคม 2569 และการประมวลผลจำเป็นต่อการให้บริการหรือเก็บหลักฐานฟีเจอร์บัญชีที่เชื่อมต่อไว้เดิม\n6. จากผู้ประมวลผลของเรา ในระหว่างการให้บริการแก่เรา",
  );
  document = replaceOnce(
    document,
    "| 13 | Send service, security, and transactional notices | 4.1 | **Contract** — s.24(3) | Life of the Account |",
    "| 13 | Send service, security, and transactional notices | 4.1 | **Contract** — s.24(3) | Life of the Account |\n| 14 | Maintain legacy MyCashBack account-linking records and support linked-account withdrawals or disputes for users who linked before 2 August 2026 | 4.1, 4.2, 4.5 | **Contract** — s.24(3); **Legitimate interest** — s.24(5); **Legal claims** — s.24(5) | **5 years** from the last linked-account transaction or dispute closure |",
  );
  document = replaceOnce(
    document,
    "| 13 | ส่งการแจ้งเตือนเกี่ยวกับบริการ ความมั่นคงปลอดภัย และธุรกรรม | 4.1 | **ฐานสัญญา** — ม.24(3) | ตลอดอายุบัญชี |",
    "| 13 | ส่งการแจ้งเตือนเกี่ยวกับบริการ ความมั่นคงปลอดภัย และธุรกรรม | 4.1 | **ฐานสัญญา** — ม.24(3) | ตลอดอายุบัญชี |\n| 14 | เก็บรักษาบันทึกการเชื่อมต่อบัญชี MyCashBack เดิม และสนับสนุนการถอนเงินหรือข้อพิพาทที่เกี่ยวข้องกับบัญชีที่เชื่อมต่อไว้ก่อนวันที่ 2 สิงหาคม 2569 | 4.1, 4.2, 4.5 | **ฐานสัญญา** — ม.24(3); **ฐานประโยชน์โดยชอบด้วยกฎหมาย** — ม.24(5); **การใช้สิทธิเรียกร้องตามกฎหมาย** — ม.24(5) | **5 ปี** นับจากธุรกรรมบัญชีที่เชื่อมต่อครั้งสุดท้ายหรือการปิดข้อพิพาท |",
  );
  document = replaceOnce(
    document,
    "Where we rely on legitimate interest (rows 4, 8, 9, 11)",
    "Where we rely on legitimate interest (rows 4, 8, 9, 11, 14)",
  );
  document = replaceOnce(
    document,
    "ในกรณีที่เราอาศัยฐานประโยชน์โดยชอบด้วยกฎหมาย (ลำดับ 4, 8, 9 และ 11)",
    "ในกรณีที่เราอาศัยฐานประโยชน์โดยชอบด้วยกฎหมาย (ลำดับ 4, 8, 9, 11 และ 14)",
  );
  document = replaceOnce(
    document,
    "- **Social login providers** — where you choose to use one.",
    "- **Social login providers** — where you choose to use one.\n- **MyCashBack / its operator** — for MyCashBack account administration, balances, and records maintained in the MyCashBack service. GoGoCash processes only the limited linked-account data needed for legacy account linking and support.",
  );
  document = replaceOnce(
    document,
    "- **ผู้ให้บริการเข้าสู่ระบบผ่านโซเชียล** — ในกรณีที่ท่านเลือกใช้",
    "- **ผู้ให้บริการเข้าสู่ระบบผ่านโซเชียล** — ในกรณีที่ท่านเลือกใช้\n- **MyCashBack / ผู้ดำเนินการ MyCashBack** — สำหรับการบริหารบัญชี MyCashBack ยอดคงเหลือ และบันทึกที่เก็บรักษาในบริการ MyCashBack โดย GoGoCash จะประมวลผลเฉพาะข้อมูลบัญชีที่เชื่อมต่อในขอบเขตจำกัดเท่าที่จำเป็นต่อการเชื่อมต่อบัญชีเดิมและการสนับสนุนที่เกี่ยวข้อง",
  );

  document = insertBeforeOnce(
    document,
    "\n\n## 11. Cross-Border Transfers",
    `\n\n${MYCASHBACK_DISCLOSURE_EN}`,
  );
  document = insertBeforeOnce(
    document,
    "\n\n## 11. การส่งหรือโอนข้อมูลส่วนบุคคลไปต่างประเทศ",
    `\n\n${MYCASHBACK_DISCLOSURE_TH}`,
  );

  return document;
}

export const currentPrivacyNoticeMarkdown = buildCurrentPrivacyNoticeMarkdown();
