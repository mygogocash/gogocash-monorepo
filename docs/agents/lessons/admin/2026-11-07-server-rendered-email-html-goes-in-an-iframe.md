# Server-rendered email HTML goes in an `iframe` with `sandbox=""` and `srcDoc`, never in the page

- Lesson: Show an email preview with `<iframe sandbox="" srcDoc={html} referrerPolicy="no-referrer">` (`redesign/transactional-emails/EmailPreviewDialog.tsx`) and pin the empty `sandbox` attribute in a test. Practice HTML in a mock stays unstyled: `check-design-set` reads `color:#…`, font sizes and spacing inside string literals too.
- Why: An empty sandbox gives the email an opaque origin with no script, cookies, storage, forms, pop-ups or top navigation, so nothing in it can reach the admin session; `allow-scripts` or `allow-same-origin` undoes that. Styled practice HTML in `mockAdminV2SettingsInboxStore.ts` failed `lint:ci` with 20 new design-set findings.
- Source: #5723 (slice 2.2)
