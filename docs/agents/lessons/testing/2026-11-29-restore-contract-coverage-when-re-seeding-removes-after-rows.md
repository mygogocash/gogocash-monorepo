# Restore contract coverage when re-seeding removes after-rows

- Lesson: When re-seeding removes recorded after-rows, list the fields those rows pinned and assert those effects in the store-neutral contract.
- Why: The #7266 re-seed left permit unlinking visible only in MongoDB commands. A PostgreSQL replay omits those effects.
- Source: #7266
