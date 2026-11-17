# A local web export needs a same-origin proxy

- Lesson: Export with EXPO_PUBLIC_APP_ENV=preview and EXPO_PUBLIC_API_URL=http://localhost:<port>/__api, and proxy /__api/* to api-preview with Origin stripped. Measure home ready (the launch skeleton is gone and the header input exists), not first contentful paint. Playwright 1.64 wants chromium-1248 and webkit-2370; when the cache is older, use chromium.launch({ channel: "chrome" }) and npx playwright install webkit. Production web runs the design mix, so text is the system font stack; DM Sans and Anuphan draw only when EXPO_PUBLIC_DESIGN_MIX=none.
- Why: On 23 Oct 2026 api.gogocash.co, api-preview, and api-staging omitted Access-Control-Allow-Origin for localhost, so a plain export showed only error states. Without gzip, throttled timings downloaded 8 MB of raw JS. A hidden pane reported first paint at 17.5 s, and first contentful paint can be the skeleton.
- Source: #6655 (this PR), coordinator's notes, 23 Oct
