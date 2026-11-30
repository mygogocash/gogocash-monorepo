# Regenerate the transaction inventory for a contract transaction

- Lesson: Regenerate the transaction inventory when a test-only contract change introduces a transaction wrapper call.
- Why: The new test wrapper caller in #6896 changed the inventory shard and caused three audit parity failures until it was regenerated.
- Source: #6896
