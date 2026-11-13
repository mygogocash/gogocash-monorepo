# A refused send shows the owner's line, never "HTTP 400: <server English>"

- Lesson: `formatMissingOrderApiError` prints `HTTP <status>: <message>`, which reached members as English with a status code because the server words have no catalogue entry. Map each server refusal to a catalogue line instead (`formatMissingOrderSubmitError`: first matching rule wins, 429 has its own line, anything else gets the try-again-or-LINE line) and add the English plus th/vi values to `mobile-overlay.*.json`.
- Why: `tc()` looks up by exact English, so any raw server text falls through untranslated.
- Source: #3115 (claim form round 2: failed-send lines and the hidden receipt box, 13 Nov 2026)
