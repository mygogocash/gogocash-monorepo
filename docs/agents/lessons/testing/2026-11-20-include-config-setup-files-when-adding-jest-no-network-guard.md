# Include the Jest config's own setupFiles when passing a --setupFiles network guard

- Lesson: Prove no network access by running specs with a Jest setup file that throws on and logs non-loopback `net.Socket` connects, `dns.lookup`, or `fetch`, plus an outside-IP control spec, and pass the Jest config's own setup file too because `--setupFiles` replaces the list.
- Why: On #6819, 301 tests passed under the guard while the log recorded only the outside-IP control.
- Source: #6819 (6819-fb53cef)
