# Drive the real axios through a stub adapter; never fake its errors with plain-object headers

- Lesson: A test of code that reads an axios failure's response (`apiClient`, the error kit) sets `axios.defaults.adapter` (or `axios.create({ adapter })`) to a stub that throws `new AxiosError(..., response)`, or uses the `fetch` adapter with `env.fetch`, so axios itself turns the headers into `AxiosHeaders` (`lib/api.request-id.test.ts`). Do not `vi.mock("axios")` and reject with `{ response: { headers: {...} } }`.
- Why: A real failure carries an `AxiosHeaders` instance, read through `.get`. With plain-object headers, a mutant that broke the `.get` branch kept 310/310 tests green, so every "Ref" could have vanished in production with CI passing.
- Source: #5792 (review round 1, L3)
