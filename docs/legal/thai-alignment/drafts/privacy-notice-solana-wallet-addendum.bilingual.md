# Candidate Privacy Notice — Solana wallet withdrawal addendum (EN / TH)

> **Working draft only — not published product copy.** Merge these clauses into
> the next complete English and Thai Privacy Notice after 3.2. Do not publish
> this addendum by itself and do not modify the published Privacy Notice 3.2
> baseline.
>
> **The Thai text needs review.** The Thai clauses are an engineering draft.
> Counsel and a native Thai legal reviewer must confirm them, and their
> equivalence with the English, before publication.
>
> Tracking: #3005 (epic #2974). Section and row numbers refer to the live
> Privacy Notice 3.2 in
> [`currentPrivacyNoticeMarkdown.ts`](../../../../apps/app/src/legal/currentPrivacyNoticeMarkdown.ts),
> which ends §6 at row 15 and §4 at §4.7. Field classifications follow
> [`disposition-register.md`](../../../migration/disposition-register.md).
> Structure follows
> [`privacy-notice-v3.2-gogopass-addendum.bilingual.md`](./privacy-notice-v3.2-gogopass-addendum.bilingual.md);
> the publication rules are in [`README.md`](./README.md).

| Field              | English                                     | ไทย                                                  |
| ------------------ | ------------------------------------------- | ---------------------------------------------------- |
| Candidate version  | ‹‹FOUNDER/COUNSEL CONFIRM — 3.3 proposed›› | ‹‹ผู้ก่อตั้ง/ที่ปรึกษากฎหมายยืนยัน — เสนอ 3.3››       |
| Supersedes         | Privacy Notice 3.2 (effective 5 Sep 2026)   | ประกาศความเป็นส่วนตัว 3.2 (มีผล 5 ก.ย. 2569)          |
| Effective date     | ‹‹FOUNDER/COUNSEL CONFIRM — before the mainnet pilot›› | ‹‹ผู้ก่อตั้ง/ที่ปรึกษากฎหมายยืนยัน — ก่อนโครงการนำร่องบน mainnet›› |
| Publication status | Draft — not effective                       | ร่าง — ยังไม่มีผลใช้บังคับ                            |

## English publication clauses

### Solana USDC withdrawal data (§4.1 bullet and new §4.8)

Add to §4.1, after "Withdrawal details — bank account, PromptPay identifier, or
e-wallet identifier":

- Solana wallet public address, where you choose to withdraw Cashback as USDC
  on the Solana network

New §4.8 — Solana USDC withdrawals (optional, where available):

If you choose to withdraw Cashback as USDC to your own Solana wallet, you
connect a wallet app on your device and use it to approve one consent message.
We process:

- your wallet's public address and the USDC token account derived from it;
- the exact consent message you sign and its digital signature. The message
  states the website domain, the network (devnet or mainnet), your wallet
  address, the USDC amount, the Cashback amount deducted and the fee, the
  withdrawal and payout references, the GoGoCash payout program, a one-time
  code, and the times it was issued and expires;
- withdrawal records: the withdrawal identifier, a random payout reference, the
  address of the public receipt account, the amounts in Thai Baht and USDC, the
  exchange-rate quote used (source, rate, spread, and time), the network, and
  the processing status;
- transaction records: the signatures, timestamps, and outcomes of the
  transactions GoGoCash sends to the network, the block slot and time at which
  the payout was finalised, and, if a payout is cancelled, the evidence that it
  never landed;
- a wallet link record. One GoGoCash account can use one Solana wallet, and one
  wallet can belong to only one account. We create this link at your first
  verified withdrawal. We also record the one token account GoGoCash pays to
  open for you; and
- during the staff-only mainnet pilot, an access-list entry showing that you may
  use the feature, the wallet address an administrator recorded for you, who
  added the entry, when, and why.

We never receive or store your wallet's private key or recovery phrase. The
Solana withdrawal records do not contain a device identifier, an advertising
identifier, or an IP address. The signing request we prepare for your wallet is
deleted automatically about 24 hours after it is issued. The withdrawal record
keeps the signed copy as evidence of your consent.

‹‹ENGINEERING: on `main` the schemas exist, but the member request and submit
endpoints and the B3 app screen are not merged. Re-verify this list against them
before publication.››

### Purposes and legal bases (new §6 row 16)

We use this data to verify that you control the wallet and approved this exact
payout, to send the USDC payout and confirm it on the network, to keep one
wallet per account and prevent duplicate or redirected payouts, to apply fees
and daily limits, to reconcile the payout vault, to support you, to keep
accounting records, and to establish or defend legal claims. The proposed legal
bases are performance of contract, compliance with legal obligations for
financial and accounting records, and our legitimate interests in fraud
prevention, payout security, and legal claims.

| # | Purpose | Data categories | Legal basis | Retention |
|---|---|---|---|---|
| 16 | Process optional Solana USDC withdrawals: verify the signed consent, send and confirm the payout, keep one wallet per account, and keep consent evidence | 4.1, 4.2, 4.8 | **Contract** — s.24(3); **Legal obligation** — s.24(6); **Legitimate interest** — s.24(5) | ‹‹COUNSEL/FOUNDER CONFIRM›› — proposed **5 years** from the transaction, the same period as row 3. After that, the stored wallet address, token account, consent message, and signature are anonymised (see Retention below) |

‹‹COUNSEL: confirm the PDPA section 24 mapping and the legitimate-interest
assessment. Add row 16 to the legitimate-interest list "(rows 4, 8, 9, 11, 14)".
Confirm whether digital-asset or anti-money-laundering rules place further
record-keeping obligations on USDC payouts that would change the period.››

### Publication on a public blockchain

A Solana withdrawal is a transfer on a public blockchain by design. When the
payout is sent, the following details are published permanently on the Solana
network (devnet for the test version, mainnet for real USDC): your wallet
address and its USDC token account, the USDC amount, the date and time, the
random payout reference and receipt account, and the fact that the transfer came
from the GoGoCash payout program. Anyone can view these records with a block
explorer. Anyone who knows or learns that the wallet is yours can link it to
this payout and to every other transaction of that wallet.

GoGoCash does not control the Solana network. Neither GoGoCash nor anyone else
can alter, hide, or erase these records. Your name, email address, and telephone
number are not published on the blockchain. Withdrawing to a Solana wallet is
optional, and our other withdrawal methods do not publish your data this way.

‹‹ENGINEERING: confirm the exact on-chain receipt fields against the payout
contract (`gogocash-public` `docs/CONTRACT.md`) before publication.››
‹‹COUNSEL: confirm that this clause, read with the in-app consent message, is
adequate notice of permanent publication, and the PDPA basis for it.››

### Disclosure, wallet apps, and international transfers (§10.1, §10.2, §11)

- **RPC infrastructure provider (processor).** Our servers send payout
  transactions and account lookups to the Solana network through a remote
  procedure call (RPC) provider. The provider receives the signed transactions,
  which contain your token account and the amount, and our lookups of your token
  account. ‹‹FOUNDER: name the mainnet RPC provider and its region. Code records
  only a provider label (`SOLANA_RPC_PROVIDER_LABEL`), and the preview default
  is the public devnet endpoint (`devnet-public`).››
- **The Solana network and the public.** As described above, the network's
  validators and anyone reading the public ledger receive the published
  details. ‹‹COUNSEL: classify this disclosure. It fits neither the processor
  table nor the independent-controller list.››
- **Wallet apps.** You choose the wallet app you connect (through Solana Mobile
  Wallet Adapter). It operates independently of GoGoCash under its own terms
  and privacy notice. GoGoCash receives only the public address and the
  signature that the wallet returns.

The public ledger is replicated on validators around the world, and the RPC
provider may process data outside Thailand. The proposed transfer basis is that
the transfer is necessary to perform the withdrawal you request (Section 11,
item 3). ‹‹COUNSEL: confirm the PDPA sections 28 and 29 analysis for a global
public ledger and for the RPC provider's region.››

### Retention, anonymisation, export, and account deletion

We keep Solana withdrawal records for the period in row 16: proposed as **5
years** from the transaction, the period the current notice already applies to
withdrawals in row 3 (Accounting Act B.E. 2543; Revenue Code). The period is
longer while a dispute or investigation is open (rows 4 and 11). After the
period ends, we anonymise the stored wallet address, token account, consent
message, consent signature, and signed transaction data. We keep the withdrawal
identifiers, amounts, network, and status so that accounting totals stay
correct. ‹‹ENGINEERING: pending #3005 — no retention job exists yet.››

You can delete your account in the app or on our account-deletion page. After a
30-day grace period, we anonymise your account profile. Withdrawal records we
must keep by law remain for the period above, linked only to the anonymised
account, and are then anonymised as described. We remove your wallet link and
any pilot access-list entry, so the wallet can be used with another account.
Account deletion does not affect records already published on the blockchain.
‹‹ENGINEERING: pending #3005 — the current deletion job does not yet remove the
wallet link, the pilot access-list entry, or the token-account record. It also
leaves the full Solana fields on withdrawal rows and the wallet address in the
admin audit log.››

Customer data exports include your Solana withdrawal records. ‹‹ENGINEERING:
the export currently includes whole withdrawal rows, internal transaction
processing fields included. Curate it the way the GoGoPass export section is
curated.››

‹‹COUNSEL: anyone can resolve the transaction signature and payout reference to
the wallet address on the public chain. Decide whether keeping them after we
anonymise our stored copy is anonymisation or only pseudonymisation under the
PDPA. The engineering alternative is to keep a keyed hash instead.››

### Limits on your rights for on-chain data (§13)

Your rights in Section 13 apply to the copy of Solana withdrawal data that
GoGoCash holds. They cannot be applied to the public blockchain. Once a record
is on the Solana network, we cannot correct it (s.35), erase or anonymise it
(s.33), or restrict it (s.34), and a finalised transfer cannot be reversed. You
can still access and obtain a copy of our records (s.30, s.31), object to
processing based on legitimate interest (s.32), and ask us to erase our copy,
subject to the retention periods in Section 6. To remove the wallet linked to
your account, contact **dpo@gogocash.co**. We can remove the link when no
withdrawal is in progress.

‹‹COUNSEL: confirm the wording of these limits under sections 33, 34, and 35.››

### Masking in analytics, alerts, and e-mails

We do not include your wallet address, consent message, or signature in
product-analytics events, operations alerts, or the notifications and e-mails
we send about a withdrawal. Those messages identify a withdrawal by amount,
method, and an internal reference. Staff alerts identify you only by a short
masked account reference. Authorised staff see the full address only where they
need it to operate, review, or investigate a payout.

‹‹ENGINEERING: pending #3005 masking. The first three statements are true today
for PostHog events, ops alerts, and withdrawal notifications. They are not yet
true for the admin activity log (full address in allowlist-change metadata,
readable by every admin role), for server error logs exported to PostHog Logs,
for the admin withdrawal-list API, or for the unmerged B3 app screen. Publish
this clause only after those paths are masked, or narrow it.››

‹‹COUNSEL/PRIVACY OWNER: confirm the retention period, the anonymisation design,
the on-chain publication wording, the RPC provider's role and region, and
Thai/English equivalence before publication. Founder/counsel sign-off is
required by #3005 before the staff-only mainnet pilot. Code currently has no
Solana anonymisation or masking step; an engineering receipt for each pending
item is required before this addendum is merged into a published notice.››

## ข้อความสำหรับเผยแพร่ภาษาไทย

### ข้อมูลการถอนเงินเป็น USDC บน Solana (รายการในข้อ 4.1 และข้อ 4.8 ใหม่)

เพิ่มในข้อ 4.1 ต่อจากรายการ "ข้อมูลการถอนเงิน ได้แก่ บัญชีธนาคาร รหัส
PromptPay หรือรหัส e-wallet":

- ที่อยู่สาธารณะของกระเป๋าเงิน Solana ในกรณีที่ท่านเลือกถอนเงินคืนเป็น USDC
  บนเครือข่าย Solana

ข้อ 4.8 ใหม่ — การถอนเงินเป็น USDC บน Solana (ทางเลือก เมื่อเปิดให้บริการ)

หากท่านเลือกถอนเงินคืนเป็น USDC ไปยังกระเป๋าเงิน Solana ของท่านเอง ท่านจะ
เชื่อมต่อแอปกระเป๋าเงินบนอุปกรณ์ของท่าน และใช้แอปนั้นอนุมัติข้อความยินยอมหนึ่ง
ข้อความ เราจะประมวลผลข้อมูลดังต่อไปนี้

- ที่อยู่สาธารณะของกระเป๋าเงินของท่าน และบัญชีโทเคน USDC ที่คำนวณได้จาก
  ที่อยู่ดังกล่าว;
- ข้อความยินยอมตามที่ท่านลงนามทุกประการ และลายมือชื่อดิจิทัลของข้อความนั้น
  ข้อความดังกล่าวระบุโดเมนของเว็บไซต์ เครือข่าย (devnet หรือ mainnet) ที่อยู่
  กระเป๋าเงินของท่าน จำนวน USDC จำนวนเงินคืนที่ถูกหักและค่าธรรมเนียม รหัส
  อ้างอิงการถอนเงินและการจ่ายเงิน โปรแกรมจ่ายเงินของ GoGoCash รหัสใช้ครั้งเดียว
  และเวลาที่ออกและหมดอายุ;
- บันทึกการถอนเงิน ได้แก่ รหัสการถอนเงิน รหัสอ้างอิงการจ่ายเงินแบบสุ่ม ที่อยู่
  ของบัญชีใบรับสาธารณะ จำนวนเงินเป็นบาทและ USDC ข้อมูลอัตราแลกเปลี่ยนที่ใช้
  (แหล่งที่มา อัตรา ส่วนต่าง และเวลา) เครือข่าย และสถานะการดำเนินการ;
- บันทึกธุรกรรม ได้แก่ ลายมือชื่อ เวลา และผลลัพธ์ของธุรกรรมที่ GoGoCash ส่งไป
  ยังเครือข่าย สล็อตและเวลาของบล็อกเมื่อการจ่ายเงินเสร็จสมบูรณ์ และหลักฐานว่า
  การจ่ายเงินไม่เคยเกิดขึ้นในกรณีที่มีการยกเลิก;
- บันทึกการเชื่อมโยงกระเป๋าเงิน บัญชี GoGoCash หนึ่งบัญชีใช้กระเป๋าเงิน Solana
  ได้หนึ่งกระเป๋า และกระเป๋าเงินหนึ่งกระเป๋าเป็นของบัญชีได้เพียงบัญชีเดียว เรา
  สร้างการเชื่อมโยงนี้เมื่อท่านถอนเงินที่ได้รับการยืนยันครั้งแรก และเราบันทึก
  บัญชีโทเคนหนึ่งบัญชีที่ GoGoCash ชำระค่าเปิดให้ท่านด้วย; และ
- ในระหว่างโครงการนำร่องบน mainnet ที่จำกัดเฉพาะพนักงาน รายการสิทธิ์ที่แสดงว่า
  ท่านใช้ฟีเจอร์นี้ได้ ที่อยู่กระเป๋าเงินที่ผู้ดูแลระบบบันทึกไว้สำหรับท่าน
  ผู้เพิ่มรายการ เวลา และเหตุผล

เราไม่เคยได้รับและไม่จัดเก็บกุญแจส่วนตัว (private key) หรือวลีกู้คืน (recovery
phrase) ของกระเป๋าเงินของท่าน บันทึกการถอนเงิน Solana ไม่มีรหัสอุปกรณ์ รหัส
โฆษณา หรือหมายเลข IP คำขอลงนามที่เราจัดทำให้กระเป๋าเงินของท่านจะถูกลบโดย
อัตโนมัติประมาณ 24 ชั่วโมงหลังออก ส่วนบันทึกการถอนเงินจะเก็บสำเนาที่ลงนามแล้ว
ไว้เป็นหลักฐานความยินยอมของท่าน

‹‹วิศวกรรม: บน `main` มีสคีมาแล้ว แต่ endpoint สำหรับคำขอและการส่งของสมาชิก
และหน้าจอ B3 ในแอปยังไม่ได้รวมเข้า ตรวจสอบรายการนี้อีกครั้งกับโค้ดดังกล่าวก่อน
เผยแพร่››

### วัตถุประสงค์และฐานกฎหมาย (ลำดับ 16 ใหม่ในข้อ 6)

เราใช้ข้อมูลนี้เพื่อยืนยันว่าท่านเป็นผู้ควบคุมกระเป๋าเงินและได้อนุมัติการจ่ายเงิน
รายการนี้ตามที่ระบุ ส่งเงิน USDC และยืนยันผลบนเครือข่าย จำกัดให้หนึ่งบัญชีใช้
หนึ่งกระเป๋าเงินและป้องกันการจ่ายซ้ำหรือการเปลี่ยนปลายทาง ใช้ค่าธรรมเนียมและ
วงเงินรายวัน กระทบยอดคลังจ่ายเงิน ให้ความช่วยเหลือท่าน จัดทำบันทึกทางบัญชี และ
ก่อตั้ง ใช้ หรือยกขึ้นต่อสู้สิทธิเรียกร้องตามกฎหมาย ฐานกฎหมายที่เสนอคือการปฏิบัติ
ตามสัญญา การปฏิบัติตามหน้าที่ตามกฎหมายเกี่ยวกับบันทึกทางการเงินและบัญชี และ
ประโยชน์โดยชอบด้วยกฎหมายของเราในการป้องกันการฉ้อโกง ความปลอดภัยของการจ่าย
เงิน และสิทธิเรียกร้องตามกฎหมาย

| ลำดับ | วัตถุประสงค์ | ประเภทข้อมูล | ฐานทางกฎหมาย | ระยะเวลาเก็บรักษา |
|---|---|---|---|---|
| 16 | ดำเนินการถอนเงินเป็น USDC บน Solana ตามทางเลือกของท่าน ได้แก่ ตรวจสอบความยินยอมที่ลงนาม ส่งและยืนยันการจ่ายเงิน จำกัดหนึ่งบัญชีต่อหนึ่งกระเป๋าเงิน และเก็บหลักฐานความยินยอม | 4.1, 4.2, 4.8 | **ฐานสัญญา** — ม.24(3); **ฐานหน้าที่ตามกฎหมาย** — ม.24(6); **ฐานประโยชน์โดยชอบด้วยกฎหมาย** — ม.24(5) | ‹‹ที่ปรึกษากฎหมาย/ผู้ก่อตั้งยืนยัน›› — เสนอ **5 ปี** นับแต่วันที่ทำธุรกรรม เท่ากับลำดับ 3 จากนั้นที่อยู่กระเป๋าเงิน บัญชีโทเคน ข้อความยินยอม และลายมือชื่อที่จัดเก็บไว้จะถูกทำให้ไม่สามารถระบุตัวบุคคลได้ (ดูหัวข้อการเก็บรักษาด้านล่าง) |

‹‹ที่ปรึกษากฎหมาย: ยืนยันการอ้างอิงมาตรา 24 และการประเมินประโยชน์โดยชอบด้วย
กฎหมาย เพิ่มลำดับ 16 ในรายการ "(ลำดับ 4, 8, 9, 11 และ 14)" และยืนยันว่ากฎหมาย
ด้านสินทรัพย์ดิจิทัลหรือการป้องกันและปราบปรามการฟอกเงินกำหนดหน้าที่เก็บบันทึก
เพิ่มเติมสำหรับการจ่ายเงินเป็น USDC ที่ทำให้ระยะเวลาเปลี่ยนไปหรือไม่››

### การเผยแพร่บนบล็อกเชนสาธารณะ

การถอนเงินไปยังกระเป๋าเงิน Solana เป็นการโอนบนบล็อกเชนสาธารณะโดยการออกแบบ
เมื่อมีการส่งเงิน รายละเอียดต่อไปนี้จะถูกเผยแพร่อย่างถาวรบนเครือข่าย Solana
(devnet สำหรับเวอร์ชันทดสอบ และ mainnet สำหรับ USDC จริง) ได้แก่ ที่อยู่กระเป๋า
เงินของท่านและบัญชีโทเคน USDC ของกระเป๋าเงินนั้น จำนวน USDC วันที่และเวลา
รหัสอ้างอิงการจ่ายเงินแบบสุ่มและบัญชีใบรับ และข้อเท็จจริงว่าการโอนนั้นมาจาก
โปรแกรมจ่ายเงินของ GoGoCash บุคคลใดก็ตามสามารถดูบันทึกเหล่านี้ได้ผ่าน block
explorer และบุคคลใดที่ทราบหรือได้ทราบว่ากระเป๋าเงินนั้นเป็นของท่าน สามารถ
เชื่อมโยงกระเป๋าเงินนั้นกับการจ่ายเงินรายการนี้และธุรกรรมอื่นทุกรายการของ
กระเป๋าเงินนั้นได้

GoGoCash ไม่ได้ควบคุมเครือข่าย Solana ทั้ง GoGoCash และบุคคลอื่นใดไม่สามารถ
แก้ไข ซ่อน หรือลบบันทึกเหล่านี้ได้ ชื่อ ที่อยู่อีเมล และหมายเลขโทรศัพท์ของท่านจะ
ไม่ถูกเผยแพร่บนบล็อกเชน การถอนเงินไปยังกระเป๋าเงิน Solana เป็นทางเลือก และ
วิธีการถอนเงินอื่นของเราไม่ได้เผยแพร่ข้อมูลของท่านในลักษณะนี้

‹‹วิศวกรรม: ยืนยันฟิลด์ใบรับบนเชนที่แน่นอนกับสัญญาการจ่ายเงิน
(`gogocash-public` `docs/CONTRACT.md`) ก่อนเผยแพร่››
‹‹ที่ปรึกษากฎหมาย: ยืนยันว่าข้อนี้เมื่ออ่านร่วมกับข้อความยินยอมในแอปเพียงพอต่อ
การแจ้งเรื่องการเผยแพร่อย่างถาวร และยืนยันฐานตาม พ.ร.บ. คุ้มครองข้อมูลส่วน
บุคคลสำหรับการเผยแพร่ดังกล่าว››

### การเปิดเผย แอปกระเป๋าเงิน และการโอนข้อมูลไปต่างประเทศ (ข้อ 10.1, 10.2, 11)

- **ผู้ให้บริการโครงสร้างพื้นฐาน RPC (ผู้ประมวลผล)** เซิร์ฟเวอร์ของเราส่งธุรกรรม
  การจ่ายเงินและคำขอตรวจสอบบัญชีไปยังเครือข่าย Solana ผ่านผู้ให้บริการ remote
  procedure call (RPC) ผู้ให้บริการจะได้รับธุรกรรมที่ลงนามแล้ว ซึ่งมีบัญชีโทเคน
  ของท่านและจำนวนเงิน รวมถึงคำขอตรวจสอบบัญชีโทเคนของท่านที่เราส่งไป
  ‹‹ผู้ก่อตั้ง: ระบุชื่อและภูมิภาคของผู้ให้บริการ RPC สำหรับ mainnet ปัจจุบันโค้ด
  บันทึกเพียงป้ายชื่อผู้ให้บริการ (`SOLANA_RPC_PROVIDER_LABEL`) และค่าเริ่มต้น
  ของ preview คือ endpoint สาธารณะของ devnet (`devnet-public`)››
- **เครือข่าย Solana และสาธารณชน** ตามที่อธิบายข้างต้น ผู้ตรวจสอบธุรกรรม
  (validator) ของเครือข่ายและผู้ที่อ่านบัญชีแยกประเภทสาธารณะจะได้รับรายละเอียด
  ที่เผยแพร่ ‹‹ที่ปรึกษากฎหมาย: จำแนกประเภทการเปิดเผยนี้ ซึ่งไม่ตรงกับทั้งตาราง
  ผู้ประมวลผลและรายการผู้ควบคุมข้อมูลส่วนบุคคลอิสระ››
- **แอปกระเป๋าเงิน** ท่านเป็นผู้เลือกแอปกระเป๋าเงินที่เชื่อมต่อ (ผ่าน Solana
  Mobile Wallet Adapter) แอปดังกล่าวดำเนินการโดยอิสระจาก GoGoCash ภายใต้
  ข้อกำหนดและประกาศความเป็นส่วนตัวของตนเอง GoGoCash ได้รับเพียงที่อยู่
  สาธารณะและลายมือชื่อที่กระเป๋าเงินส่งกลับมา

บัญชีแยกประเภทสาธารณะถูกจำลองไว้บน validator ทั่วโลก และผู้ให้บริการ RPC อาจ
ประมวลผลข้อมูลนอกประเทศไทย ฐานการโอนข้อมูลที่เสนอคือการโอนจำเป็นต่อการปฏิบัติ
ตามคำขอถอนเงินของท่าน (ข้อ 11 รายการที่ 3) ‹‹ที่ปรึกษากฎหมาย: ยืนยันการวิเคราะห์
ตามมาตรา 28 และ 29 สำหรับบัญชีแยกประเภทสาธารณะระดับโลกและภูมิภาคของผู้ให้
บริการ RPC››

### การเก็บรักษา การทำให้ไม่สามารถระบุตัวบุคคลได้ การส่งออกข้อมูล และการลบบัญชี

เราเก็บบันทึกการถอนเงิน Solana ตามระยะเวลาในลำดับ 16 ซึ่งเสนอเป็น **5 ปี** นับแต่
วันที่ทำธุรกรรม เท่ากับระยะเวลาที่ประกาศฉบับปัจจุบันใช้กับการถอนเงินในลำดับ 3
(พ.ร.บ. การบัญชี พ.ศ. 2543; ประมวลรัษฎากร) และขยายออกไปในระหว่างที่มีข้อพิพาท
หรือการสอบสวนค้างอยู่ (ลำดับ 4 และ 11) เมื่อพ้นระยะเวลาดังกล่าว เราจะทำให้ที่อยู่
กระเป๋าเงิน บัญชีโทเคน ข้อความยินยอม ลายมือชื่อความยินยอม และข้อมูลธุรกรรมที่
ลงนามซึ่งจัดเก็บไว้ ไม่สามารถระบุตัวบุคคลได้ โดยยังคงเก็บรหัสการถอนเงิน จำนวน
เงิน เครือข่าย และสถานะไว้เพื่อให้ยอดรวมทางบัญชีถูกต้อง ‹‹วิศวกรรม: รอดำเนินการ
ตาม #3005 — ยังไม่มีงานตามระยะเวลาเก็บรักษา››

ท่านสามารถลบบัญชีได้ในแอปพลิเคชันหรือที่หน้าการลบบัญชีของเรา หลังระยะเวลาผ่อน
ผัน 30 วัน เราจะทำให้โปรไฟล์บัญชีของท่านไม่สามารถระบุตัวบุคคลได้ บันทึกการถอน
เงินที่เราต้องเก็บตามกฎหมายจะยังคงอยู่ตามระยะเวลาข้างต้น โดยเชื่อมโยงกับบัญชีที่
ไม่สามารถระบุตัวบุคคลได้เท่านั้น แล้วจึงถูกทำให้ไม่สามารถระบุตัวบุคคลได้ตามที่
อธิบาย เราจะลบการเชื่อมโยงกระเป๋าเงินและรายการสิทธิ์ในโครงการนำร่อง (ถ้ามี) เพื่อ
ให้กระเป๋าเงินนั้นใช้กับบัญชีอื่นได้ การลบบัญชีไม่มีผลต่อบันทึกที่เผยแพร่บนบล็อกเชน
แล้ว ‹‹วิศวกรรม: รอดำเนินการตาม #3005 — งานลบบัญชีปัจจุบันยังไม่ลบการเชื่อมโยง
กระเป๋าเงิน รายการสิทธิ์ในโครงการนำร่อง หรือบันทึกบัญชีโทเคน และยังคงเก็บฟิลด์
Solana ทั้งหมดไว้ในรายการถอนเงิน และที่อยู่กระเป๋าเงินไว้ในบันทึกการตรวจสอบของ
ผู้ดูแลระบบ››

การส่งออกข้อมูลของลูกค้าจะรวมบันทึกการถอนเงิน Solana ของท่าน ‹‹วิศวกรรม:
ปัจจุบันการส่งออกรวมรายการถอนเงินทั้งรายการ รวมถึงฟิลด์ภายในสำหรับการประมวลผล
ธุรกรรม ให้คัดสรรในลักษณะเดียวกับส่วนข้อมูล GoGoPass››

‹‹ที่ปรึกษากฎหมาย: บุคคลใดก็ตามสามารถใช้รหัสลายมือชื่อธุรกรรมและรหัสอ้างอิงการ
จ่ายเงินค้นหาที่อยู่กระเป๋าเงินบนเชนสาธารณะได้ พิจารณาว่าการเก็บรหัสเหล่านี้ไว้หลัง
จากทำให้สำเนาที่เราจัดเก็บไม่สามารถระบุตัวบุคคลได้ ถือเป็นการทำให้ไม่สามารถระบุตัว
บุคคลได้ หรือเป็นเพียงข้อมูลแฝงตาม พ.ร.บ. คุ้มครองข้อมูลส่วนบุคคล ทางเลือกด้าน
วิศวกรรมคือเก็บเฉพาะค่าแฮชที่ใช้กุญแจแทน››

### ข้อจำกัดของสิทธิสำหรับข้อมูลบนเชน (ข้อ 13)

สิทธิของท่านตามข้อ 13 ใช้กับสำเนาข้อมูลการถอนเงิน Solana ที่ GoGoCash เก็บไว้
แต่ไม่สามารถใช้กับบล็อกเชนสาธารณะได้ เมื่อบันทึกอยู่บนเครือข่าย Solana แล้ว เรา
ไม่สามารถแก้ไข (ม.35) ลบหรือทำให้ไม่สามารถระบุตัวบุคคลได้ (ม.33) หรือระงับการใช้
(ม.34) บันทึกนั้นได้ และไม่สามารถย้อนการโอนที่เสร็จสมบูรณ์แล้วได้ ท่านยังคงมีสิทธิ
เข้าถึงและขอรับสำเนาบันทึกของเรา (ม.30, ม.31) คัดค้านการประมวลผลที่อาศัยฐาน
ประโยชน์โดยชอบด้วยกฎหมาย (ม.32) และขอให้เราลบสำเนาของเรา ทั้งนี้ภายใต้ระยะเวลา
เก็บรักษาตามข้อ 6 หากต้องการยกเลิกการเชื่อมโยงกระเป๋าเงินกับบัญชีของท่าน โปรด
ติดต่อ **dpo@gogocash.co** เราสามารถยกเลิกการเชื่อมโยงได้เมื่อไม่มีการถอนเงินที่
อยู่ระหว่างดำเนินการ

‹‹ที่ปรึกษากฎหมาย: ยืนยันถ้อยคำของข้อจำกัดเหล่านี้ตามมาตรา 33, 34 และ 35››

### การปกปิดข้อมูลในระบบวิเคราะห์ การแจ้งเตือน และอีเมล

เราไม่ใส่ที่อยู่กระเป๋าเงิน ข้อความยินยอม หรือลายมือชื่อของท่านในเหตุการณ์การ
วิเคราะห์ผลิตภัณฑ์ การแจ้งเตือนด้านการปฏิบัติงาน หรือการแจ้งเตือนและอีเมลที่เรา
ส่งเกี่ยวกับการถอนเงิน ข้อความเหล่านั้นระบุการถอนเงินด้วยจำนวนเงิน วิธีการ และรหัส
อ้างอิงภายใน การแจ้งเตือนสำหรับพนักงานระบุตัวท่านด้วยรหัสอ้างอิงบัญชีแบบย่อที่
ปกปิดแล้วเท่านั้น พนักงานที่ได้รับอนุญาตจะเห็นที่อยู่ฉบับเต็มเฉพาะเมื่อจำเป็นต่อการ
ดำเนินการ ตรวจสอบ หรือสอบสวนการจ่ายเงิน

‹‹วิศวกรรม: รอการปกปิดข้อมูลตาม #3005 สามประโยคแรกเป็นจริงในปัจจุบันสำหรับ
เหตุการณ์ PostHog การแจ้งเตือนด้านการปฏิบัติงาน และการแจ้งเตือนการถอนเงิน แต่ยัง
ไม่เป็นจริงสำหรับบันทึกกิจกรรมของผู้ดูแลระบบ (มีที่อยู่ฉบับเต็มในข้อมูลการเปลี่ยน
รายการสิทธิ์ ซึ่งผู้ดูแลระบบทุกบทบาทอ่านได้) บันทึกข้อผิดพลาดของเซิร์ฟเวอร์ที่ส่งออก
ไปยัง PostHog Logs API รายการถอนเงินของผู้ดูแลระบบ และหน้าจอ B3 ในแอปที่ยังไม่ได้
รวมเข้า ให้เผยแพร่ข้อนี้หลังจากปกปิดข้อมูลในช่องทางเหล่านั้นแล้ว หรือปรับถ้อยคำให้
แคบลง››

‹‹ที่ปรึกษากฎหมาย/ผู้รับผิดชอบความเป็นส่วนตัว: ยืนยันระยะเวลาเก็บรักษา แนวทางการ
ทำให้ไม่สามารถระบุตัวบุคคลได้ ถ้อยคำเรื่องการเผยแพร่บนเชน บทบาทและภูมิภาคของ
ผู้ให้บริการ RPC และความสอดคล้องระหว่างภาษาไทยกับภาษาอังกฤษก่อนเผยแพร่ ตาม
#3005 ต้องได้รับการอนุมัติจากผู้ก่อตั้งและที่ปรึกษากฎหมายก่อนโครงการนำร่องบน
mainnet ที่จำกัดเฉพาะพนักงาน ปัจจุบันโค้ดยังไม่มีขั้นตอนทำให้ข้อมูล Solana ไม่สามารถ
ระบุตัวบุคคลได้หรือขั้นตอนปกปิดข้อมูล ต้องมีหลักฐานทางวิศวกรรมสำหรับแต่ละรายการ
ที่รอดำเนินการก่อนรวมภาคผนวกนี้เข้ากับประกาศที่เผยแพร่››
