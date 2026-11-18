# When code claims "read as the last step before the commit"

- Lesson: When code claims "read as the last step before the commit", land the rollback test's brake on the item's LAST write.
- Why: The #6774 replica-set triggers fire on the first activity row (the coupon-restore row inside releaseWithdrawReservation), so a read moved one write earlier passed there and only the unit specs caught it.
- Source: #6774 ([6774-682b2e8])
