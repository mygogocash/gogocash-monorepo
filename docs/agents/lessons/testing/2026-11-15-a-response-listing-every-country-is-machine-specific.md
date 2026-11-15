# A response that lists every country is machine-specific: record the launch rows only

- Lesson: Do not record or snapshot a response that lists the whole country registry after the boot seed (`GET /countries`, `GET /admin/countries`, `GET /admin/app-chrome`). The seed names every non-launch ISO-3166 code with `Intl.DisplayNames`, so those names follow the host's ICU data. Mock `buildIso3166CountrySeed` to its `SEEDED_COUNTRY_CODES` rows (authored names) and let the seed's own code run.
- Why: CI pins Node 26.5.1 and the recording Mac ran Node 26.13.0 (ICU 79.1), so a 249-row recording can differ between machines with no code change; the admin app-chrome view also grows by about 30 lines per country.
- Source: #6395 Part 2 (`apps/api/src/countries/countries.recorded.mongo.spec.ts`, `apps/api/src/test-support/recorded-response.ts`)
