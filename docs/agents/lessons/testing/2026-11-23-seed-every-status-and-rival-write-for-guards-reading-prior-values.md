# Seed every status and a rival write when guarding on a previously read value

- Lesson: When code guards a write on a value read earlier (such as `status` or `last_inbound_at`), seed rows in every status and insert a rival write between the read and the guarded write.
- Why: In #6894, seeding only open threads let mutant x01 (replacing `status: thread.status` with the constant `'open'`) survive every step.
- Source: #6894 (6894-9240450.md), 23 Nov 2026
