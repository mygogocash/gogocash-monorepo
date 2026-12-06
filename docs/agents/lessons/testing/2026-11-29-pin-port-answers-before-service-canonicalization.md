# Pin port answers that feed only an unrecorded hash in the shared contract

- Lesson: When a port's answer feeds only a hash that no recording outputs, a recorded replay cannot see the port's predicates, projection or order, so pin each in the shared contract and show by mutant that the contract, not the replay, kills it. When the service re-sorts the answer instead, follow [the stored-order lesson](2026-11-23-pin-stored-order-port-contracts-on-both-stores-when-service-resorts.md) (#6877).
- Why: In #7284 the offers read feeds only `operational_evidence_hash`, which no recording outputs or stores, so all nine offer mutants passed PR A's answer-level replay and died only in the contract.
- Source: #7284
