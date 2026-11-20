# Apply a new npm override with npm update, not npm install, in lock-only mode

- Lesson: After you add a root `overrides` entry, regenerate the lockfile with `npx npm@<packageManager version> update <package> --package-lock-only`, then check `npm ls <package>` shows the new version as "overridden"; `npm install --package-lock-only` can print "up to date" and change nothing.
- Why: For CVE-2026-121707, `npm install --package-lock-only` left effect at 3.20.0 under the new `effect@<3.22.1` override, so a push would have shipped the vulnerable lockfile with a green-looking override; only `npm update effect --package-lock-only` moved it to 3.22.4.
- Source: #6839 (the Images gate failure on the 15:17 ICT preview promote of 2c9ea4018a), 20 Nov 2026
