# Erasing a ledger that is also the duplicate-send check needs a gate in the sender

- Lesson: When account erasure deletes rows that a sender also uses as its at-most-once claim (`notificationdeliveries` keys), make the sender refuse an erased account before every channel (`anonymized_at` read once by `_id` in `NotificationService.dispatch`, reused by the channels), and delete what lets a send still land (push devices, preferences, pending retries) in the same erasure step.
- Why: In #5868 the purge deleted the ledger, so a late money event for an erased member found no claim, wrote a new in-app row with its amounts and shop name, and pushed again to devices that were still registered; the in-app channel never read the member, so nothing stopped it.
- Source: #5862 (#5868 review round 1, R1-L6 and follow-ups A and B)
