# Fail the audit write to show a campaign rollback

- Lesson: A flash-sale store-failure step has to break `admin_activity_events` (or the in-transaction lock bump) after `prepare` has already read coupons and offers. Breaking `flash_sale_campaigns` fails `assertNoOverlap` or `findById` first, so the campaign write never runs and a lock rev left on another market stays where it was.
- Why: PR #6919 review at `b3d5f33` replayed steps 69–71 and the campaign insert, update, and delete were absent. The lock assertion read `ZZ` while the create wrote `KH`.
- Source: #6919 Fix round 1 (#6396 Part 6)
