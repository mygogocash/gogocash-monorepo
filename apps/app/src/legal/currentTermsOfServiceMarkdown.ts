import { termOfUseMarkdown as baseTermOfUseMarkdown } from "./termOfUseMarkdown";

const MYCASHBACK_TRANSITION_EN = `### 5.7 MyCashBack transition

From 2 August 2026, GoGoCash no longer accepts new MyCashBack user registrations or new MyCashBack account-linking requests through the Service.

If you registered or linked a MyCashBack account before 2 August 2026, you may continue to use the linked-account features that remain available in the Service, subject to these Terms, in-app disclosures, verification, fraud checks, and applicable law.

MyCashBack is a separate service operated by a separate provider. GoGoCash is responsible only for the GoGoCash Service, the linked-account features we make available, and obligations we expressly assume in writing or that cannot be excluded under Thai law. We are not responsible for MyCashBack balances, MyCashBack account administration, or MyCashBack obligations, except to the extent such responsibility arises from GoGoCash's own acts or omissions, the features we provide, or applicable law.

Nothing in this Section limits your statutory consumer rights or any Confirmed Cashback owed under your GoGoCash Account.`;

const MYCASHBACK_TRANSITION_TH = `### 5.7 การเปลี่ยนผ่าน MyCashBack

ตั้งแต่วันที่ 2 สิงหาคม 2569 เป็นต้นไป GoGoCash จะไม่รับการลงทะเบียนผู้ใช้งาน MyCashBack รายใหม่ หรือคำขอเชื่อมต่อบัญชี MyCashBack รายใหม่ผ่านบริการ

หากคุณได้ลงทะเบียนหรือเชื่อมต่อบัญชี MyCashBack ก่อนวันที่ 2 สิงหาคม 2569 คุณยังสามารถใช้ฟีเจอร์บัญชีที่เชื่อมแล้วซึ่งยังเปิดให้ใช้งานในบริการได้ ภายใต้เงื่อนไขนี้ การแจ้งในแอป การตรวจสอบยืนยัน การตรวจสอบการฉ้อโกง และกฎหมายที่เกี่ยวข้อง

MyCashBack เป็นบริการแยกต่างหากที่ดำเนินการโดยผู้ให้บริการคนละราย GoGoCash รับผิดชอบเฉพาะบริการ GoGoCash ฟีเจอร์การเชื่อมต่อบัญชีที่เราเปิดให้ใช้งาน และหน้าที่ที่เรารับไว้โดยชัดแจ้งเป็นลายลักษณ์อักษรหรือที่ไม่อาจยกเว้นได้ตามกฎหมายไทย GoGoCash ไม่รับผิดชอบต่อยอดเงินคงเหลือ การบริหารบัญชี หรือภาระผูกพันของ MyCashBack เว้นแต่ความรับผิดดังกล่าวเกิดจากการกระทำหรือละเว้นของ GoGoCash ฟีเจอร์ที่เราให้บริการ หรือกฎหมายที่เกี่ยวข้อง

ข้อ 5.7 นี้ไม่จำกัดสิทธิของคุณตามกฎหมายคุ้มครองผู้บริโภค หรือสิทธิในเงินคืนที่ยืนยันแล้วซึ่ง GoGoCash มีหน้าที่จ่ายตามบัญชี GoGoCash ของคุณ`;

function replaceOnce(
  source: string,
  search: string,
  replacement: string,
): string {
  const markerIndex = source.indexOf(search);
  if (markerIndex === -1) {
    throw new Error(`Current Terms update marker not found: ${search}`);
  }
  if (source.indexOf(search, markerIndex + search.length) !== -1) {
    throw new Error(`Current Terms update marker is not unique: ${search}`);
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
    throw new Error(`Current Terms insertion marker not found: ${marker}`);
  }
  if (source.indexOf(marker, markerIndex + marker.length) !== -1) {
    throw new Error(`Current Terms insertion marker is not unique: ${marker}`);
  }
  return source.replace(marker, `${insertion}${marker}`);
}

function buildCurrentTermsOfServiceMarkdown() {
  let document: string = baseTermOfUseMarkdown;

  document = replaceOnce(document, "# Terms of Use", "# Terms of Service");
  document = replaceOnce(
    document,
    'These Terms of Use ("**Terms**") govern your use of the GoGoCash service,',
    'These Terms of Service ("**Terms**") govern your use of the GoGoCash service,',
  );
  document = replaceOnce(
    document,
    'These Terms replace and supersede any previous "Terms of Service" or "Terms of Use" published at gogocash.co.',
    "These Terms replace and supersede all previous terms and conditions published at gogocash.co.",
  );
  document = replaceOnce(
    document,
    "**Effective Date:** 1 August 2026",
    "**Effective Date:** 2 August 2026",
  );
  document = replaceOnce(document, "**Version:** 2.1", "**Version:** 2.2");
  document = replaceOnce(
    document,
    "**วันที่มีผลบังคับใช้:** 1 สิงหาคม 2569",
    "**วันที่มีผลบังคับใช้:** 2 สิงหาคม 2569",
  );
  document = replaceOnce(document, "**เวอร์ชัน:** 2.1", "**เวอร์ชัน:** 2.2");
  document = replaceOnce(
    document,
    "- The minimum withdrawal threshold is THB 100, or such amount as displayed in the Service.",
    "- The minimum withdrawal threshold for GoGoCash Cashback is THB 50, unless a different amount is displayed in the Service for the applicable currency, payout method, campaign, or compliance requirement.",
  );
  document = replaceOnce(
    document,
    "- ยอดถอนขั้นต่ำคือ 100 บาท หรือยอดที่แสดงในบริการ",
    "- ยอดถอนขั้นต่ำสำหรับเงินคืน GoGoCash คือ 50 บาท เว้นแต่บริการจะแสดงยอดอื่นสำหรับสกุลเงิน ช่องทางการจ่ายเงิน แคมเปญ หรือข้อกำหนดด้านการปฏิบัติตามกฎหมายที่เกี่ยวข้อง",
  );

  document = insertBeforeOnce(
    document,
    "\n\n## 6. GoGoSense (Optional Feature)",
    `\n\n${MYCASHBACK_TRANSITION_EN}`,
  );
  document = insertBeforeOnce(
    document,
    "\n\n## 6. GoGoSense (ฟีเจอร์เสริม)",
    `\n\n${MYCASHBACK_TRANSITION_TH}`,
  );

  return document;
}

export const currentTermsOfServiceMarkdown =
  buildCurrentTermsOfServiceMarkdown();
