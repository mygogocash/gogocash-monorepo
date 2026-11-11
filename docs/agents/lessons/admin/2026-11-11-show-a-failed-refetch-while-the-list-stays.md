# Show a failed refetch while the list stays

- Lesson: After data has loaded, any failed read (`isError`, even while the cached list is still on screen) goes to the already-mounted error line, and the list stays under it. Pass `error={null}` only when that read is not in error. Do not gate the line on `isError && !data`. Keep the loading block only while the read is still waiting and there is nothing to show. A save that then fails to re-read does not say Saved, and a second save stays off until a later read succeeds.
- Why: Gating the line on `isError && !data` hides a failed refetch once data exists. A Saved toast can then sit on the stale pre-save order, and a second save can write that order back.
- Source: #5710 (E5, #6154, 11 Nov 2026)
