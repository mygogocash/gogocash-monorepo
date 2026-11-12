# A merge-race spec runs the real service, not a copy of its lock

- Lesson: To prove a money writer refuses a merged account, race the real service method against a held merge (`heldMerge()` in `apps/api/src/admin/member-merge/member-merge-write.mongo.integration.spec.ts`). An inline copy of the lock in the spec passes whether or not the service has the fix. Build the service with `Test.createTestingModule({ providers: [Service, real models, connection] }).useMocker(() => ({}))`, so only the collaborators the path touches are real. Pick a row the merge does not block: the merge blocks only pending and awaiting-payout-details withdrawals, so a legacy `completed` bank transfer survives it and can still be approved.
- Why: the classic approval (`AdminService.updateRequestWithdraw`) locked the member without `NOT_MERGED`. The race test approved the closed account's transfer before the fix (`completed` to `approved`), and refuses it with the merged 409 after.
- Source: #5441
