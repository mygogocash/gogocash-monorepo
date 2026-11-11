# A switch that stops a hold leaves a receipt on every order it lets through

- Lesson: When a switch stops the ingest from holding an order, make the same write leave the receipt a reviewed release leaves (`hold_release`, a top-level field no partner payload can set) on every order it lets through, whether a hold stopped it before or not, and decide from that receipt, never from `raw`. Pin it with a test that accepts an order, switches the rule off, then sends the partner's rejection.
- Why: An order stored approved with no click record and no receipt is held again by the next re-read once the switch is off, and the forward-only rule refuses approved to quarantined, so the partner's later rejection is swallowed and the member keeps cashback the partner took back (#4085 fixed that for reviewed releases). `raw` is the partner's to write, so a marker there decides nothing.
- Source: #3095 (the Involve pull accepts an order with no click record for a live member)
