# npm run test:mongo refuses dash flags; use session.mjs or repeat the whole spec

- Lesson: `npm run test:mongo` accepts only spec file paths and rejects any option starting with `-` (such as `-t`); to repeat one recorded step or race row, use the builder's `session.mjs` or repeat the entire spec file and read the failing round in the quiet log.
- Why: On #6814, eight `-t` runs exited 1 in 0 s with no `Tests:` line, and on #6815 six full-file runs showed the failing race counts in the saved quiet log.
- Source: #6814 (6814-efa804f-firstpass), #6815 (6815-3301f35-r2)
