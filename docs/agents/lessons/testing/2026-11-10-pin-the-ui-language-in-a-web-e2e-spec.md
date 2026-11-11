# Pin the UI language in a web E2E spec: a guest's language comes from `<html lang>`, not the browser

- Lesson: A Playwright spec that asserts English copy on the customer web app imports `test` from `apps/app/e2e/helpers.ts`, whose `page` fixture writes `localStorage["gogocash.locale"] = "en"` before any script runs (`seedEnglishLocale`). Setting the browser's `locale` option does not change the language.
- Why: `apps/app/public/index.html` is `<html lang="th">` and `resolveGuestLocale` ranks the document language above the browser's (GGC-370), so every logged-out page rendered Thai. 18 of the 26 runnable preview specs failed for weeks behind a green advisory check, and the same specs failed on a local Expo server too.
- Source: #5990
