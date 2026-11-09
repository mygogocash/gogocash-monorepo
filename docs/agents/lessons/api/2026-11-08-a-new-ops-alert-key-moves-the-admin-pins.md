# A new ops alert key moves the admin pins in the same PR

- Lesson: When you add a key to `OPS_ALERT_EVENT_KEYS`, add it in the same PR to `OPS_ALERT_AUDIENCE`, to `MOCK_OPS_ALERT_KEYS` in `apps/admin/src/lib/mockEmailCounts.ts` (same position as the API list), to `ALERT_TITLES` in `alertRoutingModel.ts`, and bump `OPS_ALERT_COUNT` in `mockAdminV2SettingsInboxStore.ts`, the two `ops_alert_count` pins in `mockAdminV2SettingsInboxStore.test.ts` and the `toHaveLength` in `emailCounts.contract-parity.test.ts`; then run `npm test -w gogocash-admin -- src/lib src/app/api/mock src/redesign/alert-routing`.
- Why: The admin parity tests read the API catalog source, so an API-only change passes every API spec and then fails the admin suite in the pre-push gate or CI (the email counts parity pins the key count at an exact number).
- Source: #5862 (#5869 review R7)
