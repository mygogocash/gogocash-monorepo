# A staging host in the production manifest is a live dependency

- Lesson: Do not leave a staging host in a production Android intent filter that auto-verifies. On Android 11 and lower the app becomes the default handler only if a matching Digital Asset Links file exists for every host. Android 12 and newer verify per host.
- Why: The production app config claims the production app host, the staging app host, and the apex. The first and the apex serve assetlinks.json with a 200. The staging host returns 404, and that app has been detached since about 21 Oct 2026. Older phones are then likely to open apex links in the browser. The share of members on Android 11 or lower was not measured, and which host to drop was still an open choice.
- Source: #6655 (this PR), coordinator's notes, 23 Oct
