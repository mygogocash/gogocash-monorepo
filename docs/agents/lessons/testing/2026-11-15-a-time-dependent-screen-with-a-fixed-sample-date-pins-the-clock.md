# A test of a screen that reads "now" pins the clock when its sample dates are fixed

- Lesson: Once a screen behaves differently by date (an upsize past its end shows as ended and Edit clears its dates), every test that renders it with a fixed sample date must pin the clock: `vi.useFakeTimers({ toFake: ["Date"] })` plus `vi.setSystemTime(...)` in `beforeEach`, `vi.useRealTimers()` in `afterEach`. Faking only `Date` leaves `userEvent` and `waitFor` timers real. After adding date logic, grep the tests for the date fields (`upsize_end_date: "20`) and pin every file that renders the screen without a fixed clock.
- Why: #6498 made an ended upsize behave differently. `CashbackSection.capCurrency.test.tsx` (sample 10–20 Nov 2026) would have started failing on 21 Nov, and `FormOffer.upsizeCapCurrency.test.tsx` (ends 10 Dec 2026) on 11 Dec, both while green on the day they were written.
- Source: #6498
