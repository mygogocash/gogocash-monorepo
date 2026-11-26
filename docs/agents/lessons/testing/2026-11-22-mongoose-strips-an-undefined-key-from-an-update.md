# Mongoose strips an undefined key from an update, so the stored value stays

- Lesson: A `$set` built with a key whose value is `undefined` (an optional provider field, for example) does not write null or remove the field: Mongoose drops the key before the command, and the stored value stays as it was. An in-memory fake must skip such keys in `$set` and `$setOnInsert`, and a contract that promises "a field the write does not carry is left as stored" must store a value first, or it passes on an empty field whatever the adapter sends.
- Why: #6404 Part 6's purchase projection spreads `provider_management_url: snapshot.managementUrl` and `will_renew: snapshot.willRenew`, which can be undefined. On MongoDB 8.3.7 the stored link and renewal flag survived the upsert; the first draft of the contract test stored no link, so it would have passed against an adapter that unset it.
- Source: #6404 Part 6 (`apps/api/src/customer-billing/testing/fake-customer-entitlement-store.ts`)
