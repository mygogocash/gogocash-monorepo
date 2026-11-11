# Give each consent-teardown SDK call its own try

- Lesson: When consent is withdrawn, wrap each SDK teardown call (`posthog.reset()`, then `posthog.opt_out_capturing()`) in its own `try`. A single `try` around both lets a throwing `reset()` skip the opt-out, and capture stays on after a PDPA withdrawal. Keep `reset()` first: it clears posthog-js's stored consent, so an opt-out made before it would be erased.
- Why: The teardown already caught errors, so nothing surfaced; the only symptom was capture continuing after withdrawal. A test that makes `reset()` throw and then checks `opt_out_capturing` ran and later captures are dropped pins it.
- Source: #6105; `apps/app/src/analytics/createPostHogClient.web.ts`, `posthog-web-reset-consent.render.test.tsx`
