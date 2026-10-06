# Candidate Privacy Notice — database migration processors and transfers addendum (EN / TH)

> **DRAFT for counsel — not published product copy.** Merge these clauses into
> the next complete English and Thai Privacy Notice after 3.2. Do not publish
> this addendum by itself and do not modify the published Privacy Notice 3.2
> baseline.
>
> **The Thai text needs review.** The Thai clauses are an engineering draft.
> Counsel and a native Thai legal reviewer must confirm them, and their
> equivalence with the English, before publication. The Thai version prevails
> for data subjects resident in Thailand (notice §22).
>
> Tracking: #3031, gate G1 of the Mongo → PlanetScale Postgres 18 migration
> (#3009). Counsel's open questions are in the
> [counsel brief](../../../migration/counsel-brief.md) (#3034), and the
> founder's publication steps in the
> [G1 checklist](../../../migration/g1-checklist.md). Section and row numbers
> refer to the live Privacy Notice 3.2 in
> [`currentPrivacyNoticeMarkdown.ts`](../../../../apps/app/src/legal/currentPrivacyNoticeMarkdown.ts):
> §10.1 holds the processor table, §11 the cross-border table and §20 the
> 30-day rule for material changes. Every retention window below is checked
> against [zero-loss plan §11.1](../../../migration/zero-loss-plan.md#111-retention-budget)
> and [Amendment A1](../../../migration/approved-program.md#amendment-a1) in the
> [window cross-check](#window-cross-check). Structure follows
> [`privacy-notice-solana-wallet-addendum.bilingual.md`](./privacy-notice-solana-wallet-addendum.bilingual.md);
> the publication rules are in [`README.md`](./README.md).

| Field              | English                                                                                                         | ไทย                                                                                                                         |
| ------------------ | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Candidate version  | ‹‹FOUNDER/COUNSEL CONFIRM — the next version after 3.2››                                                       | ‹‹ผู้ก่อตั้ง/ที่ปรึกษากฎหมายยืนยัน — ฉบับถัดไปต่อจาก 3.2››                                                                     |
| Supersedes         | Privacy Notice 3.2 (effective 5 Sep 2026)                                                                       | ประกาศความเป็นส่วนตัว 3.2 (มีผล 5 ก.ย. 2569)                                                                                 |
| Effective date     | ‹‹FOUNDER/COUNSEL CONFIRM — at least 30 days after the §20 notice is sent, unless counsel records that §20 does not apply›› | ‹‹ผู้ก่อตั้ง/ที่ปรึกษากฎหมายยืนยัน — ไม่น้อยกว่า 30 วันนับแต่วันที่ส่งการแจ้งตามข้อ 20 เว้นแต่ที่ปรึกษากฎหมายบันทึกว่าข้อ 20 ไม่ใช้บังคับ›› |
| Publication status | Draft — not effective                                                                                           | ร่าง — ยังไม่มีผลใช้บังคับ                                                                                                   |

## Facts still UNVERIFIED

Each fact below is unverified, so the clauses carry it only as a `‹‹…››`
placeholder. Nothing in this draft states it as fact.

| #   | Placeholder                                                                                       | Who fills it                                    | Source                                          |
| --- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------- |
| P1  | PlanetScale's sub-processors and their destination countries                                      | Founder, from the list as of DPA signature      | A1.6; G1 checklist step 1                       |
| P2  | The contracting party and DPA counterparty for the database: Cloudflare or PlanetScale            | Counsel, for the route chosen under A1.7        | A1.6, A1.7; counsel brief question 4            |
| P3  | The PDPA s.28 or s.29 transfer basis for PlanetScale and for Depot                                | Counsel                                         | Notice §11; counsel brief question 3            |
| P4  | Depot's contracting entity, its role and its sub-processors                                       | Founder and counsel, from Depot's terms and DPA | Plan §2.1 G1; G1 checklist step 4               |
| P5  | Depot's CI runner region                                                                          | Founder, at G1                                  | Plan §2.1 G1; G1 checklist step 4               |
| P6  | The location, as a region, of each backup bucket: Mongo backups, pg_dump primary, pg_dump offsite | Founder, at G1 (a region, never a name)         | Plan §2.1 G1; G1 checklist step 5               |
| P7  | The PlanetScale point-in-time window, if a custom backup schedule is set (2 days by default)      | Founder, at G3                                  | A1.3 History and PITR row; A1.6                 |
| P8  | Whether, and for how long, PlanetScale can recover a deleted database or branch                   | Founder, at G3                                  | A1.3; data inventory                            |
| P9  | The retention of Railway's native backups and volume snapshots of MongoDB                         | Founder, from the Railway dashboard             | Data inventory note 1; counsel brief question 5 |
| P10 | Whether the MongoDB Atlas rollback copy still exists at publication, and its region               | Founder                                         | Plan §11.1 Atlas row; §2.1 G6 step 6            |
| P11 | The typical upper bound of the MongoDB oplog window (the target is at least 72 hours)             | Founder, from the G5 weekly record              | Plan §2.1 G5                                    |
| P12 | Whether the 2026-07-28 archive is kept, its basis and its period                                  | Founder and counsel                             | Decision 5; counsel brief question 7            |
| P13 | Whether Depot destroys each job's machine and disk at job end; the drill needs `docker rm -f -v`  | Founder (terms) and engineering (drill)         | Data inventory note 5; G1 checklist step 4      |
| P14 | Whether a restore re-applies the deletions made since the copy (needs the erasure ledger, I9)     | Engineering, then founder                       | Invariant I9; data inventory erasure ledger row |
| P15 | Who can read the backups and copies: Cloudflare account members and R2 tokens per bucket          | Founder                                         | Data inventory R2 archive and laptop rows       |

## English publication clauses

### Processors (§10.1 table)

Replace the Railway MongoDB and Cloudflare R2 rows, and add the PlanetScale and
Depot rows:

| Processor | Function | Data involved |
|---|---|---|
| Railway MongoDB | Primary database until the move to PlanetScale is complete; until it is retired, it is kept in step with PlanetScale | 4.1, 4.2 |
| PlanetScale (PostgreSQL) ‹‹COUNSEL: name the contracting party — PlanetScale directly, or Cloudflare if the database is billed through Cloudflare (A1.7)›› | Primary database. While we move the Service from MongoDB, both databases hold the same data | 4.1, 4.2 |
| Depot ‹‹FOUNDER/COUNSEL: contracting entity›› | Automated software testing (continuous integration). Short-lived machines restore copies of our database backups to check that they can be recovered and to verify the move between databases ‹‹P13 — FOUNDER/ENGINEERING: add "; each machine and its copy are destroyed when the job ends" only once Depot's terms or DPA confirm it and the drill removes its data volume; otherwise state how long Depot keeps a job's machine and disk›› | Full copies of the database (4.1, 4.2) ‹‹P13: add ", for the duration of one job" only on the same condition›› |
| Cloudflare R2 | Object storage, including data-export packages and database backups | Export packages; full database backups (4.1, 4.2) |

‹‹COUNSEL: the database also stores GoGoTrack data (4.4) and data from third
parties (4.5), while the live Railway MongoDB row lists 4.1 and 4.2 only.
Consider listing every category the database holds in both database rows.››

‹‹FOUNDER: if the MongoDB Atlas copy of the database still exists when this
revision is published, add "MongoDB Atlas | Earlier copy of the primary
database, kept for rollback until it is deleted | 4.1, 4.2" here and its region
in §11. Deleting Atlas before publication (plan §2.1 G6 step 6) avoids the
row.››

### Cross-border transfers (§11 table)

Add the PlanetScale and Depot rows, and replace the Cloudflare R2 row:

| Processor | Destination country / region |
|---|---|
| PlanetScale | Singapore (AWS Asia Pacific, Singapore region); sub-processors: ‹‹UNVERIFIED — names and destination countries as of DPA signature›› |
| Depot | ‹‹FOUNDER: the runner region recorded at G1, and the destination countries of any Depot sub-processor that receives the copies›› |
| Cloudflare R2 | Cloudflare global object storage (APAC edge); database backups stored in ‹‹FOUNDER: the region recorded at G1 for each backup bucket, for example Asia-Pacific›› |

For PlanetScale and Depot we rely on item 2 above: appropriate safeguards in
our processor agreements. ‹‹COUNSEL: confirm the section 28 or 29 basis for
each, including where data is stored in Singapore but the contracting party
or a sub-processor is outside Singapore.››

### Backups and the database migration (new paragraph after the §6 table)

We keep backups so that we can restore the Service after a failure. While we
move the Service from MongoDB to PlanetScale, both databases run side by side
and are kept in step, and we make copies to test and verify the move. Backups
and these copies are full copies of the database, so they hold the same
personal data as the live database. ‹‹P15 — FOUNDER: state who can read them,
for example "Only named staff and our automated backup and verification jobs
can read them", once the members of each Cloudflare account and the R2 tokens
for each backup bucket confirm it.››

When we delete or anonymise your data under Section 6 or Section 13.6, we do
so in both databases. Copies that already exist are not edited one person at a
time: each copy is deleted when its period below ends.
‹‹P14 — FOUNDER/ENGINEERING: add "If we ever restore from a copy, we first
re-apply every deletion recorded since the copy was made, so that deleted data
is not brought back into use." only once the erasure ledger exists and every
restore runbook replays it (invariant I9); neither is true today. Until then,
state that a restored copy may contain data deleted after the copy was made,
and say that we delete that data again before the copy is used only if a
written restore procedure does so on the effective date.››

| Copy | Kept for |
|---|---|
| Daily backups of the MongoDB database | 30 days |
| The MongoDB operation log, a rolling record of recent changes that includes the changed values | At least 72 hours; the actual period varies with database activity ‹‹FOUNDER: typical upper bound from the G5 weekly record›› |
| Before-and-after copies of changed records, used to keep the two databases in step | 72 hours |
| PlanetScale point-in-time recovery | 2 days ‹‹FOUNDER: replace with the window set at G3 if a custom backup schedule is used; at most 30 days›› |
| Daily backups of the PlanetScale database, kept in our main account | 30 days |
| A copy of those backups held in a separate account, which is locked against deletion | Locked for up to 30 days, then deleted 1 day after the lock ends: up to 31 days in total |
| Copies of both databases made just before part of the Service switches to PlanetScale | Up to 30 days after the switch |
| Temporary copies used to rehearse the move | Up to 7 days |
| A final MongoDB backup made when MongoDB is retired | Up to 60 days, readable only by named staff, with the deletion logged |
| Notifications from affiliate networks and payment providers that arrive during a planned maintenance window, held until processed | Up to 14 days; deleted once processed |
| Deletion records: your account identifier, a keyed one-way hash of your email address and phone number, the identifiers of deleted records, and the time of deletion | The longest backup period above plus 7 days ‹‹FOUNDER: state the number of days once every period above is final››, so that a restored copy can re-apply the deletion ‹‹P14: publish this row only once the erasure ledger exists›› |

‹‹FOUNDER: add "Railway platform backups and snapshots of the MongoDB
database" with the retention read from the Railway dashboard, or shorten that
retention to fit this table (counsel brief question 5).››
‹‹FOUNDER: if PlanetScale can recover a deleted database or branch, add that
period (UNVERIFIED until G3).››
‹‹FOUNDER/COUNSEL: if the 2026-07-28 archive is kept (decision 5), add its row
with its basis and period (counsel brief question 7).››

Apart from the deletion records, every copy above is deleted within 60 days
after the data is deleted from the live databases, so data deleted under row 1
is removed from every copy within 90 days of account closure.
‹‹COUNSEL/FOUNDER: true only once Atlas is deleted, the 2026-07-28 archive is
decided, the Railway platform backups fit, and the operation log stays within
60 days. Otherwise state the longer windows (plan §11.1).››

‹‹ENGINEERING: publish each period only when it is in force on the effective
date, or state the period that does apply. The same rule covers every
mechanism these clauses describe, not only the periods: the Depot teardown
(P13), the restore replay and the deletion records (P14), who can read the
copies (P15), the final backup's named readers and logged deletion, and the
deletion of held notifications once processed. A mechanism that is not in
force on the effective date is removed or replaced with a true statement. The
window cross-check below shows what is configured today; the 30-day MongoDB
backup window needs `BACKUP_RETENTION_DAYS=30` (decision 5).››

## ข้อความสำหรับเผยแพร่ภาษาไทย

### ผู้ประมวลผลข้อมูลส่วนบุคคล (ตารางในข้อ 10.1)

ให้แทนที่แถว Railway MongoDB และ Cloudflare R2 และเพิ่มแถว PlanetScale และ
Depot ดังนี้

| ผู้ประมวลผล | หน้าที่ | ข้อมูลที่เกี่ยวข้อง |
|---|---|---|
| Railway MongoDB | ฐานข้อมูลหลักจนกว่าการย้ายฐานข้อมูลไปยัง PlanetScale จะเสร็จสิ้น และจะได้รับการปรับปรุงข้อมูลให้ตรงกับ PlanetScale จนกว่าจะยุติการใช้งาน | 4.1, 4.2 |
| PlanetScale (PostgreSQL) ‹‹ที่ปรึกษากฎหมาย: ระบุคู่สัญญา — PlanetScale โดยตรง หรือ Cloudflare หากเรียกเก็บค่าบริการฐานข้อมูลผ่าน Cloudflare (A1.7)›› | ฐานข้อมูลหลัก ในระหว่างที่เราย้ายบริการจาก MongoDB ฐานข้อมูลทั้งสองจะเก็บข้อมูลชุดเดียวกัน | 4.1, 4.2 |
| Depot ‹‹ผู้ก่อตั้ง/ที่ปรึกษากฎหมาย: นิติบุคคลคู่สัญญา›› | บริการทดสอบซอฟต์แวร์แบบอัตโนมัติ (continuous integration) ซึ่งใช้เครื่องประมวลผลชั่วคราวกู้คืนสำเนาข้อมูลสำรองของฐานข้อมูล เพื่อตรวจสอบว่าสามารถกู้คืนได้จริงและเพื่อตรวจสอบความถูกต้องของการย้ายฐานข้อมูล ‹‹P13 — ผู้ก่อตั้ง/ทีมวิศวกรรม: เพิ่มข้อความ "โดยเครื่องประมวลผลและสำเนาข้อมูลจะถูกทำลายเมื่องานแต่ละครั้งเสร็จสิ้น" เฉพาะเมื่อข้อกำหนดหรือ DPA ของ Depot ยืนยันเรื่องนี้ และงานทดสอบการกู้คืนลบพื้นที่จัดเก็บข้อมูล (data volume) ของตนแล้ว มิฉะนั้นให้ระบุระยะเวลาที่ Depot เก็บเครื่องประมวลผลและดิสก์ของงานแต่ละครั้งไว้›› | สำเนาฐานข้อมูลทั้งหมด (4.1, 4.2) ‹‹P13: เพิ่มข้อความ "เฉพาะในระหว่างงานแต่ละครั้ง" ภายใต้เงื่อนไขเดียวกันเท่านั้น›› |
| Cloudflare R2 | จัดเก็บอ็อบเจ็กต์ รวมถึงแพ็กเกจส่งออกข้อมูลและข้อมูลสำรองของฐานข้อมูล | แพ็กเกจส่งออกข้อมูล; ข้อมูลสำรองของฐานข้อมูลทั้งหมด (4.1, 4.2) |

‹‹ที่ปรึกษากฎหมาย: ฐานข้อมูลยังจัดเก็บข้อมูลจาก GoGoTrack (4.4) และข้อมูลที่ได้รับ
จากบุคคลภายนอก (4.5) แต่แถว Railway MongoDB ในฉบับปัจจุบันระบุเพียง 4.1 และ 4.2
โปรดพิจารณาระบุข้อมูลทุกประเภทที่ฐานข้อมูลจัดเก็บไว้ในแถวฐานข้อมูลทั้งสองแถว››

‹‹ผู้ก่อตั้ง: หากสำเนาฐานข้อมูลบน MongoDB Atlas ยังคงอยู่ ณ วันที่เผยแพร่ฉบับนี้
ให้เพิ่มแถว "MongoDB Atlas | สำเนาฐานข้อมูลหลักชุดเดิมที่เก็บไว้เพื่อการย้อนกลับ
จนกว่าจะถูกลบ | 4.1, 4.2" และระบุภูมิภาคในข้อ 11 หากลบ Atlas ก่อนเผยแพร่
(แผนข้อ 2.1 G6 ขั้นตอนที่ 6) ก็ไม่จำเป็นต้องเพิ่มแถวนี้››

### การส่งหรือโอนข้อมูลส่วนบุคคลไปต่างประเทศ (ตารางในข้อ 11)

ให้เพิ่มแถว PlanetScale และ Depot และแทนที่แถว Cloudflare R2 ดังนี้

| ผู้ประมวลผล | ประเทศ / ภูมิภาคปลายทาง |
|---|---|
| PlanetScale | สิงคโปร์ (AWS ภูมิภาคเอเชียแปซิฟิก สิงคโปร์); ผู้ประมวลผลข้อมูลช่วง: ‹‹ยังไม่ได้ตรวจสอบ — รายชื่อและประเทศปลายทาง ณ วันที่ลงนาม DPA›› |
| Depot | ‹‹ผู้ก่อตั้ง: ภูมิภาคของเครื่องประมวลผลที่บันทึกไว้ในขั้นตอน G1 และประเทศปลายทางของผู้ประมวลผลข้อมูลช่วงของ Depot ที่ได้รับสำเนาข้อมูล (ถ้ามี)›› |
| Cloudflare R2 | ที่เก็บออบเจ็กต์ระดับโลกของ Cloudflare (ขอบ APAC); ข้อมูลสำรองของฐานข้อมูลจัดเก็บใน ‹‹ผู้ก่อตั้ง: ภูมิภาคที่บันทึกไว้ในขั้นตอน G1 สำหรับที่เก็บข้อมูลสำรองแต่ละแห่ง เช่น เอเชียแปซิฟิก›› |

สำหรับ PlanetScale และ Depot เราอาศัยข้อ 2 ข้างต้น คือมาตรการคุ้มครองที่เหมาะสม
ตามข้อตกลงกับผู้ประมวลผลของเรา ‹‹ที่ปรึกษากฎหมาย: ยืนยันฐานตามมาตรา 28 หรือ
มาตรา 29 สำหรับผู้ประมวลผลแต่ละราย รวมถึงกรณีที่ข้อมูลจัดเก็บในสิงคโปร์ แต่คู่สัญญา
หรือผู้ประมวลผลข้อมูลช่วงอยู่นอกสิงคโปร์››

### ข้อมูลสำรองและการย้ายฐานข้อมูล (ย่อหน้าใหม่ต่อจากตารางในข้อ 6)

เราเก็บข้อมูลสำรองไว้เพื่อให้สามารถกู้คืนบริการได้เมื่อระบบขัดข้อง ในระหว่างที่เรา
ย้ายบริการจาก MongoDB ไปยัง PlanetScale ฐานข้อมูลทั้งสองจะทำงานควบคู่กันและได้รับ
การปรับปรุงข้อมูลให้ตรงกัน และเราจะจัดทำสำเนาเพื่อทดสอบและตรวจสอบการย้าย
ฐานข้อมูล ข้อมูลสำรองและสำเนาดังกล่าวเป็นสำเนาของฐานข้อมูลทั้งหมด จึงมีข้อมูล
ส่วนบุคคลเช่นเดียวกับฐานข้อมูลที่ใช้งานจริง
‹‹P15 — ผู้ก่อตั้ง: ระบุผู้ที่สามารถเข้าถึงได้ เช่น "เฉพาะบุคลากรที่ได้รับมอบหมาย
เป็นรายบุคคล และระบบสำรองข้อมูลและระบบตรวจสอบข้อมูลอัตโนมัติของเราเท่านั้น
ที่สามารถเข้าถึงได้" เมื่อได้ยืนยันจากรายชื่อสมาชิกของบัญชี Cloudflare แต่ละบัญชี
และโทเค็น R2 ของที่เก็บข้อมูลสำรองแต่ละแห่งแล้ว››

เมื่อเราลบหรือทำให้ข้อมูลของท่านไม่สามารถระบุตัวบุคคลได้ตามข้อ 6 หรือข้อ 13.6
เราจะดำเนินการในฐานข้อมูลทั้งสอง สำเนาที่มีอยู่แล้วจะไม่ถูกแก้ไขเป็นรายบุคคล
แต่สำเนาแต่ละชุดจะถูกลบเมื่อครบระยะเวลาตามตารางด้านล่าง
‹‹P14 — ผู้ก่อตั้ง/ทีมวิศวกรรม: เพิ่มข้อความ "หากเรากู้คืนข้อมูลจากสำเนาใด
เราจะดำเนินการลบทุกรายการที่บันทึกไว้นับแต่วันที่จัดทำสำเนานั้นซ้ำอีกครั้งก่อน
เพื่อมิให้ข้อมูลที่ลบแล้วกลับมาถูกใช้งานอีก" เฉพาะเมื่อมีบันทึกการลบข้อมูล
(erasure ledger) แล้ว และคู่มือการกู้คืนทุกฉบับดำเนินการลบซ้ำตามบันทึกดังกล่าว
(invariant I9 ของแผน) ซึ่ง ณ ปัจจุบันยังไม่เป็นจริงทั้งสองข้อ ในระหว่างนี้
ให้ระบุว่าสำเนาที่กู้คืนอาจมีข้อมูลที่ถูกลบภายหลังวันที่จัดทำสำเนานั้น และให้ระบุว่า
เราจะลบข้อมูลดังกล่าวซ้ำก่อนนำสำเนามาใช้ เฉพาะเมื่อมีขั้นตอนการกู้คืน
เป็นลายลักษณ์อักษรที่ดำเนินการเช่นนั้น ณ วันที่มีผลใช้บังคับ››

| สำเนา | ระยะเวลาเก็บรักษา |
|---|---|
| ข้อมูลสำรองรายวันของฐานข้อมูล MongoDB | 30 วัน |
| บันทึกการดำเนินการของ MongoDB (oplog) ซึ่งเป็นบันทึกการเปลี่ยนแปลงล่าสุดแบบหมุนเวียนและมีค่าข้อมูลที่เปลี่ยนแปลงอยู่ด้วย | อย่างน้อย 72 ชั่วโมง โดยระยะเวลาจริงแปรผันตามปริมาณการใช้งานฐานข้อมูล ‹‹ผู้ก่อตั้ง: ระยะเวลาสูงสุดโดยทั่วไปจากบันทึกรายสัปดาห์ของ G5›› |
| สำเนาก่อนและหลังการเปลี่ยนแปลงของรายการข้อมูล ซึ่งใช้ปรับปรุงฐานข้อมูลทั้งสองให้ตรงกัน | 72 ชั่วโมง |
| การกู้คืนข้อมูล ณ จุดเวลาใดเวลาหนึ่ง (point-in-time recovery) ของ PlanetScale | 2 วัน ‹‹ผู้ก่อตั้ง: แทนที่ด้วยระยะเวลาที่กำหนดในขั้นตอน G3 หากใช้ตารางการสำรองข้อมูลแบบกำหนดเอง ทั้งนี้ไม่เกิน 30 วัน›› |
| ข้อมูลสำรองรายวันของฐานข้อมูล PlanetScale ซึ่งเก็บไว้ในบัญชีหลักของเรา | 30 วัน |
| สำเนาของข้อมูลสำรองดังกล่าวที่เก็บไว้ในบัญชีแยกต่างหาก ซึ่งถูกล็อกไว้ไม่ให้ลบ | ล็อกไว้ไม่เกิน 30 วัน และลบเมื่อครบ 1 วันหลังสิ้นสุดการล็อก รวมไม่เกิน 31 วัน |
| สำเนาของฐานข้อมูลทั้งสองที่จัดทำก่อนย้ายบริการบางส่วนไปยัง PlanetScale | ไม่เกิน 30 วันนับแต่วันที่ย้าย |
| สำเนาชั่วคราวที่ใช้ซ้อมการย้ายฐานข้อมูล | ไม่เกิน 7 วัน |
| ข้อมูลสำรองชุดสุดท้ายของ MongoDB ที่จัดทำเมื่อยุติการใช้งาน MongoDB | ไม่เกิน 60 วัน เข้าถึงได้เฉพาะบุคลากรที่ได้รับมอบหมายเป็นรายบุคคล และมีการบันทึกการลบ |
| การแจ้งเตือนจากเครือข่ายพันธมิตรและผู้ให้บริการชำระเงินที่ได้รับในช่วงปิดปรับปรุงระบบตามแผน ซึ่งพักไว้จนกว่าจะประมวลผล | ไม่เกิน 14 วัน และลบเมื่อประมวลผลแล้ว |
| บันทึกการลบข้อมูล ได้แก่ รหัสบัญชีของท่าน ค่าแฮชแบบทางเดียวที่สร้างด้วยกุญแจลับของอีเมลและหมายเลขโทรศัพท์ของท่าน รหัสของรายการข้อมูลที่ถูกลบ และเวลาที่ลบ | ระยะเวลาเก็บรักษาข้อมูลสำรองที่ยาวที่สุดข้างต้นบวกอีก 7 วัน ‹‹ผู้ก่อตั้ง: ระบุจำนวนวันเมื่อระยะเวลาทุกรายการข้างต้นได้ข้อยุติแล้ว›› เพื่อให้สามารถลบข้อมูลซ้ำได้หากมีการกู้คืนสำเนา ‹‹P14: เผยแพร่แถวนี้เฉพาะเมื่อมีบันทึกการลบข้อมูล (erasure ledger) แล้ว›› |

‹‹ผู้ก่อตั้ง: ให้เพิ่มแถว "ข้อมูลสำรองและสแนปช็อตของฐานข้อมูล MongoDB บน
แพลตฟอร์ม Railway" พร้อมระยะเวลาเก็บรักษาที่อ่านจากแดชบอร์ดของ Railway หรือลด
ระยะเวลาดังกล่าวให้อยู่ภายในกรอบของตารางนี้ (คำถามที่ 5 ในเอกสารสรุปสำหรับ
ที่ปรึกษากฎหมาย)››
‹‹ผู้ก่อตั้ง: หาก PlanetScale สามารถกู้คืนฐานข้อมูลหรือ branch ที่ถูกลบแล้วได้
ให้เพิ่มระยะเวลาดังกล่าว (ยังไม่ได้ตรวจสอบจนถึงขั้นตอน G3)››
‹‹ผู้ก่อตั้ง/ที่ปรึกษากฎหมาย: หากเก็บข้อมูลสำรองชุดวันที่ 28 กรกฎาคม 2569 ไว้ต่อ
(การตัดสินใจที่ 5) ให้เพิ่มแถวพร้อมฐานทางกฎหมายและระยะเวลา (คำถามที่ 7)››

นอกจากบันทึกการลบข้อมูลแล้ว สำเนาทุกชุดข้างต้นจะถูกลบภายใน 60 วันนับแต่วันที่
ข้อมูลถูกลบออกจากฐานข้อมูลที่ใช้งานจริง ดังนั้น ข้อมูลที่ลบตามลำดับ 1 จะถูกลบออก
จากสำเนาทุกชุดภายใน 90 วันนับแต่วันปิดบัญชี
‹‹ที่ปรึกษากฎหมาย/ผู้ก่อตั้ง: ข้อความนี้เป็นจริงเมื่อได้ลบ Atlas แล้ว ได้ตัดสินใจเรื่อง
ข้อมูลสำรองชุดวันที่ 28 กรกฎาคม 2569 แล้ว ข้อมูลสำรองบนแพลตฟอร์ม Railway อยู่
ภายในกรอบ และบันทึกการดำเนินการ (oplog) ไม่เกิน 60 วัน มิฉะนั้นให้ระบุระยะเวลาที่
ยาวกว่า (แผนข้อ 11.1)››

## Window cross-check

Every window and every mechanism in the clauses, with the plan row it comes
from and whether anything enforces it today
([data inventory](../../../migration/data-inventory.md)). Plan rows are quoted
by their first column in
[§11.1](../../../migration/zero-loss-plan.md#111-retention-budget); "Neon" rows
are read through plan errata 10 and A1.

| Window or mechanism in the clauses                                                           | Plan §11.1 row                                        | Other source                                          | Enforced today                                                                                |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Daily MongoDB backups: 30 days                                                               | Mongo nightly dumps                                   | Decision 5                                            | No: kept forever while `BACKUP_RETENTION_DAYS` is unset                                       |
| MongoDB operation log: at least 72 hours, variable                                           | Oplog                                                 | §2.1 G5                                               | No: G5 not applied                                                                            |
| Before-and-after copies: 72 hours                                                            | Pre-images                                            | §2.1 G5                                               | No: G5 and the images collMod not applied                                                     |
| PlanetScale point-in-time recovery: 2 days by default                                        | Neon history                                          | A1.3 History and PITR row (verified 2026-10-02); A1.6 | Planned (G3)                                                                                  |
| Daily PlanetScale backups, main account: 30 days                                             | pg_dump (both accounts)                               | §12                                                   | No: planned (#3023)                                                                           |
| Separate-account copy: locked up to 30 days, deleted at lock + 1 day, up to 31 days in total | Separate-account lock (see below)                     | Decision 5                                            | No: planned (#3023)                                                                           |
| Pre-switch copies: up to 30 days after the switch                                            | Pre-flip Neon snapshot / Mongo archive                | —                                                     | Planned                                                                                       |
| Rehearsal copies: up to 7 days                                                               | Rehearsal branches                                    | Errata 10 (a daily age check)                         | Planned (#3022)                                                                               |
| Final MongoDB backup: up to 60 days, named readers, deletion logged                          | Final Mongo archive                                   | Decision 5                                            | Planned (decommission)                                                                        |
| Atlas copy: until deleted (a placeholder row)                                                | Atlas copy                                            | §2.1 G6 step 6                                        | Live until deleted                                                                            |
| Held provider notifications: up to 14 days, deleted once processed                           | Postback hold                                         | Decision 14; §9.1                                     | Planned                                                                                       |
| Deletion records: longest backup period + 7 days (P14)                                       | None: §11.2 rows Erasure ledger and `sync.delete_log` | Invariant I9                                          | No: no erasure ledger exists yet                                                              |
| Railway platform backups (a placeholder row)                                                 | None                                                  | Data inventory note 1                                 | Live; retention UNVERIFIED                                                                    |
| Deleted-database recovery (a placeholder)                                                    | The note under the table (Neon deleted projects)      | A1.3                                                  | UNVERIFIED                                                                                    |
| Depot destroys each machine and its copy at job end (P13)                                    | None                                                  | §2.3, §3; data inventory note 5                       | UNVERIFIED: the drill runs `docker rm -f` without `-v`, and VM teardown at job end is assumed |
| A restore re-applies the deletions recorded since the copy (P14)                             | None                                                  | Invariant I9; §12 cross-store DR                      | No: no erasure ledger, and no restore runbook replays deletions                               |
| Who can read the backups and copies (P15)                                                    | None                                                  | Data inventory R2 archive and laptop rows             | UNVERIFIED: the inventory lists the jobs and the laptop restore, not the account members      |
| Every copy within 60 days of the deletion                                                    | The sentence above the table                          | Notice §6 row 1                                       | Not until every row above is enforced and the placeholders are resolved                       |

Plan §11.1 gives the pg_dump copies in both accounts a 30-day lifecycle, and
the separate-account lock up to 30 days with deletion at lock + 1 day. For the
separate-account copy the clauses state the longer reading: up to 31 days.

## Not covered here

- Cloudflare Workers and Hyperdrive. They first carry personal data when a
  Workers route serves members, under the approved program's waves, and need
  their own rows before then.
- Other §10.1 and §11 corrections. For example, no `@sentry` package remains
  in an `apps/*` or `packages/*` manifest while both tables still list Sentry;
  the [accuracy corrections](./privacy-notice-v3.2-accuracy-corrections.bilingual.md)
  draft is the place for such items.
- Shipping the published text inside the app and moving its baseline pin
  (`apps/api/src/legal-documents/legal-baseline-hashes.ts`): an engineering
  change after publication.
