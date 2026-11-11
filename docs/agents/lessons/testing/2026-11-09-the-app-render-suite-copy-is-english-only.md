# The app's render suite only reads English copy: pin Thai and Vietnamese with translateCopy

- Lesson: In `apps/app` render tests (`*.render.test.tsx`), never assert Thai or Vietnamese words that come from `tc()`: `vitest.render.config.ts` aliases `@mobile/i18n/useCopy` to `src/test-support/useCopyStub.ts`, an English passthrough, so a Thai `__mockDeviceLocale` changes `useIntl().locale` and `Intl` dates but never the copy. Pin each new string with `translateCopy(english, "th")` and `"vi"` in a unit test (`*.test.ts`) and keep render assertions in English.
- Why: The hide-amounts render test that looked for the eye by its Thai name ("ซ่อนยอดเงิน") found the page in English although the provider had resolved `th`; the Wallet's Thai month test passes only because its month names come from `Intl`, not from the catalogue.
- Source: founder request 9 Nov 2026 (wallet show/hide eye, option A), branch feat/app-wallet-hide-amounts; the Intl-only Thai month test is from #3570
