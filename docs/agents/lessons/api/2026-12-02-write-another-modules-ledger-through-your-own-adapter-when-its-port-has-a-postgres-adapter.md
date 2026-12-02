# Write another module's ledger through your own adapter when its port has a Postgres adapter

- Lesson: Before you add a write to a port another module owns, check whether that port already has a `*.postgres.adapter.ts`. If it does, a new abstract method also needs the Postgres adapter, its Postgres contract and its parity spec, which is Stage 2 work outside a Stage 1 Part. Put the call on the calling module's own port and adapter instead, as the 18 Nov founder decision (#6402 question 2, option A) allows, and keep the call exactly as it was.
- Why: #6400 Part 25a moved the Resend webhook's `opsAlertDeliveries.updateOne`. `OpsAlertDeliveryPort` already has `PostgresOpsAlertDeliveryAdapter` (#6416 Part 1a), so a `recordOutcome` method there would not type-check until the Postgres side had it too. `MongoResendWebhookAdapter` already injected both ledger models for its index build, so the three ledger calls went onto `ResendWebhookPort` with no new injection.
- Source: #6400 Part 25a
