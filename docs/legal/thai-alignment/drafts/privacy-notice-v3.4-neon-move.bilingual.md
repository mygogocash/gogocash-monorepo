# Privacy Notice 3.4: the database move (working redline)

**Status:** working draft, NOT live product copy. Nothing here is published.
**Baseline:** Privacy Notice 3.3 (effective 21 October 2026), as the app builds
it in `apps/app/src/legal/currentPrivacyNoticeMarkdown.ts`. That text is not
edited here: a published baseline is never changed in place (see
[`README.md`](./README.md)).
**Effective date:** ‹‹P-5: set at publication››

## Why this draft exists

On 14 Nov 2026 the founder decided to move the database from Railway MongoDB to
Neon Postgres in Singapore (the Plan on #2137). No personal data has moved, and
none may be copied before this notice names every processor that touches the
copy (Gate A in that Plan).

This file lists the changes to fold into a complete Privacy Notice 3.4. Each
change has its English and its Thai wording. The Thai is a working proposal and
needs a native review. The founder approves the wording and publishes through
Legal Management. No counsel reviews the notice (his decision of 6 Oct 2026).

**Every item is a statement of fact about the systems, not a legal opinion.**
The transfer basis for Singapore, the 30-day rule of Section 20 and the
retention windows are the founder's or counsel's to settle.

## Open points

Each placeholder below waits for one answer. A search for the placeholder marks
in this file must find nothing before 3.4 is published.

| # | Placeholder | Waits for |
| --- | --- | --- |
| P-1 | The Railway region of the API, the worker and MongoDB | The founder's reading of Railway (Stage 0, item S0.1) |
| P-2 | Where Neon keeps history and backups, and its sub-processor list | Neon's written answers (Stage 0, item S0.14) |
| P-3 | The R2 location wording | The founder's reading of the bucket settings (with S0.1) |
| P-4 | Whether Section 20's 30 days apply to this change | The founder's decision, recorded before Gate A |
| P-5 | The effective date | Publication |
| P-6 | The region of Depot's runners | The founder's reading of the Depot settings |
| P-7 | The sentence in N-05 that an erasure is applied again after a restore | The founder's confirmation. It is a new promise to members, so it is his to make. |

---

## N-01: Section 10.1, the database processor

Today the table has one database row, "Railway MongoDB". From the switch the
primary database is Neon. Between publication and the switch both are true: the
data is still on Railway MongoDB, and Neon holds rehearsal copies.

**EN: replace the "Railway MongoDB" row with these two rows**

| Processor | Function | Data involved |
|---|---|---|
| Neon (Databricks, Inc.) | Primary database (PostgreSQL). It replaces Railway MongoDB on the date of the database move. Before that date it holds copies used to rehearse the move. | 4.1, 4.2 |
| Railway MongoDB | Primary database until the date of the database move, then a read-only copy for up to 30 days, then deleted. | 4.1, 4.2 |

**TH: แทนที่แถว "Railway MongoDB" ด้วยสองแถวนี้**

| ผู้ประมวลผล | หน้าที่ | ข้อมูลที่เกี่ยวข้อง |
|---|---|---|
| Neon (Databricks, Inc.) | ฐานข้อมูลหลัก (PostgreSQL) ใช้แทน Railway MongoDB นับตั้งแต่วันที่ย้ายฐานข้อมูล ก่อนวันดังกล่าวใช้เก็บสำเนาสำหรับซ้อมการย้ายฐานข้อมูล | 4.1, 4.2 |
| Railway MongoDB | ฐานข้อมูลหลักจนถึงวันที่ย้ายฐานข้อมูล หลังจากนั้นเป็นสำเนาแบบอ่านอย่างเดียวไม่เกิน 30 วัน แล้วจึงลบ | 4.1, 4.2 |

## N-02: Section 10.1, three more rows

The move adds two uses of Cloudflare and one of Depot. The existing "Cloudflare
R2" row covers export packages only.

**EN: add these rows**

| Processor | Function | Data involved |
|---|---|---|
| Cloudflare R2 | Encrypted nightly database backups, kept for 30 days, in two Cloudflare accounts | 4.1, 4.2 |
| Cloudflare (Workers and Queues) | Holding partner and payment notifications for a short time during the database move, then delivering them | Transaction references and the content of the notification |
| Depot | Build and test runners. During a restore test a runner holds a restored copy of the database for the length of the test, then deletes it. | 4.1, 4.2 |

**TH: เพิ่มแถวเหล่านี้**

| ผู้ประมวลผล | หน้าที่ | ข้อมูลที่เกี่ยวข้อง |
|---|---|---|
| Cloudflare R2 | การสำรองฐานข้อมูลรายคืนแบบเข้ารหัส เก็บไว้ 30 วัน ในบัญชี Cloudflare สองบัญชี | 4.1, 4.2 |
| Cloudflare (Workers และ Queues) | การพักการแจ้งเตือนจากพันธมิตรและผู้ให้บริการชำระเงินไว้ชั่วคราวระหว่างการย้ายฐานข้อมูล แล้วจึงส่งต่อ | เลขอ้างอิงธุรกรรมและเนื้อหาของการแจ้งเตือน |
| Depot | เครื่องสำหรับสร้างและทดสอบระบบ ระหว่างการทดสอบการกู้คืนข้อมูล เครื่องจะเก็บสำเนาฐานข้อมูลที่กู้คืนไว้ตลอดช่วงการทดสอบ แล้วจึงลบ | 4.1, 4.2 |

## N-03: Section 11, the transfer rows

A region is stated only where it is confirmed. Neon's project is in AWS
Singapore (checked in the Neon console on 14 Nov 2026).

**EN: replace the "Railway MongoDB" row and add three rows**

| Processor | Destination country / region |
|---|---|
| Neon (Databricks, Inc.) | Singapore (AWS `ap-southeast-1`). ‹‹P-2: where history and backups are kept, and the countries of its sub-processors›› |
| Railway MongoDB | ‹‹P-1: the Railway region››, until it is deleted, up to 30 days after the database move |
| Cloudflare R2 (database backups) | ‹‹P-3: the location Cloudflare states for the bucket. R2 places data on a best-effort basis, so this is not a guaranteed location.›› |
| Cloudflare (Workers and Queues) | Processed on Cloudflare's network, which may be outside Thailand |
| Depot | ‹‹P-6: the region of the runners›› |

**TH: แทนที่แถว "Railway MongoDB" และเพิ่มสามแถว**

| ผู้ประมวลผล | ประเทศ / ภูมิภาคปลายทาง |
|---|---|
| Neon (Databricks, Inc.) | สิงคโปร์ (AWS `ap-southeast-1`) ‹‹P-2: สถานที่เก็บประวัติข้อมูลและข้อมูลสำรอง และประเทศของผู้ประมวลผลช่วง›› |
| Railway MongoDB | ‹‹P-1: ภูมิภาคของ Railway›› จนกว่าจะถูกลบ ซึ่งไม่เกิน 30 วันหลังวันที่ย้ายฐานข้อมูล |
| Cloudflare R2 (ข้อมูลสำรองฐานข้อมูล) | ‹‹P-3: สถานที่ที่ Cloudflare ระบุสำหรับ bucket ทั้งนี้ R2 จัดวางข้อมูลตามความพยายามอย่างดีที่สุด จึงไม่ใช่สถานที่ที่รับประกัน›› |
| Cloudflare (Workers และ Queues) | ประมวลผลบนเครือข่ายของ Cloudflare ซึ่งอาจอยู่นอกประเทศไทย |
| Depot | ‹‹P-6: ภูมิภาคของเครื่องที่ใช้›› |

## N-04: Section 11, two rows of 3.3 to confirm

3.3 states "Singapore" for "Railway MongoDB" and for "Railway", and "Cloudflare
global object storage (APAC edge)" for R2. The repo names no Railway region and
no R2 jurisdiction, so these statements are not confirmed by anything in it.

- If the reading for P-1 is Singapore, the two Railway rows stay.
- If it is another region, both rows are corrected in 3.4, in English and Thai.
- The R2 row takes the wording settled under P-3.

## N-05: Section 12, how long backups and history are kept

3.3 lists "Backup and recovery procedures" with no period.

**EN: add after that bullet**

> Database backups are encrypted and kept for 30 days, then deleted. The
> database provider also keeps a rolling history of changes for up to 30 days,
> used only to restore the database after a fault. When you ask us to erase
> your data, the erasure is applied again after any restore from a backup.

**TH: เพิ่มต่อจากข้อดังกล่าว**

> ข้อมูลสำรองของฐานข้อมูลถูกเข้ารหัสและเก็บไว้ 30 วัน แล้วจึงลบ
> ผู้ให้บริการฐานข้อมูลยังเก็บประวัติการเปลี่ยนแปลงแบบต่อเนื่องไว้ไม่เกิน 30 วัน
> เพื่อใช้กู้คืนฐานข้อมูลเมื่อเกิดข้อขัดข้องเท่านั้น
> เมื่อท่านขอให้เราลบข้อมูลของท่าน เราจะดำเนินการลบซ้ำอีกครั้งหลังการกู้คืนจากข้อมูลสำรองทุกครั้ง

The last sentence is a new promise to members: it is open point P-7, and it stays out of 3.4 unless the founder confirms it.

Both periods are the plan's defaults (D1 and the nightly dump rule in the Plan
on #2137). If the founder chooses other values, this text follows them.

## N-06: Section 20, the notice period

Section 20 of 3.3 promises at least 30 days' notice where a change materially
affects rights, "including ... a new category of recipient". A new database
processor in the same country may or may not be such a change. This is P-4:
the founder records his decision before Gate A. This draft takes no position.

---

## Publish path

1. The founder settles P-1 to P-7 and the wording. A native reader checks the
   Thai.
2. A second PR fills the placeholders in this file.
3. Fold N-01 to N-05 into complete English and Thai 3.4 drafts in Legal
   Management, verify the SHA-256 receipts, and publish.
4. Add the 3.4 pin beside `PRIVACY_3_3_CONTENT_SHA256` in
   `apps/api/src/legal-documents/legal-baseline-hashes.ts`, and the bundled
   copy in `apps/app/src/legal/`, as was done for 3.3.
5. No personal data is copied to Neon, to an R2 dump or to a Depot runner
   before 3.4 is published and the data processing agreement with Neon is
   signed.
