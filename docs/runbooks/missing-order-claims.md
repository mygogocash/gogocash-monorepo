# Missing-order claims: the team's path from a member's report to the partner's answer

Owner decisions of 13 Nov 2026. Plan and member wording:
https://claude.ai/artifact/6ZGg7PQdsboH2Q7zpN1iNG ("Missing Order Claim Flow").

## The rules

1. **Every claim goes through the app's claim form.** A member who reports a
   missing order on LINE (or any chat) is sent to Profile → Missing orders in
   the app. Never file a claim straight into Involve's Missing Conversion Tool
   from a chat message: that skips our check, and 170 claims filed that way came
   back "Not match with advertiser report".
2. **Every claim goes to the partner.** Whatever the admin claim screen's tap
   check shows (tap found, link failed, no tap), the team sends the claim. The
   tap check is a note for the team, never a reason to hold a claim back. The
   partner's answer is final.
3. **The partner pays first.** If the partner did not pay GoGoCash for the
   order, GoGoCash never pays the member through the claim. The member gets the
   partner's reason instead. (The hand-made "compensation for an order" payment
   in Give a reward stays an admin decision, outside this path.)
4. **A failed Shop now link never opens the shop.** The member sees
   "การติดตามของ [brand] ไม่ทำงาน" and goes back to GoGoCash. So a failed link
   cannot produce an order through GoGoCash.

## What the member sees

| Moment                                    | Claim status             |
| ----------------------------------------- | ------------------------ |
| The member sends the form                 | Submitted                |
| The team sends it to the partner (Submit) | Reviewing (กำลังตรวจสอบ) |
| The partner's final answer                | Confirmed or Rejected    |

A rejected claim shows the partner's reason, in the owner's words, with the
brand as the one who decided (for example "Shopee แจ้งว่าคำสั่งซื้อของคุณถูก
ยกเลิกหรือคืนสินค้า"). A reason we cannot sort shows the general line and the
chat button.

## Step by step

1. **Open the claim** in admin → Missing conversions.
2. **Read the tap check** (tap found / link failed / no tap). Note it on the
   claim if useful. Do not stop here.
3. **Copy all** (it includes the member tag, Sub ID 1) and file the claim in
   the partner's own claim tool under the program the screen names.
4. **Press Submit.** The member now sees Reviewing.
5. **Wait for the partner's answer.** It arrives as the partner's own order
   record, which joins the claim and settles it (the answer reader switch
   `MISSING_ORDER_PARTNER_RECORD_SYNC_ENABLED` must be on), or in Involve's
   Missing Conversion History export.

## When something is blocked (plan B, plan C)

- **The member cannot use the app form.** Plan B: the team files the claim for
  the member in admin (button to be designed with the owner; until then,
  escalate to engineering). Plan C: the member's own chat report is kept with
  the order number and proof, and the claim is filed once the form works.
- **Involve's tool refuses the claim** (too old, or the order was already
  rejected). Plan B: email wecare@involve.asia with the order number, proof of
  purchase and the conversion ID. Plan C: Involve's Account Manager.
- **No answer within the partner's answer time.** The claim appears on the
  team's no-answer list, with an alert. Read Involve's Missing Conversion
  History for that order.
- **The answer looks wrong.** A team-only dispute by email, with the proof,
  noted on the claim.
- **A claim nobody has sent.** It appears on the daily list 7 days before the
  partner's deadline (Involve: 90 days after purchase; the app form closes on
  day 85).

## Message for the team (copy and send)

> ทีม: ตั้งแต่วันนี้ ทุกคำขอคำสั่งซื้อที่หายไปต้องผ่านฟอร์มในแอปเท่านั้น
> ถ้าสมาชิกแจ้งทาง LINE ให้ส่งสมาชิกไปที่ โปรไฟล์ → คำสั่งซื้อที่หายไป ในแอป
> ห้ามกรอกเข้าเครื่องมือของ Involve จากแชทโดยตรง
> ทุกคำขอต้องส่งให้พาร์ทเนอร์ตรวจ ไม่ว่าหน้าแอดมินจะแสดงผลเช็กการกดว่าอะไร
> คำตอบของพาร์ทเนอร์คือคำตอบสุดท้าย และถ้าพาร์ทเนอร์ไม่จ่ายให้ GGC เราไม่จ่ายสมาชิก
