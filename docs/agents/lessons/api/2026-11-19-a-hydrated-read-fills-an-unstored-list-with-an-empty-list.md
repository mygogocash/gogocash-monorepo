# A hydrated read fills an unstored list with an empty list, so keep it hydrated when you move it

- Lesson: Before moving a hydrated read (no `.lean()`) behind a port, record a row that lacks each list field its schema declares. Mongoose gives an array path an implicit `[]` default when it hydrates a document, so `toObject()` holds `brandsDesktop: []` where a lean read holds no key at all. Keep the adapter hydrated and pin the empty lists in the contract.
- Why: `resolveDeviceBrandEntries` falls back to the legacy `brands` list only when a device list is `undefined`. On main the hydrated read never leaves it `undefined`, so a top-brands curation or a landing rail stored with only `brands` shows no curated card. A lean adapter would have started showing them (recordings `offer-public-cms/21-landing-rails-th`, rail `beauty`, and `offer-public-cms-top-brands/04`).
- Source: #6463 Part 8
