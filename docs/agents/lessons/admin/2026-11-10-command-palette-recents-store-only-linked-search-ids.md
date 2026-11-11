# Command palette recents store only linked-search ids

- Lesson: Command palette recents (and anything reopened into the address) store only ids that match the `linkedSearchHref` allowlist `/^(?:t_)?[0-9a-f]{24}$/i`. Never put phones, order numbers, or other digit strings into `?q=`. Clear every admin's recents only after sign-out revocation succeeds; on a 403 or 404 for a recent row, forget that id even if the palette unmounted mid-probe.
- Why: A phone or order number in local storage and in `?q=` is personal data in history and at the edge. A failed revoke must keep the list; a gone or forbidden row must not stay reopenable.
- Source: #6043 (High/Medium/Low)
