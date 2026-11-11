# Keep the error line mounted across a successful read

- Lesson: Render one `ErrorLine` for the page's whole life, outside the loading, failed, and list branches, and pass `error={null}` when the read succeeded. Keep the loading `StateBlock` only while the read is still waiting.
- Why: A line inside `if (waiting || isError)` unmounts when the list arrives. The next failed read mounts a new status region together with its words, so a wait (offline, 429) is often not announced, and focus no longer matches the first failure. The kit already says to keep the line mounted (`ErrorLine` props). A page with no parent list omits `listHref`; pointing it at the page itself offers "Back to the list" to the same screen.
- Source: #5710 (E5, Feature status, #6146, 11 Nov 2026)
